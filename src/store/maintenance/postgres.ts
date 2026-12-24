// TES-460 (0.79): Postgres maintenance on a connection of its own. The server's connection is synchronous (a worker
// the event loop waits for, src/store/postgres/db.ts), so a VACUUM there would stop every request; this one uses the
// `pg` driver asynchronously. Only the tables of Separe's schema are touched, one at a time, in autocommit (VACUUM and
// REINDEX CONCURRENTLY cannot run in a transaction, nor through a transaction-mode pooler such as PgBouncer). No
// statement timeout (a large table takes long); a lock timeout, so an action never queues behind a long transaction
// and holds everyone else up while it waits.
//
// Postgres skips a table it may not maintain with a WARNING (42501 "permission denied … skipping it"), not an error:
// those notices count as problems of that table. A failed REINDEX CONCURRENTLY leaves invalid *_ccnew (and *_ccold)
// indexes behind; they are dropped (DROP INDEX CONCURRENTLY), the toast table's too, and the table is reported.
import { driverOptions, databaseCa } from '../postgres/connection.ts'
import { driverUrl } from '../postgres/db.ts'
import type { MaintenanceAction } from './actions.ts'
import { quoteIdent } from '../sql.ts'

export interface PgOutcome {
  ok: boolean
  summary: string
  problems?: string[]
  warnings?: string[]
  steps?: number
  /** integrity-check: how it checked. */
  method?: 'amcheck' | 'scan'
}

export const MAX_PROBLEMS = 100
/**
 * How long an action waits for a table's lock (ms). Rewrites (VACUUM FULL, plain REINDEX) wait less: while they wait,
 * every later query of that table waits behind them. oldTxSeconds: transactions older than this are named before a
 * concurrent rebuild. Mutable for tests.
 */
export const pgTimeouts = { light: 30_000, exclusive: 5_000, oldTxSeconds: 30 }
/** After this many tables in a row that waited too long for their lock, the action stops (an old transaction blocks them all). */
const MAX_LOCK_TIMEOUTS = 2

interface Notice { message?: string; severity?: string; code?: string }
type Client = { query: (sql: string, params?: unknown[]) => Promise<{ rows: Record<string, unknown>[] }>; end: () => Promise<void>; on: (ev: string, fn: (x: any) => void) => void; connect: () => Promise<void> }

/** Test hook: a different driver module (null = `pg`). */
export const pgDriver = { load: null as null | (() => Promise<unknown>) }

async function connect(url: string, notices: Notice[]): Promise<Client> {
  let pg: any
  const mod = 'pg' // a variable specifier: `pg` is an optional dependency without bundled types
  try { pg = pgDriver.load ? await pgDriver.load() : await import(mod) } catch {
    throw Object.assign(new Error('The "pg" driver is not installed'), { code: 'pg_driver_missing' })
  }
  const { Client } = pg.default ?? pg
  const c = new Client({ ...driverOptions(driverUrl(url), databaseCa()), application_name: 'separe-maintenance', keepAlive: true, connectionTimeoutMillis: 15_000 }) as Client
  c.on('notice', (n: Notice) => { if (n?.message && /WARNING/i.test(n.severity ?? 'WARNING') && notices.length < 10 * MAX_PROBLEMS) notices.push(n) })
  c.on('error', () => { /* the running query fails; end() below */ })
  await c.connect()
  return c
}

const codeOf = (e: unknown) => String((e as { code?: string }).code ?? '')
/** The table went meanwhile: the retention of the analytics drops the days of the request log that are over. */
const GONE = '42P01'
const messageOf = (e: unknown) => {
  const code = codeOf(e)
  const m = (e as Error).message
  if (code === '55P03') return `${m} (another transaction held the table, or an older transaction or snapshot was still open, such as a long query or a pg_dump; try again when it has finished)`
  if (code === '42501') return `${m} (the database role may not do this; the table's owner, or a role with the MAINTAIN privilege, can)`
  return m
}
/** A WARNING that means Postgres skipped (part of) the table. */
const skipped = (n: Notice) => n.code === '42501' || /skipping/i.test(n.message ?? '')

export interface PgJob { url: string; schema: string; action: MaintenanceAction; versionNum: number }

export async function runPostgresAction(job: PgJob, progress: (done: number, total: number, step: string | null) => void): Promise<PgOutcome> {
  const notices: Notice[] = []
  const c = await connect(job.url, notices)
  const s = quoteIdent(job.schema)
  const exclusive = job.action === 'vacuum-full' || (job.action === 'reindex' && job.versionNum < 120000)
  const warnings: string[] = []
  try {
    await c.query('SET statement_timeout = 0')
    await c.query(`SET lock_timeout = ${exclusive ? pgTimeouts.exclusive : pgTimeouts.light}`)
    await c.query('SET idle_in_transaction_session_timeout = 60000')
    await c.query(`SET search_path TO ${s}`)
    const list = (await c.query("SELECT c.oid, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = $1 AND c.relkind = 'r' ORDER BY c.relname", [job.schema])).rows
      .map((r) => ({ oid: Number(r.oid), name: String(r.name) }))
    const finish = (o: PgOutcome): PgOutcome => {
      const w = [...(o.warnings ?? []), ...warnings, ...notices.filter((n) => !skipped(n)).map((n) => String(n.message))]
      return w.length ? { ...o, warnings: w.slice(0, MAX_PROBLEMS) } : o
    }

    if (job.action === 'integrity-check') return finish(await integrity(c, job, list, progress))

    if (job.action === 'reindex' && job.versionNum >= 120000) {
      // A concurrent rebuild waits for every transaction older than it: say so before it waits.
      const old = (await c.query(`SELECT COUNT(*) AS n, COALESCE(MAX(EXTRACT(EPOCH FROM now() - xact_start)), 0)::int AS s FROM pg_stat_activity
          WHERE backend_xmin IS NOT NULL AND pid <> pg_backend_pid() AND datname = current_database() AND xact_start <= now() - make_interval(secs => $1)`, [pgTimeouts.oldTxSeconds])).rows[0]
      if (Number(old?.n) > 0) warnings.push(`${Number(old!.n)} transaction${Number(old!.n) === 1 ? ' has' : 's have'} been open for up to ${Number(old!.s)} s; a concurrent rebuild waits for them (at most ${pgTimeouts.light / 1000} s per table)`)
    }
    const sql = (t: string) => {
      const rel = `${s}.${quoteIdent(t)}`
      switch (job.action) {
        case 'analyze': return `ANALYZE ${rel}`
        case 'vacuum': return `VACUUM (ANALYZE) ${rel}`
        case 'vacuum-full': return `VACUUM (FULL, ANALYZE) ${rel}`
        case 'reindex': return job.versionNum >= 120000 ? `REINDEX TABLE CONCURRENTLY ${rel}` : `REINDEX TABLE ${rel}`
        default: throw Object.assign(new Error(`${job.action} is not a Postgres action`), { code: 'maintenance_unavailable' })
      }
    }
    const problems: string[] = []
    let failed = 0, timeouts = 0, done = 0
    for (let i = 0; i < list.length; i++) {
      const t = list[i]
      progress(i, list.length, t.name)
      const before = notices.length
      let bad = false
      try { await c.query(sql(t.name)); timeouts = 0 } catch (e) {
        if (codeOf(e) === GONE) { done++; continue }
        bad = true
        problems.push(`${t.name}: ${messageOf(e)}`)
        timeouts = codeOf(e) === '55P03' ? timeouts + 1 : 0
        if (job.action === 'reindex' && job.versionNum >= 120000) problems.push(...await dropLeftovers(c, t.oid, t.name))
      }
      const mine = notices.splice(before)
      for (const n of mine) { if (skipped(n)) { bad = true; problems.push(`${t.name}: ${n.message}`) } else notices.push(n) } // other notices: warnings
      if (bad) failed++
      done++
      if (timeouts >= MAX_LOCK_TIMEOUTS && i < list.length - 1) {
        problems.push(`Stopped after ${timeouts} tables in a row waited too long for their lock; ${list.length - done} table${list.length - done === 1 ? ' was' : 's were'} not done. Run it again when no long transaction is open`)
        failed += list.length - done
        break
      }
    }
    progress(done, list.length, null)
    const what = { analyze: 'Statistics refreshed', vacuum: 'Vacuumed and analyzed', 'vacuum-full': 'Rewrote', reindex: 'Indexes rebuilt' }[job.action as 'analyze']
    const of = (n: number) => `${n} table${n === 1 ? '' : 's'}`
    return finish(failed
      ? { ok: false, summary: `${what} for ${list.length - failed} of ${of(list.length)}; ${failed} failed or ${failed === 1 ? 'was' : 'were'} skipped`, problems: problems.slice(0, MAX_PROBLEMS), steps: list.length }
      : { ok: true, summary: `${what} for ${of(list.length)}`, steps: list.length })
  } finally { await c.end().catch(() => { /* closed */ }) }
}

/** Invalid indexes a failed REINDEX CONCURRENTLY left on a table and its toast table (*_ccnew, *_ccold): dropped. */
async function dropLeftovers(c: Client, table: number, name: string): Promise<string[]> {
  const out: string[] = []
  try {
    const rows = (await c.query(`SELECT n.nspname AS ns, ic.relname AS name FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_namespace n ON n.oid = ic.relnamespace
        WHERE NOT i.indisvalid AND ic.relname ~ '_cc(new|old)[0-9]*$' AND i.indrelid IN ($1::oid, (SELECT reltoastrelid FROM pg_class WHERE oid = $1::oid))`, [table])).rows
    for (const r of rows) {
      try { await c.query(`DROP INDEX CONCURRENTLY IF EXISTS ${quoteIdent(String(r.ns))}.${quoteIdent(String(r.name))}`); out.push(`${name}: dropped the invalid index ${String(r.name)} the failed rebuild left behind`) } catch (e) {
        out.push(`${name}: the failed rebuild left the invalid index ${String(r.ns)}.${String(r.name)}; drop it (DROP INDEX CONCURRENTLY), then run it again (${messageOf(e)})`)
      }
    }
  } catch (e) { out.push(`${name}: could not look for leftovers of the failed rebuild (${messageOf(e)})`) }
  return out
}

/** Invalid indexes of the schema's tables and of their toast tables. */
const INVALID_INDEXES = `SELECT t.relname AS tbl, n2.nspname AS ns, ic.relname AS name FROM pg_class t JOIN pg_namespace n ON n.oid = t.relnamespace
    JOIN pg_index i ON i.indrelid = t.oid OR (t.reltoastrelid <> 0 AND i.indrelid = t.reltoastrelid)
    JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_namespace n2 ON n2.oid = ic.relnamespace
  WHERE n.nspname = $1 AND t.relkind = 'r' AND NOT i.indisvalid ORDER BY t.relname, ic.relname`

/**
 * The integrity check. amcheck (when the extension is installed and the role may use it): bt_index_check() on every
 * valid B-tree index, and verify_heapam() on every table where it exists (PostgreSQL 14+). Otherwise a sequential scan
 * of every table (a page that cannot be read fails), plus the list of invalid indexes (toast tables' included).
 */
async function integrity(c: Client, job: PgJob, list: { oid: number; name: string }[], progress: (done: number, total: number, step: string | null) => void): Promise<PgOutcome> {
  const problems: string[] = []
  const warnings: string[] = []
  const s = quoteIdent(job.schema)
  for (const r of (await c.query(INVALID_INDEXES, [job.schema])).rows) {
    problems.push(`Index ${String(r.ns)}.${String(r.name)} of ${String(r.tbl)} is invalid (a failed CREATE INDEX CONCURRENTLY or REINDEX CONCURRENTLY): drop it (DROP INDEX CONCURRENTLY), then run Rebuild indexes again`)
  }
  const ext = (await c.query("SELECT n.nspname AS schema, e.extversion AS version FROM pg_extension e JOIN pg_namespace n ON n.oid = e.extnamespace WHERE e.extname = 'amcheck'")).rows[0]
  let method: 'amcheck' | 'scan' = 'scan'
  if (ext) {
    const x = quoteIdent(String(ext.schema))
    const heapam = !!(await c.query("SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace WHERE p.proname = 'verify_heapam' AND n.nspname = $1", [String(ext.schema)])).rows.length
    const indexes = (await c.query(`SELECT ic.oid, ic.relname AS name FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_namespace n ON n.oid = ic.relnamespace JOIN pg_am a ON a.oid = ic.relam
        WHERE n.nspname = $1 AND a.amname = 'btree' AND i.indisvalid AND i.indisready ORDER BY ic.relname`, [job.schema])).rows.map((r) => ({ oid: Number(r.oid), name: String(r.name) }))
    const total = indexes.length + (heapam ? list.length : 0)
    try {
      let done = 0
      for (const ix of indexes) {
        progress(done++, total, ix.name)
        try { await c.query(`SELECT ${x}.bt_index_check($1::oid::regclass)`, [ix.oid]) } catch (e) {
          if (codeOf(e) === '42501' || codeOf(e) === '42883') throw e
          if (codeOf(e) === GONE || codeOf(e) === '42704') continue
          problems.push(`Index ${ix.name}: ${messageOf(e)}`)
        }
      }
      if (heapam) {
        for (const t of list) {
          progress(done++, total, t.name)
          const rows = (await c.query(`SELECT blkno, offnum, msg FROM ${x}.verify_heapam($1::oid::regclass) LIMIT 20`, [t.oid])).rows
          for (const r of rows) if (problems.length < MAX_PROBLEMS) problems.push(`Table ${t.name}, page ${String(r.blkno)}${r.offnum !== null && r.offnum !== undefined ? `, item ${String(r.offnum)}` : ''}: ${String(r.msg)}`)
        }
      }
      method = 'amcheck'
      progress(total, total, null)
      if (!heapam) warnings.push(`amcheck ${String(ext.version)} checks indexes only; PostgreSQL 14 and later also check the tables (verify_heapam)`)
    } catch (e) {
      // amcheck is installed, but this role may not run it: fall back to the scan, and say why.
      const denied = codeOf(e) === '42501'
      warnings.push(`amcheck is installed but could not run (${(e as Error).message}); the check read every table instead.${denied
        ? ` amcheck's functions run only for superusers and roles granted EXECUTE on them; owning the tables is not enough: GRANT EXECUTE ON FUNCTION ${String(ext.schema)}.bt_index_check(regclass)${heapam ? `, ${String(ext.schema)}.verify_heapam(regclass, boolean, boolean, text, bigint, bigint)` : ''} TO <Separe's role>`
        : ''}`)
    }
  }
  if (method === 'scan') {
    for (let i = 0; i < list.length; i++) {
      progress(i, list.length, list[i].name)
      try {
        await c.query('BEGIN READ ONLY')
        await c.query('SET LOCAL enable_indexscan = off'); await c.query('SET LOCAL enable_indexonlyscan = off'); await c.query('SET LOCAL enable_bitmapscan = off')
        await c.query(`SELECT count(*) AS n FROM ${s}.${quoteIdent(list[i].name)}`)
        await c.query('COMMIT')
      } catch (e) {
        await c.query('ROLLBACK').catch(() => { /* gone */ })
        if (codeOf(e) !== GONE && problems.length < MAX_PROBLEMS) problems.push(`Table ${list[i].name}: ${messageOf(e)}`)
      }
    }
    progress(list.length, list.length, null)
    if (!ext) warnings.push('The amcheck extension is not installed, so the check read every table and listed invalid indexes. CREATE EXTENSION amcheck adds the index and page checks')
  }
  const what = method === 'amcheck' ? 'Integrity check (amcheck)' : 'Integrity check (table scan)'
  return problems.length
    ? { ok: false, summary: `${what} found ${problems.length} problem${problems.length === 1 ? '' : 's'}`, problems: problems.slice(0, MAX_PROBLEMS), method, warnings }
    : { ok: true, summary: `${what} passed`, method, warnings, steps: list.length }
}
