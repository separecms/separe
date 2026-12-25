// WS-N: analytics API client and types (GET /v1/projects/:pid/analytics/* and, WS-A, the instance-wide /v1/instance/analytics/*).
// 0.32 (TES-362, TES-363): filters on every dimension (comma = OR, not.<dim> excludes), any period with a time zone and
// a comparison, paged lists, facets, explore, live (SSE), usage and exports.
import type { AssetKind } from '@separecms/media-kinds'
import { api } from './api'
export * from './analytics-filters'
import { fmtBytes, fmtCount, fmtMs, fmtPct, toPaged, type ApiQuery, type Approximate, type Paged } from './analytics-filters'

export interface Totals {
  requests: number; s2: number; s3: number; s4: number; s5: number; errorRate: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; maxMs: number | null
  bytes: number; cacheHitRatio: number | null; cacheHits: number; cacheMisses: number; notModified: number; blocked: number; rateLimited: number; logged: number
}
export interface RangeInfo {
  from: string; to: string; range: string; interval: number; resolution?: 'minute' | 'hour' | 'day' | 'month'; statsResolution?: 'minute' | 'hour'
  /** 0.32: the comparison period, when `compare` was asked. */
  compare?: { from: string; to: string; mode?: string } | null
  tz?: string
}
/** 0.32: what every analytics response carries besides its data. */
export interface ResponseMeta { range?: RangeInfo; filters?: Record<string, unknown>; resolution?: string; approximate?: Approximate[]; /** TES-766: the slow threshold that applies (ms) */ slowQueryMs?: number }
export interface Breakdown { key: string; requests: number; errors: number; s5: number; avgMs: number | null; p50: number | null; p95: number | null; bytes: number; cacheHitRatio: number | null }
export interface RouteStat { method: string; route: string; group: string; requests: number; errors: number; serverErrors: number; errorRate: number | null; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; maxMs: number | null; totalMs: number | null; bytes: number; avgBytes: number; cacheHitRatio: number | null }
export interface QueryStat {
  fingerprint: string; project: string; text: string; sample: string; params: unknown; datasets: string[]; count: number; errors: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null
  maxMs: number | null; totalMs: number | null; avgBytes: number; cacheHitRatio: number | null; cacheHits: number; cacheMisses: number; uncached: number; firstSeen: string | null; lastSeen: string | null; actors: number
  /** TES-367: with a search, whether the query text matched (false: the fingerprint or one of its requests did). */
  textMatch?: boolean
}
export interface QuerySlim { fingerprint: string; text: string; count: number; avgMs: number | null; p95: number | null; totalMs: number | null; cacheHitRatio: number | null; errors: number; share?: number | null }
export interface Insight { level: 'info' | 'warning' | 'critical'; code: string; message: string; hint?: string; link?: { tab: string; params?: Record<string, string> } }
export type AlertMetric = 'error_rate' | 'p95' | 'server_errors'
export interface AlertRule { id: string; metric: AlertMetric; threshold: number; windowMinutes?: number; minRequests?: number; cooldownMinutes?: number; group?: string; dataset?: string; label?: string; enabled?: boolean }
export interface AlertSettings { rules: AlertRule[]; email: string[]; webhooks: string[] }
export interface Settings {
  enabled: boolean; sampleRate: number; retentionDays: number; logParams: boolean; slowQueryMs: number; alerts: AlertSettings
  /** TES-485: reads (GET, HEAD, queries) and agents' requests in the raw request log (default true). */
  logReads?: boolean; logAgents?: boolean
}
export interface AlertStatus {
  id: string; label: string; metric: AlertMetric; threshold: number; windowMinutes: number; minRequests: number; cooldownMinutes: number; group: string | null; dataset: string | null; enabled: boolean
  state: 'ok' | 'firing' | 'disabled' | 'unknown'; value: number | null; since: string | null; checkedAt: string | null; notifiedAt: string | null
  project?: string; projectName?: string
}
export interface AlertEvent { id: number; time: string; project: string; projectName?: string | null; rule: string; label: string; metric: AlertMetric; kind: 'fired' | 'resolved'; value: number | null; threshold: number; windowMinutes: number; notified: { email?: number; emailFailed?: number; webhooks?: number; suppressed?: string } | null }
export interface AlertsReport { range: RangeInfo; rules?: AlertStatus[]; firing: AlertStatus[]; items: AlertEvent[]; channels?: { email: string[]; webhooks: { id: string; name: string | null; enabled: boolean; missing?: boolean }[] } | null; evaluatedEveryMs?: number }
export interface ProjectBreakdown extends Breakdown { name: string | null }
export interface Overview {
  range: RangeInfo; settings: Settings; totals: Totals; previous: Totals; change: { requests: number | null; p95: number | null; errorRate: number | null }
  statusMix: Record<'2xx' | '3xx' | '4xx' | '5xx', number>; groups: Breakdown[]; actorKinds: Breakdown[]; datasets: Breakdown[]
  routes: { top: RouteStat[]; slowest: RouteStat[]; failing: RouteStat[] }
  queries: { distinct: number; executions: number; totalMs: number | null; top: QuerySlim[]; slowest: QuerySlim[]; expensive: QuerySlim[] }
  agents: { calls: number; errors: number; denied: number; approvals: number; tools: AgentTool[] }
  firewall: { blocked: number; rateLimited: number; logged: number; website: { blocked: number; rateLimited: number }; topRules: { rule: string; action: string; source: string; count: number }[] }
  insights: Insight[]
  alerts?: { firing: AlertStatus[]; recent: AlertEvent[] }
  /** Instance overview only: one row per project ('' = instance-level traffic). */
  projects?: ProjectBreakdown[]
}
export interface Point { t: number; requests: number; s2: number; s3: number; s4: number; s5: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; bytes: number; cacheHitRatio: number | null; notModified: number; blocked: number; rateLimited: number }
export interface RequestRow {
  id: number; time: string; project: string; dataset: string | null; method: string; route: string; group: string; status: number; ms: number; bytes: number | null; cache: string | null
  actorKind: string; actor: string | null; actorLabel: string | null; tool: string | null; firewall: { action: string; rule: string | null } | null; ip: string | null; userAgent: string | null
  fingerprint: string | null; params: unknown; error: string | null
  /** TES-357: request id (X-Request-Id), actual path and query string (secrets redacted), referer origin, request size, error message, 5xx error id. */
  requestId?: string | null; path?: string | null; query?: string | null; referer?: string | null; requestBytes?: number | null; errorMessage?: string | null; errorId?: string | null
  /** 0.32 (TES-361): request tag, client (name/major), origin, source and the document types it touched. */
  tag?: string | null; client?: string | null; origin?: string | null; source?: string | null; types?: string[] | null
}
export interface AgentTool { tool: string; calls: number; errors: number; denied: number; approvals: number; avgMs: number | null; credentials: number }
// TES-358: one query in depth (GET …/analytics/queries/:fingerprint, MCP list_analytics_queries { fingerprint }).
export type QuerySortKey = 'count' | 'errors' | 'errorRate' | 'p50' | 'p95' | 'max' | 'avg' | 'size' | 'cache' | 'expensive' | 'recent' | 'slowest'
export interface Recommendation { code: string; level: 'critical' | 'warning' | 'info'; title: string; detail: string; fix: string; example?: string }
export interface QueryNumbers { count: number; errors: number; errorRate: number; p50: number | null; p95: number | null; maxMs: number | null; avgMs: number | null; avgBytes: number; cacheHitRatio: number | null; totalMs: number | null }
export interface QueryDetail {
  range: RangeInfo; slowQueryMs: number
  query: QueryStat & { projects: string[]; errorRate: number; share: number | null; formatted: string; formattedText: string }
  params: { name: string; value: unknown; logged: boolean; redacted: boolean }[]
  previous: QueryNumbers | null
  change: { count: number | null; errorRate: number | null; p50: number | null; p95: number | null; avgBytes: number | null; cacheHitRatio: number | null }
  series: { t: number; count: number; ok: number; errors: number; avgMs: number | null; p50: number | null; p95: number | null; maxMs: number | null; cacheHitRatio: number | null }[]
  /** Who ran the query: actor id (null for anonymous) and actorKind, like activity events. */
  actors: { actor: string | null; actorKind: string; label: string | null; count: number; errors: number | null; avgMs: number | null; lastSeen: string; share: number | null }[]
  /** False when the actors are the all-time list (hours recorded before 0.31). */
  actorsInRange: boolean
  actorKinds: { actorKind: string; count: number; share: number | null }[]
  datasets: { dataset: string; count: number; errors: number; avgMs: number | null; p50: number | null; p95: number | null; avgBytes: number; cacheHitRatio: number | null }[]
  /** Instance view only. */
  projects?: { project: string; name: string | null; count: number; errors: number; avgMs: number | null; p50: number | null; p95: number | null; avgBytes: number; cacheHitRatio: number | null }[]
  cache: { hits: number; misses: number; uncached: number; errors: number; hitRatio: number | null; sampled: number; notModified: number }
  sizes: { sampled: number; avgBytes: number; maxBytes: number | null; buckets: { label: string; from: number; to: number | null; count: number }[] }
  errors: { code: string; status: number | null; message: string | null; hint: string | null; count: number; lastSeen: string }[]
  recent: RequestRow[]
  recommendations: Recommendation[]
  /** 0.32: where the runs came from, by endpoint, origin, client, tag and source. */
  sources?: Partial<Record<'route' | 'origin' | 'client' | 'tag' | 'source', { value: string; count: number; errors?: number; share?: number | null }[]>>
}
export interface SettingsInfo {
  settings: Settings; stored: Partial<Settings>; defaults: Settings
  instance: { enabled: boolean; minuteDays: number; hourDays: number; maxLogRate: number; flushMs: number; minuteStatsHours: number; alertMs: number; emailDelivers: boolean }
  webhooks: { id: string; name: string; enabled: boolean }[]
  storage: {
    rows: Record<string, number>; oldestRequest: string | null
    /** An erase of the project is not finished. */
    erasing?: boolean
    /** Requests are complete from `completeSince` on; `limitedBy: size`: older ones went because of the server's size limit. */
    log?: { bytes: number; completeSince: string | null; limitedBy: 'size' | 'retention' }
  } | null
  /** The database of the analytics; `storage` is null while it does not answer. */
  engine?: 'sqlite' | 'postgres'
  /** TES-485: what the instance allows (settings above it are disabled). */
  limits?: { maxRetentionDays: number; logParams: boolean; maxLogGb?: number }
  /** TES-823: how the request log keeps addresses: the project's client details policy. */
  ip?: { mode: 'truncated' | 'hashed' | 'none'; follows: 'client_details' }
  /** TES-298: the project's email delivery (alert emails use the project's email settings). */
  emailStatus?: AlertEmailStatus
}
export interface AlertEmailStatus { mode: 'delivers' | 'sandbox' | 'failing' | 'not_configured' | 'dev_inbox' | 'log' | 'memory'; ok: boolean; provider: string; inherited: boolean; sandbox: string[] | null; message: string; hint: string | null }
export interface EraseResult { dryRun?: boolean; erased?: boolean; /** A large erase goes on after the answer. */ erasing?: boolean; projectId: string; rows: Record<string, number>; total: number; oldestRequest?: string | null }
export interface TestAlertResult { email: { to: string; ok: boolean; error?: string }[]; webhooks: { id: string; queued: boolean; reason?: string }[]; emailDelivers: boolean; emailStatus?: AlertEmailStatus }

export const analyticsKeys = {
  /** `scope` is a project id, or "instance" for the instance-wide views. */
  all: (scope: string) => ['analytics', scope] as const,
  of: (scope: string, what: string, args: unknown) => ['analytics', scope, what, args] as const,
}

// ------------------------------------------------------------------------------------------------ 0.32 views
export interface Facet { value: string; /** display name (a project's name) */ label?: string; count: number; errors?: number; share?: number | null; p95?: number | null }
export type MetricId = 'requests' | 'errors' | 'errorRate' | 'p50' | 'p95' | 'maxMs' | 'bytes' | 'cacheHitRatio'
export const METRICS: { id: MetricId; label: string; short: string; kind: 'count' | 'ratio' | 'ms' | 'bytes'; better: 'up' | 'down' | null; hint: string }[] = [
  { id: 'requests', label: 'Requests', short: 'Requests', kind: 'count', better: null, hint: 'Number of requests' },
  { id: 'errors', label: 'Errors (4xx + 5xx)', short: 'Errors', kind: 'count', better: 'down', hint: 'Responses with a 4xx or 5xx status' },
  { id: 'errorRate', label: 'Error rate', short: 'Error rate', kind: 'ratio', better: 'down', hint: 'Share of requests that failed' },
  { id: 'p50', label: 'p50 latency', short: 'p50', kind: 'ms', better: 'down', hint: 'Median response time' },
  { id: 'p95', label: 'p95 latency', short: 'p95', kind: 'ms', better: 'down', hint: 'One request in twenty takes this long or longer' },
  { id: 'maxMs', label: 'Slowest request', short: 'Max', kind: 'ms', better: 'down', hint: 'The longest response time' }, // TES-766
  { id: 'bytes', label: 'Data sent', short: 'Data', kind: 'bytes', better: null, hint: 'Response bytes' },
  { id: 'cacheHitRatio', label: 'Cache hit ratio', short: 'Cache hits', kind: 'ratio', better: 'up', hint: 'Share of queries answered from the query cache' },
]
export const METRIC: Record<MetricId, (typeof METRICS)[number]> = Object.fromEntries(METRICS.map((m) => [m.id, m])) as Record<MetricId, (typeof METRICS)[number]>
export type MetricValues = Partial<Record<MetricId, number | null>>
/** A metric's value in its unit. */
export function fmtMetric(id: MetricId, v: number | null | undefined): string {
  const k = METRIC[id]?.kind
  return k === 'ratio' ? fmtPct(v) : k === 'ms' ? fmtMs(v) : k === 'bytes' ? fmtBytes(v) : fmtCount(v)
}
/** One row of an explore table: the group's dimension values and the metrics. */
export interface ExploreRow extends MetricValues { group: Record<string, string>; /** display names (project names) */ labels?: Record<string, string>; key: string; compare?: MetricValues }
/** One time bucket: per series key (a group, or "total"), the metrics. */
export interface ExplorePoint { t: number; values: Record<string, MetricValues> }
export interface Explore extends ResponseMeta {
  groupBy: string[]; metrics: MetricId[]; interval: number
  /** Series keys in display order (the largest groups first), with the group's dimension values. */
  seriesKeys: { key: string; group: Record<string, string>; /** the groups past the largest ones, summed */ other?: boolean }[]
  points: ExplorePoint[]
  /** The comparison period's buckets, aligned to `points` by index. */
  comparePoints?: ExplorePoint[]
  table: Paged<ExploreRow>
  totals?: MetricValues
  compareTotals?: MetricValues
}
export interface UsageMonth { month: string; requests: number; bySource: Record<string, number>; cachedShare: number | null; bytes: number; mcpCalls: number; current?: boolean }
export interface UsageDataset { dataset: string; documents: number | null; assets: number | null; assetBytes: number | null; date?: string }
export interface Usage extends ResponseMeta { months: UsageMonth[]; datasets: UsageDataset[]; snapshotAt?: string | null }
/** TES-983: the numbers of a media file, a website or a whole period (GET …/analytics/media). */
export interface MediaCounts { requests: number; bytes: number; downloads: number; errors: number; notModified: number; plays: number }
export type MediaListId = 'files' | 'large' | 'missing' | 'origins'
export interface MediaAsset { _id: string; _type: string; name: string; kind: AssetKind; mimeType: string | null; extension: string | null; size: number; url: string | null; metadata?: { dimensions?: { width: number; height: number; aspectRatio: number } | null; thumbnail?: { url: string } | null; frames?: number } }
export interface MediaRow extends MediaCounts {
  share: number; lastDay?: string; dataset?: string | null
  /** files and large */ asset?: MediaAsset; large?: { requests: number; bytes: number }
  /** missing */ address?: string
  /** origins: the website; `known`: named in the project's settings (null: the project names none) */ origin?: string; known?: boolean | null; files?: number
  /** the websites that ask most for the file or the address */ origins?: { origin: string; requests: number }[]
}
export interface MediaReport extends ResponseMeta {
  days: { from: string; to: string }; since: string | null; recording: boolean; mediaHost: string | null
  totals: MediaCounts & { files: number }
  previous: (MediaCounts & { change: Record<'requests' | 'bytes' | 'downloads' | 'errors', number | null> }) | null
  studio: MediaCounts; unnamed: MediaCounts; other: MediaCounts
  series: (MediaCounts & { t: number })[]
  findings: Insight[]
  missing: { addresses: number; requests: number; unnamed: number }
  lists: Record<MediaListId, number>
  list: MediaListId; items: MediaRow[]; page: number; pageSize: number; total: number; pages: number
}
export interface LiveStats { rps: number; errors: number; p95: number | null; t?: number }
export type ExportView = 'requests' | 'queries' | 'explore' | 'timeseries' | 'usage' | 'media'
export type ExportFormat = 'csv' | 'ndjson' | 'json'

const num = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null)
const metricsOf = (o: Record<string, unknown> | undefined): MetricValues => {
  const out: MetricValues = {}
  if (o) for (const m of METRICS) if (m.id in o) out[m.id] = num(o[m.id])
  return out
}
const groupOf = (o: Record<string, unknown>, by: string[]): Record<string, string> =>
  o.group && typeof o.group === 'object' ? Object.fromEntries(Object.entries(o.group as Record<string, unknown>).map(([k, v]) => [k, String(v ?? '')])) : Object.fromEntries(by.map((d) => [d, String(o[d] ?? '')]))
const keyOf = (g: Record<string, string>, by: string[]) => (by.length ? by.map((d) => g[d] ?? '').join(' · ') : 'total')

/** Facets from `{ items | values | top: [{ value | key, count | requests }] }`. */
export function toFacets(raw: Record<string, unknown>): Facet[] {
  const list = (raw.items ?? raw.values ?? raw.top ?? raw.facets ?? []) as Record<string, unknown>[]
  return Array.isArray(list) ? list.map((x) => ({ value: String(x.value ?? x.key ?? ''), label: typeof x.label === 'string' ? x.label : undefined, count: num(x.count ?? x.requests) ?? 0, errors: num(x.errors) ?? undefined, share: num(x.share), p95: num(x.p95) })) : []
}

/**
 * Explore from the server's `{ series, table, compare, totals }`. `series` is one entry per group (the largest ones,
 * then "(other)"; "all" without a group) with its points `[{ t, …metrics }]`; the comparison has the totals, the
 * points of the whole period and the metrics per group key.
 */
export function toExplore(raw: Record<string, unknown>, q: { groupBy: readonly string[]; metrics: readonly MetricId[]; page?: number; pageSize?: number }): Explore {
  const by = [...(Array.isArray(raw.groupBy) ? raw.groupBy : q.groupBy)] as string[]
  const map = new Map<number, ExplorePoint>()
  const seriesKeys: Explore['seriesKeys'] = []
  for (const s of (Array.isArray(raw.series) ? raw.series : []) as Record<string, unknown>[]) {
    const group = s.group && typeof s.group === 'object' ? groupOf(s, by) : {}
    const key = !by.length ? 'total' : typeof s.key === 'string' ? s.key : keyOf(group, by)
    seriesKeys.push({ key, group, other: key === '(other)' })
    for (const p of (Array.isArray(s.points) ? s.points : []) as Record<string, unknown>[]) {
      const t = Number(p.t)
      const b = map.get(t) ?? { t, values: {} }
      b.values[key] = metricsOf(p)
      map.set(t, b)
    }
  }
  const cmpRaw = (raw.compare ?? null) as Record<string, unknown> | null
  const comparePoints = Array.isArray(cmpRaw?.points) ? (cmpRaw!.points as Record<string, unknown>[]).map((p) => ({ t: Number(p.t), values: { total: metricsOf(p) } })) : undefined
  const cmpGroups = (cmpRaw?.groups ?? {}) as Record<string, Record<string, unknown>>
  const table = toPaged<Record<string, unknown>>((raw.table ?? {}) as Record<string, unknown>, 'items', q)
  const rows: ExploreRow[] = table.items.map((r) => {
    const group = groupOf(r, by)
    const key = typeof r.key === 'string' ? r.key : keyOf(group, by)
    const labels = r.labels && typeof r.labels === 'object' ? r.labels as Record<string, string> : undefined
    return { ...metricsOf(r), group, labels, key, compare: cmpRaw ? metricsOf(by.length ? cmpGroups[key] ?? {} : (cmpRaw.totals as Record<string, unknown>)) : undefined }
  })
  const range = raw.range as RangeInfo | undefined
  return {
    range, filters: raw.filters as Record<string, unknown>, resolution: raw.resolution as string, approximate: raw.approximate as Approximate[] | undefined,
    groupBy: by, metrics: (Array.isArray(raw.metrics) ? raw.metrics : q.metrics) as MetricId[], interval: num(raw.interval) ?? range?.interval ?? 3600,
    seriesKeys, points: [...map.values()].sort((a, b) => a.t - b.t), comparePoints,
    table: { ...table, items: rows },
    totals: raw.totals ? metricsOf(raw.totals as Record<string, unknown>) : undefined,
    compareTotals: cmpRaw?.totals ? metricsOf(cmpRaw.totals as Record<string, unknown>) : undefined,
  }
}

/** Usage from `{ months: [{ month, requests, bySource | sources, cachedShare, bytes | bytesOut, mcpCalls, datasets? }], datasets? }`. */
export function toUsage(raw: Record<string, unknown>): Usage {
  const rawMonths = (raw.months ?? raw.items ?? []) as Record<string, unknown>[]
  const months = rawMonths.map((m) => ({
    month: String(m.month ?? m.key ?? ''), requests: num(m.requests) ?? 0, bySource: (m.bySource ?? m.sources ?? {}) as Record<string, number>,
    cachedShare: num(m.cachedShare ?? m.cacheHitRatio), bytes: num(m.bytes ?? m.bytesOut) ?? 0, mcpCalls: num(m.mcpCalls ?? m.mcp) ?? 0, current: !!m.current,
  }))
  // Content per dataset: the current month's last daily snapshot.
  const current = (raw.current ?? {}) as Record<string, unknown>
  const datasets = (current.datasets ?? raw.datasets ?? rawMonths.at(-1)?.content ?? []) as Record<string, unknown>[]
  const day = datasets.map((d) => String(d.day ?? '')).sort().at(-1)
  return {
    range: raw.range as RangeInfo, approximate: raw.approximate as Approximate[] | undefined, snapshotAt: day ? `${day}T00:00:00Z` : null,
    months: months.sort((a, b) => a.month.localeCompare(b.month)),
    datasets: datasets.map((d) => ({ dataset: String(d.dataset ?? d.name ?? ''), documents: num(d.documents), assets: num(d.assets), assetBytes: num(d.assetBytes ?? d.bytes), date: d.date as string | undefined })),
  }
}

const qs = (q: ApiQuery) => {
  const p = new URLSearchParams()
  for (const [k, v] of Object.entries(q)) if (v !== undefined && v !== null && v !== '') p.set(k, String(v))
  return p.toString()
}
type PageQ = ApiQuery & { page?: number; pageSize?: number }
/** Explore: the filters plus metrics and up to two group-by dimensions (sent comma-separated). */
export type ExploreQuery = { groupBy: readonly string[]; metrics: readonly MetricId[]; page?: number; pageSize?: number; [k: string]: string | number | undefined | readonly string[] }

/** Analytics client for a base path: `/v1/projects/<pid>/analytics` (a project) or `/v1/instance/analytics` (the whole instance). */
export function analyticsApi(base: string) {
  const get = <T,>(sub: string, q: ApiQuery) => api<T>(`${base}${sub}`, { query: q })
  return {
    base,
    overview: (q: ApiQuery) => get<Overview & ResponseMeta>('/overview', q),
    timeseries: (q: ApiQuery) => get<{ range: RangeInfo; points: Point[]; compare?: { points: Point[] } | null } & ResponseMeta>('/timeseries', q),
    queries: (q: PageQ) => get<Record<string, unknown>>('/queries', q).then((r) => ({ ...toPaged<QueryStat>(r, 'queries', q), slowQueryMs: (r.slowQueryMs as number) ?? 200, totalMs: (r.totalMs as number | null) ?? null, range: r.range as RangeInfo | undefined })),
    query: (fp: string, q: ApiQuery) => get<QueryDetail>(`/queries/${fp}`, q),
    requests: (q: PageQ) => get<Record<string, unknown>>('/requests', q).then((r) => ({ ...toPaged<RequestRow>(r, 'requests', q), latestId: (r.latestId as number | null) ?? null, range: r.range as RangeInfo | undefined })),
    alerts: (q: ApiQuery = {}) => get<AlertsReport>('/alerts', q),
    /** TES-766: the slow threshold (the project's slowQueryMs; the default on the instance), from the smallest read. */
    slowMs: () => get<ResponseMeta>('/timeseries', { range: '15m' }).then((r) => r.slowQueryMs ?? 200),
    facets: (dim: string, q: ApiQuery, limit = 20) => get<Record<string, unknown>>('/facets', { ...q, dim, limit }).then(toFacets),
    explore: ({ groupBy, metrics, ...rest }: ExploreQuery) =>
      get<Record<string, unknown>>('/explore', { ...(rest as ApiQuery), groupBy: groupBy.join(',') || undefined, metrics: metrics.join(',') }).then((r) => toExplore(r, { groupBy, metrics, page: rest.page as number | undefined, pageSize: rest.pageSize as number | undefined })),
    media: (q: PageQ) => get<MediaReport>('/media', q), // TES-983
    usage: (q: ApiQuery) => get<Record<string, unknown>>('/usage', q).then(toUsage),
    /** Server-Sent Events: `request` rows, `stats` every second; same filters, `after` to resume. */
    liveUrl: (q: ApiQuery) => `${base}/live?${qs(q)}`,
    /** Everything that matches the filters, not only the page on screen. */
    exportUrl: (view: ExportView, format: ExportFormat, q: ApiQuery) => `${base}/export?${qs({ ...q, view, format, page: undefined, pageSize: undefined })}`,
    settings: () => api<SettingsInfo>(`${base}/settings`),
    saveSettings: (s: Partial<Settings>) => api<SettingsInfo>(`${base}/settings`, { method: 'PATCH', body: s }),
    testAlert: () => api<TestAlertResult>(`${base}/alerts/test`, { method: 'POST', body: {} }),
    /** DELETE …/analytics: a dry run counts, `confirm` (the project id) erases. */
    erase: (opts: { dryRun?: boolean; confirm?: string }) => api<EraseResult>(base, { method: 'DELETE', query: opts.dryRun ? { dryRun: 1 } : { confirm: opts.confirm } }),
  }
}
export type AnalyticsApi = ReturnType<typeof analyticsApi>

// ------------------------------------------------------------------------------------------------ alerts
export const METRIC_LABEL: Record<AlertMetric, string> = { error_rate: 'Error rate', p95: 'p95 latency', server_errors: 'Server errors (5xx)' }
/** A rule's value in its unit: a percentage, milliseconds or a count. */
export function fmtAlertValue(metric: AlertMetric, v: number | null | undefined): string {
  if (v == null) return '–'
  return metric === 'error_rate' ? fmtPct(v) : metric === 'p95' ? fmtMs(v) : Math.round(v).toLocaleString('en')
}

// ------------------------------------------------------------------------------------------------ TES-357: request detail
export interface TimingPhase { name: string; start: number; ms: number }
export interface RequestFull extends RequestRow { errorHint?: string | null; errorDetails?: unknown; stack?: string | null; timing?: TimingPhase[] | null }
export interface RequestQueryInfo { fingerprint: string | null; text: string | null; params: Record<string, unknown> | null; source: 'request' | 'sample' | null; normalized: string | null }
export interface RequestDetail {
  request: RequestFull; query: RequestQueryInfo | null; navigation: { newer: number | null; older: number | null }
  related: { sameRequestId: RequestRow[]; sameActor: RequestRow[] }
}
/** Request detail for an analytics base path (a project's or the instance's). */
export function requestsApi(base: string) {
  return {
    detail: (id: number, f: Record<string, unknown>) => api<RequestDetail>(`${base}/requests/${id}`, { query: f }),
  }
}
