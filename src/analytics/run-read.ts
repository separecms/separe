// TES-994: how each read of the contract (./reads.ts) is answered, for every engine: functions of a store and an input. On
// SQLite the worker (./sqlite/worker.ts) runs them on its read-only connection and the engine runs the small ones
// (NEAR_READS) on the server's; on Postgres ./postgres/reader.ts runs each in a transaction.
import { OTHER, compareOf, type Approx } from './filters.ts'
import type { LogState, ReadInput, ReadName, ReadOutput } from './reads.ts'
import type { ReportStore } from './store.ts'
import { agentReport, noteCubeCoverage, overviewNumbers, queryDetail, queryList, routesFor, seriesFor, totalsFor, type ReadOptions, type View } from './report.ts'
import { exploreNumbers, facetNumbers, usageNumbers } from './explore.ts'
import { mediaByDay, mediaByFile, mediaByOrigin, mediaBySource, mediaSeen, mediaSince, mediaTotals, studioTotals, type MediaWhere } from './media-store.ts'

/** What the request log of a project takes (kept by the writes and deletes of each engine); `cut`: the newest request the size limit removed (ms). */
export interface LogSize { project: string; rows: number; bytes: number; cut: number | null }
/** The two answers an engine has a table of its own for. */
export interface LogBook { sizes(): Promise<LogSize[]> | LogSize[]; limitFrom(): Promise<number | null> | number | null }
/** What a read runs on. */
export interface Source { store: ReportStore; opts: ReadOptions; log: LogBook }
type Context = Source & { approx: Approx }

type Handler<K extends ReadName> = (x: Context, input: ReadInput<K>) => Promise<ReadOutput<K>>

const view = <T extends Pick<View, 'f' | 'r'>>(x: Context, i: T): View => ({ store: x.store, opts: x.opts, approx: x.approx, f: i.f, r: i.r })

const HANDLERS: { [K in ReadName]: Handler<K> } = {
  overview: (x, i) => overviewNumbers(view(x, i), i.s),
  series: async (x, i) => {
    const v = view(x, i), compare = compareOf(i.r)
    noteCubeCoverage(v)
    return { ...await seriesFor(v), compare: compare ? (await seriesFor(v, compare)).points : null }
  },
  totals: (x, i) => totalsFor(view(x, i)),
  routes: async (x, i) => { const v = view(x, i); noteCubeCoverage(v); return routesFor(v) },
  queries: (x, i) => queryList(view(x, i), i),
  query: (x, i) => queryDetail(view(x, i), i.fingerprint, i.s),
  agents: (x, i) => agentReport(view(x, i)),
  facets: (x, i) => facetNumbers(view(x, i), i.dim, i.limit),
  explore: (x, i) => exploreNumbers(view(x, i), i),
  usage: ({ store }, i) => usageNumbers(store, i),
  requests: ({ store }, i) => store.requestsPage(i.f, i.q, i.page),
  requestRows: ({ store }, i) => store.requests(i.f, { ...i.q, before: i.before ?? undefined, limit: i.limit }),
  request: async ({ store }, { f, q, id }) => {
    const row = await store.request(f, id)
    return row && { row, stored: row.fingerprint && row.project ? await store.queryText(row.project, row.fingerprint) : null, navigation: await store.neighbours(f, q, id), related: await store.related(f, row) }
  },
  media: async ({ store: { q } }, { f, r, before }) => {
    const w: MediaWhere = { f, r }, since = await mediaSince(q, f.project!)
    return { files: await mediaByFile(q, w), origins: await mediaByOrigin(q, w), since, totals: await mediaTotals(q, w), studio: await studioTotals(q, w), days: await mediaByDay(q, w),
      previous: before && since !== null && since <= before.from ? await mediaTotals(q, { f, r: before }) : null }
  },
  mediaFiles: async ({ store: { q } }, { project, dataset, r }) => {
    const requests = new Map<string, number>()
    for (const x of await mediaByFile(q, { f: { project, scope: null, dataset }, r })) if (!x.missing && x.file !== OTHER) requests.set(x.file, x.n)
    return { requests, seen: await mediaSeen(q, project, dataset), since: await mediaSince(q, project) }
  },
  mediaFile: async ({ store: { q } }, { project, dataset, hashes, r }) => {
    const w: MediaWhere = { f: { project, scope: null }, r, file: { dataset, hashes } }
    const origins = new Map<string, number>()
    for (const o of await mediaByOrigin(q, w)) origins.set(o.origin, (origins.get(o.origin) ?? 0) + o.n)
    const seen = await mediaSeen(q, project, dataset)
    return { days: await mediaByDay(q, w), origins: [...origins].map(([origin, n]) => ({ origin, n })), sources: (await mediaBySource(q, w)).map((s) => ({ source: s.source, n: s.n })),
      last: Math.max(0, ...hashes.map((h) => seen.get(h) ?? 0)), since: await mediaSince(q, project), totals: await mediaTotals(q, w) }
  },
  storage: ({ store }, { project }) => store.sizes(project),
  log: (x, { project }) => logState(x, project),
  alertStates: ({ store }, { project }) => store.alertStates(project),
  alertEvents: ({ store }, { project, since, limit }) => store.alertEvents(project, { since, limit }),
  alertWindow: ({ store }, { f, r }) => store.totals(f, r, 'rollup_minute'),
  hasContentDay: ({ store }, { project, day }) => store.hasContentDay(project, day),
}

/** From the row per project that writes and deletes keep up to date, and the first entry of an index. */
async function logState({ store, log }: Context, project: string | null): Promise<LogState> {
  const all = await log.sizes(), own = project === null ? all : all.filter((x) => x.project === project)
  const sum = (xs: LogSize[], k: 'rows' | 'bytes') => xs.reduce((n, x) => n + x[k], 0)
  return { rows: sum(own, 'rows'), bytes: sum(own, 'bytes'), serverBytes: sum(all, 'bytes'), oldest: await store.oldestRequest(project),
    cutBySize: own.reduce<number | null>((t, x) => (x.cut !== null && x.cut > (t ?? 0) ? x.cut : t), null), limitFrom: await log.limitFrom() }
}

/** Answer one read. */
export function runRead<K extends ReadName>(source: Source, approx: Approx, name: K, input: ReadInput<K>): Promise<ReadOutput<K>> {
  return (HANDLERS[name] as Handler<K>)({ ...source, approx }, input)
}
