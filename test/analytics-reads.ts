// Inputs for every read of the analytics (src/analytics/reads.ts): what the tests ask of a database twice and compare.
import { parseDims, parseRange, type Dims } from '../src/analytics/filters.ts'
import type { Filter, ReadInput, ReadName } from '../src/analytics/reads.ts'
import type { RequestRow } from '../src/analytics/store.ts'

const DAY = 86400_000
export const readFilter = (project: string | null, dims?: Dims, scope: string[] | null = null) => ({ project, scope, dims })

/** `requests`: the newest rows of the request log, to ask for some of them by id. */
export async function readInputs({ project, other, now, files, requests }: { project: string; other: string; now: number; files: string[]; requests: (f: Filter, limit: number) => Promise<RequestRow[]> | RequestRow[] }): Promise<{ [K in ReadName]: ReadInput<K>[] }> {
  const dims = (q: Record<string, string>) => parseDims(q, { instance: false, scope: null })
  const ranges = ['1h', '24h', '7d', '30d'].map((range) => parseRange({ range, compare: 'previous', tz: range === '7d' ? 'Europe/Bratislava' : 'UTC' }, now))
  const filters = [readFilter(project), readFilter(null), readFilter(project, dims({ source: 'website' })), readFilter(project, dims({ ip: '192.0.2.0/24', status: '4xx' }), ['production'])]
  const s = { enabled: true, slowQueryMs: 200 }
  const q = { since: now - DAY, until: now }, page = { offset: 0, pageSize: 20, sort: 'time', order: 'desc' as const }
  const r = { from: now - 20 * DAY, to: now }
  const some = await requests(readFilter(project), 50)
  const fp = some.find((x) => x.fingerprint)!.fingerprint!
  const all = <T,>(f: (f: (typeof filters)[number], r: (typeof ranges)[number]) => T) => filters.flatMap((x) => ranges.map((y) => f(x, y)))
  const paging = { page: 1, pageSize: 10, offset: 0, sort: 'requests', order: 'desc' as const }
  return {
    overview: all((f, r) => ({ f, r, s })), series: all((f, r) => ({ f, r })), totals: all((f, r) => ({ f, r })), routes: all((f, r) => ({ f, r })), agents: all((f, r) => ({ f, r })),
    queries: all((f, r) => ({ f, r, searchIn: 'text', failing: false, sort: 'count', order: 'desc', page: { offset: 0, pageSize: 5 } })),
    query: ranges.slice(1).map((r) => ({ f: readFilter(project), r, fingerprint: fp, s })),
    facets: all((f, r) => ({ f, r, dim: 'route', limit: 10 })),
    explore: all((f, r) => ({ f, r, metrics: ['requests', 'p95', 'errorRate'], groupBy: ['origin', 'source'], paging, seriesLimit: 5 })),
    usage: [{ f: readFilter(project), months: 3, tz: 'UTC', now }, { f: readFilter(null), months: 2, tz: 'Europe/Bratislava', now }],
    requests: filters.map((f) => ({ f, q, page })), requestRows: filters.map((f) => ({ f, q, before: some[10].id, limit: 30 })), request: [{ f: readFilter(project), q, id: some[5].id }, { f: readFilter(other), q, id: some[5].id }],
    media: [{ f: readFilter(project), r, before: { from: r.from - 20 * DAY, to: r.from } }], mediaFiles: [{ project, dataset: 'production', r }], mediaFile: [{ project, dataset: 'production', hashes: [files[0]], r }],
    storage: [{ project }], log: [{ project }, { project: null }], hasContentDay: [{ project, day: '2000-01-01' }],
    alertStates: [{ project }], alertEvents: [{ project: null }], alertWindow: [{ f: readFilter(project), r: { from: now - 300_000, to: now } }],
  }
}
