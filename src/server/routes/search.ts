// TES-432: full-text search (src/search/service.ts has the rules, docs/guides/search.md the guide).
//   GET  /p/:pid/:ver/search/:dataset          ?q=&types=&language=&site=&terms=&perspective=&visibility=&facets=&filter=&projection=&params=&typos=&page=&pageSize=&sort=&order=
//   POST /p/:pid/:ver/search/:dataset          the same as a JSON body (arrays for lists, `params` an object)
// One endpoint for the website and for signed-in callers: without a token it answers what an anonymous query would
// (the published, public documents of a public dataset), with a token or a Studio session what that caller may read.
// Anonymous callers are rate limited per address (an IPv6 /64 is one address) and project, count up to 1000 matches
// and ask for at most two facets.
//   GET  /v1/projects/:pid/search/status              the index of each dataset the caller may see (state; documents and rows for callers who read everything) (content:read)
//   POST /v1/projects/:pid/search/reindex      { dataset? } start rebuilding the index of one dataset or of all; 202 with the status (admin)
//   GET  /v1/search                            ?q=&projects=&datasets=&types=&language=&perspective=&visibility=&filter=&params=&typos=&pageSize=&sort=&order=&updatedFrom=&updatedTo=&dateField=&dateFrom=&dateTo=&archived=
//   POST /v1/search                            the same as a JSON body: every project and dataset the caller may read, grouped (TES-664, src/search/everywhere.ts)
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { RateLimiter, perMinute, networkKey } from '../../lib/rate-limit.ts'
import { clientIp } from '../../identity/request.ts'
import { applyCacheHeaders, surrogateKeys } from '../../cache/http.ts'
import { etagOf } from '../../cache/query-cache.ts'
import { noteTypes } from '../../analytics/collector.ts'
import { can, inDatasetScope } from '../../auth/permissions.ts'
import { canReadPrivate } from '../../content/visibility.ts'
import { search, readSearchInput } from '../../search/service.ts'
import { reachOf, readEverywhereInput, searchEverywhere } from '../../search/everywhere.ts' // TES-664
import { principalKey } from '../../auth/permissions.ts'
import { type Env, type Http, type Helpers } from './shared.ts'

/** Searches per minute an anonymous caller (one address) may run in one project. */
const ANONYMOUS_SEARCHES_PER_MINUTE = 120
const anonymous = new RateLimiter()
/** TES-664: searches of every project per minute per credential or person (each reaches up to MAX_TARGETS datasets). */
const EVERYWHERE_SEARCHES_PER_MINUTE = 60
const everywhere = new RateLimiter()

/** The limiter's key of a client address: an IPv4 address, or the /64 of an IPv6 address (one subscriber has a whole /64). */
export const searchLimitKey = (ip: string): string => networkKey(ip)

export function registerSearch(http: Http, app: App, h: Helpers) {
  const { access, need, body } = h
  const svc = search(app)
  const r = http.scope({ base: '/p/:pid/:ver' })

  const run = (c: Context<Env>, raw: Record<string, unknown>) => {
    const ctx = h.pctx(c)
    const isAnonymous = ctx.access.principal.kind === 'anonymous'
    if (isAnonymous) {
      const d = anonymous.take(`${ctx.project.id}\u0000${searchLimitKey(clientIp(c))}`, perMinute(ANONYMOUS_SEARCHES_PER_MINUTE))
      if (!d.ok) {
        throw new SepareError(429, 'rate_limited', `Too many searches from this address (${ANONYMOUS_SEARCHES_PER_MINUTE} per minute without a token)`, {
          hint: `Wait ${d.retryAfter} s, debounce as-you-type searches, or search from the website's server with a read token`, headers: { 'Retry-After': String(d.retryAfter) },
        })
      }
    }
    const input = readSearchInput(raw)
    const answer = svc.search(ctx, input)
    noteTypes(c, [...new Set(answer.hits.map((x) => x.type))]) // TES-361: analytics records the types a request read
    const { ms: _ms, ...stable } = answer
    const json = JSON.stringify(answer)
    // Anonymous GETs of a public dataset may be cached like queries (the ETag leaves out the timing); not while the
    // index is being rebuilt, when results may be incomplete.
    const shared = isAnonymous && c.req.method === 'GET' && ctx.ds.visibility === 'public' && !answer.indexing
    const notModified = applyCacheHeaders(c, { shared, settings: ctx.project.settings, etag: etagOf(`${app.schemas.get(ctx.project.id).version}\0search`, JSON.stringify(stable), ''),
      tags: shared ? surrogateKeys(ctx.project.id, ctx.ds.name, []) : undefined })
    if (notModified) return notModified
    return c.body(json, 200, { 'content-type': 'application/json' })
  }

  r.get('/search/:dataset', (c) => {
    const raw: Record<string, unknown> = {}
    for (const [k, v] of new URL(c.req.url).searchParams) raw[k] = v
    return run(c, raw)
  })
  r.post('/search/:dataset', { reads: true }, async (c) => run(c, await body(c)))

  /** The status of the datasets the caller may see: numbers only for callers who read all of a dataset, database messages only for admins. */
  const statusFor = (a: ReturnType<typeof access>, datasets?: string[]) => {
    const project = app.project(a.projectId)
    return svc.status(project, {
      datasets: app.admin.datasets(project.id).map((d) => d.name).filter((n) => inDatasetScope(a, n) && (!datasets || datasets.includes(n))),
      counts: (n) => canReadPrivate(a, n) && app.content.readsEverything({ access: a, project }),
      errors: can(a, 'admin'),
    })
  }

  http.get('/v1/projects/:pid/search/status', (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'content:read')
    return c.json(statusFor(a))
  })

  // TES-664: one search of every project and dataset the caller may read.
  const runEverywhere = (c: Context<Env>, raw: Record<string, unknown>) => {
    const p = c.get('principal')
    const reach = reachOf(app, p)
    const d = everywhere.take(principalKey(p) ?? `ip:${networkKey(clientIp(c))}`, perMinute(EVERYWHERE_SEARCHES_PER_MINUTE))
    if (!d.ok) throw new SepareError(429, 'rate_limited', `Too many searches of every project (${EVERYWHERE_SEARCHES_PER_MINUTE} per minute)`, { hint: `Wait ${d.retryAfter} s, or search one project with GET /p/<project>/v1/search/<dataset>`, headers: { 'Retry-After': String(d.retryAfter) } })
    const answer = searchEverywhere(app, reach, readEverywhereInput(raw))
    noteTypes(c, [...new Set(answer.groups.flatMap((g) => g.hits.map((x) => x.type)))])
    return c.json(answer)
  }
  http.get('/v1/search', (c) => {
    const raw: Record<string, unknown> = {}
    for (const [k, v] of new URL(c.req.url).searchParams) raw[k] = v
    return runEverywhere(c, raw)
  })
  http.post('/v1/search', { reads: true }, async (c) => runEverywhere(c, await body(c)))

  http.post('/v1/projects/:pid/search/reindex', async (c) => {
    const a = access(c, c.req.param('pid')); need(a, 'admin')
    const b = await body(c)
    if (b.dataset !== undefined && typeof b.dataset !== 'string') throw new SepareError(400, 'bad_request', 'dataset must be a dataset name', { hint: 'Leave it out to rebuild every dataset of the project' })
    const project = app.project(a.projectId)
    const datasets = (b.dataset ? [app.dataset(project, b.dataset)] : app.admin.datasets(project.id)).filter((d) => inDatasetScope(a, d.name))
    // Started, not awaited: a large dataset takes a while. The status route follows it.
    for (const ds of datasets) {
      svc.resetBackoff(ds)
      svc.reindex(project, ds).catch((e) => svc.failed(ds, e))
    }
    app.activity.record({ action: 'search.reindexed', projectId: project.id, actor: a.principal, target: { type: 'project', id: project.id }, details: { datasets: datasets.map((x) => x.name) } })
    return c.json({ ok: true, started: datasets.map((d) => d.name), ...statusFor(a, datasets.map((d) => d.name)) }, 202)
  })
}
