// TES-994: the read contract of analytics. Everything outside src/analytics/ that shows analytics (routes, MCP tools, the
// media library, dataset pages, security, alerts, usage) asks `collector.read(name, input)` for one of the reads below
// and gets plain data back. Nothing here says how the numbers are stored: no SQL, no statements, no connections.
//
// A read is work on one consistent state of the data (SQLite: a transaction in a worker thread, sqlite/reader.ts; Postgres:
// a transaction on a connection of its own, postgres/reader.ts). Who may ask, what a reader may see and the names of
// projects and files stay with the caller: the dataset scope is part of the filter, and what must be hidden is taken out of
// the answer before it leaves the server.
//
// `Reads` is the reading half of what an engine implements (engine.ts); run-read.ts answers them for every engine.
import type { Approx, Dims, FilterDim, Paging, ResolvedRange } from './filters.ts'
import type { overviewNumbers, seriesFor, routesFor, queryList, queryDetail, agentReport, QuerySort } from './report.ts'
import type { exploreNumbers, facetNumbers, MetricName, usageNumbers } from './explore.ts'
import type { RequestRow } from './store.ts'
import type { FileCounts, MediaByFile, MediaByOrigin } from './media-store.ts'

// ------------------------------------------------------------------------------------------------ shapes of the inputs and outputs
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
export interface Totals {
  requests: number; s2: number; s3: number; s4: number; s5: number; errorRate: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; maxMs: number | null
  bytes: number; cacheHitRatio: number | null; cacheHits: number; cacheMisses: number; notModified: number; blocked: number; rateLimited: number; logged: number
}
export interface Metrics {
  requests: number; errors: number; errorRate: number | null; s4: number; s5: number; avgMs: number | null; p50: number | null; p95: number | null; p99: number | null; maxMs: number | null
  bytes: number; cacheHitRatio: number | null; notModified: number; blocked: number; rateLimited: number
}
/** WS-A (TES-253): one alert rule's stored state, and one fired / resolved event. */
export interface AlertStateRow { project: string; rule: string; state: 'ok' | 'firing'; since: number; value: number | null; checked: number; notified: number | null }
export interface AlertEventRow { id: number; ts: number; project: string; rule: string; label: string | null; metric: string; kind: string; value: number | null; threshold: number; window: number; notified: string | null }
/**
 * TES-357: the period of a request log read (the list, prev / next on the detail page and exports share it). TES-517
 * (B17): every other filter is a dimension of the Filter; `fingerprint` is for internal reads of one query's runs.
 */
export interface RequestQuery { since?: number; until?: number; fingerprint?: string; /** Only status >= 400 (the overview's recent errors). */ failed?: boolean }
/** One page of the request log. `after` tails (newer than an id), `before` pages backwards by id. */
export interface RequestPage { offset: number; pageSize: number; sort: string; order: 'asc' | 'desc'; before?: number; after?: number }
export const REQUEST_SORTS = ['time', 'ms', 'bytes', 'status']
/** What a report needs of the effective settings: whether the project records, and when a query counts as slow. */
export interface Thresholds { enabled: boolean; slowQueryMs: number }

/** The request log of a project (null: of the server): its size, and since when it is complete. */
export interface LogState {
  /** The rows and bytes it takes (bytes: an estimate from the lengths of the rows, with their indexes). */
  rows: number; bytes: number
  /** What the log of the whole server takes; the size limit is for this. */
  serverBytes: number
  /** The oldest request (ms), null when there is none. */
  oldest: number | null
  /** Requests up to this time were deleted because of the size limit (ms), or null. */
  cutBySize: number | null
  /** A log that was above the default limit when the server was upgraded is trimmed from this time on (ms), or null. */
  limitFrom: number | null
}

// ------------------------------------------------------------------------------------------------ the reads
interface Read<In, Out> { in: In; out: Out }
export interface Reads {
  /** The overview without what the server adds (settings, alerts, project names). */
  overview: Read<{ f: Filter; r: ResolvedRange; s: Thresholds }, Awaited<ReturnType<typeof overviewNumbers>>>
  /** The chart, and the one of the period to compare with. */
  series: Read<{ f: Filter; r: ResolvedRange }, Awaited<ReturnType<typeof seriesFor>> & { compare: Awaited<ReturnType<typeof seriesFor>>['points'] | null }>
  totals: Read<{ f: Filter; r: ResolvedRange }, Totals>
  routes: Read<{ f: Filter; r: ResolvedRange }, Awaited<ReturnType<typeof routesFor>>>
  /** A page of the queries (`page: null`: all of them), with how many there are and the time all of them took. */
  queries: Read<{ f: Filter; r: ResolvedRange; search?: string; searchIn: 'text' | 'all'; actorKind?: string; failing: boolean; sort: QuerySort; order: 'asc' | 'desc'; page: { offset: number; pageSize: number } | null }, Awaited<ReturnType<typeof queryList>>>
  /** One query in depth; 404 when it did not run in the range. */
  query: Read<{ f: Filter; r: ResolvedRange; fingerprint: string; s: Thresholds }, Awaited<ReturnType<typeof queryDetail>>>
  agents: Read<{ f: Filter; r: ResolvedRange }, Awaited<ReturnType<typeof agentReport>>>
  facets: Read<{ f: Filter; r: ResolvedRange; dim: FilterDim; limit: number }, Awaited<ReturnType<typeof facetNumbers>>>
  explore: Read<{ f: Filter; r: ResolvedRange; metrics: MetricName[]; groupBy: FilterDim[]; paging: Paging; seriesLimit: number }, Awaited<ReturnType<typeof exploreNumbers>>>
  usage: Read<{ f: Filter; months: number; tz: string; now: number }, Awaited<ReturnType<typeof usageNumbers>>>
  /** A page of the request log with the total. */
  requests: Read<{ f: Filter; q: RequestQuery; page: RequestPage }, { items: RequestRow[]; total: number }>
  /** The next rows of an export, newest first, older than `before`. */
  requestRows: Read<{ f: Filter; q: RequestQuery; before: number | null; limit: number }, RequestRow[]>
  /** One request with its query's text, its neighbours under the filter and related requests; null when the reader cannot see it. */
  request: Read<{ f: Filter; q: RequestQuery; id: number }, { row: RequestRow; stored: { text: string; sample: string } | null; navigation: { newer: number | null; older: number | null }
    related: { sameRequestId: RequestRow[]; sameActor: RequestRow[] } } | null>
  /** Everything of the media traffic in whole days; `before`: totals of an earlier period, when the recording covers it. */
  media: Read<{ f: Filter; r: Range; before: Range | null }, { files: MediaByFile[]; origins: MediaByOrigin[]; since: number | null; totals: FileCounts; studio: FileCounts; previous: FileCounts | null; days: DayCounts[] }>
  /** Per content hash of a dataset: requests in the range, and when it was last asked for. */
  mediaFiles: Read<{ project: string; dataset: string; r: Range }, { requests: Map<string, number>; seen: Map<string, number>; since: number | null }>
  /** One file (its content hashes). */
  mediaFile: Read<{ project: string; dataset: string; hashes: string[]; r: Range }, { days: DayCounts[]; origins: { origin: string; n: number }[]; sources: { source: string; n: number }[]; last: number; since: number | null; totals: FileCounts }>
  /** Rows per table of a project. */
  storage: Read<{ project: string }, { rows: Record<string, number>; oldestRequest: string | null }>
  log: Read<{ project: string | null }, LogState>
  hasContentDay: Read<{ project: string; day: string }, boolean>
  alertStates: Read<{ project: string }, AlertStateRow[]>
  alertEvents: Read<{ project: string | null; since?: number; limit?: number }, AlertEventRow[]>
  /** The numbers an alert rule watches: the last minutes of one project. */
  alertWindow: Read<{ f: Filter; r: Range }, Totals>
}
export type DayCounts = FileCounts & { bucket: number }
export type ReadName = keyof Reads
export type ReadInput<K extends ReadName> = Reads[K]['in']
export type ReadOutput<K extends ReadName> = Reads[K]['out']

/** Ask for a read. What a filter could not do is added to `approx`. */
export type AnalyticsRead = <K extends ReadName>(name: K, input: ReadInput<K>, approx?: Approx) => Promise<ReadOutput<K>>

/**
 * Reads of a few rows by their key, whatever the size of the data (bench/analytics.ts measures them): they never wait
 * behind a report. SQLite answers them on the server's thread, Postgres on a connection the reports do not take. Alerts are
 * evaluated with them after a flush, so a long report never delays an alert.
 */
export const NEAR_READS: ReadonlySet<ReadName> = new Set<ReadName>(['alertStates', 'alertEvents', 'alertWindow', 'log', 'hasContentDay'])
