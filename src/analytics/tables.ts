// TES-995: the tables of the analytics, once for every database: the key of each, how a new row is added to the one that is
// there, and by what its age is told. The writes of both databases, the buffer for an outage (./outbox.ts), the retention
// and the copy from one database to the other (./copy.ts) are made from this list. The columns' types are in the migrations
// (./migrations/, ./postgres/migrations/); test/analytics-contract.test.ts compares them with it.
//
// The request log (`requests`) is not here: its rows are only added (REQUEST_COLUMNS).
import type { Batch, RawRow } from './batch.ts'
import { accAdd, accEncode, encode, histAcc, type Hist } from './hist.ts'
import { CUBE_DIMS, DAY, FAMILIES, SEP, familyDef, monthFloor, rolledUp, type RollCursor, type TierFamily } from './tiers.ts'

/**
 * How a value of a new row joins the one stored: `add`, `max`, `min`; `latest`: the new one unless it is null; `set`: the
 * new one; `keep`: the stored one (it follows from the key); `hist`: a latency histogram (./hist.ts), added per bucket.
 */
export type Merge = 'add' | 'max' | 'min' | 'latest' | 'set' | 'keep' | 'hist'
export interface TableDef {
  /** The key columns after `project` (and `bucket`, when the table has a period). */
  keys: string[]
  bucket: boolean
  values: Record<string, Merge>
  /** The column the age counts from in a table without a period: epoch milliseconds, or seconds with `ageSeconds`. */
  age?: string
  ageSeconds?: boolean
}

const adds = (...columns: string[]): Record<string, Merge> => Object.fromEntries(columns.map((c) => [c, 'add']))
const family = (f: TierFamily): TableDef => {
  const x = familyDef(f)
  return { bucket: true, keys: x.keys, values: { ...Object.fromEntries(x.extra.map((c) => [c, x.latest?.includes(c) ? 'latest' : 'keep'] as const)), ...adds(...x.sums), ...(x.stats ? { ms_max: 'max' as const, hist: 'hist' as const } : {}) } }
}
/** What is counted per file and day (./media-store.ts). */
export const MEDIA_SUMS = ['n', 'bytes', 'downloads', 'errors', 'nm', 'plays', 'large', 'large_bytes'] as const

/** The rollups that also have rows per minute. */
const PER_MINUTE = ['rollup', 'route', 'query', 'dim'] as const satisfies readonly TierFamily[]
export const TABLES: Record<string, TableDef> = {
  queries: { bucket: false, keys: ['fp'], values: { text: 'keep', sample: 'set', params: 'latest', first_seen: 'min', last_seen: 'max' }, age: 'last_seen' },
  query_callers: { bucket: false, keys: ['fp', 'caller'], values: { kind: 'keep', label: 'latest', ...adds('n', 'ms_sum'), last_seen: 'max' }, age: 'last_seen' },
  dim_labels: { bucket: false, keys: ['dim', 'value'], values: { kind: 'latest', label: 'latest', last: 'max' }, age: 'last' },
  content_daily: { bucket: false, keys: ['day', 'dataset'], values: { documents: 'set', assets: 'set', asset_bytes: 'set', ts: 'set' }, age: 'ts' },
  file_seen: { bucket: false, keys: ['dataset', 'file'], values: { last: 'max' }, age: 'last', ageSeconds: true },
  alert_state: { bucket: false, keys: ['rule'], values: { state: 'set', since: 'set', value: 'set', checked: 'set', notified: 'set' } },
  ...Object.fromEntries(PER_MINUTE.map((f) => [`${f}_minute`, family(f)])),
  query_caller_hour: { bucket: true, keys: ['dataset', 'fp', 'caller'], values: { kind: 'keep', label: 'latest', ...adds('n', 'ms_sum', 'errors') } },
  query_error_hour: { bucket: true, keys: ['dataset', 'fp', 'code'], values: { status: 'latest', message: 'latest', hint: 'latest', n: 'add', last: 'max' } },
  file_day: { bucket: true, keys: ['dataset', 'file', 'missing', 'source'], values: adds(...MEDIA_SUMS) },
  file_origin_day: { bucket: true, keys: ['dataset', 'file', 'missing', 'origin'], values: adds(...MEDIA_SUMS) },
  ...Object.fromEntries(FAMILIES.flatMap((f) => (['hour', 'day', 'month'] as const).map((t) => [`${f}_${t}`, family(f)]))),
}
/** What a column holds (every table but `requests`). */
export type ColumnType = 'text' | 'int' | 'real' | 'hist'
const TEXTS = new Set(['text', 'sample', 'params', 'kind', 'label', 'cred_kind', 'grp', 'message', 'hint', 'state'])
export function columnType(table: string, column: string): ColumnType {
  if (column === 'hist') return 'hist'
  if (column === 'ms_sum' || column === 'ms_max' || (table === 'alert_state' && column === 'value')) return 'real'
  if (TABLES[table].values[column]) return TEXTS.has(column) ? 'text' : 'int'
  return column === 'bucket' || column === 'missing' || column === 'status' ? 'int' : 'text'
}
/** Every table that holds rows of a project (the storage view, the erase, retention of deleted projects). */
export const PROJECT_TABLES = ['requests', 'alert_events', ...Object.keys(TABLES)]

const KEYS = Object.fromEntries(Object.entries(TABLES).map(([name, t]) => [name, ['project', ...(t.bucket ? ['bucket'] : []), ...t.keys]]))
export const keysOf = (table: string): string[] => KEYS[table]
/** Every column of a table, in the order of a Row. */
export const columnsOf = (table: string): string[] => [...KEYS[table], ...Object.keys(TABLES[table].values)]

// ------------------------------------------------------------------------------------------------ writing rows
export type Value = string | number | null
/** The values of one row, in the order of columnsOf(). A histogram is its text (./hist.ts). */
export type Row = Value[]

/**
 * The statement that adds rows to a table; `source` is what follows the column list (VALUES or a SELECT), `hist` the SQL
 * that adds two histograms. `hashed`: a column with a hash of the key columns after project and bucket, which is the unique
 * key then (comes last in the source). SQLite and Postgres read it the same.
 */
export function upsertSql(table: string, source: string, hist: (stored: string, added: string) => string, hashed?: string): string {
  const set = Object.entries(TABLES[table].values).flatMap(([c, merge]) => {
    const old = `${table}.${c}`, add = `excluded.${c}`
    switch (merge) {
      case 'keep': return []
      case 'set': return [`${c} = ${add}`]
      case 'latest': return [`${c} = coalesce(${add}, ${old})`]
      case 'add': return [`${c} = ${old} + ${add}`]
      case 'max': return [`${c} = CASE WHEN ${add} > ${old} THEN ${add} ELSE ${old} END`]
      case 'min': return [`${c} = CASE WHEN ${add} < ${old} THEN ${add} ELSE ${old} END`]
      case 'hist': return [`${c} = ${hist(old, add)}`]
    }
  })
  // A file is asked for again and again on the same day: nothing to write then.
  const only = table === 'file_seen' ? ' WHERE excluded.last > file_seen.last' : ''
  return `INSERT INTO ${table} (${[...columnsOf(table), ...(hashed ? [hashed] : [])].join(', ')}) ${source} ON CONFLICT (${(hashed ? ['project', 'bucket', hashed] : keysOf(table)).join(', ')}) DO UPDATE SET ${set.join(', ')}${only}`
}

/** Add `b` to `a`, as upsertSql() does in the database. */
function mergeRow(table: string, a: Row, b: Row): void {
  let i = keysOf(table).length
  for (const merge of Object.values(TABLES[table].values)) {
    const x = a[i], y = b[i]
    if (merge === 'set' || (merge === 'latest' && y !== null)) a[i] = y
    else if (merge === 'add') a[i] = (x as number) + (y as number)
    else if (merge === 'max') a[i] = Math.max(x as number, y as number)
    else if (merge === 'min') a[i] = Math.min(x as number, y as number)
    else if (merge === 'hist') a[i] = accEncode(accAdd(accAdd(histAcc(), x), y))
    i++
  }
}

/** The longest text in a key (UTF-8 bytes): Postgres refuses an index entry above about 2,700 bytes. */
const KEY_BYTES = 500
/** A text both databases can store: Postgres has no NUL character. */
export const storable = (s: string): string => (s.includes('\u0000') ? s.replaceAll('\u0000', '\uFFFD') : s)
const keyValue = (v: Value): Value => {
  if (typeof v !== 'string') return v
  const s = storable(v)
  if (s.length * 3 <= KEY_BYTES || Buffer.byteLength(s) <= KEY_BYTES) return s
  return Buffer.from(s).subarray(0, KEY_BYTES).toString().replace(/\uFFFD+$/, '')
}

/** Rows of the tables, one per key: a flush, or several added up. */
export class RowSet {
  readonly tables = new Map<string, Map<string, Row>>()
  size = 0
  /** Add a row; what it holds then belongs to the set. */
  add(table: string, row: Row): void {
    let rows = this.tables.get(table)
    if (!rows) this.tables.set(table, (rows = new Map()))
    const n = keysOf(table).length
    for (let i = 0; i < row.length; i++) { const v = row[i]; if (typeof v === 'string') row[i] = i < n ? keyValue(v) : storable(v) }
    const key = row.slice(0, n).join(SEP), have = rows.get(key)
    if (have) mergeRow(table, have, row)
    else { rows.set(key, row); this.size++ }
  }
  merge(other: RowSet): void { for (const [t, rows] of other.tables) for (const r of rows.values()) this.add(t, r) }
  /** The rows of a table in the order of their keys: writers that take them in one order never wait for each other in a circle. */
  sorted(table: string): Row[] { return [...(this.tables.get(table) ?? new Map<string, Row>())].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)).map((x) => x[1]) }
}

const text = (h: Hist) => encode(h)
/** The rows of one flush (without the request log). */
export function rowsOf(b: Batch): RowSet {
  const set = new RowSet()
  /** Every entry of a map: its key columns (the bucket as a number), then what `values` gives. */
  const each = <T>(table: string, map: Map<string, T> | undefined, values: (x: T, key: string[]) => Row, keys?: (key: string[]) => string[]) => {
    if (!map?.size) return
    const bucket = TABLES[table].bucket
    for (const [k, x] of map) {
      const parts = k.split(SEP), own: Row = keys ? keys(parts) : parts.slice()
      if (bucket) own[1] = Number(own[1])
      set.add(table, [...own, ...values(x, parts)])
    }
  }
  for (const [t, map] of [['rollup_minute', b.minute], ['rollup_hour', b.hour]] as const) each(t, map, (r) => [r.n, r.s2, r.s3, r.s4, r.s5, r.msSum, r.bytes, r.hit, r.miss, r.nm, r.fwBlock, r.fwLimit, r.fwLog, r.msMax, text(r.hist)])
  // The route group is part of the map's key, not of the table's.
  for (const [t, map] of [['route_minute', b.routeMinute], ['route_hour', b.route]] as const) each(t, map, (r, k) => [k[5], r.n, r.s4, r.s5, r.msSum, r.bytes, r.hit, r.miss, r.msMax, text(r.hist)], (k) => k.slice(0, 5))
  each('queries', b.queryMeta, (m) => [m.text, m.sample, m.params, m.first, m.last])
  for (const [t, map] of [['query_minute', b.queryMinute], ['query_hour', b.query]] as const) each(t, map, (q) => [q.n, q.msSum, q.bytes, q.hit, q.miss, q.bypass, q.errors, q.msMax, text(q.hist)])
  each('query_callers', b.callers, (c) => [c.kind, c.label, c.n, c.msSum, c.last])
  each('query_caller_hour', b.callerHour, (c) => [c.kind, c.label, c.n, c.msSum, c.errors])
  each('query_error_hour', b.queryErrors, (e) => [e.status, e.message, e.hint, e.n, e.last])
  each('mcp_hour', b.mcp, (m) => [m.credKind, m.label, m.n, m.msSum])
  const status = 2 + CUBE_DIMS.indexOf('status')
  for (const [t, map] of [['dim_minute', b.dimMinute], ['dim_hour', b.dimHour]] as const) each(t, map, (x) => [x.n, x.msSum, x.bytes, x.msMax, text(x.hist)], (k) => { const own: Row = k.slice(); own[status] = Number(own[status]); return own as string[] })
  each('dim_labels', b.labels, (l) => [l.kind, l.label, l.last], (k) => [k[0], 'caller', k[1]])
  each('firewall_hour', b.firewall, (n) => [n])
  for (const [t, rows] of [['file_day', b.media?.days], ['file_origin_day', b.media?.origins]] as const) {
    for (const x of rows ?? []) set.add(t, [x.project, x.bucket, x.dataset, x.file, x.missing ? 1 : 0, x.by, x.n, x.bytes, x.downloads, x.errors, x.nm, x.plays, x.large, x.largeBytes])
  }
  for (const s of b.media?.seen ?? []) set.add('file_seen', [s.project, s.dataset, s.file, s.last])
  return set
}

/**
 * TES-508: the day and month rows of the hourly rows that are in them already (a late flush, a generated history): the
 * database adds them in the transaction of the hourly rows. `until` is the watermark of ./tiers.ts.
 */
export function tierRows(set: RowSet, until: number | null, cursor: RollCursor | null): RowSet {
  const out = new RowSet()
  if (until === null) return out
  for (const f of FAMILIES) {
    for (const row of set.tables.get(`${f}_hour`)?.values() ?? []) {
      if (!rolledUp(f, row, until, cursor)) continue
      const bucket = row[1] as number
      for (const [tier, start] of [['day', Math.floor(bucket / DAY) * DAY], ['month', monthFloor(bucket)]] as const) { const r = row.slice(); r[1] = start; out.add(`${f}_${tier}`, r) }
    }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ the request log
/** The columns of `requests` that a flush fills, and where their values are. `id` comes from the database. */
export const REQUEST_COLUMNS: Record<string, (r: RawRow) => Value | undefined> = {
  ts: (r) => r.ts, project: (r) => r.project, dataset: (r) => r.dataset, method: (r) => r.method, route: (r) => r.route, grp: (r) => r.grp, status: (r) => r.status, ms: (r) => Math.round(r.ms * 100) / 100, bytes: (r) => r.bytes,
  cache: (r) => r.cache, principal: (r) => r.principal, actor: (r) => r.actor, actor_label: (r) => r.actorLabel, tool: (r) => r.tool, fw_action: (r) => r.fwAction, fw_rule: (r) => r.fwRule, ip: (r) => r.ip, ua: (r) => r.ua, fp: (r) => r.fp,
  params: (r) => r.params, error: (r) => r.error,
  // TES-357, TES-361
  rid: (r) => r.rid, path: (r) => r.path, qs: (r) => r.qs, referer: (r) => r.referer, req_bytes: (r) => r.reqBytes, err_message: (r) => r.errMessage, err_hint: (r) => r.errHint, err_details: (r) => r.errDetails, err_stack: (r) => r.errStack,
  error_id: (r) => r.errorId, timing: (r) => r.timing, tag: (r) => r.tag, client: (r) => r.client, origin: (r) => r.origin, source: (r) => r.source, types: (r) => r.types || null,
}
/** Columns with an index: their texts are as long as an index entry may be at most. */
const INDEXED = new Set(['project', 'rid', 'fp', 'tag', 'origin', 'client', 'source'])
/** A request can claim any Content-Length; above 2^53 the database could not give the number back. */
const MOST = 2 ** 50
const requestValues = Object.entries(REQUEST_COLUMNS)
export const requestValuesOf = (r: RawRow): Row => requestValues.map(([c, f]) => { const v = f(r) ?? null; return typeof v === 'string' ? (INDEXED.has(c) ? keyValue(v) : storable(v)) : typeof v === 'number' ? Math.min(v, MOST) : v })
