// TES-362 (0.32, M1): the dimensions, time ranges and paging of every analytics read endpoint, list, explore, live
// and export (docs/self-hosting/analytics.md § Filters). TES-517 (B17): the grammar itself (comma lists, `not.`,
// "(none)", prefixes, number ranges, compare periods) is src/lib/filters.ts, shared with the activity log, and the
// request log has no filters of its own: its duration, query, request id and error code are dimensions too.
//
//   Time        range (15m 1h 6h 24h 7d 30d 90d 1y today yesterday thisMonth lastMonth) or from/to, tz (IANA, for
//               presets and day/month buckets), compare=previous|yearAgo or compareFrom/compareTo
//   Dimensions  FILTER_DIMS, named like the activity log's (actor, actorKind); a trailing * on a tag is a prefix
//               match; ms takes a range (ms=200..). LOG_ONLY_DIMS exist only in the request log.
//               TES-767: ip takes an address, a CIDR range or a prefix* (src/lib/ip-filter.ts, shared with the security
//               log), on the address as the request log stores it (settings.analytics.ip).
//   Paging      page (1-based), pageSize (default 50, max 500), sort, order=asc|desc
//
// Filters are never silently ignored: a view that can apply a filter only to part of the range (or not at all) lists
// it in `approximate` with the reason.
import { readPaging, pageInfo, MAX_PAGE_SIZE, type Paging } from '../lib/paging.ts' // TES-517
import { SepareError, badRequest } from '../lib/errors.ts'
import { SOURCES, TAG_RE } from './dims.ts'
import { likeEscape, LIKE_ESCAPE } from '../store/like.ts'
import { checkIpValue, ipMatches, ipSqlTerm } from '../lib/ip-filter.ts' // TES-767
import { NONE, filtersMatch, filtersOut as paramsOut, filtersSql, inRange, invalidFilterValue, numRange, parseCompare, parseFilters, parseTime, rangeHint, rangeSql, starPrefix, usedDims as used, type DimValues, type Filters, type SqlTerm } from '../lib/filters.ts'

export { NONE }
export type { DimValues }
export const FILTER_DIMS = ['project', 'dataset', 'group', 'actorKind', 'actor', 'source', 'origin', 'client', 'tag', 'method', 'route', 'status', 'type', 'tool', 'cache', 'firewall',
  'ms', 'fingerprint', 'requestId', 'error', 'ip', 'q'] as const
export type FilterDim = typeof FILTER_DIMS[number]
export type Dims = Filters<FilterDim>
/** Dimensions only the request log has (the rollups do not keep them): views over the rollups report them as approximate. */
export const LOG_ONLY_DIMS: readonly FilterDim[] = ['ms', 'fingerprint', 'requestId', 'error', 'ip', 'q']
/** The bucket of values past the cardinality cap. */
export const OTHER = '(other)'

export const ROUTE_GROUPS = ['query', 'documents', 'mutations', 'assets', 'mcp', 'forms', 'routing', 'schema', 'admin', 'auth', 'other'] as const
/** The kinds of actor a request has (the activity log knows more: system, automation, …). */
export const ACTOR_KINDS = ['anonymous', 'token', 'agent', 'user'] as const
export const METHODS = ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']
const CACHE_VALUES = ['hit', 'miss', 'bypass', '304']
/** Firewall filter values and their stored action ('' = allowed). */
export const FIREWALL: Record<string, string> = { allowed: '', blocked: 'block', limited: 'rate_limit', logged: 'log' }

function check(dim: FilterDim, v: string, ctx: { instance: boolean }): string {
  const bad = (allowed: string) => invalidFilterValue(dim, v, allowed)
  switch (dim) {
    case 'group': if (!(ROUTE_GROUPS as readonly string[]).includes(v)) throw bad(`group is one of ${ROUTE_GROUPS.join(', ')}`); return v
    case 'actorKind': if (!(ACTOR_KINDS as readonly string[]).includes(v)) throw bad(`actorKind is one of ${ACTOR_KINDS.join(', ')}`); return v
    case 'source': if (!(SOURCES as readonly string[]).includes(v)) throw bad(`source is one of ${SOURCES.join(', ')}`); return v
    case 'method': { const m = v.toUpperCase(); if (!METHODS.includes(m)) throw bad(`method is one of ${METHODS.join(', ')}`); return m }
    case 'status': return checkStatusValue(v)
    case 'ip': return checkIpValue(v)
    case 'cache': if (!CACHE_VALUES.includes(v)) throw bad(`cache is one of ${CACHE_VALUES.join(', ')}`); return v
    case 'firewall': if (!(v in FIREWALL)) throw bad(`firewall is one of ${Object.keys(FIREWALL).join(', ')}; not.firewall=allowed is every request the firewall acted on`); return v
    case 'tag': if (v !== NONE && v !== OTHER && !TAG_RE.test(v.endsWith('*') ? v.slice(0, -1) || 'x' : v)) throw bad('A tag is 1 to 75 letters, digits, ".", "_" or "-"; end it with * for a prefix match (tag=website.blog*)'); return v
    case 'ms': if (!numRange(v)) throw bad(rangeHint('ms', 'milliseconds')); return v
    case 'fingerprint': if (v !== NONE && !/^[a-f0-9]{16}$/.test(v)) throw bad('A query fingerprint is 16 hex characters (list them with GET …/analytics/queries)'); return v
    case 'error': if (v !== NONE && !/^[A-Za-z0-9_.-]{1,80}$/.test(v)) throw bad('An error code such as not_found or internal_error'); return v
    case 'project': if (!ctx.instance) throw new SepareError(400, 'bad_request', 'The project filter is only available on the instance analytics (/v1/instance/analytics/…)', { hint: 'Project analytics (/v1/projects/:pid/analytics/…) always cover that one project' }); return v === '-' ? '' : v
    case 'client': return v.toLowerCase()
    default: return v
  }
}

// TES-767: the status dimension, shared with the security log (src/security/filters.ts).
/** A status filter value: 2xx … 5xx, error (4xx and 5xx) or a status code. */
export function checkStatusValue(v: string): string {
  if (!/^(?:[1-5]xx|\d{3}|error)$/.test(v)) throw invalidFilterValue('status', v, 'status is 2xx, 3xx, 4xx, 5xx, error (4xx and 5xx) or a status code such as 404')
  return v
}
/** The SQL test of one status value. */
export function statusSql(col: string, x: string): SqlTerm {
  if (x === 'error') return { sql: `${col} >= 400`, nullSafe: true }
  const m = /^([1-5])xx$/.exec(x)
  if (m) return { sql: `(${col} >= ? AND ${col} < ?)`, args: [Number(m[1]) * 100, Number(m[1]) * 100 + 100], nullSafe: true }
  return { sql: `${col} = ?`, args: [Number(x)], nullSafe: true }
}
/** The same test as a predicate. */
export function statusMatches(status: unknown, x: string): boolean {
  const s = Number(status)
  if (x === 'error') return s >= 400
  const m = /^([1-5])xx$/.exec(x)
  return m ? Math.floor(s / 100) === Number(m[1]) : s === Number(x)
}

/**
 * The dimension filters of a query string. Unknown `not.` dimensions and invalid values are 400 bad_request with a
 * hint; a dataset outside the reader's scope is 403.
 */
export function parseDims(q: Record<string, string | undefined>, ctx: { instance: boolean; scope: string[] | null }): Dims {
  const out = parseFilters<FilterDim>(q, { dims: FILTER_DIMS, check: (dim, v) => check(dim, v, ctx) })
  if (ctx.scope && out.dataset) {
    const outside = out.dataset.in.filter((d) => !ctx.scope!.includes(d))
    if (outside.length) throw new SepareError(403, 'forbidden', `You cannot read dataset ${outside[0]}`, { details: { required: 'dataset scope' }, hint: `Your access covers ${ctx.scope.join(', ') || 'no datasets'}` })
  }
  return out
}

/** The filters as query parameters (`{ tag: ['website.*'], 'not.source': ['studio'] }`): what every response echoes. */
export function filtersOut(d: Dims): Record<string, string[]> {
  return paramsOut(d, FILTER_DIMS, (dim, v) => (dim === 'project' ? v || '-' : v)) // the instance's own requests have no project ("-")
}

/** True when the filters use nothing but the single-valued dataset, group and actorKind of the 0.31 rollups. */
export function legacyOnly(d: Dims): boolean {
  for (const [dim, v] of Object.entries(d) as [FilterDim, DimValues][]) {
    if (v.not.length || v.in.length > 1) return false
    if (dim !== 'dataset' && dim !== 'group' && dim !== 'actorKind') return false
  }
  return true
}

/** Dimensions in use (in or not). */
export const usedDims = (d: Dims): FilterDim[] => used(d)

// ------------------------------------------------------------------------------------------------ approximate
/** A filter a view could apply only to part of the range (or not at all); `section` names the part of a response it concerns. */
export interface Approximation { filter: string; reason: string; section?: string }
export class Approx {
  list: Approximation[] = []
  add(filter: string, reason: string, section?: string) {
    if (!this.list.some((x) => x.filter === filter && x.reason === reason && x.section === section)) this.list.push({ filter, reason, ...(section ? { section } : {}) })
  }
}

// ------------------------------------------------------------------------------------------------ SQL
/** Column names of the dimensions in a table; a dimension without a column cannot be applied there. */
export type ColumnMap = Partial<Record<FilterDim, string>>
const esc = likeEscape

/**
 * WHERE terms for the dimension filters on a table. `nullable` columns store a missing value as NULL (the request log),
 * the others as '' (rollups). Returns the dimensions it could not apply.
 */
export function dimSql(d: Dims, cols: ColumnMap, nullable: boolean): { w: string[]; a: (string | number)[]; skipped: FilterDim[] } {
  const empty = (c: string) => (nullable ? `(${c} IS NULL OR ${c} = '')` : `${c} = ''`)
  /** The dimensions that do not test their column for equality. */
  const term = (dim: FilterDim, col: string, x: string): SqlTerm | undefined => {
    if (dim === 'status') return statusSql(col, x)
    if (dim === 'ip') return ipSqlTerm(col, null, x)
    if (dim === 'cache') return x === '304' ? { sql: `${cols.status ?? 'status'} = ?`, args: [304], nullSafe: true } : undefined
    if (dim === 'firewall') { const s = FIREWALL[x]; return s === '' ? { sql: empty(col), nullSafe: true } : { sql: `${col} = ?`, args: [s] } }
    if (dim === 'type') return { sql: `(',' || coalesce(${col}, '') || ',') LIKE ? ${LIKE_ESCAPE}`, args: [`%,${esc(x)},%`], nullSafe: true }
    if (dim === 'ms') return rangeSql(col, numRange(x)!)
    if (dim === 'q') {
      const qc = col.split('|')
      return { sql: `(${qc.map((c) => `${c} LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`, args: qc.map(() => `%${esc(x)}%`), nullSafe: true }
    }
    const prefix = dim === 'tag' && x !== NONE ? starPrefix(x) : null
    if (prefix !== null) return { sql: `${col} LIKE ? ${LIKE_ESCAPE}`, args: [esc(prefix) + '%'] }
    return undefined
  }
  const r = filtersSql(d, usedDims(d), (dim) => (cols[dim] ? { col: cols[dim]!, term: (x) => term(dim, cols[dim]!, x) } : undefined), { nullable })
  return { w: r.w, a: r.a as (string | number)[], skipped: r.skipped }
}

/** The same filters as a predicate over request rows (the live stream). */
export function rowMatches(row: Record<string, unknown>, d: Dims): boolean {
  const val = (dim: FilterDim): unknown => {
    switch (dim) {
      case 'group': return row.group
      case 'type': return row.types
      default: return row[dim]
    }
  }
  const one = (dim: FilterDim, x: string): boolean => {
    const v = val(dim)
    if (dim === 'status') return statusMatches(row.status, x)
    if (dim === 'ip') return ipMatches(row.ip, x)
    if (dim === 'cache') return x === '304' ? row.status === 304 : row.cache === x
    if (dim === 'firewall') { const fw = (row.firewall as { action?: string } | null)?.action ?? ''; return fw === FIREWALL[x] }
    if (dim === 'type') return Array.isArray(v) && v.includes(x)
    if (dim === 'ms') return inRange(v, numRange(x)!)
    if (dim === 'project') return (row.project ?? '') === x
    if (dim === 'q') { const s = x.toLowerCase(); return [row.route, row.path, row.tag, row.error, row.errorMessage, row.actorLabel].some((y) => typeof y === 'string' && y.toLowerCase().includes(s)) }
    if (x === NONE) return v === null || v === undefined || v === ''
    if (dim === 'tag' && x.endsWith('*')) return typeof v === 'string' && v.startsWith(x.slice(0, -1))
    return v === x
  }
  return filtersMatch(d, one)
}

// ------------------------------------------------------------------------------------------------ time
export const RANGES: Record<string, number> = { '15m': 900, '1h': 3600, '6h': 21600, '24h': 86400, '7d': 7 * 86400, '30d': 30 * 86400, '90d': 90 * 86400, '1y': 365 * 86400 }
export const CALENDAR_RANGES = ['today', 'yesterday', 'thisMonth', 'lastMonth']
export const STEPS = [60, 300, 900, 3600, 21600, 86400]

const zones = new Map<string, Intl.DateTimeFormat>()
function zoneFormat(tz: string): Intl.DateTimeFormat {
  let f = zones.get(tz)
  if (!f) {
    try { f = new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }) } catch {
      throw new SepareError(400, 'bad_request', `Unknown time zone "${tz.slice(0, 60)}"`, { hint: 'Pass an IANA time zone such as Europe/Bratislava or America/New_York (default UTC)' })
    }
    if (zones.size > 200) zones.clear()
    zones.set(tz, f)
  }
  return f
}
/** Wall-clock parts of an instant in a time zone. */
function wall(ts: number, tz: string): { y: number; mo: number; d: number; h: number; mi: number; s: number } {
  const p: Record<string, number> = {}
  for (const x of zoneFormat(tz).formatToParts(new Date(ts))) if (x.type !== 'literal') p[x.type] = Number(x.value)
  return { y: p.year, mo: p.month, d: p.day, h: p.hour, mi: p.minute, s: p.second }
}
/** Seconds the zone is ahead of UTC at an instant. */
export function tzOffset(tz: string, ts: number): number {
  if (tz === 'UTC') return 0
  const w = wall(ts, tz)
  return Math.round((Date.UTC(w.y, w.mo - 1, w.d, w.h, w.mi, w.s) - Math.floor(ts / 1000) * 1000) / 1000)
}
/** The instant of a wall-clock time in a zone. */
function fromWall(tz: string, y: number, mo: number, d: number): number {
  const guess = Date.UTC(y, mo - 1, d)
  const t = guess - tzOffset(tz, guess) * 1000
  return guess - tzOffset(tz, t) * 1000
}
export function startOfDay(ts: number, tz: string): number { const w = wall(ts, tz); return fromWall(tz, w.y, w.mo, w.d) }
export function startOfMonth(ts: number, tz: string): number { const w = wall(ts, tz); return fromWall(tz, w.y, w.mo, 1) }
/** "2026-11" for the month an instant falls in, in a zone. */
export function monthKey(ts: number, tz: string): string { const w = wall(ts, tz); return `${w.y}-${String(w.mo).padStart(2, '0')}` }
export function dayKey(ts: number, tz: string): string { const w = wall(ts, tz); return `${w.y}-${String(w.mo).padStart(2, '0')}-${String(w.d).padStart(2, '0')}` }

export interface ResolvedRange { from: number; to: number; step: number; label: string; tz: string; compare?: { from: number; to: number; label: string } }

/**
 * `range` (default 24h; presets and calendar ranges in `tz`) or `from`/`to` (ISO or epoch ms); `interval` (seconds, one
 * of 60, 300, 900, 3600, 21600, 86400) overrides the chart step; `compare` adds the period to compare with.
 */
export function parseRange(q: Record<string, string | undefined>, now = Date.now()): ResolvedRange {
  const tz = q.tz || 'UTC'
  if (tz !== 'UTC') zoneFormat(tz)
  let from: number, to: number, label: string
  if (q.from || q.to) {
    to = q.to ? parseTime(q.to, 'to') : now
    from = q.from ? parseTime(q.from, 'from') : to - 86400_000
    label = 'custom'
  } else {
    label = q.range ?? '24h'
    if (RANGES[label]) { to = now; from = now - RANGES[label] * 1000 }
    else if (label === 'today') { from = startOfDay(now, tz); to = now }
    else if (label === 'yesterday') { to = startOfDay(now, tz); from = startOfDay(to - 1, tz) }
    else if (label === 'thisMonth') { from = startOfMonth(now, tz); to = now }
    else if (label === 'lastMonth') { to = startOfMonth(now, tz); from = startOfMonth(to - 1, tz) }
    else throw new SepareError(400, 'bad_request', `Unknown range "${label}"`, { hint: `Use one of ${[...Object.keys(RANGES), ...CALENDAR_RANGES].join(', ')}, or from/to` })
    if (!(from < to)) to = from + 60_000 // the first moments of a day or month
  }
  if (!(from < to)) throw badRequest('from must be before to')
  if (to - from > 400 * 86400_000) throw badRequest('The range can span at most 400 days')
  const span = (to - from) / 1000
  let step = span <= 3600 ? 60 : span <= 6 * 3600 ? 300 : span <= 2 * 86400 ? 900 : span <= 8 * 86400 ? 3600 : span <= 31 * 86400 ? 21600 : 86400
  if (q.interval) {
    const s = Number(q.interval)
    if (!STEPS.includes(s)) throw badRequest(`interval must be one of ${STEPS.join(', ')} (seconds)`)
    if (span / s > 2000) throw badRequest('Too many points: choose a longer interval or a shorter range')
    step = s
  }
  const r: ResolvedRange = { from, to, step, label, tz }
  const compare = parseCompare(q, from, to)
  if (compare) r.compare = compare
  return r
}

/** The previous period of the same length (overview change figures). */
export const previousOf = (r: ResolvedRange): ResolvedRange => ({ ...r, from: r.from - (r.to - r.from), to: r.from, compare: undefined })
/** The compare period as a range of its own (same step and zone). */
export const compareOf = (r: ResolvedRange): ResolvedRange | null => (r.compare ? { ...r, from: r.compare.from, to: r.compare.to, label: r.compare.label, compare: undefined } : null)

/** Bucket alignment offset in seconds: day and longer buckets start at midnight in the range's time zone. */
export const alignOffset = (r: ResolvedRange, step: number): number => (step >= 3600 && r.tz !== 'UTC' ? tzOffset(r.tz, r.from) : 0)

export function rangeOut(r: ResolvedRange, extra: Record<string, unknown> = {}) {
  return {
    from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString(), range: r.label, interval: r.step, tz: r.tz,
    ...(r.compare ? { compare: { from: new Date(r.compare.from).toISOString(), to: new Date(r.compare.to).toISOString(), range: r.compare.label } } : {}),
    ...extra,
  }
}

// ------------------------------------------------------------------------------------------------ paging
// TES-517: the one paging contract (src/lib/paging.ts); these names stay for the analytics, activity and trash routes.
export type { Paging }
export { MAX_PAGE_SIZE }

/** page, pageSize, sort (one of `sorts`) and order: readPaging with this module's option names. */
export function parsePaging(q: Record<string, string | undefined>, o: { sorts: readonly string[]; sort: string; order?: 'asc' | 'desc'; pageSize?: number }): Paging {
  return readPaging(q, { sorts: o.sorts, defaultSort: o.sort, defaultOrder: o.order, defaultPageSize: o.pageSize })
}

/** The paging envelope of a list. */
export const pageOut = pageInfo

/** Sort rows by a key (nulls last in both directions, ties by `tie` descending) and cut one page. */
export function sortPage<T>(rows: T[], p: Paging, key: (x: T) => number | string | null | undefined, tie?: (x: T) => number) {
  const dir = p.order === 'asc' ? 1 : -1
  const sorted = [...rows].sort((a, b) => {
    const x = key(a) ?? null, y = key(b) ?? null
    if (x === null && y === null) return tie ? tie(b) - tie(a) : 0
    if (x === null) return 1
    if (y === null) return -1
    const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number)
    return c * dir || (tie ? tie(b) - tie(a) : 0)
  })
  return { items: sorted.slice(p.offset, p.offset + p.pageSize), ...pageOut(p, rows.length), all: sorted }
}
