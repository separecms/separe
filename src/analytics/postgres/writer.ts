// TES-995: writing to the analytics tables on Postgres: many rows in one statement, taken in the order of their keys, so
// servers that write at once wait for each other but never in a circle. How rows add up is ../tables.ts.
import { createHash } from 'node:crypto'
import type { RawRow } from '../batch.ts'
import { textSize, type Parcel } from '../outbox.ts'
import { REQUEST_COLUMNS, RowSet, columnType, columnsOf, keysOf, requestValuesOf, tierRows, upsertSql, type Row } from '../tables.ts'
import { DAY, SEP } from '../tiers.ts'
import { LOCKS, lockKey, type Tx } from './db.ts'
import { histNumber } from './query.ts'

/** Meta key of an erase that is not finished; every flush reads them, so no server writes rows of the project meanwhile. */
export const ERASE = 'erase:'
/** Rows of one statement. */
const ROWS = 5000

const SQL_TYPES = { text: 'text[]', int: 'bigint[]', real: 'double precision[]', hist: 'numeric[]' } as const
/** A number Postgres takes for the column; a header can claim any size. */
const int = (v: unknown) => (v === null ? null : Number.isFinite(v) ? Math.max(Number.MIN_SAFE_INTEGER, Math.min(Number.MAX_SAFE_INTEGER, Math.round(v as number))) : 0)
const real = (v: unknown) => (v === null ? null : Number.isFinite(v) ? v : 0)
const TO: Record<keyof typeof SQL_TYPES, (v: unknown) => unknown> = { text: (v) => v, int, real, hist: (v) => histNumber(v as string) }

/** The dimensions together are too long for an index entry: the tables dim_* are unique by a hash of them. */
export const hashedKey = (table: string): string | undefined => (/^dim_(minute|hour|day|month)$/.test(table) ? 'dims_key' : undefined)
const hash = (row: Row, n: number) => createHash('sha256').update(row.slice(2, n).join(SEP)).digest('hex').slice(0, 32)

/** Columns of values, one parameter each (however many rows: a statement takes 65,535 parameters at most). */
export const columnar = (rows: Row[], to: ((v: unknown) => unknown)[]): unknown[][] => to.map((f, i) => rows.map((r) => f(r[i])))

export async function addRows(c: Tx, set: RowSet): Promise<void> {
  // One order of tables for every writer.
  for (const table of [...set.tables.keys()].sort()) {
    const cols = columnsOf(table), types = cols.map((x) => columnType(table, x)), hashed = hashedKey(table), keys = keysOf(table).length
    const casts = [...types.map((t) => SQL_TYPES[t]), ...(hashed ? ['uuid[]'] : [])]
    const sql = upsertSql(table, `SELECT * FROM unnest(${casts.map((t, i) => `$${i + 1}::${t}`).join(', ')})`, (a, b) => `${a} + ${b}`, hashed)
    const rows = set.sorted(table)
    for (let i = 0; i < rows.length; i += ROWS) {
      const part = rows.slice(i, i + ROWS)
      await c.query(sql, [...columnar(part, types.map((t) => TO[t])), ...(hashed ? [part.map((r) => hash(r, keys))] : [])])
    }
  }
}

const LOG_TYPES: Record<string, keyof typeof SQL_TYPES> = { ts: 'int', status: 'int', bytes: 'int', req_bytes: 'int', ms: 'real' }
const LOG_COLUMNS = Object.keys(REQUEST_COLUMNS), LOG_CASTS = LOG_COLUMNS.map((x) => LOG_TYPES[x] ?? 'text')
const INSERT_LOG = `INSERT INTO requests (id, ${LOG_COLUMNS.join(', ')}) SELECT * FROM unnest($1::bigint[], ${LOG_CASTS.map((t, i) => `$${i + 2}::${SQL_TYPES[t]}`).join(', ')})`
export const dayOfMs = (ts: number): number => Math.floor(ts / 1000 / DAY) * DAY
/**
 * The bytes a row of the log takes on the disk with its index entries, about: the row and index headers, its texts, and the
 * texts that are in an index too. test/analytics-postgres.test.ts compares it with pg_total_relation_size.
 */
export const rowBytes = (r: RawRow): number => Math.round(460 + textSize(r) + 7 * r.project.length + [r.rid, r.fp, r.source, r.tag, r.origin, r.client].reduce((n, x) => n + (x?.length ?? 0), 0))

async function addLog(c: Tx, raw: RawRow[]): Promise<void> {
  const fresh = raw.filter((r) => r.id === undefined)
  if (fresh.length) {
    // The numbers stay when the parcel is sent again.
    const ids = (await c.query("SELECT nextval('requests_id') AS id FROM generate_series(1, $1::int) ORDER BY 1", [fresh.length])).rows
    fresh.forEach((r, i) => { r.id = ids[i].id as number })
  }
  const days = new Map<string, [day: number, project: string, rows: number, bytes: number]>()
  for (const r of raw) {
    const day = dayOfMs(r.ts), k = `${day} ${r.project}`, x = days.get(k)
    if (x) { x[2]++; x[3] += rowBytes(r) } else days.set(k, [day, r.project, 1, rowBytes(r)])
  }
  for (let i = 0; i < raw.length; i += ROWS) {
    const part = raw.slice(i, i + ROWS)
    await c.query(INSERT_LOG, [part.map((r) => r.id), ...columnar(part.map(requestValuesOf), LOG_CASTS.map((t) => TO[t]))])
  }
  const sizes = [...days.values()].sort((a, b) => a[0] - b[0] || (a[1] < b[1] ? -1 : 1))
  await c.query('INSERT INTO request_days (day, project, rows, bytes) SELECT * FROM unnest($1::bigint[], $2::text[], $3::bigint[], $4::bigint[]) ON CONFLICT (day, project) DO UPDATE SET rows = request_days.rows + excluded.rows, bytes = request_days.bytes + excluded.bytes',
    [0, 1, 2, 3].map((i) => sizes.map((x) => x[i])))
}

/**
 * Store a parcel once, however often it is sent: `writer` is this server since its start. Returns the projects whose
 * analytics are being erased (their rows are left out).
 */
export async function storeParcel(c: Tx, writer: string, p: Parcel, now: number): Promise<string[]> {
  // Shared: flushes run side by side, a roll-up (./upkeep.ts) waits for them and they for it.
  const { rowCount } = await c.query(`WITH held AS MATERIALIZED (SELECT pg_advisory_xact_lock_shared(${lockKey(LOCKS.tiers)}))
    INSERT INTO flushes (writer, seq, at) SELECT $1::uuid, $2::bigint, $3::bigint FROM held ON CONFLICT (writer) DO UPDATE SET seq = excluded.seq, at = excluded.at WHERE flushes.seq < excluded.seq`, [writer, p.seq, now])
  const notes = (await c.query(`SELECT k, v FROM meta WHERE k = 'tiers_until' OR k LIKE '${ERASE}%'`)).rows as { k: string; v: string }[]
  const erased = notes.filter((x) => x.k.startsWith(ERASE)).map((x) => x.k.slice(ERASE.length))
  if (!rowCount) return erased
  const until = notes.find((x) => x.k === 'tiers_until')?.v
  let rows = p.rows, raw = p.raw
  if (erased.length) {
    const gone = new Set(erased)
    rows = new RowSet()
    for (const [t, own] of p.rows.tables) for (const r of own.values()) if (!gone.has(r[0] as string)) rows.add(t, r.slice())
    raw = raw.filter((r) => !gone.has(r.project))
  }
  if (raw.length) await addLog(c, raw)
  await addRows(c, rows)
  await addRows(c, tierRows(rows, until === undefined ? null : Number(until), null))
  return erased
}
