// TES-508: the day and month rows of the hourly rollups of analytics.db: which tables have them, which parts of a range
// they answer (tierSpans), and which rows are already in them (rolledUp). The rows are made and trimmed in short steps by
// ./sqlite/retention.ts; AnalyticsStore (./store.ts) writes and reads them.
import type { Hist } from './hist.ts'

/** TES-362 (0.32): the dimensions of the filterable rollups, in key order. */
export const CUBE_DIMS = ['dataset', 'grp', 'principal', 'source', 'origin', 'client', 'tag', 'method', 'route', 'status', 'cache', 'fw', 'tool', 'caller', 'types'] as const
export type CubeDim = typeof CUBE_DIMS[number]
/** Joins the key columns of a batch's map keys. */
export const SEP = '\u0001'

/**
 * TES-508 (0.81.1): the hourly rollups that long reports read (rollup_hour, route_hour, query_hour, dim_hour) also have
 * rows per UTC day and per UTC month, in tables of the same shape (<family>_day, <family>_month; `bucket` is the start
 * of the day or month). A report over a range reads whole months and days from them and only the hours at the edges
 * from the hourly table (`tierSpans`), so a year of ten busy projects is tens of thousands of rows instead of millions.
 *
 * The invariant: for every hour before the watermark (meta `tiers_until`, a whole hour), each day and month row that
 * starts at or after `tiers_from` is the sum of the hourly rows of its period.
 *   - The retention job adds the hours that have ended, in steps (`rollUpSteps`); while it is inside a range, the
 *     cursor (meta `tiers_cursor`) says which hourly rows of the range are in already, and the watermark moves when
 *     the whole range is.
 *   - A write of an hourly row that is in already (a late flush, a generated history) adds itself to the day and month
 *     rows in the same transaction.
 *   - The retention cut moves `tiers_from` before it deletes hours, so the day and the month the cut falls in are read
 *     from finer rows from then on, and their rows can go.
 * Without a watermark (a file from before 0.81.1, until the first roll-up has caught up) reports read the hourly rows,
 * so results never depend on the roll-up having run.
 */
export interface FamilyDef {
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
export const TIER_FAMILIES = {
  rollup: { keys: ['dataset', 'grp', 'principal'], extra: [], sums: ['n', 's2', 's3', 's4', 's5', 'ms_sum', 'bytes', 'hit', 'miss', 'nm', 'fw_block', 'fw_limit', 'fw_log'], stats: true },
  route: { keys: ['dataset', 'method', 'route'], extra: ['grp'], sums: ['n', 's4', 's5', 'ms_sum', 'bytes', 'hit', 'miss'], stats: true },
  query: { keys: ['dataset', 'fp'], extra: [], sums: ['n', 'ms_sum', 'bytes', 'hit', 'miss', 'bypass', 'errors'], stats: true },
  dim: { keys: [...CUBE_DIMS], extra: [], sums: ['n', 'ms_sum', 'bytes'], stats: true },
  // 0.202 (analytics.db step 002): the agent (MCP) tool calls and the firewall decisions.
  mcp: { keys: ['tool', 'credential', 'outcome'], extra: ['cred_kind', 'label'], latest: ['label'], sums: ['n', 'ms_sum'], stats: false },
  firewall: { keys: ['source', 'action', 'rule'], extra: [], sums: ['n'], stats: false },
} satisfies Record<string, FamilyDef>
export type TierFamily = keyof typeof TIER_FAMILIES
export const familyDef = (f: TierFamily): FamilyDef => TIER_FAMILIES[f]
export const FAMILY_OF: Record<string, TierFamily> = { rollup_hour: 'rollup', route_hour: 'route', query_hour: 'query', dim_hour: 'dim', mcp_hour: 'mcp', firewall_hour: 'firewall' }
export const FAMILIES = Object.keys(TIER_FAMILIES) as TierFamily[]
/** Every column of a family's rows, in one order (the arms of a UNION ALL). */
export const familyColumns = (f: TierFamily) => { const x = familyDef(f); return ['project', 'bucket', ...x.keys, ...x.extra, ...x.sums, ...(x.stats ? ['ms_max', 'hist'] : [])] }
/** Tables keyed (project, bucket, …) that also have an index on bucket: every other one is read per project in instance views. */
export const BUCKET_INDEXED = new Set(['rollup_minute', 'rollup_hour', 'route_minute', 'query_minute', 'query_caller_hour'])
/**
 * TES-508: instance views (every project) of a table keyed (project, bucket, …) without a bucket index: one key range
 * per project (a loose index scan for the projects) instead of reading the whole table for a few hours of it.
 */
export const everyProject = (t: string) => `project IN (WITH RECURSIVE p(v) AS (SELECT min(project) FROM ${t} UNION ALL SELECT (SELECT min(project) FROM ${t} WHERE project > p.v) FROM p WHERE p.v IS NOT NULL) SELECT v FROM p WHERE v IS NOT NULL)`

export const HOUR = 3600, DAY = 86400
const monthFloor = (s: number) => { const d = new Date(s * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), 1) / 1000 }
const monthAfter = (m: number) => { const d = new Date(m * 1000); return Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1) / 1000 }
export const monthCeil = (s: number) => { const m = monthFloor(s); return m === s ? s : monthAfter(m) }
export type Tier = 'hour' | 'day' | 'month'
export interface Span { tier: Tier; from: number; to: number }
/** The start of the day or month (UTC) an hour belongs to. */
const unitOf = (tier: 'day' | 'month', bucket: number) => (tier === 'day' ? Math.floor(bucket / DAY) * DAY : monthFloor(bucket))

/** What the day and month rows cover: the hours from `from` (the retention cut) to `until` (the watermark); null: nothing. */
export interface TierBounds { from: number; until: number | null }

/**
 * TES-508: the parts of a range of hourly rows (epoch seconds, `from` inclusive, `to` exclusive, as the reports read
 * them) that whole UTC months and days cover, and the hours left at the edges. Only months and days inside `bounds`
 * count. `coarsest` = 'day' leaves months out (series by days).
 */
export function tierSpans(from: number, to: number, bounds: TierBounds, coarsest: 'month' | 'day' = 'month'): Span[] {
  const a = Math.ceil(from / HOUR) * HOUR, b = Math.ceil(to / HOUR) * HOUR // the hourly rows in [from, to) are those in [a, b)
  const c = bounds.until === null ? a : Math.max(a, Math.min(b, bounds.until))
  const s = Math.min(c, Math.max(a, bounds.from))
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
  push('hour', a, s)
  const m0 = monthCeil(s), m1 = monthFloor(c)
  if (coarsest === 'month' && m0 < m1) { days(s, m0); push('month', m0, m1); days(m1, c) } else days(s, c)
  push('hour', c, b)
  if (!out.length) return [{ tier: 'hour', from, to }]
  // The outer hourly edges keep the range's own bounds (the same rows: hourly buckets are whole hours).
  if (out[0].tier === 'hour') out[0].from = from
  if (out[out.length - 1].tier === 'hour') out[out.length - 1].to = to
  return out
}

/** SQLite's order of two non-null values in ascending order: numbers first, then text by its bytes (BINARY). */
export function sqlCompare(a: unknown, b: unknown): number {
  const na = typeof a === 'number' || typeof a === 'bigint', nb = typeof b === 'number' || typeof b === 'bigint'
  if (na && nb) return Number(a) - Number(b)
  if (na !== nb) return na ? -1 : 1
  return Buffer.compare(Buffer.from(String(a)), Buffer.from(String(b)))
}

export type Key = (string | number)[]
/**
 * A roll-up in the middle of a range of hours: `to` ends the range, `at` is the last hourly row that is in the day and
 * month rows (the family's place in FAMILIES, project, bucket and the key columns; null before the first step).
 */
export interface RollCursor { to: number; at: Key | null }

/** Is the hourly row with this key (project, bucket, key columns, as in a batch's map) in the day and month rows already? */
export function rolledUp(family: TierFamily, key: string[], until: number, cursor: RollCursor | null): boolean {
  const bucket = Number(key[1])
  if (bucket < until) return true
  if (!cursor?.at || bucket >= cursor.to) return false
  const own: Key = [FAMILIES.indexOf(family), key[0], bucket, ...familyDef(family).keys.map((c, i) => (c === 'status' ? Number(key[i + 2]) : key[i + 2]))]
  for (let i = 0; i < cursor.at.length; i++) {
    const c = sqlCompare(own[i], cursor.at[i])
    if (c) return c < 0
  }
  return true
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
/** The entries of an hourly map that `take` picks (by their key), re-keyed by their day or month and summed. */
export function unitMap<T extends object>(map: Map<string, T>, take: (key: string[]) => boolean, tier: 'day' | 'month'): Map<string, T> {
  const out = new Map<string, T>()
  for (const [k, v] of map) {
    const parts = k.split(SEP)
    if (!take(parts)) continue
    parts[1] = String(unitOf(tier, Number(parts[1])))
    const key = parts.join(SEP)
    const have = out.get(key)
    if (have) mergeAgg(have, v)
    else { const h = (v as { hist?: Hist }).hist; out.set(key, (h ? { ...v, hist: new Map(h) } : { ...v })) }
  }
  return out
}
