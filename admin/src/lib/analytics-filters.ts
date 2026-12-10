// 0.32 (TES-362, TES-363): analytics filters (periods, time zone, comparison, dimensions), number and time formatting
// in the chosen time zone, and the paged-list shape. Pure functions: the URL state hook is screens/analytics/shared.tsx.
import { formatBytes } from './format'

// ------------------------------------------------------------------------------------------------ periods
export type RangeKey = '15m' | '1h' | '6h' | '24h' | '7d' | '30d' | '90d' | '1y' | 'today' | 'yesterday' | 'thisMonth' | 'lastMonth'
export const RANGES: { id: RangeKey; label: string; short: string; kind: 'relative' | 'calendar' }[] = [
  { id: '15m', label: 'Last 15 minutes', short: '15m', kind: 'relative' },
  { id: '1h', label: 'Last hour', short: '1h', kind: 'relative' },
  { id: '6h', label: 'Last 6 hours', short: '6h', kind: 'relative' },
  { id: '24h', label: 'Last 24 hours', short: '24h', kind: 'relative' },
  { id: '7d', label: 'Last 7 days', short: '7d', kind: 'relative' },
  { id: '30d', label: 'Last 30 days', short: '30d', kind: 'relative' },
  { id: '90d', label: 'Last 90 days', short: '90d', kind: 'relative' },
  { id: '1y', label: 'Last 12 months', short: '1y', kind: 'relative' },
  { id: 'today', label: 'Today', short: 'Today', kind: 'calendar' },
  { id: 'yesterday', label: 'Yesterday', short: 'Yesterday', kind: 'calendar' },
  { id: 'thisMonth', label: 'This month', short: 'This month', kind: 'calendar' },
  { id: 'lastMonth', label: 'Last month', short: 'Last month', kind: 'calendar' },
]
export const DEFAULT_RANGE: RangeKey = '24h'
export type CompareMode = 'previous' | 'yearAgo'
export const COMPARE_LABEL: Record<CompareMode, string> = { previous: 'Previous period', yearAgo: 'Same period a year ago' }

// ------------------------------------------------------------------------------------------------ dimensions
export type Dim = 'project' | 'dataset' | 'source' | 'origin' | 'client' | 'tag' | 'route' | 'method' | 'status' | 'type' | 'group' | 'actorKind' | 'actor' | 'tool' | 'cache' | 'firewall'
export interface DimDef {
  id: Dim; label: string; plural: string; hint: string
  /** A closed set of values (no facet lookup needed). */
  values?: { value: string; label: string }[]
  /** Values are code (routes, tags, origins): monospace. */
  mono?: boolean
  /** A trailing * is a prefix match (tags). */
  prefix?: boolean
  /** Only on the instance-wide views. */
  instanceOnly?: boolean
  /** Requests can be grouped by it (rollups hold it for 13 months). */
  groupable?: boolean
}

export const SOURCES = ['studio', 'website', 'server', 'mcp', 'cli', 'plugin', 'scanner', 'other'] as const
export type Source = (typeof SOURCES)[number]
export const SOURCE_LABEL: Record<string, string> = { studio: 'Studio', website: 'Website', server: 'Server / SDK', mcp: 'MCP (agents)', cli: 'CLI', plugin: 'Plugins', scanner: 'Scanners', other: 'Other' }
export const SOURCE_HINT: Record<string, string> = {
  studio: 'The Studio itself (client separe-studio)', website: 'A browser on another origin (your website)', server: 'SDKs and server-side code without an Origin header',
  mcp: 'Agents through the /mcp endpoint', cli: 'The separe CLI', plugin: 'Plugins and automations inside the server',
  scanner: 'Probes for secret files and scripts (.env, .git/, *.php), and anonymous requests for addresses Separe never serves', other: 'Everything else',
}
/**
 * Sources every view leaves out until someone shows them (`<source>=show` in the URL): the Studio's own requests (0.32)
 * and scanner traffic (TES-764), so the views and the Errors filter are about websites, apps and agents. An explicit
 * source filter that names one of them always wins.
 */
export const HIDDEN_SOURCES = ['studio', 'scanner'] as const
export type HiddenSource = (typeof HIDDEN_SOURCES)[number]
export const GROUP_LABEL: Record<string, string> = {
  query: 'Queries', documents: 'Documents', mutations: 'Writes', assets: 'Images & files', mcp: 'MCP (agents)', forms: 'Forms', routing: 'Routing', schema: 'Schema', admin: 'Management API', auth: 'Sign-in', other: 'Other',
}
/** TES-517 (B17): analytics names the actor like the activity log: actor (who) and actorKind. */
export const ACTOR_KIND_LABEL: Record<string, string> = { anonymous: 'Anonymous (websites)', token: 'API tokens', agent: 'Agents (MCP)', user: 'Studio users' }
const opts = (r: Record<string, string>) => Object.entries(r).map(([value, label]) => ({ value, label }))

export const DIMS: DimDef[] = [
  { id: 'source', label: 'Source', plural: 'Sources', hint: 'What sent the request: Studio, website, server, MCP, CLI, a plugin or a scanner', values: opts(SOURCE_LABEL), groupable: true },
  { id: 'origin', label: 'Origin', plural: 'Origins', hint: 'The site the browser request came from (Origin or Referer, without the path)', mono: true, groupable: true },
  { id: 'client', label: 'Client', plural: 'Clients', hint: 'X-Separe-Client, the MCP client, or the browser / tool family', mono: true, groupable: true },
  { id: 'tag', label: 'Tag', plural: 'Tags', hint: 'The request tag (?tag= or X-Separe-Tag); end with * for a prefix: website.blog*', mono: true, prefix: true, groupable: true },
  { id: 'route', label: 'Endpoint', plural: 'Endpoints', hint: 'The route template, e.g. /v1/data/query/:dataset', mono: true, groupable: true },
  { id: 'method', label: 'Method', plural: 'Methods', hint: 'HTTP method', values: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'HEAD', 'OPTIONS'].map((m) => ({ value: m, label: m })), mono: true, groupable: true },
  { id: 'status', label: 'Status', plural: 'Statuses', hint: 'A status class (2xx, 4xx, …) or an exact code', values: [{ value: '2xx', label: '2xx success' }, { value: '3xx', label: '3xx redirect / not modified' }, { value: '4xx', label: '4xx client error' }, { value: '5xx', label: '5xx server error' }], mono: true, groupable: true },
  { id: 'type', label: 'Document type', plural: 'Document types', hint: 'Document types a query read or a request wrote', mono: true, groupable: true },
  { id: 'dataset', label: 'Dataset', plural: 'Datasets', hint: 'The dataset the request addressed', mono: true, groupable: true },
  { id: 'group', label: 'Route group', plural: 'Route groups', hint: 'Queries, documents, writes, assets, MCP, …', values: opts(GROUP_LABEL), groupable: true },
  { id: 'actorKind', label: 'Actor kind', plural: 'Actor kinds', hint: 'Anonymous, API token, agent or Studio user', values: opts(ACTOR_KIND_LABEL), groupable: true },
  { id: 'actor', label: 'Who', plural: 'Who', hint: 'One user, token or agent credential (its id)', mono: true, groupable: true },
  { id: 'tool', label: 'MCP tool', plural: 'MCP tools', hint: 'The MCP tool an agent called', mono: true, groupable: true },
  { id: 'cache', label: 'Cache', plural: 'Cache results', hint: 'Query cache result', values: [{ value: 'hit', label: 'Hit' }, { value: 'miss', label: 'Miss' }, { value: 'bypass', label: 'Bypass' }, { value: '304', label: '304 Not modified' }], groupable: true },
  { id: 'firewall', label: 'Firewall', plural: 'Firewall actions', hint: 'What the firewall did with the request', values: [{ value: 'allowed', label: 'Allowed' }, { value: 'blocked', label: 'Blocked' }, { value: 'limited', label: 'Rate-limited' }, { value: 'logged', label: 'Logged only' }], groupable: true },
  { id: 'project', label: 'Project', plural: 'Projects', hint: 'One project, or "-" for instance traffic (sign-in, project lists)', mono: true, instanceOnly: true, groupable: true },
]
export const DIM: Record<Dim, DimDef> = Object.fromEntries(DIMS.map((d) => [d.id, d])) as Record<Dim, DimDef>
export const isDim = (k: string): k is Dim => k in DIM
/** A value as people read it: "Studio" for source=studio, "Queries" for group=query. */
export const dimValueLabel = (dim: Dim, value: string) => DIM[dim]?.values?.find((v) => v.value === value)?.label ?? (value === '' ? '(none)' : value)

// ------------------------------------------------------------------------------------------------ filter state
export interface DimFilter { in: string[]; not: string[] }
export interface AnalyticsFilters {
  /** A preset, or null for a custom from/to. */
  range: RangeKey | null
  from?: string
  to?: string
  /** IANA zone for presets, day and month buckets, and every time shown. */
  tz: string
  compare?: CompareMode
  dims: Partial<Record<Dim, DimFilter>>
  /** Text in the path, route, tag or error. */
  q?: string
  /** Shorthands: the only included dataset / project (detail pages, playground links). */
  dataset?: string
  project?: string
  /** The default-hidden sources shown anyway (`studio=show`, `scanner=show` in the URL; HIDDEN_SOURCES). */
  shown: HiddenSource[]
}
/** Parameters of an analytics API call (filters plus paging and view options). */
export type ApiQuery = Record<string, string | number | undefined>

export const browserTz = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' } catch { return 'UTC' } })()
const split = (v: string | null) => (v ? v.split(',').map((x) => x.trim()).filter((x, i, a) => x !== '' && a.indexOf(x) === i) : [])

/** URL parameters that are not filters (paging, view options, the selected row). */
export const VIEW_PARAMS = new Set(['page', 'pageSize', 'sort', 'order', 'sel', 'metrics', 'groupBy', 'interval', 'chart', 'live', 'section', 'failing', 'searchIn', 'months'])
/**
 * Dimensions only the request log has (Requests, as a log or live): duration (a range, ms=200..), error code, request id,
 * query fingerprint and (TES-767) the client address (ip=203.0.113.7, a range 203.0.113.0/24 or a prefix 203.0.113.*).
 * The same grammar as every other dimension; the rollups behind the other tabs do not keep them.
 */
export const REQUEST_DIMS = ['ms', 'error', 'requestId', 'fingerprint', 'ip'] as const
export type RequestDim = (typeof REQUEST_DIMS)[number]

/** Filters from the URL. */
export function readFilters(params: URLSearchParams): AnalyticsFilters {
  const r = params.get('range')
  const from = params.get('from') || undefined, to = params.get('to') || undefined
  const range = RANGES.some((x) => x.id === r) ? (r as RangeKey) : from ? null : DEFAULT_RANGE
  const cmp = params.get('compare')
  const dims: AnalyticsFilters['dims'] = {}
  for (const d of DIMS) {
    const inc = split(params.get(d.id)), exc = split(params.get(`not.${d.id}`))
    if (inc.length || exc.length) dims[d.id] = { in: inc, not: exc }
  }
  const one = (d: Dim) => (dims[d]?.in.length === 1 ? dims[d]!.in[0] : undefined)
  return { range, from: range ? undefined : from, to: range ? undefined : to, tz: params.get('tz') || browserTz, compare: cmp === 'previous' || cmp === 'yearAgo' ? cmp : undefined, dims, q: params.get('q') || undefined, dataset: one('dataset'), project: one('project'), shown: HIDDEN_SOURCES.filter((h) => params.get(h) === 'show') }
}

/** The sources these filters leave out by default (not shown with `<source>=show`, not named by a source filter). */
export const hiddenSources = (f: AnalyticsFilters): HiddenSource[] => HIDDEN_SOURCES.filter((h) => !f.shown.includes(h) && !f.dims.source?.in.includes(h))

/** The API parameters of the filters (every analytics endpoint takes the same ones). */
export function filterQuery(f: AnalyticsFilters, opts: { instance?: boolean; /** ignore the default hidden sources (one request's page, usage) */ withHidden?: boolean } = {}): ApiQuery {
  const out: ApiQuery = f.range ? { range: f.range } : { from: f.from, to: f.to }
  out.tz = f.tz
  if (f.compare) out.compare = f.compare
  const hide: string[] = opts.withHidden ? [] : hiddenSources(f)
  for (const d of DIMS) {
    if (d.instanceOnly && !opts.instance) continue
    const v = f.dims[d.id]
    const not = d.id === 'source' && hide.length ? [...new Set([...(v?.not ?? []), ...hide])] : v?.not ?? []
    if (v?.in.length) out[d.id] = v.in.join(',')
    if (not.length) out[`not.${d.id}`] = not.join(',')
  }
  if (f.q) out.q = f.q
  return out
}

/** The request log's own dimensions from the URL (duration, error code, request id, query fingerprint; also with not.). */
export function requestExtras(params: URLSearchParams): ApiQuery {
  const out: ApiQuery = {}
  for (const k of REQUEST_DIMS) for (const key of [k, `not.${k}`]) { const v = params.get(key); if (v) out[key] = v }
  return out
}
/** The URL keys of the request log's own dimensions (to drop them when leaving Requests). */
export const REQUEST_DIM_KEYS: string[] = REQUEST_DIMS.flatMap((k) => [k, `not.${k}`])
/** A duration range as people read it: "≥ 200 ms", "≤ 50 ms", "100–500 ms", "≥ 1 s" (whole tenths of a second read in s). */
export function fmtMsRange(v: string): string {
  const m = /^(\d+(?:\.\d+)?)?\.\.(\d+(?:\.\d+)?)?$/.exec(v)
  if (!m) return v
  const secs = [m[1], m[2]].every((x) => !x || (Number(x) >= 1000 && Number(x) % 100 === 0))
  const n = (x: string) => (secs ? String(Number(x) / 1000) : x)
  const unit = secs ? 's' : 'ms'
  return m[1] && m[2] ? `${n(m[1])}–${n(m[2])} ${unit}` : m[1] ? `≥ ${n(m[1])} ${unit}` : `≤ ${n(m[2])} ${unit}`
}

/** How many dimension values the filters hold (for "Clear all"). */
export const activeFilterCount = (f: AnalyticsFilters) => Object.values(f.dims).reduce((n, v) => n + (v?.in.length ?? 0) + (v?.not.length ?? 0), 0) + (f.q ? 1 : 0)

// ------------------------------------------------------------------------------------------------ time zone
let TZ = browserTz
/** The analytics page sets the zone its filters chose; every formatter below uses it. */
export function setDisplayTz(tz: string) { TZ = validTz(tz) ? tz : browserTz }
export const displayTz = () => TZ
export function validTz(tz: string): boolean { try { new Intl.DateTimeFormat('en', { timeZone: tz }); return true } catch { return false } }
/** Every zone the browser knows (for the picker), with UTC first. */
export function allZones(): string[] {
  try { return ['UTC', ...(Intl as unknown as { supportedValuesOf(k: string): string[] }).supportedValuesOf('timeZone').filter((z) => z !== 'UTC')] } catch { return ['UTC', browserTz] }
}
/** Short zone name at a moment: "CET", "GMT+1", "UTC". */
export function tzShort(tz = TZ, at = new Date()): string {
  if (tz === 'UTC') return 'UTC'
  try { return new Intl.DateTimeFormat('en', { timeZone: tz, timeZoneName: 'short' }).formatToParts(at).find((p) => p.type === 'timeZoneName')?.value ?? tz } catch { return tz }
}
/** Offset of a zone at a UTC instant, in minutes. */
function offsetMin(tz: string, utc: number): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' }).formatToParts(new Date(utc)).map((x) => [x.type, x.value]))
  return (Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour % 24, +p.minute, +p.second) - Math.floor(utc / 1000) * 1000) / 60000
}
/** A wall-clock time ("2026-11-13T09:30") in a zone → epoch ms. */
export function zonedToUtc(local: string, tz = TZ): number {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2}))?/.exec(local)
  if (!m) return NaN
  const guess = Date.UTC(+m[1], +m[2] - 1, +m[3], +(m[4] ?? 0), +(m[5] ?? 0))
  const first = guess - offsetMin(tz, guess) * 60000
  return guess - offsetMin(tz, first) * 60000
}
/** Epoch ms → wall-clock "YYYY-MM-DDTHH:mm" in a zone (for datetime inputs). */
export function utcToZoned(ms: number, tz = TZ): string {
  const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }).formatToParts(new Date(ms)).map((x) => [x.type, x.value]))
  return `${p.year}-${p.month}-${p.day}T${String(+p.hour % 24).padStart(2, '0')}:${p.minute}`
}

// ------------------------------------------------------------------------------------------------ formatting
const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 1 })
const cf = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
export const fmtCount = (n: number | null | undefined) => (n == null ? '–' : n >= 10_000 ? cf.format(n) : Math.round(n).toLocaleString('en'))
export const fmtExact = (n: number | null | undefined) => (n == null ? '–' : n.toLocaleString('en'))
export const fmtMs = (ms: number | null | undefined) => (ms == null ? '–' : ms >= 1000 ? `${nf.format(ms / 1000)} s` : ms >= 10 ? `${Math.round(ms)} ms` : `${nf.format(ms)} ms`)
export const fmtPct = (r: number | null | undefined, digits = 1) => (r == null ? '–' : `${(r * 100).toFixed(r > 0 && r < 0.001 ? 2 : digits).replace(/\.0+$/, '')}%`)
export const fmtRate = (n: number | null | undefined) => (n == null ? '–' : n >= 100 ? `${Math.round(n)}/s` : `${nf.format(n)}/s`)
/** Binary units like every size in the Studio, with the '–' of the other analytics formats. */
export const fmtBytes = (n: number | null | undefined) => (n == null ? '–' : formatBytes(n))
const dt = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat('en', { timeZone: TZ, hourCycle: 'h23', ...o })
/** Axis / tooltip label for a bucket, by the bucket size (seconds), in the display zone. */
export function fmtTime(t: number, interval: number, long = false): string {
  const d = new Date(t)
  if (interval >= 28 * 86400) return dt({ month: 'short', year: 'numeric' }).format(d)
  if (interval >= 86400) return dt({ month: 'short', day: 'numeric', ...(long ? { year: 'numeric', weekday: 'short' } : {}) }).format(d)
  if (interval >= 3600 && (long || interval >= 21600)) return dt({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d)
  return long ? dt({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }).format(d) : dt({ hour: '2-digit', minute: '2-digit' }).format(d)
}
/** Day of a time in the display zone (for day ticks and separators). */
export const dayOf = (t: number | string) => dt({ year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(t))
/** "Nov 13, 14:03:22" in the display zone (list rows); seconds when `seconds`. */
export const fmtDateTime = (iso: string | number, seconds = true) => dt({ month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', ...(seconds ? { second: '2-digit' } : {}) }).format(new Date(iso))
/** "14:03:22" in the display zone. */
export const fmtClock = (iso: string | number) => dt({ hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(new Date(iso))
/** "Nov 13, 2026, 14:03:22.481 CET": a moment in full, in the display zone. */
export function fmtFull(iso: string | number): string {
  const d = new Date(iso)
  return `${dt({ month: 'short', day: 'numeric', year: 'numeric' }).format(d)}, ${dt({ hour: '2-digit', minute: '2-digit', second: '2-digit' }).format(d)}.${String(d.getUTCMilliseconds()).padStart(3, '0')} ${tzShort(TZ, d)}`
}
/** "Nov 2026" for a month key "2026-11". */
export const fmtMonth = (key: string, long = false) => {
  const [y, m] = key.split('-').map(Number)
  return new Date(Date.UTC(y, (m || 1) - 1, 15)).toLocaleDateString('en', { month: long ? 'long' : 'short', year: 'numeric', timeZone: 'UTC' })
}

// ------------------------------------------------------------------------------------------------ paged lists
export interface Approximate { filter: string; reason: string }
export interface Paged<T> {
  items: T[]; page: number; pageSize: number; total: number; pages: number; sort?: string; order?: 'asc' | 'desc'
  /** Filters applied to only part of the range (e.g. a dimension past the request log's retention). */
  approximate?: Approximate[]
}
/**
 * The paged shape from a list response. Servers before 0.32 answered `{ routes: [...] }` without paging: the list is
 * then paged here, so the Studio works against either.
 */
export function toPaged<T>(raw: Record<string, unknown>, legacyKey: string, q: { page?: number; pageSize?: number }): Paged<T> {
  const page = q.page ?? 1, pageSize = q.pageSize ?? 50
  if (Array.isArray(raw.items)) {
    const total = typeof raw.total === 'number' ? raw.total : raw.items.length
    return { ...(raw as object), items: raw.items as T[], page: (raw.page as number) ?? page, pageSize: (raw.pageSize as number) ?? pageSize, total, pages: (raw.pages as number) ?? Math.max(1, Math.ceil(total / pageSize)) } as Paged<T>
  }
  const all = (Array.isArray(raw[legacyKey]) ? raw[legacyKey] : []) as T[]
  const total = typeof raw.total === 'number' && raw.total > all.length ? all.length : all.length
  return { ...(raw as object), items: all.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total, pages: Math.max(1, Math.ceil(total / pageSize)) } as Paged<T>
}
