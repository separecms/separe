// WS-N (TES-251): analytics storage in its own SQLite file (<dataDir>/analytics.db, WAL), so recording traffic never
// contends with content writes. Tables:
//   requests        raw request log (sampled, per-project retention, default 7 days)
//   rollup_minute   per minute × dataset × route group × principal kind: counts, status classes, latency histogram, bytes, cache, firewall (30 days)
//   rollup_hour     the same per hour (13 months)
//   route_hour      per hour × method × route template
//   query_hour      per hour × dataset × query fingerprint; `queries` holds the text, a sample and first/last seen; `query_callers` who runs it
//   mcp_hour        MCP tool calls per hour × tool × credential × outcome
//   firewall_hour   firewall decisions per hour × source (cms | website) × action × rule
//   <family>_day, <family>_month   TES-508: the hourly rollups summed per UTC day and month (rollup, route, query, dim,
//                   mcp, firewall; see TIER_FAMILIES)
//   route_minute, query_minute   WS-A (TES-255): route and query statistics per minute for short ranges (48 hours)
//   alert_state, alert_events    WS-A (TES-253): alert rule state per project and the fired / resolved history
//   file_day, file_origin_day, file_seen   TES-983: requests of the media library's files per day (./media-store.ts)
// Buckets are epoch seconds.
//
// Upgrade steps (older files are brought up to date when opened; each step is idempotent, so the order of steps added
// by parallel work does not matter):
//   TES-357 (0.31, K1): requests gains rid (request id), path (actual path, redacted), qs (query string, redacted),
//     referer (origin only), req_bytes, err_message, err_hint, err_details, err_stack (5xx), error_id (5xx), timing
//     (phases as JSON); index requests_rid. TES-517 (0.70): debug capture is gone, its table is dropped on open. Writes come in batches from the collector (about once per second) or the demo generator.
//   TES-361/362/363 (0.32, M1): requests gains tag, client, origin, source and types (comma-joined document types),
//     with indexes per project for the new filters; tables dim_hour (13 months) and dim_minute (48 hours): the
//     filterable rollup per hour or minute × dataset × route group × caller kind × source × origin × client × tag ×
//     method × route × status × cache × firewall action × MCP tool × caller × types (origin, client, tag, caller and
//     types are capped at 200 values per project and hour; the rest is "(other)"); dim_labels (caller labels);
//     content_daily (a daily snapshot of documents, assets and asset bytes per dataset, for usage).
import { DatabaseSync, type StatementSync } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { randomBytes } from 'node:crypto'
import { accAdd, accEncode, add as addHist, decode, encode, histAcc, quantiles, type Hist, type HistAcc } from './hist.ts'
import { dimSql, type ColumnMap, type Dims } from './filters.ts' // TES-362
import { migrateSideDb, sideDir } from '../store/side-migrations.ts'
import { compactMedia, dayOf, writeMedia, type MediaBatch } from './media-store.ts' // TES-983

/** TES-362 (0.32): the dimensions of the filterable rollups, in key order. */
export const CUBE_DIMS = ['dataset', 'grp', 'principal', 'source', 'origin', 'client', 'tag', 'method', 'route', 'status', 'cache', 'fw', 'tool', 'caller', 'types'] as const
export type CubeDim = typeof CUBE_DIMS[number]

// ------------------------------------------------------------------------------------------------ TES-508: day and month rows
/**
 * TES-508 (0.81.1): the hourly rollups that long reports read (rollup_hour, route_hour, query_hour, dim_hour) also have
 * rows per UTC day and per UTC month, in tables of the same shape (<family>_day, <family>_month; `bucket` is the start
 * of the day or month). A report over a range reads whole months and days from them and only the hours at the edges
 * from the hourly table (`tierSpans`), so a year of ten busy projects is tens of thousands of rows instead of millions.
 *
 * The invariant: for every hour before the watermark (meta `tiers_until`, a whole hour), each day and month row is the
 * sum of the hourly rows of its period that exist. The retention job (`rollUp`, after `compact`) adds the hours that
 * have ended; a write of an hour before the watermark (a late flush, a generated history) adds itself to the day and
 * month rows in the same transaction; compaction deletes the days and months it deleted every hour of, and rebuilds
 * the day and the month that the retention cut falls in. Without a watermark (a file from before 0.81.1, until the first
 * roll-up has caught up) reports read the hourly rows, so results never depend on the roll-up having run.
 */
interface FamilyDef {
  /** The key columns after (project, bucket). */
  keys: string[]
  /** Columns that depend on the key (a day row takes the maximum of its hours); `latest` ones are refreshed by later hours when not null. */
  extra: string[]
  latest?: string[]
  /** Columns that add up. */
  sums: string[]
  /** The family keeps a latency maximum and histogram (ms_max, hist). */
  stats: boolean
}
const TIER_FAMILIES = {
  rollup: { keys: ['dataset', 'grp', 'principal'], extra: [], sums: ['n', 's2', 's3', 's4', 's5', 'ms_sum', 'bytes', 'hit', 'miss', 'nm', 'fw_block', 'fw_limit', 'fw_log'], stats: true },
  route: { keys: ['dataset', 'method', 'route'], extra: ['grp'], sums: ['n', 's4', 's5', 'ms_sum', 'bytes', 'hit', 'miss'], stats: true },
  query: { keys: ['dataset', 'fp'], extra: [], sums: ['n', 'ms_sum', 'bytes', 'hit', 'miss', 'bypass', 'errors'], stats: true },
  dim: { keys: [...CUBE_DIMS], extra: [], sums: ['n', 'ms_sum', 'bytes'], stats: true },
  // 0.202 (analytics.db step 002): the agent (MCP) tool calls and the firewall decisions.
  mcp: { keys: ['tool', 'credential', 'outcome'], extra: ['cred_kind', 'label'], latest: ['label'], sums: ['n', 'ms_sum'], stats: false },
  firewall: { keys: ['source', 'action', 'rule'], extra: [], sums: ['n'], stats: false },
} satisfies Record<string, FamilyDef>
type TierFamily = keyof typeof TIER_FAMILIES
const familyDef = (f: TierFamily): FamilyDef => TIER_FAMILIES[f]
const FAMILY_OF: Record<string, TierFamily> = { rollup_hour: 'rollup', route_hour: 'route', query_hour: 'query', dim_hour: 'dim', mcp_hour: 'mcp', firewall_hour: 'firewall' }
const FAMILIES = Object.keys(TIER_FAMILIES) as TierFamily[]
/** Every column of a family's rows, in one order (the arms of a UNION ALL). */
const familyColumns = (f: TierFamily) => { const x = familyDef(f); return ['project', 'bucket', ...x.keys, ...x.extra, ...x.sums, ...(x.stats ? ['ms_max', 'hist'] : [])] }
/** Tables keyed (project, bucket, …) that also have an index on bucket: every other one is read per project in instance views. */
const BUCKET_INDEXED = new Set(['rollup_minute', 'rollup_hour', 'route_minute', 'query_minute', 'query_caller_hour'])
/**
 * TES-508: instance views (every project) of a table keyed (project, bucket, …) without a bucket index: one key range
 * per project (a loose index scan for the projects) instead of reading the whole table for a few hours of it.
 */
const everyProject = (t: string) => `project IN (WITH RECURSIVE p(v) AS (SELECT min(project) FROM ${t} UNION ALL SELECT (SELECT min(project) FROM ${t} WHERE project > p.v) FROM p WHERE p.v IS NOT NULL) SELECT v FROM p WHERE v IS NOT NULL)`

const HOUR = 3600, DAY = 86400
const monthFloor = (s: number) => { const d = new Date(s * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000 }
const monthAfter = (m: number) => { const d = new Date(m * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000 }
const monthCeil = (s: number) => { const m = monthFloor(s); return m === s ? s : monthAfter(m) }
export type Tier = 'hour' | 'day' | 'month'
export interface Span { tier: Tier; from: number; to: number }
/** The start of the day or month (UTC) an hour belongs to. */
const unitOf = (tier: 'day' | 'month', bucket: number) => (tier === 'day' ? Math.floor(bucket / DAY) * DAY : monthFloor(bucket))

/**
 * TES-508: the parts of a range of hourly rows (epoch seconds, `from` inclusive, `to` exclusive, as the reports read
 * them) that whole UTC months and days cover, and the hours left at the edges. Only hours before `until` (the
 * watermark) count as rolled up; null means none. `coarsest` = 'day' leaves months out (rebuilding a month).
 */
export function tierSpans(from: number, to: number, until: number | null, coarsest: 'month' | 'day' = 'month'): Span[] {
  const a = Math.ceil(from / HOUR) * HOUR, b = Math.ceil(to / HOUR) * HOUR // the hourly rows in [from, to) are those in [a, b)
  const c = until === null ? a : Math.max(a, Math.min(b, until))
  const out: Span[] = []
  const push = (tier: Tier, x: number, y: number) => {
    if (x >= y) return
    const last = out[out.length - 1]
    if (last && last.tier === tier && last.to === x) last.to = y
    else out.push({ tier, from: x, to: y })
  }
  const days = (x: number, y: number) => {
    const d0 = Math.ceil(x / DAY) * DAY, d1 = Math.floor(y / DAY) * DAY
    if (d0 < d1) { push('hour', x, d0); push('day', d0, d1); push('hour', d1, y) } else push('hour', x, y)
  }
  const m0 = monthCeil(a), m1 = monthFloor(c)
  if (coarsest === 'month' && m0 < m1) { days(a, m0); push('month', m0, m1); days(m1, c) } else days(a, c)
  push('hour', c, b)
  if (!out.length) return [{ tier: 'hour', from, to }]
  // The outer hourly edges keep the range's own bounds (the same rows: hourly buckets are whole hours).
  if (out[0].tier === 'hour') out[0].from = from
  if (out[out.length - 1].tier === 'hour') out[out.length - 1].to = to
  return out
}

/**
 * TES-508: add one aggregate into another of the same shape (counts add up, msMax is the maximum, histograms merge;
 * other values keep the first one, except a label, where the latest one that is set wins, as in the hourly rows).
 */
function mergeAgg<T extends object>(into: T, from: T) {
  const a = into as Record<string, any>, b = from as Record<string, any>
  for (const k of Object.keys(b)) {
    if (k === 'hist') { for (const [x, n] of b.hist as Hist) a.hist.set(x, (a.hist.get(x) ?? 0) + n) }
    else if (k === 'msMax') a.msMax = Math.max(a.msMax, b.msMax)
    else if (k === 'label') a.label = b.label ?? a.label
    else if (typeof b[k] === 'number') a[k] = (a[k] ?? 0) + b[k]
  }
}
/** The entries of an hourly map before `until`, re-keyed by their day or month and summed (key: project, bucket, …). */
function unitMap<T extends object>(map: Map<string, T> | undefined, until: number, tier: 'day' | 'month'): Map<string, T> {
  const out = new Map<string, T>()
  if (!map) return out
  for (const [k, v] of map) {
    const i = k.indexOf(SEP), j = k.indexOf(SEP, i + 1)
    const bucket = Number(k.slice(i + 1, j))
    if (!(bucket < until)) continue
    const key = k.slice(0, i + 1) + unitOf(tier, bucket) + k.slice(j)
    const have = out.get(key)
    if (have) mergeAgg(have, v)
    else { const h = (v as { hist?: Hist }).hist; out.set(key, (h ? { ...v, hist: new Map(h) } : { ...v })) }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ write-side shapes
interface RawRow {
  ts: number; project: string; dataset: string | null; method: string; route: string; grp: string; status: number; ms: number; bytes: number | null
  cache: string | null; principal: string; actor: string | null; actorLabel: string | null; tool: string | null; fwAction: string | null; fwRule: string | null
  ip: string | null; ua: string | null; fp: string | null; params: string | null; error: string | null
  /** TES-357 (always on, redacted): request id, actual path, query string, referer origin, request size, error details, phases. */
  rid?: string | null; path?: string | null; qs?: string | null; referer?: string | null; reqBytes?: number | null
  errMessage?: string | null; errHint?: string | null; errDetails?: string | null; errStack?: string | null; errorId?: string | null; timing?: string | null
  /** TES-361 (0.32): request tag, client, origin, source and document types (comma-joined). */
  tag?: string | null; client?: string | null; origin?: string | null; source?: string | null; types?: string | null
  /** Set by write(): the row id (the live stream sends it). */
  id?: number
}
export type { RawRow }
/** TES-362: one cell of the filterable rollups. */
export interface CubeAgg { n: number; msSum: number; msMax: number; bytes: number; hist: Hist }
export interface Rollup { n: number; s2: number; s3: number; s4: number; s5: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; nm: number; fwBlock: number; fwLimit: number; fwLog: number; hist: Hist }
export const emptyRollup = (): Rollup => ({ n: 0, s2: 0, s3: 0, s4: 0, s5: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, nm: 0, fwBlock: 0, fwLimit: 0, fwLog: 0, hist: new Map() })
interface RouteAgg { n: number; s4: number; s5: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; hist: Hist }
interface QueryAgg { n: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; bypass: number; errors: number; hist: Hist }
interface QueryMeta { text: string; sample: string; params: string | null; first: number; last: number }
interface CallerAgg { kind: string; label: string | null; n: number; msSum: number; last: number }
interface McpAgg { credKind: string; label: string | null; n: number; msSum: number }
/** TES-358: one caller of one query in one hour and dataset. */
export interface CallerHourAgg { kind: string; label: string | null; n: number; msSum: number; errors: number }
/** TES-358: one error code of one query in one hour and dataset (the latest message and hint win). */
export interface QueryErrorAgg { status: number | null; message: string | null; hint: string | null; n: number; last: number }

/** One write batch. Map keys join their key columns with SEP. */
export interface Batch {
  raw: RawRow[]
  minute: Map<string, Rollup>
  hour: Map<string, Rollup>
  route: Map<string, RouteAgg>
  routeMinute: Map<string, RouteAgg>
  query: Map<string, QueryAgg>
  queryMinute: Map<string, QueryAgg>
  queryMeta: Map<string, QueryMeta>
  callers: Map<string, CallerAgg>
  mcp: Map<string, McpAgg>
  firewall: Map<string, number>
  /** TES-358: key project, bucket, dataset, fingerprint, caller ("kind:id"). */
  callerHour?: Map<string, CallerHourAgg>
  /** TES-358: key project, bucket, dataset, fingerprint, error code. */
  queryErrors?: Map<string, QueryErrorAgg>
  /** TES-362: key project, bucket, then CUBE_DIMS in order (joined with SEP). */
  dimHour?: Map<string, CubeAgg>
  dimMinute?: Map<string, CubeAgg>
  /** TES-362: caller labels, key project, caller id. */
  labels?: Map<string, { kind: string; label: string | null; last: number }>
  /** TES-983: requests of the media library's files. */
  media?: MediaBatch
}
export const SEP = '\u0001'
export const newBatch = (): Batch => ({ raw: [], minute: new Map(), hour: new Map(), route: new Map(), routeMinute: new Map(), query: new Map(), queryMinute: new Map(), queryMeta: new Map(), callers: new Map(), mcp: new Map(), firewall: new Map(),
  callerHour: new Map(), queryErrors: new Map(), dimHour: new Map(), dimMinute: new Map(), labels: new Map() })

// ------------------------------------------------------------------------------------------------ read-side shapes
export interface Range { from: number; to: number }
export interface Filter {
  /** null = every project (instance views) */
  project: string | null
  /** Datasets the reader may see (null = all); rows without a dataset are hidden from dataset-scoped readers. */
  scope: string[] | null
  dataset?: string
  group?: string
  /** One kind of actor (the 0.31 rollups' `principal` column). */
  actorKind?: string
  /** TES-362 (0.32): every dimension filter (multi-values, not.); views that cannot apply one report it as approximate. */
  dims?: Dims
}
/** WS-A: route and query statistics tables (hourly, or per minute for short ranges). */
type StatsTable = 'hour' | 'minute'
/** Every table that holds per-project rows (purge, retention of deleted projects). */
const PROJECT_TABLES = ['requests', 'rollup_minute', 'rollup_hour', 'route_hour', 'route_minute', 'queries', 'query_hour', 'query_minute', 'query_callers', 'mcp_hour', 'firewall_hour', 'alert_state', 'alert_events',
  'query_caller_hour', 'query_error_hour', 'dim_hour', 'dim_minute', 'dim_labels', 'content_daily', 'file_day', 'file_origin_day', 'file_seen', ...FAMILIES.flatMap((f) => [`${f}_day`, `${f}_month`])]

/** WS-A (TES-253): one alert rule's stored state, and one fired / resolved event. */
export interface AlertStateRow { project: string; rule: string; state: 'ok' | 'firing'; since: number; value: number | null; checked: number; notified: number | null }
export interface AlertEventRow { id: number; ts: number; project: string; rule: string; label: string | null; metric: string; kind: string; value: number | null; threshold: number; window: number; notified: string | null }

export interface Totals {
  requests: number; s2: number; s3: number; s4: number; s5: number; errorRate: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; maxMs: number | null
  bytes: number; cacheHitRatio: number | null; cacheHits: number; cacheMisses: number; notModified: number; blocked: number; rateLimited: number; logged: number
}

export class AnalyticsStore {
  db: DatabaseSync
  #stmts = new Map<string, StatementSync>()

  constructor(file: string) {
    if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
    this.db = new DatabaseSync(file)
    this.db.exec('PRAGMA busy_timeout = 2000; PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA temp_store = MEMORY;') // the timeout first: another process may hold the file while it sets it up
    // TES-555: the tables come from the versioned steps in src/analytics/migrations/.
    migrateSideDb(this.db, sideDir('analytics'), 'analytics.db')
    // TES-508: the dense accumulator (hist.ts) gives the same strings as decode() and encode(), several times faster.
    this.db.function('hist_merge', { deterministic: true }, (a: unknown, b: unknown) => accEncode(accAdd(accAdd(histAcc(), a), b)))
    this.db.aggregate('hist_sum', { start: () => histAcc(), step: (acc: HistAcc, v: unknown) => accAdd(acc, v), result: (acc: HistAcc) => accEncode(acc) } as any)
  }

  close() { try { this.db.close() } catch { /* already closed */ } }

  #s(sql: string): StatementSync {
    let s = this.#stmts.get(sql)
    if (!s) this.#stmts.set(sql, (s = this.db.prepare(sql)))
    return s
  }

  getMeta(k: string): string | null { return (this.#s('SELECT v FROM meta WHERE k = ?').get(k) as { v: string } | undefined)?.v ?? null }
  setMeta(k: string, v: string) { this.#s('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT DO UPDATE SET v = excluded.v').run(k, v) }

  /** A per-instance secret (keyed IP hashes). */
  secret(): string {
    const row = this.#s('SELECT v FROM meta WHERE k = ?').get('secret') as { v: string } | undefined
    if (row) return row.v
    const v = randomBytes(24).toString('base64url')
    this.#s('INSERT OR IGNORE INTO meta (k, v) VALUES (?, ?)').run('secret', v)
    return (this.#s('SELECT v FROM meta WHERE k = ?').get('secret') as { v: string }).v
  }

  // ---------------------------------------------------------------------------------------------- writes
  write(b: Batch) {
    // IMMEDIATE: the watermark read below is the one the commit is made against (TES-508).
    this.db.exec('BEGIN IMMEDIATE')
    try {
      // TES-508: hours before the watermark are already in the day and month rows: they add themselves there too.
      const until = this.tiersUntil()
      let late = false
      const tiers = <T extends object>(map: Map<string, T> | undefined, family: TierFamily): [string, Map<string, T>][] => {
        if (until === null || !map?.size) return []
        const out: [string, Map<string, T>][] = [[`${family}_day`, unitMap(map, until, 'day')], [`${family}_month`, unitMap(map, until, 'month')]]
        if (out[0][1].size) late = true
        return out
      }
      if (b.raw.length) {
        const ins = this.#s(`INSERT INTO requests (ts, project, dataset, method, route, grp, status, ms, bytes, cache, principal, actor, actor_label, tool, fw_action, fw_rule, ip, ua, fp, params, error,
          rid, path, qs, referer, req_bytes, err_message, err_hint, err_details, err_stack, error_id, timing, tag, client, origin, source, types)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
        for (const r of b.raw) {
          const res = ins.run(r.ts, r.project, r.dataset, r.method, r.route, r.grp, r.status, Math.round(r.ms * 100) / 100, r.bytes, r.cache, r.principal, r.actor, r.actorLabel, r.tool, r.fwAction, r.fwRule, r.ip, r.ua, r.fp, r.params, r.error,
            r.rid ?? null, r.path ?? null, r.qs ?? null, r.referer ?? null, r.reqBytes ?? null, r.errMessage ?? null, r.errHint ?? null, r.errDetails ?? null, r.errStack ?? null, r.errorId ?? null, r.timing ?? null,
            r.tag ?? null, r.client ?? null, r.origin ?? null, r.source ?? null, r.types || null)
          r.id = Number(res.lastInsertRowid)
        }
      }
      for (const [table, map] of [['rollup_minute', b.minute], ['rollup_hour', b.hour], ...tiers(b.hour, 'rollup')] as [string, Map<string, Rollup>][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, dataset, grp, principal, n, s2, s3, s4, s5, ms_sum, ms_max, bytes, hit, miss, nm, fw_block, fw_limit, fw_log, hist)
          VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT DO UPDATE SET n = n + excluded.n, s2 = s2 + excluded.s2, s3 = s3 + excluded.s3, s4 = s4 + excluded.s4, s5 = s5 + excluded.s5,
          ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes, hit = hit + excluded.hit, miss = miss + excluded.miss, nm = nm + excluded.nm,
          fw_block = fw_block + excluded.fw_block, fw_limit = fw_limit + excluded.fw_limit, fw_log = fw_log + excluded.fw_log, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, r] of map) {
          const [project, bucket, dataset, grp, principal] = k.split(SEP)
          up.run(project, Number(bucket), dataset, grp, principal, r.n, r.s2, r.s3, r.s4, r.s5, r.msSum, r.msMax, r.bytes, r.hit, r.miss, r.nm, r.fwBlock, r.fwLimit, r.fwLog, encode(r.hist))
        }
      }
      for (const [table, map] of [['route_hour', b.route], ['route_minute', b.routeMinute], ...tiers(b.route, 'route')] as [string, Map<string, RouteAgg>][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, dataset, method, route, grp, n, s4, s5, ms_sum, ms_max, bytes, hit, miss, hist) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, s4 = s4 + excluded.s4, s5 = s5 + excluded.s5, ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max),
          bytes = bytes + excluded.bytes, hit = hit + excluded.hit, miss = miss + excluded.miss, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, r] of map) {
          const [project, bucket, dataset, method, route, grp] = k.split(SEP)
          up.run(project, Number(bucket), dataset, method, route, grp, r.n, r.s4, r.s5, r.msSum, r.msMax, r.bytes, r.hit, r.miss, encode(r.hist))
        }
      }
      if (b.queryMeta.size) {
        const up = this.#s(`INSERT INTO queries (project, fp, text, sample, params, first_seen, last_seen) VALUES (?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET last_seen = max(last_seen, excluded.last_seen), first_seen = min(first_seen, excluded.first_seen), sample = excluded.sample, params = coalesce(excluded.params, params)`)
        for (const [k, m] of b.queryMeta) { const [project, fp] = k.split(SEP); up.run(project, fp, m.text, m.sample, m.params, m.first, m.last) }
      }
      for (const [table, map] of [['query_hour', b.query], ['query_minute', b.queryMinute], ...tiers(b.query, 'query')] as [string, Map<string, QueryAgg>][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, dataset, fp, n, ms_sum, ms_max, bytes, hit, miss, bypass, errors, hist) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes, hit = hit + excluded.hit,
          miss = miss + excluded.miss, bypass = bypass + excluded.bypass, errors = errors + excluded.errors, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, q] of map) {
          const [project, bucket, dataset, fp] = k.split(SEP)
          up.run(project, Number(bucket), dataset, fp, q.n, q.msSum, q.msMax, q.bytes, q.hit, q.miss, q.bypass, q.errors, encode(q.hist))
        }
      }
      if (b.callers.size) {
        const up = this.#s(`INSERT INTO query_callers (project, fp, caller, kind, label, n, ms_sum, last_seen) VALUES (?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, last_seen = max(last_seen, excluded.last_seen), label = coalesce(excluded.label, label)`)
        for (const [k, c] of b.callers) { const [project, fp, caller] = k.split(SEP); up.run(project, fp, caller, c.kind, c.label, c.n, c.msSum, c.last) }
      }
      if (b.callerHour?.size) {
        const up = this.#s(`INSERT INTO query_caller_hour (project, bucket, dataset, fp, caller, kind, label, n, ms_sum, errors) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, errors = errors + excluded.errors, label = coalesce(excluded.label, label)`)
        for (const [k, c] of b.callerHour) { const [project, bucket, dataset, fp, caller] = k.split(SEP); up.run(project, Number(bucket), dataset, fp, caller, c.kind, c.label, c.n, c.msSum, c.errors) }
      }
      if (b.queryErrors?.size) {
        const up = this.#s(`INSERT INTO query_error_hour (project, bucket, dataset, fp, code, status, message, hint, n, last) VALUES (?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, last = max(last, excluded.last), status = coalesce(excluded.status, status), message = coalesce(excluded.message, message), hint = coalesce(excluded.hint, hint)`)
        for (const [k, e] of b.queryErrors) { const [project, bucket, dataset, fp, code] = k.split(SEP); up.run(project, Number(bucket), dataset, fp, code, e.status, e.message, e.hint, e.n, e.last) }
      }
      for (const [table, map] of [['mcp_hour', b.mcp], ...tiers(b.mcp, 'mcp')] as [string, Map<string, McpAgg>][]) {
        if (!map.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, tool, credential, cred_kind, label, outcome, n, ms_sum) VALUES (?,?,?,?,?,?,?,?,?)
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, label = coalesce(excluded.label, label)`)
        for (const [k, m] of map) { const [project, bucket, tool, credential, outcome] = k.split(SEP); up.run(project, Number(bucket), tool, credential, m.credKind, m.label, outcome, m.n, m.msSum) }
      }
      // TES-362: the filterable rollups.
      for (const [table, map] of [['dim_hour', b.dimHour], ['dim_minute', b.dimMinute], ...tiers(b.dimHour, 'dim')] as [string, Map<string, CubeAgg> | undefined][]) {
        if (!map?.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, ${CUBE_DIMS.join(', ')}, n, ms_sum, ms_max, bytes, hist) VALUES (${Array(2 + CUBE_DIMS.length + 5).fill('?').join(',')})
          ON CONFLICT DO UPDATE SET n = n + excluded.n, ms_sum = ms_sum + excluded.ms_sum, ms_max = max(ms_max, excluded.ms_max), bytes = bytes + excluded.bytes, hist = hist_merge(hist, excluded.hist)`)
        for (const [k, x] of map) {
          const p = k.split(SEP)
          up.run(p[0], Number(p[1]), ...p.slice(2).map((v, i) => (CUBE_DIMS[i] === 'status' ? Number(v) : v)), x.n, x.msSum, x.msMax, x.bytes, encode(x.hist))
        }
      }
      if (b.labels?.size) {
        const up = this.#s(`INSERT INTO dim_labels (project, dim, value, kind, label, last) VALUES (?, 'caller', ?, ?, ?, ?)
          ON CONFLICT DO UPDATE SET label = coalesce(excluded.label, label), kind = coalesce(excluded.kind, kind), last = max(last, excluded.last)`)
        for (const [k, l] of b.labels) { const [project, caller] = k.split(SEP); up.run(project, caller, l.kind, l.label, l.last) }
      }
      const firewall = new Map([...b.firewall].map(([k, n]) => [k, { n }]))
      for (const [table, map] of [['firewall_hour', firewall], ...tiers(firewall, 'firewall')] as [string, Map<string, { n: number }>][]) {
        if (!map.size) continue
        const up = this.#s(`INSERT INTO ${table} (project, bucket, source, action, rule, n) VALUES (?,?,?,?,?,?) ON CONFLICT DO UPDATE SET n = n + excluded.n`)
        for (const [k, x] of map) { const [project, bucket, source, action, rule] = k.split(SEP); up.run(project, Number(bucket), source, action, rule, x.n) }
      }
      if (b.media) writeMedia(this.db, b.media)
      if (late) this.setMeta('tiers_late', '1') // compaction rebuilds the day and month at the retention cut
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  /**
   * The distinct projects of a table whose primary key or an index starts with `project`: one index seek per project
   * (a loose index scan) instead of `SELECT DISTINCT project`, which reads the whole table or index.
   */
  #projectsOf(table: string): string[] {
    return (this.#s(`WITH RECURSIVE p(v) AS (SELECT min(project) FROM ${table} UNION ALL SELECT (SELECT min(project) FROM ${table} WHERE project > p.v) FROM p WHERE p.v IS NOT NULL)
      SELECT v FROM p WHERE v IS NOT NULL`).all() as { v: string }[]).map((r) => r.v)
  }

  /**
   * Retention: raw rows per project (days by project, `fallbackDays` for the rest), rollups by age; drops data of deleted projects.
   * It runs every ten minutes on the server's thread, so a run with nothing to delete must not read the tables: every
   * DELETE is an index or primary-key range (per project where the key starts with the project). `WHERE bucket < ?` on
   * the hourly tables without a bucket index read 13 months of rows on every run.
   */
  compact(opts: { now: number; rawDays: (project: string) => number | null; minuteDays: number; hourDays: number; minuteStatsHours?: number }) {
    const projects = this.#projectsOf('requests')
    const known = new Set<string>()
    this.db.exec('BEGIN')
    try {
      for (const p of projects) {
        const days = opts.rawDays(p)
        if (days === null) continue
        known.add(p)
        this.#s('DELETE FROM requests WHERE project = ? AND ts < ?').run(p, opts.now - days * 86400_000)
      }
      const gone = projects.filter((p) => !known.has(p))
      for (const t of PROJECT_TABLES) {
        for (const p of gone) this.#s(`DELETE FROM ${t} WHERE project = ?`).run(p)
      }
      const minuteCut = Math.floor(opts.now / 1000) - opts.minuteDays * 86400
      const hourCut = Math.floor(opts.now / 1000) - opts.hourDays * 86400
      const statsCut = Math.floor(opts.now / 1000) - (opts.minuteStatsHours ?? 48) * 3600
      // Tables with an index on bucket.
      this.#s('DELETE FROM rollup_minute WHERE bucket < ?').run(minuteCut)
      for (const t of ['route_minute', 'query_minute']) this.#s(`DELETE FROM ${t} WHERE bucket < ?`).run(statsCut)
      for (const t of ['rollup_hour', 'query_caller_hour']) this.#s(`DELETE FROM ${t} WHERE bucket < ?`).run(hourCut)
      // Tables keyed (project, bucket, …) without one (in a WITHOUT ROWID table it would repeat the whole key): per project, by the key.
      const byProject = (t: string, cut: number) => { for (const p of this.#projectsOf(t)) this.#s(`DELETE FROM ${t} WHERE project = ? AND bucket < ?`).run(p, cut) }
      byProject('dim_minute', statsCut)
      for (const t of ['route_hour', 'query_hour', 'mcp_hour', 'firewall_hour', 'query_error_hour', 'dim_hour']) byProject(t, hourCut)
      this.#s('DELETE FROM alert_events WHERE ts < ?').run(opts.now - opts.hourDays * 86400_000)
      this.#s('DELETE FROM dim_labels WHERE last < ?').run(opts.now - opts.hourDays * 86400_000)
      this.#s('DELETE FROM content_daily WHERE ts < ?').run(opts.now - opts.hourDays * 86400_000)
      this.#s('DELETE FROM queries WHERE last_seen < ?').run(opts.now - opts.hourDays * 86400_000)
      this.#s('DELETE FROM query_callers WHERE last_seen < ?').run(opts.now - opts.hourDays * 86400_000)
      compactMedia(this.db, { now: opts.now, cut: dayOf(hourCut * 1000), projects: (t) => this.#projectsOf(t), meta: (k) => this.getMeta(k), setMeta: (k, v) => this.setMeta(k, v) })
      this.#trimTiers(hourCut, byProject)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // ---------------------------------------------------------------------------------------------- TES-508: day and month rows
  /** Hours before this (epoch seconds, a whole hour) are in the day and month rows; null until the first roll-up. */
  tiersUntil(): number | null {
    const v = this.getMeta('tiers_until')
    return v === null ? null : Number(v)
  }

  /**
   * Add the hours that have ended to the day and month rows and move the watermark past them, at most `maxHours` per
   * call (an older file's history is rolled up two days per step, so no step blocks the server for long). The first call on a
   * file starts at its oldest hour. Returns true when the watermark has reached the current hour.
   */
  rollUp(now = Date.now(), maxHours = 48): boolean {
    const target = Math.floor(now / 1000 / HOUR) * HOUR
    this.db.exec('BEGIN IMMEDIATE')
    try {
      let until = this.tiersUntil()
      if (until === null) { until = this.#oldestHour() ?? target; this.setMeta('tiers_until', String(until)) }
      const to = Math.min(target, until + maxHours * HOUR)
      if (to > until) {
        for (const f of FAMILIES) for (const tier of ['day', 'month'] as const) this.#roll(f, tier, [{ tier: 'hour', from: until, to }])
        this.setMeta('tiers_until', String(to))
      }
      this.db.exec('COMMIT')
      return to >= target
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  /** The first hour of any hourly rollup (per project by the key where the table has no bucket index), or null. */
  #oldestHour(): number | null {
    let min: number | null = (this.#s('SELECT min(bucket) b FROM rollup_hour').get() as { b: number | null }).b
    for (const t of ['route_hour', 'query_hour', 'dim_hour', 'mcp_hour', 'firewall_hour']) {
      for (const p of this.#projectsOf(t)) {
        const b = (this.#s(`SELECT min(bucket) b FROM ${t} WHERE project = ?`).get(p) as { b: number | null }).b
        if (b !== null && (min === null || b < min)) min = b
      }
    }
    return min === null ? null : Math.floor(min / HOUR) * HOUR
  }

  /** Sum the rows of `spans` (finer tiers of one family) into its day or month rows, adding to rows that exist. */
  #roll(f: TierFamily, tier: 'day' | 'month', spans: Span[]) {
    if (!spans.length) return
    const x = familyDef(f), cols = familyColumns(f)
    const unit = tier === 'day' ? `(bucket / ${DAY}) * ${DAY}` : `CAST(strftime('%s', bucket, 'unixepoch', 'start of month') AS INTEGER)`
    const arms = spans.map((s) => {
      const t = s.tier === 'hour' ? `${f}_hour` : `${f}_${s.tier}`
      return `SELECT ${cols.join(', ')} FROM ${t} WHERE ${BUCKET_INDEXED.has(t) ? '' : `${everyProject(t)} AND `}bucket >= ? AND bucket < ?`
    })
    const sel = ['project', `${unit} AS u`, ...x.keys, ...x.extra.map((c) => `max(${c})`), ...x.sums.map((c) => `sum(${c})`), ...(x.stats ? ['max(ms_max)', 'hist_sum(hist)'] : [])]
    const set = [...x.sums.map((c) => `${c} = ${c} + excluded.${c}`), ...(x.latest ?? []).map((c) => `${c} = coalesce(excluded.${c}, ${c})`),
      ...(x.stats ? ['ms_max = max(ms_max, excluded.ms_max)', 'hist = hist_merge(hist, excluded.hist)'] : [])]
    this.#s(`INSERT INTO ${f}_${tier} (${cols.join(', ')}) SELECT ${sel.join(', ')} FROM (${arms.join(' UNION ALL ')}) WHERE true GROUP BY project, u, ${x.keys.join(', ')}
      ON CONFLICT DO UPDATE SET ${set.join(', ')}`).run(...spans.flatMap((s) => [s.from, s.to]))
  }

  /**
   * Retention of the day and month rows (inside compact, after the hourly rows went): days and months that lost every
   * hour go; the day and the month the cut falls in are rebuilt from what is left of them, once per hour of the cut
   * (or after a write of hours before the watermark, which may have been older than the cut).
   */
  #trimTiers(hourCut: number, byProject: (t: string, cut: number) => void) {
    const until = this.tiersUntil()
    if (until === null) return
    const cut = Math.ceil(hourCut / HOUR) * HOUR // the first hour kept
    const day = Math.floor(cut / DAY) * DAY, month = monthFloor(cut)
    for (const f of FAMILIES) { byProject(`${f}_day`, day); byProject(`${f}_month`, month) }
    if (this.getMeta('tiers_cut') === String(cut) && !this.getMeta('tiers_late')) return
    for (const f of FAMILIES) {
      if (day < cut) {
        for (const p of this.#projectsOf(`${f}_day`)) this.#s(`DELETE FROM ${f}_day WHERE project = ? AND bucket = ?`).run(p, day)
        const end = Math.min(day + DAY, until)
        if (end > cut) this.#roll(f, 'day', [{ tier: 'hour', from: cut, to: end }])
      }
      if (month < cut) {
        for (const p of this.#projectsOf(`${f}_month`)) this.#s(`DELETE FROM ${f}_month WHERE project = ? AND bucket = ?`).run(p, month)
        const end = Math.min(monthAfter(month), until)
        if (end > cut) this.#roll(f, 'month', tierSpans(cut, end, until, 'day'))
      }
    }
    this.setMeta('tiers_cut', String(cut))
    this.#s('DELETE FROM meta WHERE k = ?').run('tiers_late')
  }

  /**
   * The FROM clause of a read of `table` in a range with `filters` (no bucket condition): the rows of the hourly
   * rollups come from the day and month rows where whole ones fit (TES-508; `tiers`: the coarsest rows to use, false
   * for hourly rows only; `columns`: the ones the query reads, when that is not all); instance views of tables without
   * a bucket index read one key range per project.
   */
  #from(table: string, f: Filter, r: Range, filters: { w: string[]; a: (string | number)[] }, tiers: 'month' | 'day' | false = 'month', columns?: string[]): { sql: string; args: (string | number)[] } {
    const from = Math.floor(r.from / 1000), to = Math.ceil(r.to / 1000)
    const family = tiers ? FAMILY_OF[table] : undefined
    const spans = family && tiers ? tierSpans(from, to, this.tiersUntil(), tiers) : [{ tier: 'hour' as Tier, from, to }]
    const arm = (t: string, s: Span) => ({
      w: [...(f.project === null && !BUCKET_INDEXED.has(t) ? [everyProject(t)] : []), 'bucket >= ?', 'bucket < ?', ...filters.w].join(' AND '),
      a: [s.from, s.to, ...filters.a],
    })
    if (spans.length === 1 && spans[0].tier === 'hour') { const x = arm(table, spans[0]); return { sql: `${table} WHERE ${x.w}`, args: x.a } }
    const cols = (columns ?? familyColumns(family!)).join(', ')
    const parts = spans.map((s) => { const t = s.tier === 'hour' ? table : `${family!}_${s.tier}`; const x = arm(t, s); return { sql: `SELECT ${cols} FROM ${t} WHERE ${x.w}`, a: x.a } })
    return { sql: `(${parts.map((p) => p.sql).join(' UNION ALL ')})`, args: parts.flatMap((p) => p.a) }
  }

  /** Every row of one project (or of every project), e.g. when a project is deleted. */
  purge(project: string) {
    this.db.exec('BEGIN')
    try {
      for (const t of PROJECT_TABLES) this.db.prepare(`DELETE FROM ${t} WHERE project = ?`).run(project)
      this.db.exec('COMMIT')
    } catch (e) {
      this.db.exec('ROLLBACK')
      throw e
    }
  }

  // ---------------------------------------------------------------------------------------------- alerts (WS-A)
  alertStates(project: string | null): AlertStateRow[] {
    return (project === null ? this.#s('SELECT * FROM alert_state').all() : this.#s('SELECT * FROM alert_state WHERE project = ?').all(project)) as unknown as AlertStateRow[]
  }
  setAlertState(r: AlertStateRow) {
    this.#s(`INSERT INTO alert_state (project, rule, state, since, value, checked, notified) VALUES (?,?,?,?,?,?,?)
      ON CONFLICT DO UPDATE SET state = excluded.state, since = excluded.since, value = excluded.value, checked = excluded.checked, notified = excluded.notified`)
      .run(r.project, r.rule, r.state, r.since, r.value, r.checked, r.notified)
  }
  /** Drop the state of rules that no longer exist. */
  pruneAlertStates(project: string, keep: string[]) {
    for (const s of this.alertStates(project)) if (!keep.includes(s.rule)) this.#s('DELETE FROM alert_state WHERE project = ? AND rule = ?').run(project, s.rule)
  }
  addAlertEvent(e: Omit<AlertEventRow, 'id'>): number {
    const r = this.#s('INSERT INTO alert_events (ts, project, rule, label, metric, kind, value, threshold, window, notified) VALUES (?,?,?,?,?,?,?,?,?,?)')
      .run(e.ts, e.project, e.rule, e.label, e.metric, e.kind, e.value, e.threshold, e.window, e.notified)
    return Number(r.lastInsertRowid)
  }
  setAlertNotified(id: number, notified: string) { this.#s('UPDATE alert_events SET notified = ? WHERE id = ?').run(notified, id) }
  alertEvents(project: string | null, opts: { since?: number; limit?: number } = {}): AlertEventRow[] {
    const w: string[] = [], a: (string | number)[] = []
    if (project !== null) { w.push('project = ?'); a.push(project) }
    if (opts.since) { w.push('ts >= ?'); a.push(opts.since) }
    return this.db.prepare(`SELECT * FROM alert_events ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`).all(...a, opts.limit ?? 50) as unknown as AlertEventRow[]
  }

  // ---------------------------------------------------------------------------------------------- reads
  /** WHERE clause for rollup-shaped tables (project, bucket, dataset, grp, principal). */
  #where(f: Filter, r: Range, cols: { dataset?: boolean; grp?: boolean; principal?: boolean } = { dataset: true, grp: true, principal: true }) {
    const x = this.#filters(f, cols)
    return { sql: ['bucket >= ?', 'bucket < ?', ...x.w].join(' AND '), args: [Math.floor(r.from / 1000), Math.ceil(r.to / 1000), ...x.a] }
  }

  /** The conditions of #where without the period (TES-508: #from puts them in every part of a read). */
  #filters(f: Filter, cols: { dataset?: boolean; grp?: boolean; principal?: boolean } = { dataset: true, grp: true, principal: true }) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (cols.dataset) {
      if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
      if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    }
    if (cols.grp && f.group) { w.push('grp = ?'); a.push(f.group) }
    if (cols.principal && f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    return { w, a }
  }

  /** Rollup table for a range: minutes while they are kept and the step is under an hour. */
  rollupTable(r: Range, step: number, minuteDays: number, now = Date.now()): 'rollup_minute' | 'rollup_hour' {
    return step < 3600 && r.from >= now - minuteDays * 86400_000 ? 'rollup_minute' : 'rollup_hour'
  }

  /** WS-A (TES-255): route and query statistics per minute for ranges up to 6 hours that minute rows still cover. */
  statsTable(r: Range, minuteStatsHours: number, now = Date.now()): StatsTable {
    return r.to - r.from <= 6 * 3600_000 && r.from >= now - minuteStatsHours * 3600_000 ? 'minute' : 'hour'
  }

  totals(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour'): Totals {
    const src = this.#from(table, f, r, this.#filters(f))
    const row = this.#s(`SELECT coalesce(sum(n),0) n, coalesce(sum(s2),0) s2, coalesce(sum(s3),0) s3, coalesce(sum(s4),0) s4, coalesce(sum(s5),0) s5, coalesce(sum(ms_sum),0) ms_sum, max(ms_max) ms_max,
      coalesce(sum(bytes),0) bytes, coalesce(sum(hit),0) hit, coalesce(sum(miss),0) miss, coalesce(sum(nm),0) nm, coalesce(sum(fw_block),0) fw_block, coalesce(sum(fw_limit),0) fw_limit,
      coalesce(sum(fw_log),0) fw_log, hist_sum(hist) hist FROM ${src.sql}`).get(...src.args) as any
    return totalsOf(row)
  }

  breakdown(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour', by: 'grp' | 'principal' | 'dataset' | 'project') {
    const src = this.#from(table, f, r, this.#filters(f))
    const rows = this.#s(`SELECT ${by} k, sum(n) n, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM ${src.sql} GROUP BY ${by} ORDER BY n DESC, k`).all(...src.args) as any[]
    return rows.map((x) => {
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      return { key: x.k as string, requests: x.n as number, errors: x.s4 + x.s5, s5: x.s5, avgMs: round(x.ms_sum / x.n), p50, p95, bytes: x.bytes, cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /** `off` (seconds east of UTC) aligns day buckets to midnight in the reader's time zone (TES-362). */
  timeseries(f: Filter, r: Range, table: 'rollup_minute' | 'rollup_hour', step: number, off = 0) {
    const w = this.#from(table, f, r, this.#filters(f), seriesTiers(step, off))
    const rows = this.#s(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, sum(n) n, sum(s2) s2, sum(s3) s3, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes,
      sum(hit) hit, sum(miss) miss, sum(nm) nm, sum(fw_block) fw_block, sum(fw_limit) fw_limit, hist_sum(hist) hist FROM ${w.sql} GROUP BY t ORDER BY t`).all(...w.args) as any[]
    return fillSeries(rows, r, step, off)
  }

  routes(f: Filter, r: Range, table: StatsTable = 'hour') {
    const src = this.#from(`route_${table}`, f, r, this.#filters(f, { dataset: true, grp: true }))
    const rows = this.#s(`SELECT method, route, grp, sum(n) n, sum(s4) s4, sum(s5) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM ${src.sql} GROUP BY method, route ORDER BY n DESC, method, route LIMIT 500`).all(...src.args) as any[]
    return rows.map((x) => {
      const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
      return { method: x.method as string, route: x.route as string, group: x.grp as string, requests: x.n as number, errors: x.s4 + x.s5, serverErrors: x.s5 as number, errorRate: ratio(x.s4 + x.s5, x.n),
        avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum), bytes: x.bytes as number, avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /**
   * TES-367: `search` matches the normalized text and the sample; with `searchIn: "all"` (the default) also a
   * fingerprint prefix and the fingerprints in `searchFps` (requests that matched the search). `textMatch` says which.
   */
  queries(f: Filter, r: Range, opts: { fp?: string; search?: string; searchIn?: 'text' | 'all'; searchFps?: Set<string>; actorKind?: string } = {}, table: StatsTable = 'hour') {
    const x = this.#filters(f, { dataset: true })
    if (opts.fp) { x.w.push('fp = ?'); x.a.push(opts.fp) }
    if (opts.actorKind) {
      // TES-358: queries this kind of actor ran in the range (hourly rows per actor; the numbers still cover every actor).
      const cw = this.#where(f, hourRange(r), { dataset: true })
      x.w.push(`(project, fp) IN (SELECT project, fp FROM query_caller_hour WHERE ${cw.sql} AND kind = ?)`)
      x.a.push(...cw.args, opts.actorKind)
    }
    const src = this.#from(`query_${table}`, f, r, x)
    const rows = this.#s(`SELECT project, fp, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, sum(bypass) bypass, sum(errors) errors, hist_sum(hist) hist,
      group_concat(DISTINCT dataset) datasets FROM ${src.sql} GROUP BY project, fp ORDER BY project, fp`).all(...src.args) as any[]
    const meta = this.#s('SELECT text, sample, params, first_seen, last_seen FROM queries WHERE project = ? AND fp = ?')
    const callers = this.#s('SELECT count(*) c FROM query_callers WHERE project = ? AND fp = ?')
    const s = opts.search?.toLowerCase()
    const out = []
    for (const x of rows) {
      const m = meta.get(x.project, x.fp) as any
      const textMatch = !s || (m?.text ?? '').toLowerCase().includes(s) || (m?.sample ?? '').toLowerCase().includes(s)
      if (!textMatch && (opts.searchIn === 'text' || !(x.fp.startsWith(s!) || opts.searchFps?.has(x.fp)))) continue
      const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
      out.push({
        fingerprint: x.fp as string, project: x.project as string, text: m?.text ?? '', sample: m?.sample ?? '', params: m?.params ? safeJson(m.params) : null, datasets: String(x.datasets ?? '').split(',').filter(Boolean).sort(),
        count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum),
        avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss), cacheHits: x.hit as number, cacheMisses: x.miss as number, uncached: x.bypass as number,
        firstSeen: m ? new Date(m.first_seen).toISOString() : null, lastSeen: m ? new Date(m.last_seen).toISOString() : null,
        actors: (callers.get(x.project, x.fp) as any)?.c ?? 0,
        ...(s ? { textMatch } : {}),
      })
    }
    return out
  }

  querySeries(f: Filter, r: Range, fp: string, step: number, table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const rows = this.#s(`SELECT (bucket / ${step}) * ${step} t, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(errors) errors, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM query_${table} WHERE ${w.sql} AND fp = ? GROUP BY t ORDER BY t`).all(...w.args, fp) as any[]
    const by = new Map(rows.map((x) => [x.t as number, x]))
    const out = []
    for (let t = Math.floor(r.from / 1000 / step) * step; t < r.to / 1000; t += step) {
      const x = by.get(t)
      if (!x) { out.push({ t: t * 1000, count: 0, ok: 0, avgMs: null, p50: null, p95: null, maxMs: null, errors: 0, cacheHitRatio: null }); continue }
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      out.push({ t: t * 1000, count: x.n, ok: x.n - x.errors, avgMs: round(x.ms_sum / x.n), p50, p95, maxMs: round(x.ms_max), errors: x.errors, cacheHitRatio: ratio(x.hit, x.hit + x.miss) })
    }
    return out
  }

  // ---------------------------------------------------------------------------------------------- one query (TES-358)
  /** One fingerprint's numbers in a range, merged over projects (instance views) and datasets; null without runs. */
  queryStat(f: Filter, r: Range, fp: string, table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const x = this.#s(`SELECT count(DISTINCT project) projects, sum(n) n, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, sum(bypass) bypass, sum(errors) errors, hist_sum(hist) hist,
      group_concat(DISTINCT dataset) datasets, group_concat(DISTINCT project) project_ids FROM query_${table} WHERE ${w.sql} AND fp = ?`).get(...w.args, fp) as any
    if (!x?.n) return null
    const ids = String(x.project_ids ?? '').split(',')
    const meta = this.#s(`SELECT project, text, sample, params, first_seen, last_seen FROM queries WHERE fp = ? AND project IN (${ids.map(() => '?').join(',')}) ORDER BY last_seen DESC LIMIT 1`).get(fp, ...ids) as any
    const [p50, p95, p99] = quantiles(decode(x.hist), [0.5, 0.95, 0.99], x.ms_max)
    return {
      fingerprint: fp, project: (meta?.project ?? ids[0]) as string, projects: ids, text: (meta?.text ?? '') as string, sample: (meta?.sample ?? '') as string, params: meta?.params ? safeJson(meta.params) : null,
      datasets: String(x.datasets ?? '').split(',').filter(Boolean), count: x.n as number, errors: x.errors as number, errorRate: ratio(x.errors, x.n) ?? 0,
      avgMs: round(x.ms_sum / x.n), p50, p95, p99, maxMs: round(x.ms_max), totalMs: round(x.ms_sum), avgBytes: Math.round(x.bytes / x.n),
      cacheHitRatio: ratio(x.hit, x.hit + x.miss), cacheHits: x.hit as number, cacheMisses: x.miss as number, uncached: x.bypass as number,
      firstSeen: meta ? new Date(meta.first_seen).toISOString() : null, lastSeen: meta ? new Date(meta.last_seen).toISOString() : null,
    }
  }

  /** Total query time (ms) of every fingerprint in a range: the base of "share of query time". */
  queryTotalMs(f: Filter, r: Range, table: StatsTable = 'hour'): number {
    const w = this.#where(f, r, { dataset: true })
    return (this.#s(`SELECT coalesce(sum(ms_sum), 0) ms FROM query_${table} WHERE ${w.sql}`).get(...w.args) as { ms: number }).ms
  }

  /** One query's runs by dataset or by project. */
  queryBreakdown(f: Filter, r: Range, fp: string, by: 'dataset' | 'project', table: StatsTable = 'hour') {
    const w = this.#where(f, r, { dataset: true })
    const rows = this.#s(`SELECT ${by} k, sum(n) n, sum(ms_sum) ms_sum, sum(errors) errors, sum(bytes) bytes, sum(hit) hit, sum(miss) miss, hist_sum(hist) hist
      FROM query_${table} WHERE ${w.sql} AND fp = ? GROUP BY ${by} ORDER BY n DESC LIMIT 50`).all(...w.args, fp) as any[]
    return rows.map((x) => {
      const [p50, p95] = quantiles(decode(x.hist), [0.5, 0.95], x.ms_max)
      return { key: x.k as string, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), p50, p95, avgBytes: Math.round(x.bytes / x.n), cacheHitRatio: ratio(x.hit, x.hit + x.miss) }
    })
  }

  /** Who ran one query in a range (hourly rows), most runs first; empty for hours recorded before 0.31. */
  queryActorsIn(f: Filter, r: Range, fp: string, limit = 50) {
    const w = this.#where(f, hourRange(r), { dataset: true })
    const rows = this.#s(`SELECT caller, kind, max(label) label, sum(n) n, sum(ms_sum) ms_sum, sum(errors) errors, max(bucket) last FROM query_caller_hour WHERE ${w.sql} AND fp = ?
      GROUP BY caller ORDER BY n DESC LIMIT ?`).all(...w.args, fp, limit) as any[]
    return rows.map((x) => ({ ...actorOf(x.caller, x.kind), label: x.label as string | null, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms_sum / x.n), lastSeen: new Date(x.last * 1000).toISOString() }))
  }

  /** One query's errors in a range by code, with the latest message and hint. */
  queryErrors(f: Filter, r: Range, fp: string) {
    const w = this.#where(f, hourRange(r), { dataset: true })
    const rows = this.#s(`SELECT code, sum(n) n, max(last) last FROM query_error_hour WHERE ${w.sql} AND fp = ? GROUP BY code ORDER BY n DESC LIMIT 20`).all(...w.args, fp) as any[]
    const latest = this.#s(`SELECT status, message, hint FROM query_error_hour WHERE ${w.sql} AND fp = ? AND code = ? ORDER BY last DESC LIMIT 1`)
    return rows.map((x) => {
      const l = latest.get(...w.args, fp, x.code) as any
      return { code: x.code as string, status: (l?.status ?? null) as number | null, message: (l?.message ?? null) as string | null, hint: (l?.hint ?? null) as string | null, count: x.n as number, lastSeen: new Date(x.last).toISOString() }
    })
  }

  /** Status, size and cache of one query's runs in the (sampled) request log of a range. */
  queryRuns(f: Filter, r: Range, fp: string, limit = 20_000) {
    const w: string[] = ['fp = ?', 'ts >= ?', 'ts < ?']
    const a: (string | number)[] = [fp, r.from, r.to]
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    return this.db.prepare(`SELECT status, bytes, cache FROM requests WHERE ${w.join(' AND ')} ORDER BY ts DESC LIMIT ?`).all(...a, limit) as { status: number; bytes: number | null; cache: string | null }[]
  }

  queryActors(project: string | null, fp: string) {
    const rows = this.#s(`SELECT caller, kind, label, sum(n) n, sum(ms_sum) ms_sum, max(last_seen) last FROM query_callers WHERE fp = ?${project !== null ? ' AND project = ?' : ''}
      GROUP BY caller ORDER BY n DESC LIMIT 50`).all(...(project !== null ? [fp, project] : [fp])) as any[]
    return rows.map((x) => ({ ...actorOf(x.caller, x.kind), label: x.label as string | null, count: x.n as number, avgMs: round(x.ms_sum / x.n), lastSeen: new Date(x.last).toISOString() }))
  }

  /** WHERE clause of the request log for a filter (shared by the list, one request's neighbours and exports). */
  /** TES-517 (B17): the reader's scope, the period and the filters of the one grammar; nothing of the request log's own. */
  #requestWhere(f: Filter, q: RequestQuery) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    if (f.group) { w.push('grp = ?'); a.push(f.group) }
    if (f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    if (q.since) { w.push('ts >= ?'); a.push(q.since) }
    if (q.until) { w.push('ts < ?'); a.push(q.until) }
    if (q.fingerprint) { w.push('fp = ?'); a.push(q.fingerprint) } // one query's runs (query detail)
    if (q.failed) w.push('status >= 400')
    // TES-362: every dimension filter (multi-values, not., tag prefixes, ms ranges).
    if (f.dims) { const d = dimSql(f.dims, REQUEST_COLS, true); w.push(...d.w); a.push(...d.a) }
    return { w, a }
  }

  requests(f: Filter, q: RequestQuery & { limit: number; before?: number; after?: number }) {
    const { w, a } = this.#requestWhere(f, q)
    if (q.before) { w.push('id < ?'); a.push(q.before) }
    if (q.after) { w.push('id > ?'); a.push(q.after) }
    const order = q.after ? 'id ASC' : 'id DESC'
    const rows = this.db.prepare(`SELECT * FROM requests ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY ${order} LIMIT ?`).all(...a, q.limit) as any[]
    if (q.after) rows.reverse()
    return rows.map((x) => requestRow(x, false))
  }

  /**
   * TES-362: one page of the request log with the total. `after` (newer than an id, oldest first, then returned newest
   * first) is for tailing; `before` pages backwards by id. Sorts: time, ms, bytes, status.
   */
  requestsPage(f: Filter, q: RequestQuery, p: { offset: number; pageSize: number; sort: string; order: 'asc' | 'desc'; before?: number; after?: number }) {
    const { w, a } = this.#requestWhere(f, q)
    const where = w.length ? 'WHERE ' + w.join(' AND ') : ''
    const total = (this.db.prepare(`SELECT count(*) c FROM requests ${where}`).get(...a) as { c: number }).c
    const w2 = [...w], a2 = [...a]
    if (p.before) { w2.push('id < ?'); a2.push(p.before) }
    if (p.after) { w2.push('id > ?'); a2.push(p.after) }
    const col = REQUEST_SORT[p.sort] ?? 'id'
    const order = p.after ? 'id ASC' : `${col} ${p.order === 'asc' ? 'ASC' : 'DESC'}${col === 'id' ? '' : `, id ${p.order === 'asc' ? 'ASC' : 'DESC'}`}`
    const rows = this.db.prepare(`SELECT * FROM requests ${w2.length ? 'WHERE ' + w2.join(' AND ') : ''} ORDER BY ${order} LIMIT ? OFFSET ?`)
      .all(...a2, p.pageSize, p.after || p.before ? 0 : p.offset) as any[]
    if (p.after) rows.reverse()
    return { items: rows.map((x) => requestRow(x, false)), total }
  }

  /** TES-363: every matching request, newest first, one row at a time (exports stream it). */
  *iterateRequests(f: Filter, q: RequestQuery): Generator<RequestRow> {
    const { w, a } = this.#requestWhere(f, q)
    for (const x of this.db.prepare(`SELECT * FROM requests ${w.length ? 'WHERE ' + w.join(' AND ') : ''} ORDER BY id DESC`).iterate(...a)) yield requestRow(x as any, false)
  }

  /** TES-363: the request log rows of one query fingerprint grouped by a column (query detail: sources). */
  requestBreakdown(f: Filter, r: Range, by: 'route' | 'origin' | 'client' | 'tag' | 'source', fp: string, limit = 20) {
    const { w, a } = this.#requestWhere(f, { since: r.from, until: r.to, fingerprint: fp })
    const rows = this.db.prepare(`SELECT coalesce(${by}, '') k, count(*) n, sum(CASE WHEN status >= 400 THEN 1 ELSE 0 END) errors, avg(ms) ms FROM requests WHERE ${w.join(' AND ')}
      GROUP BY k ORDER BY n DESC LIMIT ?`).all(...a, limit) as any[]
    return rows.map((x) => ({ key: (x.k as string) || null, count: x.n as number, errors: x.errors as number, avgMs: round(x.ms) }))
  }

  /** TES-363: fingerprints of the queries run by requests that match the dimension filters (queries list filters). */
  fingerprintsMatching(f: Filter, r: Range): Set<string> {
    const { w, a } = this.#requestWhere(f, { since: r.from, until: r.to })
    w.push('fp IS NOT NULL')
    return new Set((this.db.prepare(`SELECT DISTINCT fp FROM requests WHERE ${w.join(' AND ')}`).all(...a) as { fp: string }[]).map((x) => x.fp))
  }

  /** The oldest request of the log in a scope (approximate reports for ranges that reach past the retention). */
  oldestRequest(project: string | null): number | null {
    const x = this.db.prepare(`SELECT min(ts) t FROM requests${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { t: number | null }
    return x.t
  }

  /** TES-357: one request of the log (within the reader's project and dataset scope), with every stored field. */
  request(f: Filter, id: number) {
    const { w, a } = this.#requestWhere(f, {})
    const x = this.db.prepare(`SELECT * FROM requests WHERE id = ?${w.length ? ' AND ' + w.join(' AND ') : ''}`).get(id, ...a) as any
    return x ? requestRow(x, true) : null
  }

  /** TES-357: the ids of the next newer and next older request under a filter (prev / next on the detail page). */
  neighbours(f: Filter, q: RequestQuery, id: number): { newer: number | null; older: number | null } {
    const { w, a } = this.#requestWhere(f, q)
    const where = w.length ? ' AND ' + w.join(' AND ') : ''
    const newer = this.db.prepare(`SELECT id FROM requests WHERE id > ?${where} ORDER BY id ASC LIMIT 1`).get(id, ...a) as { id: number } | undefined
    const older = this.db.prepare(`SELECT id FROM requests WHERE id < ?${where} ORDER BY id DESC LIMIT 1`).get(id, ...a) as { id: number } | undefined
    return { newer: newer?.id ?? null, older: older?.id ?? null }
  }

  /** TES-357: requests related to one: the same request id, and the same actor within 5 minutes either side. */
  related(f: Filter, row: { id: number; time: string; requestId: string | null; actor: string | null; ip: string | null; userAgent: string | null }) {
    const { w, a } = this.#requestWhere(f, {})
    const where = w.length ? ' AND ' + w.join(' AND ') : ''
    const sameRequestId = row.requestId
      ? (this.db.prepare(`SELECT * FROM requests WHERE rid = ? AND id != ?${where} ORDER BY id DESC LIMIT 20`).all(row.requestId, row.id, ...a) as any[]).map((x) => requestRow(x, false))
      : []
    const ts = Date.parse(row.time)
    let sameActor: RequestRow[] = []
    const who = row.actor ? { sql: 'actor = ?', args: [row.actor] } : row.ip ? { sql: "actor IS NULL AND ip = ? AND coalesce(ua, '') = ?", args: [row.ip, row.userAgent ?? ''] } : null
    if (who) {
      sameActor = (this.db.prepare(`SELECT * FROM requests WHERE ${who.sql} AND ts >= ? AND ts <= ? AND id != ?${where} ORDER BY id DESC LIMIT 30`)
        .all(...who.args, ts - 300_000, ts + 300_000, row.id, ...a) as any[]).map((x) => requestRow(x, false))
    }
    return { sameRequestId, sameActor }
  }

  /** TES-357: the stored text and sample of a query fingerprint (a request's Query section when its text was not logged). */
  queryText(project: string, fp: string): { text: string; sample: string } | null {
    return (this.#s('SELECT text, sample FROM queries WHERE project = ? AND fp = ?').get(project, fp) as { text: string; sample: string } | undefined) ?? null
  }

  /**
   * MCP tool calls in a range per tool, credential and outcome, and per `step` (UTC buckets) and outcome. TES-508: from
   * the day and month rows where whole ones fit (the series: day rows when the step is whole days). A credential's
   * kind and label are the greatest stored (one per credential, unless its label changed in the range).
   */
  mcp(f: Filter, r: Range, step: number) {
    const w = this.#from('mcp_hour', f, r, this.#filters(f, {}))
    const all = this.#s(`SELECT tool, credential, max(cred_kind) cred_kind, max(label) label, outcome, sum(n) n, sum(ms_sum) ms_sum FROM ${w.sql} GROUP BY tool, credential, outcome`).all(...w.args) as any[]
    const s = this.#from('mcp_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    const series = this.#s(`SELECT (bucket / ${step}) * ${step} t, outcome, sum(n) n FROM ${s.sql} GROUP BY t, outcome ORDER BY t`).all(...s.args) as any[]
    return { all, series }
  }

  /** TES-362: MCP calls per bucket, tool, credential and outcome (the agent series under a tool or caller filter). */
  mcpByBucket(f: Filter, r: Range, step: number) {
    const w = this.#from('mcp_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    return this.db.prepare(`SELECT (bucket / ${step}) * ${step} t, tool, credential, outcome, sum(n) n FROM ${w.sql} GROUP BY t, tool, credential, outcome`).all(...w.args) as { t: number; tool: string; credential: string; outcome: string; n: number }[]
  }

  firewall(f: Filter, r: Range) {
    const w = this.#from('firewall_hour', f, r, this.#filters(f, {}))
    return this.#s(`SELECT source, action, rule, sum(n) n FROM ${w.sql} GROUP BY source, action, rule ORDER BY n DESC, source, action, rule`).all(...w.args) as { source: string; action: string; rule: string; n: number }[]
  }

  firewallSeries(f: Filter, r: Range, step: number) {
    const w = this.#from('firewall_hour', f, r, this.#filters(f, {}), seriesTiers(step, 0))
    return this.#s(`SELECT (bucket / ${step}) * ${step} t, source, action, sum(n) n FROM ${w.sql} GROUP BY t, source, action`).all(...w.args) as { t: number; source: string; action: string; n: number }[]
  }

  /** Rows stored per table (Studio settings: storage use). */
  sizes(project: string | null) {
    const out: Record<string, number> = {}
    // Every table purge() deletes from: the storage panel, the erase dry run and its audit entry count what is erased.
    for (const t of PROJECT_TABLES) {
      out[t] = (this.db.prepare(`SELECT count(*) c FROM ${t}${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { c: number }).c
    }
    const oldest = this.db.prepare(`SELECT min(ts) t FROM requests${project !== null ? ' WHERE project = ?' : ''}`).get(...(project !== null ? [project] : [])) as { t: number | null }
    return { rows: out, oldestRequest: oldest.t ? new Date(oldest.t).toISOString() : null }
  }

  // ---------------------------------------------------------------------------------------------- filterable rollups (TES-362)
  /** dim_minute for recent ranges with a step under an hour (it keeps `minuteHours`), dim_hour otherwise. */
  cubeTable(r: Range, step: number, minuteHours: number, now = Date.now()): 'dim_minute' | 'dim_hour' {
    return step < 3600 && r.from >= now - minuteHours * 3600_000 ? 'dim_minute' : 'dim_hour'
  }

  /** WHERE clause of the filterable rollups: the reader's project and dataset scope plus every dimension filter. */
  #cubeWhere(f: Filter, r: Range, skipDim?: string) {
    const x = this.#cubeFilters(f, skipDim)
    return { sql: ['bucket >= ?', 'bucket < ?', ...x.w].join(' AND '), args: [Math.floor(r.from / 1000), Math.ceil(r.to / 1000), ...x.a] }
  }

  /** The conditions of #cubeWhere without the period (TES-508). */
  #cubeFilters(f: Filter, skipDim?: string) {
    const w: string[] = []
    const a: (string | number)[] = []
    if (f.project !== null) { w.push('project = ?'); a.push(f.project) }
    if (f.scope) { w.push(`dataset IN (${f.scope.map(() => '?').join(',') || "''"})`); a.push(...f.scope) }
    if (f.dataset) { w.push('dataset = ?'); a.push(f.dataset) }
    if (f.group) { w.push('grp = ?'); a.push(f.group) }
    if (f.actorKind) { w.push('principal = ?'); a.push(f.actorKind) }
    let dims = f.dims ?? {}
    if (skipDim) { dims = { ...dims }; delete (dims as Record<string, unknown>)[skipDim] }
    const d = dimSql(dims, CUBE_COLS, false)
    w.push(...d.w); a.push(...d.a)
    return { w, a }
  }

  cubeTotals(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour'): Totals {
    const src = this.#from(table, f, r, this.#cubeFilters(f), 'month', CUBE_METRIC_COLUMNS)
    return totalsOf(this.db.prepare(`SELECT ${CUBE_METRICS} FROM ${src.sql}`).get(...src.args))
  }

  /** Points of a series; `off` aligns day buckets to midnight in the reader's time zone (seconds east of UTC). */
  cubeSeries(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', step: number, off = 0) {
    const w = this.#from(table, f, r, this.#cubeFilters(f), seriesTiers(step, off), ['bucket', ...CUBE_METRIC_COLUMNS])
    const rows = this.db.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, ${CUBE_METRICS} FROM ${w.sql} GROUP BY t ORDER BY t`).all(...w.args) as any[]
    return fillSeries(rows, r, step, off)
  }

  /**
   * Rows grouped by one or more columns (explore tables, facets, breakdowns), most requests first. `types` rows are
   * split per type (a request that touched two types counts for both).
   */
  cubeGroup(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', by: CubeDim[] | ['project', ...CubeDim[]], opts: { skipDim?: string; limit?: number } = {}): CubeRow[] {
    const src = this.#from(table, f, r, this.#cubeFilters(f, opts.skipDim), 'month', [...new Set([...by, ...CUBE_METRIC_COLUMNS])])
    const cols = by.join(', ')
    const rows = this.db.prepare(`SELECT ${cols}, ${CUBE_METRICS} FROM ${src.sql} GROUP BY ${cols} ORDER BY n DESC, ${cols}${opts.limit && !by.includes('types' as never) ? ` LIMIT ${Math.floor(opts.limit)}` : ''}`).all(...src.args) as any[]
    return groupedRows(rows, by, opts.limit)
  }

  /**
   * TES-508: `cubeGroup` by each of several single dimensions (the overview's top lists), from one grouping by all of
   * them: the rows are read once, and each list is summed from the distinct combinations, with the same numbers,
   * histograms and order as one grouping per dimension.
   */
  cubeGroupEach(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', dims: { dim: CubeDim; limit?: number }[]): CubeRow[][] {
    const by = [...new Set(dims.map((d) => d.dim))]
    const src = this.#from(table, f, r, this.#cubeFilters(f), 'month', [...new Set([...by, ...CUBE_METRIC_COLUMNS])])
    const combos = this.db.prepare(`SELECT ${by.join(', ')}, ${CUBE_METRICS} FROM ${src.sql} GROUP BY ${by.join(', ')}`).all(...src.args) as any[]
    return dims.map(({ dim, limit }) => {
      const acc = new Map<unknown, { row: Record<string, any>; hist: HistAcc }>()
      for (const x of combos) {
        let a = acc.get(x[dim])
        if (!a) acc.set(x[dim], (a = { row: { [dim]: x[dim], ms_max: x.ms_max }, hist: histAcc() }))
        for (const k of SUMMED) a.row[k] = (a.row[k] ?? 0) + x[k]
        a.row.ms_max = sqlMax(a.row.ms_max, x.ms_max)
        accAdd(a.hist, x.hist)
      }
      // The order of ORDER BY n DESC, <dim> in SQLite (numbers before text, text by its UTF-8 bytes).
      const rows = [...acc.values()].map((a): Record<string, any> => ({ ...a.row, hist: accEncode(a.hist) })).sort((a, b) => b.n - a.n || sqlCompare(a[dim], b[dim]))
      return groupedRows(dim === 'types' || !limit ? rows : rows.slice(0, Math.floor(limit)), [dim], limit)
    })
  }

  /** Series per group (explore): one row per bucket and group key. */
  cubeGroupSeries(f: Filter, r: Range, table: 'dim_minute' | 'dim_hour', by: CubeDim[] | ['project', ...CubeDim[]], step: number, off = 0): (CubeRow & { t: number })[] {
    const w = this.#from(table, f, r, this.#cubeFilters(f), seriesTiers(step, off), [...new Set(['bucket', ...by, ...CUBE_METRIC_COLUMNS])])
    const cols = by.join(', ')
    const rows = this.db.prepare(`SELECT ((bucket + ${off}) / ${step}) * ${step} - ${off} t, ${cols}, ${CUBE_METRICS} FROM ${w.sql} GROUP BY t, ${cols}`).all(...w.args) as any[]
    return splitTypes(rows, ['t', ...by]) as (CubeRow & { t: number })[]
  }

  /** Distinct values of the capped dimensions in one project hour (the collector's cardinality caps after a restart). */
  cubeValues(project: string, bucket: number): Record<'origin' | 'client' | 'tag' | 'caller' | 'types', Set<string>> {
    const out = { origin: new Set<string>(), client: new Set<string>(), tag: new Set<string>(), caller: new Set<string>(), types: new Set<string>() }
    for (const d of Object.keys(out) as (keyof typeof out)[]) {
      for (const x of this.db.prepare(`SELECT DISTINCT ${d} v FROM dim_hour WHERE project = ? AND bucket = ? LIMIT 400`).all(project, bucket) as { v: string }[]) out[d].add(x.v)
    }
    return out
  }

  /** Labels of actors (facets, explore). */
  actorLabels(project: string | null, ids: string[]): Map<string, { kind: string | null; label: string | null }> {
    const out = new Map<string, { kind: string | null; label: string | null }>()
    if (!ids.length) return out
    const rows = this.db.prepare(`SELECT value, max(kind) kind, max(label) label FROM dim_labels WHERE dim = 'caller' AND value IN (${ids.map(() => '?').join(',')})${project !== null ? ' AND project = ?' : ''} GROUP BY value`)
      .all(...ids, ...(project !== null ? [project] : [])) as any[]
    for (const x of rows) out.set(x.value, { kind: x.kind, label: x.label })
    return out
  }

  // ---------------------------------------------------------------------------------------------- usage (TES-363)
  /** Per month (in a zone, via `monthOf`): requests by source, cached, bytes; from the filterable rollups. */
  usageRows(f: Filter, r: Range) {
    const w = this.#cubeWhere(f, r)
    return this.db.prepare(`SELECT (bucket / 3600) * 3600 h, source, sum(n) n, sum(bytes) bytes, sum(CASE WHEN cache = 'hit' OR status = 304 THEN n ELSE 0 END) cached
      FROM dim_hour WHERE ${w.sql} GROUP BY h, source`).all(...w.args) as { h: number; source: string; n: number; bytes: number; cached: number }[]
  }
  /** Per hour totals from the 0.31 rollups (months before the filterable rollups existed). */
  usageLegacyRows(f: Filter, r: Range) {
    const w = this.#where(f, r)
    return this.db.prepare(`SELECT bucket h, sum(n) n, sum(bytes) bytes, sum(hit) + sum(nm) cached FROM rollup_hour WHERE ${w.sql} GROUP BY h`).all(...w.args) as { h: number; n: number; bytes: number; cached: number }[]
  }
  usageMcpRows(f: Filter, r: Range) {
    const w = this.#where(f, r, {})
    return this.db.prepare(`SELECT bucket h, sum(n) n FROM mcp_hour WHERE ${w.sql} GROUP BY h`).all(...w.args) as { h: number; n: number }[]
  }
  /** The content snapshot of one day (one row per dataset). */
  setContentDay(project: string, day: string, rows: { dataset: string; documents: number; assets: number; assetBytes: number }[], now = Date.now()) {
    this.db.exec('BEGIN')
    try {
      this.#s('DELETE FROM content_daily WHERE project = ? AND day = ?').run(project, day)
      const ins = this.#s('INSERT INTO content_daily (project, day, dataset, documents, assets, asset_bytes, ts) VALUES (?,?,?,?,?,?,?)')
      for (const x of rows) ins.run(project, day, x.dataset, x.documents, x.assets, x.assetBytes, now)
      this.db.exec('COMMIT')
    } catch (e) { this.db.exec('ROLLBACK'); throw e }
  }
  hasContentDay(project: string, day: string): boolean { return !!this.#s('SELECT 1 FROM content_daily WHERE project = ? AND day = ? LIMIT 1').get(project, day) }
  /** Content snapshots of one project (or of every project) from `fromDay` on, oldest first. */
  contentDays(project: string | null, fromDay: string) {
    return this.db.prepare(`SELECT project, day, dataset, documents, assets, asset_bytes FROM content_daily WHERE day >= ?${project !== null ? ' AND project = ?' : ''} ORDER BY day`)
      .all(fromDay, ...(project !== null ? [project] : [])) as { project: string; day: string; dataset: string; documents: number; assets: number; asset_bytes: number }[]
  }
}

/** The columns CUBE_METRICS reads (TES-508: the parts of a read over day and month rows carry only these and the groups). */
const CUBE_METRIC_COLUMNS = ['n', 'status', 'ms_sum', 'ms_max', 'bytes', 'cache', 'fw', 'hist']
/** TES-362: the metrics of rollup-shaped rows from the filterable rollups (status classes, cache and firewall from the dimension columns). */
const CUBE_METRICS = `sum(n) n, sum(CASE WHEN status < 300 THEN n ELSE 0 END) s2, sum(CASE WHEN status >= 300 AND status < 400 THEN n ELSE 0 END) s3,
  sum(CASE WHEN status >= 400 AND status < 500 THEN n ELSE 0 END) s4, sum(CASE WHEN status >= 500 THEN n ELSE 0 END) s5, sum(ms_sum) ms_sum, max(ms_max) ms_max, sum(bytes) bytes,
  sum(CASE WHEN cache = 'hit' THEN n ELSE 0 END) hit, sum(CASE WHEN cache = 'miss' THEN n ELSE 0 END) miss, sum(CASE WHEN status = 304 THEN n ELSE 0 END) nm,
  sum(CASE WHEN fw = 'block' THEN n ELSE 0 END) fw_block, sum(CASE WHEN fw = 'rate_limit' THEN n ELSE 0 END) fw_limit, sum(CASE WHEN fw = 'log' THEN n ELSE 0 END) fw_log, hist_sum(hist) hist`

/** One grouped row: the group columns and its metrics. */
export interface CubeRow { key: Record<string, string | number>; metrics: Metrics; hist: Hist; raw: Record<string, number> }
export interface Metrics {
  requests: number; errors: number; errorRate: number | null; s4: number; s5: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; maxMs: number | null
  bytes: number; cacheHitRatio: number | null; notModified: number; blocked: number; rateLimited: number
}
export function metricsOf(x: any, h: Hist = decode(x?.hist)): Metrics {
  const n = x?.n ?? 0
  const [p50, p95, p99] = quantiles(h, [0.5, 0.95, 0.99], x?.ms_max)
  const errors = (x?.s4 ?? 0) + (x?.s5 ?? 0)
  return { requests: n, errors, errorRate: ratio(errors, n), s4: x?.s4 ?? 0, s5: x?.s5 ?? 0, avgMs: n ? round(x.ms_sum / n) : null, p50, p95, p99, maxMs: n ? round(x.ms_max) : null,
    bytes: x?.bytes ?? 0, cacheHitRatio: ratio(x?.hit ?? 0, (x?.hit ?? 0) + (x?.miss ?? 0)), notModified: x?.nm ?? 0, blocked: x?.fw_block ?? 0, rateLimited: x?.fw_limit ?? 0 }
}
const SUMMED = ['n', 's2', 's3', 's4', 's5', 'ms_sum', 'bytes', 'hit', 'miss', 'nm', 'fw_block', 'fw_limit', 'fw_log']

/** Rows grouped and sorted in SQL (or as SQL would) → CubeRows, at most `limit` of them. */
function groupedRows(rows: any[], by: readonly string[], limit?: number): CubeRow[] {
  const out = splitTypes(rows, by as string[])
  return limit ? out.slice(0, limit) : out
}
/** SQLite's max() of two values, where NULL loses. */
const sqlMax = (a: unknown, b: unknown) => (a === null || a === undefined ? b : b === null || b === undefined ? a : (a as number) >= (b as number) ? a : b)
/** SQLite's order of two non-null values in ascending order: numbers first, then text by its bytes (BINARY). */
function sqlCompare(a: unknown, b: unknown): number {
  const na = typeof a === 'number' || typeof a === 'bigint', nb = typeof b === 'number' || typeof b === 'bigint'
  if (na && nb) return Number(a) - Number(b)
  if (na !== nb) return na ? -1 : 1
  return Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)))
}

/**
 * TES-508: the coarsest rows a series with `step` and alignment `off` can read: day rows when its buckets are whole
 * UTC days (a step of whole days and an offset of whole days, which is no offset: UTC, or a zone at UTC+0 when the
 * range starts); hourly rows otherwise. A day in a zone east or west of UTC contains no whole UTC day, so a chart by
 * days in the reader's zone reads hours, and so do steps under a day.
 */
export const seriesTiers = (step: number, off: number): 'day' | false => (step % DAY === 0 && off % DAY === 0 ? 'day' : false)

/** Grouped SQL rows → CubeRows; rows grouped by `types` are split into one row per type and merged again. */
function splitTypes(rows: any[], by: string[]): CubeRow[] {
  const typed = by.includes('types')
  const rawOf = (x: any) => { const o: Record<string, number> = { ms_max: x.ms_max ?? 0 }; for (const f of SUMMED) o[f] = x[f] ?? 0; return o }
  if (!typed) return rows.map((x) => { const h = decode(x.hist); return { key: Object.fromEntries(by.map((b) => [b, x[b]])), metrics: metricsOf(x, h), hist: h, raw: rawOf(x) } })
  const acc = new Map<string, any>()
  for (const x of rows) {
    const types = x.types ? String(x.types).split(',') : ['']
    for (const t of types) {
      const key = Object.fromEntries(by.map((b) => [b, b === 'types' ? t : x[b]]))
      const k = JSON.stringify(key)
      let a = acc.get(k)
      if (!a) acc.set(k, (a = { key, raw: { ms_max: 0 } as any, hist: new Map() as Hist }))
      for (const f of SUMMED) a.raw[f] = (a.raw[f] ?? 0) + (x[f] ?? 0)
      a.raw.ms_max = Math.max(a.raw.ms_max, x.ms_max ?? 0)
      decode(x.hist, a.hist)
    }
  }
  return [...acc.values()].map((a) => ({ key: a.key, metrics: metricsOf(a.raw, a.hist), hist: a.hist, raw: a.raw })).sort((x, y) => y.metrics.requests - x.metrics.requests)
}

/** Fill a series with empty points (rows carry `t`, aligned with `off`). */
function fillSeries(rows: any[], r: Range, step: number, off: number) {
  const by = new Map(rows.map((x) => [x.t as number, x]))
  const out = []
  for (let t = Math.floor((r.from / 1000 + off) / step) * step - off; t < r.to / 1000; t += step) {
    const x = by.get(t)
    if (!x) { out.push({ t: t * 1000, requests: 0, s2: 0, s3: 0, s4: 0, s5: 0, errors: 0, errorRate: null, avgMs: null, p50: null, p95: null, p99: null, bytes: 0, cacheHitRatio: null, notModified: 0, blocked: 0, rateLimited: 0 }); continue }
    const m = metricsOf(x)
    out.push({ t: t * 1000, requests: m.requests, s2: x.s2, s3: x.s3, s4: x.s4, s5: x.s5, errors: m.errors, errorRate: m.errorRate, avgMs: m.avgMs, p50: m.p50, p95: m.p95, p99: m.p99, bytes: m.bytes,
      cacheHitRatio: m.cacheHitRatio, notModified: m.notModified, blocked: m.blocked, rateLimited: m.rateLimited })
  }
  return out
}

/**
 * TES-357: the period of a request log read (the list, prev / next on the detail page and exports share it). TES-517
 * (B17): every other filter is a dimension of the Filter; `fingerprint` is for internal reads of one query's runs.
 */
export interface RequestQuery { since?: number; until?: number; fingerprint?: string; /** Only status >= 400 (the overview's recent errors). */ failed?: boolean }

/** TES-362: filter dimensions → columns of the request log and of the filterable rollups. */
const REQUEST_COLS: ColumnMap = {
  project: 'project', dataset: 'dataset', group: 'grp', actorKind: 'principal', actor: 'actor', source: 'source', origin: 'origin', client: 'client', tag: 'tag', method: 'method', route: 'route',
  status: 'status', type: 'types', tool: 'tool', cache: 'cache', firewall: 'fw_action', ms: 'ms', fingerprint: 'fp', requestId: 'rid', error: 'error', ip: 'ip',
  q: 'route|path|tag|actor_label|tool|ua|error|err_message|rid|error_id',
}
/** The filterable rollups keep neither ms, the fingerprint, the request id, the error code nor text (LOG_ONLY_DIMS). */
export const CUBE_COLS: ColumnMap = {
  project: 'project', dataset: 'dataset', group: 'grp', actorKind: 'principal', actor: 'caller', source: 'source', origin: 'origin', client: 'client', tag: 'tag', method: 'method', route: 'route',
  status: 'status', type: 'types', tool: 'tool', cache: 'cache', firewall: 'fw',
}
const REQUEST_SORT: Record<string, string> = { time: 'id', ms: 'ms', bytes: 'bytes', status: 'status' }
export const REQUEST_SORTS = Object.keys(REQUEST_SORT)

/** The request log row of a freshly written batch row (the live stream sends rows before anyone reads them back). */
export function liveRow(r: RawRow) {
  return requestRow({ id: r.id, ts: r.ts, project: r.project, dataset: r.dataset, method: r.method, route: r.route, grp: r.grp, status: r.status, ms: Math.round(r.ms * 100) / 100, bytes: r.bytes, cache: r.cache,
    principal: r.principal, actor: r.actor, actor_label: r.actorLabel, tool: r.tool, fw_action: r.fwAction, fw_rule: r.fwRule, ip: r.ip, ua: r.ua, fp: r.fp, params: r.params, error: r.error,
    rid: r.rid, path: r.path, qs: r.qs, referer: r.referer, req_bytes: r.reqBytes, err_message: r.errMessage, error_id: r.errorId,
    tag: r.tag, client: r.client, origin: r.origin, source: r.source, types: r.types }, false)
}

/** One request log row for the API; `full` adds the error hint, details and stack trace and the timing phases (detail view). */
function requestRow(x: any, full: boolean) {
  return {
    id: x.id as number, time: new Date(x.ts).toISOString(), project: x.project as string, dataset: x.dataset as string | null, method: x.method as string, route: x.route as string, group: x.grp as string,
    status: x.status as number, ms: x.ms as number, bytes: x.bytes as number | null, cache: x.cache as string | null, actorKind: x.principal as string, actor: x.actor as string | null, actorLabel: x.actor_label as string | null,
    tool: x.tool as string | null, firewall: x.fw_action ? { action: x.fw_action as string, rule: x.fw_rule as string | null } : null, ip: x.ip as string | null, userAgent: x.ua as string | null,
    fingerprint: x.fp as string | null, params: x.params ? safeJson(x.params) : null, error: x.error as string | null,
    // TES-357
    requestId: (x.rid ?? null) as string | null, path: (x.path ?? null) as string | null, query: (x.qs ?? null) as string | null, referer: (x.referer ?? null) as string | null,
    requestBytes: (x.req_bytes ?? null) as number | null, errorMessage: (x.err_message ?? null) as string | null, errorId: (x.error_id ?? null) as string | null,
    // TES-361 (0.32)
    tag: (x.tag ?? null) as string | null, client: (x.client ?? null) as string | null, origin: (x.origin ?? null) as string | null, source: (x.source ?? null) as string | null,
    types: x.types ? String(x.types).split(',') : [],
    ...(full ? {
      errorHint: (x.err_hint ?? null) as string | null, errorDetails: x.err_details ? safeJson(x.err_details) : null, stack: (x.err_stack ?? null) as string | null,
      timing: x.timing ? (safeJson(x.timing) as { name: string; start: number; ms: number }[]) : null,
    } : {}),
  }
}
export type RequestRow = ReturnType<typeof requestRow>

/** A stored query caller ("kind:id", "anonymous:anonymous") as the activity log names it: actor id (null when anonymous) and actorKind. */
const actorOf = (caller: string, kind: string) => ({ actor: kind === 'anonymous' ? null : caller.slice(caller.indexOf(':') + 1) || null, actorKind: kind })

/** The range widened to whole hours (hourly tables). */
const hourRange = (r: Range): Range => ({ from: Math.floor(r.from / 3600_000) * 3600_000, to: r.to })
export const round = (v: number) => (Number.isFinite(v) ? Math.round(v * 100) / 100 : null)
export const ratio = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 10000) / 10000 : null)
const safeJson = (s: string) => { try { return JSON.parse(s) } catch { return s } }

function totalsOf(row: any): Totals {
  const n = row?.n ?? 0
  const [p50, p95, p99] = quantiles(decode(row?.hist), [0.5, 0.95, 0.99], row?.ms_max)
  return {
    requests: n, s2: row?.s2 ?? 0, s3: row?.s3 ?? 0, s4: row?.s4 ?? 0, s5: row?.s5 ?? 0, errorRate: ratio((row?.s4 ?? 0) + (row?.s5 ?? 0), n) ?? 0,
    avgMs: n ? round(row.ms_sum / n) : null, p50, p95, p99, maxMs: n ? round(row.ms_max) : null, bytes: row?.bytes ?? 0,
    cacheHitRatio: ratio(row?.hit ?? 0, (row?.hit ?? 0) + (row?.miss ?? 0)), cacheHits: row?.hit ?? 0, cacheMisses: row?.miss ?? 0, notModified: row?.nm ?? 0,
    blocked: row?.fw_block ?? 0, rateLimited: row?.fw_limit ?? 0, logged: row?.fw_log ?? 0,
  }
}

/** Add one observation to a rollup. */
export function addTo(r: Rollup, status: number, ms: number, bytes: number, cache: string | null, fw: string | null, n = 1) {
  r.n += n
  if (status < 300) r.s2 += n; else if (status < 400) r.s3 += n; else if (status < 500) r.s4 += n; else r.s5 += n
  r.msSum += ms * n
  if (ms > r.msMax) r.msMax = ms
  r.bytes += bytes * n
  if (cache === 'hit') r.hit += n; else if (cache === 'miss') r.miss += n
  if (status === 304) r.nm += n
  if (fw === 'block') r.fwBlock += n; else if (fw === 'rate_limit') r.fwLimit += n; else if (fw === 'log') r.fwLog += n
  addHist(r.hist, ms, n)
}
