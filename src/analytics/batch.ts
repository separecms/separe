// What the collector hands to the analytics engine once a second (./engine.ts): counters added up in memory, the rows of
// the request log and the media traffic. Plain data, the same for every engine.
import { add as addHist, type Hist } from './hist.ts'
import type { MediaBatch } from './media-store.ts' // TES-983

/** Joins the parts of a map key. */
export { SEP } from './tiers.ts'

export interface RawRow {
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
/** TES-362: one cell of the filterable rollups. */
export interface CubeAgg { n: number; msSum: number; msMax: number; bytes: number; hist: Hist }
export interface Rollup { n: number; s2: number; s3: number; s4: number; s5: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; nm: number; fwBlock: number; fwLimit: number; fwLog: number; hist: Hist }
export const emptyRollup = (): Rollup => ({ n: 0, s2: 0, s3: 0, s4: 0, s5: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, nm: 0, fwBlock: 0, fwLimit: 0, fwLog: 0, hist: new Map() })
export interface RouteAgg { n: number; s4: number; s5: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; hist: Hist }
export interface QueryAgg { n: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; bypass: number; errors: number; hist: Hist }
export interface QueryMeta { text: string; sample: string; params: string | null; first: number; last: number }
export interface CallerAgg { kind: string; label: string | null; n: number; msSum: number; last: number }
export interface McpAgg { credKind: string; label: string | null; n: number; msSum: number }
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
export const newBatch = (): Batch => ({ raw: [], minute: new Map(), hour: new Map(), route: new Map(), routeMinute: new Map(), query: new Map(), queryMinute: new Map(), queryMeta: new Map(), callers: new Map(), mcp: new Map(), firewall: new Map(),
  callerHour: new Map(), queryErrors: new Map(), dimHour: new Map(), dimMinute: new Map(), labels: new Map() })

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
