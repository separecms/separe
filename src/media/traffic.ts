// TES-983: the traffic of the library's files as the media library shows it (sort by requests, files nobody asks for,
// the Traffic block of a file). The analytics module records and answers it (src/analytics/media.ts); the library asks
// through this list of one and names no module.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import { SepareError } from '../lib/errors.ts'

interface Counts { requests: number; bytes: number; downloads: number; errors: number; notModified: number; plays: number }
/** The traffic of one file (its earlier versions included) in the last `days` days. */
export interface FileTraffic {
  days: number
  /** The first day the project has media traffic of, or null: nothing is recorded yet. */
  since: string | null
  counts: 'requests_that_reached_separe'
  /** The media host, when one is set: a CDN in front of it answers repeats. */
  mediaHost: string | null
  totals: Counts
  /** The last day the file was sent to anyone but the Studio. */
  lastDay: string | null
  /** Answers with a large image and no size in the address. */
  large: { requests: number; bytes: number } | null
  series: (Counts & { t: number })[]
  sources: { source: string; requests: number }[]
  origins: { origin: string; requests: number }[]
  versions: number
}
export interface LibraryTraffic {
  days: number
  since: string | null
  coveredDays: number
  complete: boolean
  /** Requests of a file; pass its earlier versions too. */
  requests(docs: Doc[]): number
  /** No request in the whole period. */
  quiet(docs: Doc[]): boolean
}
export interface MediaTraffic {
  /** Why the caller gets no traffic, or null. */
  refusal(app: App, ctx: Ctx): SepareError | null
  library(app: App, ctx: Ctx): Promise<LibraryTraffic>
  file(app: App, ctx: Ctx, docs: Doc[]): Promise<FileTraffic>
}

let traffic: MediaTraffic | null = null
export function registerMediaTraffic(t: MediaTraffic): void { traffic = t }

/** The traffic for this caller; null when there is none to show. */
export const trafficFor = (app: App, ctx: Ctx): MediaTraffic | null => (traffic && !traffic.refusal(app, ctx) ? traffic : null)
/** The same for a request that asked for it: throws the reason (404 module_disabled, 403 forbidden). */
export function needTraffic(app: App, ctx: Ctx): MediaTraffic {
  if (!traffic) throw new SepareError(404, 'module_disabled', 'Nothing records the traffic of files', { hint: 'Turn the Analytics module on' })
  const no = traffic.refusal(app, ctx)
  if (no) throw no
  return traffic
}
