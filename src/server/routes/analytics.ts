// WS-N (TES-250): analytics API.
//   GET    /v1/projects/:pid/analytics/{overview,timeseries,routes,queries,queries/:fingerprint,requests,agents,alerts,settings}   analytics:read
//   GET    /v1/projects/:pid/analytics/{facets,explore,usage,export,live}                                                          analytics:read (TES-362/363, 0.32)
//   GET    /v1/projects/:pid/analytics/media                                                                                     analytics:read (TES-983; names of files also take content:read)
//   PATCH  /v1/projects/:pid/analytics/settings                                                                                  admin
//   POST   /v1/projects/:pid/analytics/alerts/test                                                                               admin (WS-A, TES-253)
//   DELETE /v1/projects/:pid/analytics?confirm=<projectId>                                                                       admin (WS-A, TES-252)
//   GET    /v1/instance/analytics/{overview,timeseries,routes,queries,queries/:fingerprint,requests,agents,alerts,facets,explore,usage,export,live}   instance admins (?project= narrows)
// TES-362 (0.32): every read takes the filter model of src/analytics/filters.ts (range or from/to, tz, compare,
// dimensions with multi-values and not.) and answers with `filters`, `range`, `resolution` and `approximate`; every list
// pages (page, pageSize, sort, order → items, page, pageSize, total, pages). Exports: GET …/analytics/export?view=…&format=csv|ndjson|json
// streams every matching row.
// TES-357: requests/:id is in analytics-requests.ts; TES-363: live in analytics-live.ts.
import { loggingLimits } from '../../activity/limits.ts' // TES-485
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, notFound } from '../../lib/errors.ts'
import { instancePermissions, type Access } from '../../auth/permissions.ts'
import { EXPORT_FORMATS, exportFormat, exportResponse as streamExport, flattenRow } from '../export-stream.ts' // TES-767
import { analytics } from '../../analytics/index.ts'
import { ANALYTICS_DEFAULTS, checkAnalyticsLimits, effectiveAnalytics, normalizeAnalyticsSettings, withoutIp, type AnalyticsSettings, type EffectiveAnalytics } from '../../analytics/settings.ts'
import { effectiveClientDetails } from '../../client-details/settings.ts' // TES-823
import { QUERY_SORTS, type QuerySort } from '../../analytics/report.ts'
import { alertSummary, alertVisibleRules } from '../../analytics/alerts.ts'
import { REQUEST_SORTS, type Filter, type RequestQuery } from '../../analytics/reads.ts' // TES-994: every number comes from collector.read
import { Approx, compareOf, filtersOut, legacyOnly, pageOut, parseDims, parsePaging, parseRange, rangeOut, sortPage, type FilterDim, type ResolvedRange } from '../../analytics/filters.ts'
import { GROUP_DIMS, METRICS, checkFacet, isFilterDim, parseGroupBy, parseMetrics, projectLabel, usage } from '../../analytics/explore.ts'
import { MEDIA_LISTS, MEDIA_SORTS, exploreFiles, mediaFindings, mediaReport, type MediaList } from '../../analytics/media.ts' // TES-983
import { unfilteredDims } from '../../analytics/media-store.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { requestPeriod } from '../../analytics/requests.ts' // TES-357
import type { RequestRow } from '../../analytics/store.ts'
import { registerAnalyticsRequests } from './analytics-requests.ts' // TES-357: request detail
import { registerAnalyticsLive } from './analytics-live.ts' // TES-363
import { guardRetention } from './retention.ts' // TES-517 (B14): retention is set on PATCH …/retention

/** The reader of an analytics route: the filter (project, dataset scope, dimensions), settings and approximations. */
/**
 * `people`: whether the reader sees who called (people's ids and emails, the request log of a query). TES-528 (TES-498):
 * an `ops` instance token reads the instance's summaries without personal data.
 */
export interface Reader { filter: Filter; settings: EffectiveAnalytics; approx: Approx; instance: boolean; people: boolean
  /** The caller's access in the project; null on the instance analytics. */
  access: Access | null }

/** TES-528: what an `ops` instance token may not ask for (it would name people). */
const noPeople = (what: string) => new SepareError(403, 'forbidden', `${what} names people; an ops instance token reads analytics without personal data`, {
  details: { required: 'instance:admin' }, hint: 'Leave the actor dimension out, or read it as an instance admin' })
/** A label that may name a person (an email address) is left out for readers without `people`. */
const personal = (label: unknown) => typeof label === 'string' && label.includes('@')
/** MCP credential kinds that act for one person (src/mcp/credential.ts). */
const PERSON_CREDENTIALS = new Set(['personal', 'local'])

/** The period of a request log read; every filter is a dimension of the reader's filter (TES-517 B17). */
export const logQuery = (q: Record<string, string | undefined>): RequestQuery => requestPeriod(q)

const ROUTE_SORT: Record<string, (x: any) => number | string | null> = {
  requests: (x) => x.requests, p50: (x) => x.p50, p95: (x) => x.p95, p99: (x) => x.p99, errors: (x) => x.errors, errorRate: (x) => x.errorRate, time: (x) => x.totalMs, bytes: (x) => x.bytes, avgMs: (x) => x.avgMs,
  route: (x) => x.route,
}
const AGENT_SORT: Record<string, (x: any) => number | string | null> = { calls: (x) => x.calls, errors: (x) => x.errors, denied: (x) => x.denied, approvals: (x) => x.approvals, avgMs: (x) => x.avgMs ?? null, name: (x) => x.tool ?? x.label ?? x.credential }
const EXPORT_VIEWS = ['requests', 'routes', 'queries', 'agents', 'explore', 'timeseries', 'usage', 'facets', 'media']

export function registerAnalytics(http: Http, app: App, h: Helpers) {
  const limits = () => loggingLimits(app.admin.db)
  const col = () => analytics(app)

  /**
   * Resolve the reader: a project (analytics:read, dataset scope) or the whole instance (instance admins). TES-475:
   * `ops` marks the summary views (not request details), which `ops` instance tokens read too.
   */
  const reader = (c: Context<Env>, pid: string | null, o: { ops?: boolean } = {}): Reader => {
    const q = c.req.query()
    c.header('Cache-Control', 'no-store')
    let filter: Filter, settings: EffectiveAnalytics
    let people = true, access: Access | null = null
    if (pid === null) {
      if (o.ops) people = instancePermissions(h.instanceOps(c)).has('instance:admin')
      else h.instanceAdmin(c)
      const dims = parseDims(q, { instance: true, scope: null })
      if (!people && dims.actor) throw noPeople('Filtering by actor')
      let project: string | null = null
      const p = dims.project
      if (p && p.in.length === 1 && !p.not.length) { project = p.in[0]; delete dims.project }
      // project=- selects instance-level traffic (sign-in, project lists, unknown project ids).
      for (const id of [...(p?.in ?? []), ...(p?.not ?? [])]) if (id && !app.admin.project(id)) throw notFound(`Project ${id}`)
      filter = { project, scope: null, dims }
      settings = { ...ANALYTICS_DEFAULTS }
    } else {
      const a = h.access(c, pid)
      h.need(a, 'analytics:read')
      access = a
      filter = { project: a.projectId, scope: a.datasets, dims: parseDims(q, { instance: false, scope: a.datasets }) }
      settings = effectiveAnalytics(app.project(a.projectId).settings.analytics, limits())
    }
    // One dataset, route group or actor kind: the 0.31 rollups answer exactly, for the whole history.
    if (legacyOnly(filter.dims!)) {
      const d = filter.dims!
      filter.dataset = d.dataset?.in[0]; filter.group = d.group?.in[0]; filter.actorKind = d.actorKind?.in[0]
      filter.dims = {}
    }
    return { filter, settings, approx: new Approx(), instance: pid === null, people, access }
  }
  /** What every report reads: the reader's filter and the range. */
  const at = (rd: Reader, r: ResolvedRange) => ({ f: rd.filter, r })
  const thresholds = (rd: Reader) => ({ enabled: rd.settings.enabled, slowQueryMs: rd.settings.slowQueryMs })
  /** Facets of a dimension, with the names of the projects. */
  const facetsOf = async (rd: Reader, r: ResolvedRange, dim: FilterDim, limit: number) => {
    checkFacet(rd.filter, dim)
    const out = await col().read('facets', { ...at(rd, r), dim, limit }, rd.approx)
    if (dim === 'project') for (const x of out.items) x.label = projectLabel(app, x.value)
    return out
  }
  /**
   * The fields every analytics read answers with. TES-766: slowQueryMs is the slow threshold that applies (the project's
   * setting, the default on the instance analytics): slow requests are ms=<slowQueryMs>.. in every view.
   */
  const common = (rd: Reader, r: ResolvedRange, resolution: string) => ({ filters: filtersOut(allDims(rd.filter)), range: rangeOut(r, { resolution }), resolution, approximate: rd.approx.list, slowQueryMs: rd.settings.slowQueryMs })
  const allDims = (f: Filter) => ({ ...(f.dataset ? { dataset: { in: [f.dataset], not: [] } } : {}), ...(f.group ? { group: { in: [f.group], not: [] } } : {}), ...(f.actorKind ? { actorKind: { in: [f.actorKind], not: [] } } : {}), ...(f.dims ?? {}) })

  // ---------------------------------------------------------------------------------------------- the views (shared by the JSON routes and exports)
  const views = {
    routes: async (c: Context<Env>, rd: Reader, r: ResolvedRange) => {
      const q = c.req.query()
      const p = parsePaging(q, { sorts: Object.keys(ROUTE_SORT), sort: 'requests' })
      const { routes, resolution } = await col().read('routes', at(rd, r), rd.approx)
      return { page: sortPage(routes, p, ROUTE_SORT[p.sort], (x) => x.requests), resolution }
    },
    queries: async (c: Context<Env>, rd: Reader, r: ResolvedRange, all = false) => {
      const q = c.req.query()
      // TES-358: one actor kind (queries that kind of actor ran, from the hourly rows per actor) and failing (errors > 0).
      let kind = rd.filter.actorKind
      const kd = rd.filter.dims?.actorKind
      if (kd && kd.in.length === 1 && !kd.not.length) { kind = kd.in[0]; delete rd.filter.dims!.actorKind }
      // On the query list, q searches the query text (normalized text and sample), the fingerprint and, unless
      // searchIn=text (TES-367), the requests that ran the query (route, path, tag, actor, error: the sampled log).
      if (rd.filter.dims?.q) delete rd.filter.dims.q
      if (q.searchIn !== undefined && q.searchIn !== 'text' && q.searchIn !== 'all') throw new SepareError(400, 'bad_request', 'searchIn must be text or all', { hint: 'searchIn=text searches only the GROQ text; all (the default) also the fingerprint and the requests that ran the query' })
      const p = parsePaging(q, { sorts: QUERY_SORTS, sort: 'count' })
      // TES-528: without `people` the search never goes through the request log (it would find the queries of a person).
      const x = await col().read('queries', { ...at(rd, r), search: q.q?.trim() || undefined, searchIn: q.searchIn === 'text' || !rd.people ? 'text' : 'all', actorKind: kind, failing: h.bool(q.failing),
        sort: p.sort as QuerySort, order: p.order, page: all ? null : { offset: p.offset, pageSize: p.pageSize } }, rd.approx)
      return { items: x.items, ...pageOut(p, x.total), resolution: x.resolution, totalMs: x.totalMs }
    },
    agents: async (c: Context<Env>, rd: Reader, r: ResolvedRange) => {
      const q = c.req.query()
      const report = await col().read('agents', at(rd, r), rd.approx)
      // TES-528: without `people`, the labels of credentials that act for a person (personal agent
      // tokens) and labels that are emails are left out; service tokens keep theirs.
      if (!rd.people) report.credentials = report.credentials.map((k) => (PERSON_CREDENTIALS.has(k.kind) || personal(k.label) ? { ...k, label: null } : k))
      const list = q.list ?? 'tools'
      if (list !== 'tools' && list !== 'credentials') throw new SepareError(400, 'bad_request', 'list must be tools or credentials', { hint: 'list=tools pages the tools, list=credentials the agents (credentials)' })
      const p = parsePaging(q, { sorts: Object.keys(AGENT_SORT), sort: 'calls' })
      return { report, list, page: sortPage(list === 'tools' ? report.tools : report.credentials as any[], p, AGENT_SORT[p.sort], (x) => x.calls) }
    },
  }

  // ---------------------------------------------------------------------------------------------- handlers
  const OPS = { ops: true } // TES-475: the summary views (not the request log, which names the people who called, nor exports)
  const handlers: Record<string, (c: Context<Env>, pid: string | null) => Promise<Response>> = {
    overview: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const r = parseRange(c.req.query())
      const read = col().read('overview', { ...at(rd, r), s: thresholds(rd) }, rd.approx)
      // TES-983: findings about the media files, when the filters are ones media traffic is kept by.
      const media = rd.access && !unfilteredDims(rd.filter).length ? mediaFindings({ c: col(), f: rd.filter, r, approx: rd.approx, access: rd.access }) : null
      const [{ range, insights, recentErrors, projects, ...numbers }, findings, alerts] = await Promise.all([read, media, alertSummary(col(), rd.filter.project, r, rd.filter.scope)])
      if (findings && numbers.totals.requests) insights.push(...findings)
      const out = { range, settings: rd.settings, ...numbers, insights, alerts, recentErrors }
      const extra: Record<string, unknown> = {}
      if (projects) extra.projects = projects.map((p) => ({ ...p, name: p.key ? app.admin.project(p.key)?.name ?? null : '(instance)' }))
      return c.json({ ...out, ...extra, filters: filtersOut(allDims(rd.filter)), resolution: (out.range as { resolution?: string }).resolution, approximate: rd.approx.list })
    },
    timeseries: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const r = parseRange(c.req.query())
      const s = await col().read('series', at(rd, r), rd.approx)
      const cr = compareOf(r)
      return c.json({ ...common(rd, r, s.resolution), range: rangeOut(r, { resolution: s.resolution, interval: s.step }), points: s.points, ...(cr ? { compare: { range: rangeOut(cr), points: s.compare! } } : {}) })
    },
    routes: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const r = parseRange(c.req.query())
      const { page, resolution } = await views.routes(c, rd, r)
      const { all, ...rest } = page
      return c.json({ ...common(rd, r, resolution), ...rest })
    },
    queries: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const r = parseRange(c.req.query())
      const x = await views.queries(c, rd, r)
      return c.json({ ...common(rd, r, x.resolution), items: x.items, page: x.page, pageSize: x.pageSize, total: x.total, pages: x.pages, sort: x.sort, order: x.order,
        totalMs: x.totalMs })
    },
    query: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const r = parseRange(c.req.query())
      const fp = c.req.param('fingerprint')!
      if (!/^[a-f0-9]{16}$/.test(fp)) throw new SepareError(404, 'not_found', 'Query fingerprint not found', { hint: 'A fingerprint is 16 hex characters; list them with GET …/analytics/queries (MCP: list_analytics_queries)' })
      // TES-358: numbers with the previous period, formatted query, callers, errors, sizes, recent runs, recommendations.
      const { projects, ...found } = await col().read('query', { ...at(rd, r), fingerprint: fp, s: thresholds(rd) }, rd.approx)
      const full = { ...found, ...(projects ? { projects: projects.map(({ project, ...x }) => ({ project, name: project ? app.admin.storedProject(project)?.name ?? null : '(instance)', ...x })) } : {}) }
      // TES-528: without `people`, the query's callers are their kinds only, the recent runs (request log rows with
      // addresses and labels) and the logged parameter values are left out.
      const out = rd.people ? full : {
        ...full,
        actors: full.actors.map((x) => (x.actorKind === 'user' || personal(x.label) ? { ...x, actor: null, label: null } : x)),
        recent: [], params: full.params.map((x) => ({ ...x, value: null, redacted: x.logged })),
      }
      if (rd.filter.dims) for (const d of Object.keys(rd.filter.dims)) rd.approx.add(d, 'Query statistics are kept per dataset and fingerprint: only the recent runs and sources are filtered')
      return c.json({ ...out, filters: filtersOut(allDims(rd.filter)), resolution: out.range.resolution, approximate: rd.approx.list })
    },
    requests: async (c, pid) => {
      const rd = reader(c, pid)
      const q = c.req.query()
      const r = parseRange(q)
      const num = (v: string | undefined, name: string) => { if (!v) return undefined; const n = Number(v); if (!Number.isInteger(n) || n < 0) throw new SepareError(400, 'bad_request', `${name} must be a request id`, { hint: `Pass ${name}=<id> from a request row` }); return n }
      const p = parsePaging(q, { sorts: REQUEST_SORTS, sort: 'time' })
      const after = num(q.after, 'after'), before = num(q.before, 'before')
      const lq = logQuery(q)
      const [{ items, total }] = await Promise.all([col().read('requests', { f: rd.filter, q: lq, page: { offset: p.offset, pageSize: p.pageSize, sort: p.sort, order: p.order, after, before } }, rd.approx), noteLogReach(rd, lq)])
      return c.json({ ...common(rd, r, 'raw'), items, ...pageOut(p, total), nextBefore: items.length ? items[items.length - 1].id : null, latestId: items[0]?.id ?? null })
    },
    agents: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const r = parseRange(c.req.query())
      const { report, list, page } = await views.agents(c, rd, r)
      const { all, ...rest } = page
      return c.json({ ...report, ...common(rd, r, 'hour'), range: report.range, list, ...rest })
    },
    // WS-A (TES-253): alert rules with their state, firing alerts and the event history (default range 7d).
    alerts: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const q = c.req.query()
      const r = parseRange({ range: '7d', ...q })
      for (const d of Object.keys(allDims(rd.filter))) rd.approx.add(d, 'Alerts are not filtered: rules watch the whole project (or the dataset they name)')
      const p = parsePaging(q, { sorts: ['time'], sort: 'time' })
      const summary = await alertSummary(col(), rd.filter.project, r, rd.filter.scope, 100_000)
      const page = summary.recent.slice(p.offset, p.offset + p.pageSize)
      const paging = { items: page, ...pageOut(p, summary.recent.length) }
      if (p.order === 'asc') paging.items = [...summary.recent].reverse().slice(p.offset, p.offset + p.pageSize)
      const base = { ...common(rd, r, 'raw'), ...paging }
      if (rd.filter.project === null || rd.filter.project === '') return c.json({ ...base, firing: summary.firing })
      const project = app.project(rd.filter.project)
      const s = effectiveAnalytics(project.settings.analytics, limits())
      const visible = rd.filter.scope ? new Set(alertVisibleRules(col(), project.id, rd.filter.scope)) : null
      return c.json({ ...base, rules: (await col().alerts.status(project)).filter((x) => !visible || visible.has(x.id)), firing: summary.firing,
        channels: rd.filter.scope ? null : channelsOut(project.id, s.alerts.email, s.alerts.webhooks), evaluatedEveryMs: col().opts.alertMs })
    },
    // TES-362: the top values of a dimension.
    facets: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const q = c.req.query()
      const r = parseRange(q)
      if (!q.dim || !isFilterDim(q.dim)) throw new SepareError(400, 'bad_request', 'Pass dim=<dimension>', { details: { dim: q.dim ?? null }, hint: `dim is one of ${GROUP_DIMS.join(', ')}` })
      if (!rd.people && q.dim === 'actor') throw noPeople('The actor facet')
      const limit = parsePaging({ pageSize: q.limit ?? '20' }, { sorts: ['count'], sort: 'count' }).pageSize
      return c.json(await facetsOf(rd, r, q.dim, limit))
    },
    // TES-362: metrics by any dimensions over time.
    explore: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const q = c.req.query()
      const r = parseRange(q)
      return c.json({ ...await exploreOf(c, rd, r, false), slowQueryMs: rd.settings.slowQueryMs })
    },
    // TES-983: requests of the media library's files. Only for a project: the names are its library's.
    media: async (c, pid) => {
      const rd = reader(c, pid)
      const r = parseRange(c.req.query())
      const media = await mediaOf(c, rd, r, false)
      return c.json({ ...common(rd, r, 'day'), ...media })
    },
    // TES-363: usage per month and content per dataset.
    usage: async (c, pid) => {
      const rd = reader(c, pid, OPS)
      const q = c.req.query()
      const tz = q.tz || 'UTC'
      parseRange({ range: '24h', tz })
      const months = q.months ? Number(q.months) : 13
      for (const d of Object.keys(rd.filter.dims ?? {})) rd.approx.add(d, 'Usage counts the whole project (or one dataset): this filter is not applied')
      const u = await usage(col(), rd.filter, months, tz)
      return c.json({ ...u, filters: filtersOut(allDims(rd.filter)), resolution: 'month', approximate: rd.approx.list })
    },
    // TES-363: every matching row of a view, streamed.
    export: async (c, pid) => {
      const rd = reader(c, pid)
      const q = c.req.query()
      const view = q.view ?? 'requests'
      if (!EXPORT_VIEWS.includes(view)) throw new SepareError(400, 'bad_request', `Unknown export view "${view}"`, { hint: `view is one of ${EXPORT_VIEWS.join(', ')}` })
      const r = parseRange(view === 'usage' ? { range: '24h', ...q } : q)
      return exportResponse(c, rd, r, view)
    },
  }

  const mediaOf = async (c: Context<Env>, rd: Reader, r: ResolvedRange, all: boolean) => {
    const q = c.req.query()
    const list = (q.list || 'files') as MediaList
    if (!MEDIA_LISTS.includes(list)) throw new SepareError(400, 'bad_request', `list must be one of ${MEDIA_LISTS.join(', ')}`, { hint: 'files: the busiest files; large: images sent without a size; missing: addresses without a file; origins: the websites that show the files' })
    const paging = parsePaging(all ? { sort: q.sort, order: q.order } : q, { sorts: [...MEDIA_SORTS], sort: list === 'large' ? 'large' : 'requests' })
    return mediaReport({ c: col(), f: rd.filter, r, approx: rd.approx, access: rd.access! }, { list, paging, all })
  }
  const exploreOf = async (c: Context<Env>, rd: Reader, r: ResolvedRange, all: boolean) => {
    const q = c.req.query()
    const metrics = parseMetrics(q.metrics)
    // TES-983: files are a list of their own (kept per day, named for those who may see them).
    if (q.groupBy?.split(',').map((x) => x.trim()).includes('file')) {
      if (!rd.access) throw new SepareError(400, 'bad_request', 'groupBy=file is for the analytics of a project', { hint: 'Ask GET /v1/projects/<project>/analytics/explore?groupBy=file' })
      if (q.groupBy.trim() !== 'file') throw new SepareError(400, 'bad_request', 'groupBy=file stands alone', { hint: 'Group by file only; filter by dataset, source or origin' })
      const paging = parsePaging(all ? { sort: q.sort, order: q.order } : q, { sorts: [...METRICS, 'downloads', 'plays', 'key'], sort: 'requests' })
      return { filters: filtersOut(allDims(rd.filter)), range: rangeOut(r, { resolution: 'day', interval: 86400 }), approximate: rd.approx.list, ...await exploreFiles({ c: col(), f: rd.filter, r, approx: rd.approx, access: rd.access }, { metrics, paging }) }
    }
    const groupBy = parseGroupBy(q.groupBy, rd.instance)
    if (!rd.people && groupBy.includes('actor')) throw noPeople('Grouping by actor')
    const paging = all ? { page: 1, pageSize: Number.MAX_SAFE_INTEGER, sort: q.sort || 'requests', order: (q.order || 'desc') as 'asc' | 'desc', offset: 0 }
      : parsePaging(q, { sorts: [...METRICS, 'key'], sort: 'requests' })
    if (all && ![...METRICS, 'key'].includes(paging.sort)) throw new SepareError(400, 'bad_request', `sort must be one of ${[...METRICS, 'key'].join(', ')}`)
    const seriesLimit = parsePaging({ pageSize: q.seriesLimit ?? '10' }, { sorts: ['x'], sort: 'x' }).pageSize
    const out = await col().read('explore', { ...at(rd, r), metrics, groupBy, paging, seriesLimit: Math.min(seriesLimit, 20) }, rd.approx)
    if (groupBy.includes('project')) for (const x of out.table.items) x.labels.project = projectLabel(app, x.group.project)
    return out
  }

  /** A list of requests that starts before the request log is complete says so, and why. */
  const noteLogReach = async (rd: Reader, lq: RequestQuery) => {
    if (!lq.since) return
    const { limitedBy, since, completeSince } = await col().logReach(rd.filter.project, rd.instance ? null : rd.settings.retentionDays)
    // The retention is counted back from now, and "the last 7 days" from when the request came in: a slow answer is no gap.
    if (since === null || lq.since >= (limitedBy === 'size' ? since : since - 60_000)) return
    const s = rd.settings
    rd.approx.add('range', limitedBy === 'size' ? `The request log is complete since ${completeSince}: older requests were deleted because the log reached its size limit (now ${limits().analytics.maxLogGb} GB for the server). Charts and counts still cover them`
      : `The request log keeps ${s.retentionDays} days (settings.analytics.retentionDays) and is sampled (sampleRate ${s.sampleRate})`)
  }
  /** Every request of an export, page by page as it is downloaded. */
  async function* allRequests(rd: Reader, q: RequestQuery) {
    for (let before: number | null = null; ;) {
      const rows: RequestRow[] = await col().read('requestRows', { f: rd.filter, q, before, limit: EXPORT_ROWS })
      yield* rows
      if (rows.length < EXPORT_ROWS) return
      before = rows[rows.length - 1].id
    }
  }

  // ---------------------------------------------------------------------------------------------- exports (TES-363)
  async function exportResponse(c: Context<Env>, rd: Reader, r: ResolvedRange, view: string): Promise<Response> {
    const q = c.req.query()
    const format = exportFormat(q.format)
    // TES-485: exports are recorded like activity exports (the request log holds IP addresses and user agents).
    app.activity.record({ action: 'analytics.exported', category: 'data', projectId: rd.instance ? null : rd.filter.project ?? null, actor: c.get('principal'),
      target: { type: 'analytics', id: view }, details: { view, format, filters: filtersOut(allDims(rd.filter)), range: { from: new Date(r.from).toISOString(), to: new Date(r.to).toISOString() } } })
    let items: Iterable<Record<string, unknown>> | AsyncIterable<Record<string, unknown>>
    let header: string[] | null = null
    if (view === 'requests') {
      const lq = logQuery(q)
      await noteLogReach(rd, lq)
      // The first page before the answer starts: an error is still an error, not a broken file.
      const rows = allRequests(rd, lq), first = await rows.next()
      items = (async function* () { if (!first.done) { yield first.value; yield* rows } })()
      header = REQUEST_COLUMNS
    } else if (view === 'routes') items = (await views.routes(c, rd, r)).page.all
    else if (view === 'queries') items = (await views.queries(c, rd, r, true)).items
    else if (view === 'agents') items = (await views.agents(c, rd, r)).page.all
    else if (view === 'timeseries') { items = (await col().read('series', at(rd, r), rd.approx)).points.map((p) => ({ ...p, time: new Date(p.t).toISOString() })) }
    else if (view === 'explore') items = (await exploreOf(c, rd, r, true)).table.items as Record<string, unknown>[]
    else if (view === 'media') {
      if (!rd.access) throw new SepareError(400, 'bad_request', 'The media export is for the analytics of a project', { hint: 'Export it with GET /v1/projects/<project>/analytics/export?view=media' })
      items = (await mediaOf(c, rd, r, true)).items as Record<string, unknown>[]
    } else if (view === 'usage') items = (await usage(col(), rd.filter, q.months ? Number(q.months) : 13, q.tz || 'UTC')).items as unknown as Record<string, unknown>[]
    else {
      if (!q.dim || !isFilterDim(q.dim)) throw new SepareError(400, 'bad_request', 'Pass dim=<dimension> to export facets', { hint: 'For example view=facets&dim=origin' })
      items = (await facetsOf(rd, r, q.dim, 100_000)).items
    }
    const project = rd.filter.project === null ? 'instance' : rd.filter.project || 'instance-traffic'
    const stamp = (t: number) => new Date(t).toISOString().slice(0, 16).replace(/[:]/g, '').replace('T', '-')
    // TES-767: the stream is src/server/export-stream.ts (shared with the security exports).
    return streamExport({ format, items, header, filename: `separe-${project}-${view}-${stamp(r.from)}_${stamp(r.to)}.${EXPORT_FORMATS[format].ext}`, flatten,
      meta: { filters: filtersOut(allDims(rd.filter)), range: rangeOut(r), view, approximate: rd.approx.list, generatedAt: new Date().toISOString() }, headers: { 'x-separe-export-view': view } })
  }

  for (const [name, fn] of Object.entries(handlers)) {
    const sub = name === 'query' ? 'queries/:fingerprint' : name
    http.get(`/v1/projects/:pid/analytics/${sub}`, (c) => fn(c, c.req.param('pid')))
    if (name !== 'media') http.get(`/v1/instance/analytics/${sub}`, (c) => fn(c, null))
  }

  /** Alert channels with webhook names (ids that no longer exist are reported as missing). */
  const channelsOut = (pid: string, email: string[], webhooks: string[]) => ({
    email, webhooks: webhooks.map((id) => { const w = app.admin.hook(pid, id); return w ? { id, name: w.name, enabled: w.enabled } : { id, name: null, enabled: false, missing: true } }),
  })

  // ---------------------------------------------------------------------------------------------- settings
  // TES-298: alert emails go through the project's email settings, so the hint describes those (not the instance transport).
  const emailOf = (pid: string) => {
    const e = app.email.deliveryStatus(pid)
    return { delivers: e.ok || e.mode === 'sandbox', status: { mode: e.mode, ok: e.ok, provider: e.provider, inherited: e.inherited, sandbox: e.sandbox, message: e.message, hint: e.hint } }
  }
  /**
   * The settings as a reader sees them. A dataset-scoped reader gets what the alerts route shows it: only the rules
   * limited to one of its datasets, and no channels (alert email addresses, webhooks).
   */
  const settingsOut = async (pid: string, scope: string[] | null = null) => {
    const project = app.project(pid)
    const scoped = <T extends { alerts?: AnalyticsSettings['alerts'] }>(s: T): T => {
      if (!scope || !s.alerts) return s
      return { ...s, alerts: { ...s.alerts, rules: (s.alerts.rules ?? []).filter((r) => r.dataset && scope.includes(r.dataset)), email: [], webhooks: [] } }
    }
    const mail = emailOf(pid)
    const collector = col()
    let storage = null
    try {
      const [sizes, reach] = await Promise.all([collector.read('storage', { project: pid }), collector.logReach(pid, effectiveAnalytics(project.settings.analytics, limits()).retentionDays)])
      storage = {
        ...sizes, erasing: collector.erasing(pid),
        log: { bytes: reach.bytes, completeSince: reach.completeSince, limitedBy: reach.limitedBy }, // TES-994: how far back the request log reaches
      }
    } catch { /* the database cannot be read: report without sizes */ }
    return {
      settings: scoped(effectiveAnalytics(project.settings.analytics, limits())), stored: scoped(withoutIp(project.settings.analytics ?? {})), defaults: ANALYTICS_DEFAULTS,
      // TES-485: what the instance allows (the Studio disables settings above it).
      limits: { maxRetentionDays: limits().analytics.maxRetentionDays, logParams: limits().analytics.logParams, maxLogGb: limits().analytics.maxLogGb },
      // TES-823: how the request log keeps addresses, from the client details policy (the one place it is set).
      ip: { mode: effectiveClientDetails(app, { projectId: pid }).ip, follows: 'client_details' as const },
      instance: { enabled: collector.opts.enabled, minuteDays: collector.opts.minuteDays, hourDays: collector.opts.hourDays, maxLogRate: collector.opts.maxLogRate, flushMs: collector.opts.flushMs,
        minuteStatsHours: collector.opts.minuteStatsHours, alertMs: collector.opts.alertMs, emailDelivers: mail.delivers },
      emailStatus: mail.status,
      // WS-A: webhooks an alert can be sent to (names only; URLs and secrets stay on the webhooks routes).
      webhooks: scope ? [] : app.admin.hooks(pid).map((w) => ({ id: w.id, name: w.name, enabled: w.enabled })),
      // Null while the analytics database does not answer. The engine only: where it is, is for instance admins.
      storage, engine: collector.engine.name,
    }
  }
  http.get('/v1/projects/:pid/analytics/settings', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'analytics:read')
    c.header('Cache-Control', 'no-store')
    return c.json(await settingsOut(a.projectId, a.datasets))
  })
  http.patch('/v1/projects/:pid/analytics/settings', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'admin')
    const b = await h.body<Record<string, unknown>>(c)
    const patch = normalizeAnalyticsSettings(b.settings ?? b)
    guardRetention(c, a.projectId, 'analytics', 'retentionDays', patch.retentionDays, effectiveAnalytics(app.project(a.projectId).settings.analytics, limits()).retentionDays) // TES-517 (B14)
    checkAnalyticsLimits(patch, limits()) // TES-485: 400 logging_limit_exceeded
    for (const id of patch.alerts?.webhooks ?? []) {
      if (!app.admin.hook(a.projectId, id)) throw new SepareError(400, 'invalid_analytics_settings', `settings.analytics.alerts.webhooks: no webhook ${id} in this project`, { hint: 'List the project webhooks with GET /v1/projects/:id/hooks (MCP: call_api) and use their ids' })
    }
    const project = app.project(a.projectId)
    const next = { ...withoutIp(project.settings.analytics ?? {}), ...patch }
    app.admin.updateProject(a.projectId, { settings: { analytics: next } })
    col().invalidate(a.projectId)
    app.activity.record({ action: 'analytics.settings_updated', projectId: a.projectId, actor: c.get('principal'), target: { type: 'project', id: a.projectId }, details: { fields: Object.keys(patch), ...(patch.alerts ? { alertRules: patch.alerts.rules?.length ?? 0 } : {}) } })
    return c.json(await settingsOut(a.projectId))
  })

  // ---------------------------------------------------------------------------------------------- alerts test (WS-A, TES-253)
  http.post('/v1/projects/:pid/analytics/alerts/test', async (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'admin')
    const project = app.project(a.projectId)
    const s = effectiveAnalytics(project.settings.analytics, limits())
    if (!s.alerts.email.length && !s.alerts.webhooks.length) throw new SepareError(400, 'no_alert_channels', 'No alert channels are configured', { hint: 'Add email addresses or webhook ids to settings.analytics.alerts (PATCH …/analytics/settings), then test again' })
    const result = await col().alerts.test(project)
    app.activity.record({ action: 'analytics.alert_tested', projectId: a.projectId, actor: c.get('principal'), target: { type: 'project', id: a.projectId }, details: { email: result.email.length, webhooks: result.webhooks.length } })
    const mail = emailOf(a.projectId)
    return c.json({ ...result, emailDelivers: mail.delivers, emailStatus: mail.status })
  })

  registerAnalyticsRequests(http, app, h, reader) // TES-357
  registerAnalyticsLive(http, app, h, reader) // TES-363

  // ---------------------------------------------------------------------------------------------- erase (WS-A, TES-252)
  http.delete('/v1/projects/:pid/analytics', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid'))
    h.need(a, 'admin')
    const dryRun = h.bool(c.req.query('dryRun'))
    const collector = col()
    const before = await collector.read('storage', { project: a.projectId })
    const rows = Object.values(before.rows).reduce((x, y) => x + y, 0)
    if (dryRun) return c.json({ dryRun: true, projectId: a.projectId, rows: before.rows, total: rows, oldestRequest: before.oldestRequest })
    if (c.req.query('confirm') !== a.projectId) {
      throw new SepareError(400, 'confirmation_required', 'Pass ?confirm=<projectId> to erase this project\'s analytics', { hint: `Add ?confirm=${a.projectId}. Run with ?dryRun=1 first to see what would be erased; settings and alert rules are kept` })
    }
    // TES-994: the erase runs in short steps. A large one goes on after the answer, also across a restart.
    const complete = await Promise.race([collector.erase(a.projectId), new Promise<boolean>((r) => setTimeout(() => r(false), collector.opts.eraseWaitMs).unref())])
    app.activity.record({ action: 'analytics.erased', projectId: a.projectId, actor: c.get('principal'), target: { type: 'project', id: a.projectId }, details: { rows: before.rows, total: rows } })
    if (complete) return c.json({ erased: true, projectId: a.projectId, rows: before.rows, total: rows })
    return c.json({ erased: false, erasing: true, projectId: a.projectId, rows: before.rows, total: rows,
      hint: 'The erase goes on in the background, also after a restart of the server; requests of the project are not recorded until it is done. GET …/analytics/settings has storage.erasing while it runs' }, 202)
  })
}

/** Requests one read of an export takes from the log. */
const EXPORT_ROWS = 1000

/** Stable CSV columns of a request export (the order of the request list). */
const REQUEST_COLUMNS = ['id', 'time', 'project', 'dataset', 'method', 'route', 'path', 'query', 'status', 'ms', 'bytes', 'requestBytes', 'cache', 'source', 'origin', 'client', 'tag', 'types',
  'actorKind', 'actor', 'actorLabel', 'tool', 'group', 'firewall.action', 'firewall.rule', 'ip', 'userAgent', 'referer', 'fingerprint', 'error', 'errorMessage', 'errorId', 'requestId']

/** One level of nested objects as "a.b" columns; arrays joined with ", " (CSV only). */
function flatten(row: Record<string, unknown>): Record<string, unknown> {
  const out = flattenRow(row)
  if ('firewall' in row && row.firewall === null) { out['firewall.action'] = null; out['firewall.rule'] = null; delete out.firewall }
  return out
}
