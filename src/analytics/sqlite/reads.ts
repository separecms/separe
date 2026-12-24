// TES-994: the reads of the contract (../reads.ts) on analytics.db. Pure functions of a store and an input: the worker
// (worker.ts) runs them on its read-only connection, the engine runs the small ones (NEAR_READS) on the server's.
import type { Approx } from '../filters.ts'
import type { AnalyticsStore } from '../store.ts'
import type { LogState, ReadInput, ReadName, ReadOutput } from '../reads.ts'
import { compareOf } from '../filters.ts'
import { agentReport, noteCubeCoverage, overviewNumbers, queryDetail, queryList, routesFor, seriesFor, totalsFor, type ReadOptions, type View } from '../report.ts'
import { exploreNumbers, facetNumbers, usageNumbers } from '../explore.ts'
import { mediaByDay, mediaByFile, mediaByOrigin, mediaBySource, mediaSeen, mediaSince, mediaTotals, studioTotals, type MediaWhere } from '../media-store.ts'
import { logSizes } from './request-log.ts'
import { OTHER } from '../filters.ts'

type Handler<K extends ReadName> = (x: { store: AnalyticsStore; opts: ReadOptions; approx: Approx }, input: ReadInput<K>) => ReadOutput<K>

const view = <T extends Pick<View, 'f' | 'r'>>(x: { store: AnalyticsStore; opts: ReadOptions; approx: Approx }, i: T): View => ({ ...x, f: i.f, r: i.r })

const HANDLERS: { [K in ReadName]: Handler<K> } = {
  overview: (x, i) => overviewNumbers(view(x, i), i.s),
  series: (x, i) => {
    const v = view(x, i), compare = compareOf(i.r)
    noteCubeCoverage(v)
    return { ...seriesFor(v), compare: compare ? seriesFor(v, compare).points : null }
  },
  totals: (x, i) => totalsFor(view(x, i)),
  routes: (x, i) => { const v = view(x, i); noteCubeCoverage(v); return routesFor(v) },
  queries: (x, i) => queryList(view(x, i), i),
  query: (x, i) => queryDetail(view(x, i), i.fingerprint, i.s),
  agents: (x, i) => agentReport(view(x, i)),
  facets: (x, i) => facetNumbers(view(x, i), i.dim, i.limit),
  explore: (x, i) => exploreNumbers(view(x, i), i),
  usage: ({ store }, i) => usageNumbers(store, i),
  requests: ({ store }, i) => store.requestsPage(i.f, i.q, i.page),
  requestRows: ({ store }, i) => store.requests(i.f, { ...i.q, before: i.before ?? undefined, limit: i.limit }),
  request: ({ store }, { f, q, id }) => {
    const row = store.request(f, id)
    return row && { row, stored: row.fingerprint && row.project ? store.queryText(row.project, row.fingerprint) : null, navigation: store.neighbours(f, q, id), related: store.related(f, row) }
  },
  media: ({ store: { db } }, { f, r, before }) => {
    const w: MediaWhere = { f, r }, since = mediaSince(db, f.project!)
    return { files: mediaByFile(db, w), origins: mediaByOrigin(db, w), since, totals: mediaTotals(db, w), studio: studioTotals(db, w), days: mediaByDay(db, w),
      previous: before && since !== null && since <= before.from ? mediaTotals(db, { f, r: before }) : null }
  },
  mediaFiles: ({ store: { db } }, { project, dataset, r }) => {
    const requests = new Map<string, number>()
    for (const x of mediaByFile(db, { f: { project, scope: null, dataset }, r })) if (!x.missing && x.file !== OTHER) requests.set(x.file, x.n)
    return { requests, seen: mediaSeen(db, project, dataset), since: mediaSince(db, project) }
  },
  mediaFile: ({ store: { db } }, { project, dataset, hashes, r }) => {
    const w: MediaWhere = { f: { project, scope: null }, r, file: { dataset, hashes } }
    const origins = new Map<string, number>()
    for (const o of mediaByOrigin(db, w)) origins.set(o.origin, (origins.get(o.origin) ?? 0) + o.n)
    const seen = mediaSeen(db, project, dataset)
    return { days: mediaByDay(db, w), origins: [...origins].map(([origin, n]) => ({ origin, n })), sources: mediaBySource(db, w).map((s) => ({ source: s.source, n: s.n })),
      last: Math.max(0, ...hashes.map((h) => seen.get(h) ?? 0)), since: mediaSince(db, project), totals: mediaTotals(db, w) }
  },
  storage: ({ store }, { project }) => store.sizes(project),
  log: ({ store }, { project }) => logState(store, project),
  alertStates: ({ store }, { project }) => store.alertStates(project),
  alertEvents: ({ store }, { project, since, limit }) => store.alertEvents(project, { since, limit }),
  alertWindow: ({ store }, { f, r }) => store.totals(f, r, 'rollup_minute'),
  hasContentDay: ({ store }, { project, day }) => store.hasContentDay(project, day),
}

/** From the row per project that writes and deletes keep up to date, and the first entry of an index. */
function logState(store: AnalyticsStore, project: string | null): LogState {
  const all = logSizes(store.db), own = project === null ? all : all.filter((x) => x.project === project)
  const sum = (xs: typeof all, k: 'rows' | 'bytes') => xs.reduce((n, x) => n + x[k], 0)
  return { rows: sum(own, 'rows'), bytes: sum(own, 'bytes'), serverBytes: sum(all, 'bytes'), oldest: store.oldestRequest(project), cutBySize: own.reduce<number | null>((t, x) => (x.cut !== null && x.cut > (t ?? 0) ? x.cut : t), null),
    limitFrom: store.retention.log.limitFrom() }
}

/** Answer one read. */
export function runRead<K extends ReadName>(store: AnalyticsStore, opts: ReadOptions, approx: Approx, name: K, input: ReadInput<K>): ReadOutput<K> {
  return (HANDLERS[name] as Handler<K>)({ store, opts, approx }, input)
}
