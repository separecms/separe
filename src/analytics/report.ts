// WS-N (TES-253): analytics reports for the API, the Studio and MCP: time ranges, overview with insights, timeseries,
// routes, queries, request log and agent (MCP) usage. Reads only; all numbers come from AnalyticsStore.
// TES-362 (0.32): every report takes the filter model of filters.ts. Filters that only the 0.31 rollups know (one
// dataset, route group or actor kind) read those rollups, which cover the whole history; any other filter reads the
// filterable rollups (dim_hour, dim_minute), and a range that starts before they existed is reported in `approximate`.
import { toCsv } from '../lib/csv.ts'
import { redactParam } from '../lib/redact.ts' // TES-687: the one redactor of the logs
import { SepareError, badRequest } from '../lib/errors.ts'
import type { Collector } from './collector.ts'
import type { EffectiveAnalytics } from './settings.ts'
import { ratio, round, type AnalyticsStore, type CubeDim, type Filter, type Range, type Totals } from './store.ts'
import type { AlertEvent, AlertStatus } from './alerts.ts'
import { recommend } from './recommend.ts' // TES-358
import { formatGroq, groqParamNames } from '../query/format.ts' // TES-358
import { Approx, LOG_ONLY_DIMS, alignOffset, compareOf, previousOf, rangeOut as rangeJson, usedDims, type ResolvedRange } from './filters.ts' // TES-362

export { RANGES, parseRange } from './filters.ts'
export type { ResolvedRange } from './filters.ts'

// ------------------------------------------------------------------------------------------------ TES-362: the view
/** What every report needs: the collector, the reader's filter, the range and where filters could not be applied. */
export interface View { c: Collector; f: Filter; r: ResolvedRange; approx: Approx }

/** True when the filter needs the filterable rollups (any dimension beyond one dataset, group or actor kind). */
export const filtered = (f: Filter): boolean => !!f.dims && usedDims(f.dims).length > 0

/** Report the filters the rollups cannot apply: text, duration, query fingerprint, request id and error code (the request log only). */
export function noteCubeCoverage(v: View) {
  if (!filtered(v.f)) return
  for (const d of usedDims(v.f.dims!)) {
    if (!LOG_ONLY_DIMS.includes(d)) continue
    v.approx.add(d, d === 'q' ? 'Text search applies to the request log only (GET …/analytics/requests); totals and charts are not narrowed by it'
      : `${d} is kept in the request log only (GET …/analytics/requests); totals and charts are not narrowed by it`)
  }
}

/** The rollup tables for a range: the 0.31 rollups for unfiltered views, the filterable ones otherwise. */
function tables(v: View, r: ResolvedRange) {
  const store = v.c.store()
  if (filtered(v.f)) {
    const t = store.cubeTable(r, r.step, v.c.opts.minuteStatsHours)
    return { cube: true as const, table: t, step: Math.max(r.step, t === 'dim_hour' ? 3600 : 60), resolution: t === 'dim_minute' ? 'minute' : 'hour' }
  }
  const t = store.rollupTable(r, r.step, v.c.opts.minuteDays)
  return { cube: false as const, table: t, step: Math.max(r.step, t === 'rollup_hour' ? 3600 : 60), resolution: t === 'rollup_minute' ? 'minute' : 'hour' }
}

export function totalsFor(v: View, r: ResolvedRange = v.r): Totals {
  const t = tables(v, r)
  return t.cube ? v.c.store().cubeTotals(v.f, r, t.table) : v.c.store().totals(v.f, r, t.table)
}

export function seriesFor(v: View, r: ResolvedRange = v.r) {
  const t = tables(v, r)
  const off = alignOffset(r, t.step)
  return { points: t.cube ? v.c.store().cubeSeries(v.f, r, t.table, t.step, off) : v.c.store().timeseries(v.f, r, t.table, t.step, off), resolution: t.resolution, step: t.step }
}

const BY_COL: Record<string, CubeDim | 'project'> = { grp: 'grp', principal: 'principal', dataset: 'dataset', project: 'project' }
export function breakdownFor(v: View, by: 'grp' | 'principal' | 'dataset' | 'project') {
  const t = tables(v, v.r)
  if (!t.cube) return v.c.store().breakdown(v.f, v.r, t.table, by)
  return v.c.store().cubeGroup(v.f, v.r, t.table, [BY_COL[by]] as CubeDim[]).map((x) => ({ key: String(x.key[by]), requests: x.metrics.requests, errors: x.metrics.errors, s5: x.metrics.s5,
    avgMs: x.metrics.avgMs, p50: x.metrics.p50, p95: x.metrics.p95, bytes: x.metrics.bytes, cacheHitRatio: x.metrics.cacheHitRatio }))
}

/**
 * Top values of dimensions (overview: sources, origins, clients, tags, types), from the filterable rollups: the values
 * that are set, most requests first, at most `limit` each. TES-508: one read of the rows for every list.
 */
export function topValues(v: View, lists: { dim: CubeDim; limit: number }[]) {
  const store = v.c.store()
  const t = store.cubeTable(v.r, v.r.step, v.c.opts.minuteStatsHours)
  return store.cubeGroupEach(v.f, v.r, t, lists.map((l) => ({ dim: l.dim, limit: l.limit + 1 }))).map((rows, i) => {
    const { dim, limit } = lists[i]
    return rows.filter((x) => x.key[dim] !== '').slice(0, limit)
      .map((x) => ({ key: String(x.key[dim]), requests: x.metrics.requests, errors: x.metrics.errors, errorRate: x.metrics.errorRate, p95: x.metrics.p95 }))
  })
}

/** Routes in the range: the route statistics tables, or the filterable rollups grouped by method and route. */
export function routesFor(v: View) {
  const store = v.c.store()
  if (!filtered(v.f)) {
    const stats = store.statsTable(v.r, v.c.opts.minuteStatsHours)
    return { routes: store.routes(v.f, v.r, stats), resolution: stats as string }
  }
  const t = store.cubeTable(v.r, v.r.step, v.c.opts.minuteStatsHours)
  const routes = store.cubeGroup(v.f, v.r, t, ['method', 'route', 'grp']).map((x) => {
    const m = x.metrics
    return { method: String(x.key.method), route: String(x.key.route), group: String(x.key.grp), requests: m.requests, errors: m.errors, serverErrors: m.s5, errorRate: m.errorRate,
      avgMs: m.avgMs, p50: m.p50, p95: m.p95, p99: m.p99, maxMs: m.maxMs, totalMs: m.avgMs === null ? null : round(m.avgMs * m.requests), bytes: m.bytes, avgBytes: m.requests ? Math.round(m.bytes / m.requests) : 0, cacheHitRatio: m.cacheHitRatio }
  })
  return { routes, resolution: t === 'dim_minute' ? 'minute' : 'hour' }
}

/**
 * Queries in the range. Query statistics are kept per dataset and fingerprint only: other filters narrow the list to
 * the fingerprints that matching requests of the (sampled) request log ran, and are reported as approximate.
 */
export function queriesFor(v: View, opts: { search?: string; searchIn?: 'text' | 'all'; actorKind?: string } = {}) {
  const store = v.c.store()
  const stats = store.statsTable(v.r, v.c.opts.minuteStatsHours)
  // TES-367: searchIn "all" (the default) also matches queries whose requests match the search (sampled request log).
  const searchFps = opts.search && opts.searchIn !== 'text' ? store.fingerprintsMatching({ ...v.f, dims: { q: { in: [opts.search], not: [] } } }, v.r) : undefined
  let rows = store.queries(v.f, v.r, { ...opts, searchFps }, stats)
  if (searchFps?.size && rows.some((x) => !x.textMatch)) v.approx.add('q', 'Queries found through their requests (route, path, tag, actor, error) come from the sampled request log; searchIn=text searches only the query text', 'queries')
  if (filtered(v.f)) {
    const fps = store.fingerprintsMatching(v.f, v.r)
    rows = rows.filter((x) => fps.has(x.fingerprint))
    for (const d of usedDims(v.f.dims!)) v.approx.add(d, 'Queries are matched through the sampled request log (kept for the analytics retention period); their numbers cover every run of the query', 'queries')
  }
  return { rows, resolution: stats as string }
}

export const rangeOut = (r: ResolvedRange, table?: string) => rangeJson(r, table ? { resolution: table === 'rollup_minute' || table === 'dim_minute' || table === 'minute' ? 'minute' : 'hour' } : {})
const prev = previousOf

export type QuerySort = 'count' | 'slowest' | 'expensive' | 'errors' | 'recent' | 'errorRate' | 'p50' | 'p95' | 'max' | 'avg' | 'size' | 'cache'
type Sortable = { count: number; p50?: number | null; p95: number | null; maxMs?: number | null; avgMs?: number | null; totalMs: number | null; errors: number; avgBytes?: number; cacheHitRatio?: number | null; lastSeen: string | null }
/** TES-358: one sortable value per column; null values sort last in both directions. */
const SORT_KEYS: Record<QuerySort, (x: Sortable) => number | string | null> = {
  count: (x) => x.count, slowest: (x) => x.p95, expensive: (x) => x.totalMs, errors: (x) => x.errors, recent: (x) => x.lastSeen,
  errorRate: (x) => (x.count ? x.errors / x.count : null), p50: (x) => x.p50 ?? null, p95: (x) => x.p95, max: (x) => x.maxMs ?? null, avg: (x) => x.avgMs ?? null,
  size: (x) => x.avgBytes ?? null, cache: (x) => x.cacheHitRatio ?? null,
}
export const QUERY_SORTS = Object.keys(SORT_KEYS) as QuerySort[]
export function sortQueries<T extends Sortable>(list: T[], sort: QuerySort, order: 'asc' | 'desc' = 'desc'): T[] {
  const key = SORT_KEYS[sort]
  if (!key) throw badRequest(`sort must be one of ${QUERY_SORTS.join(', ')}`, undefined, 'Sort by a column: count (runs), errors, errorRate, p50, p95, max, avg, size, cache, expensive (total time) or recent')
  if (order !== 'asc' && order !== 'desc') throw badRequest('order must be asc or desc')
  const dir = order === 'asc' ? 1 : -1
  return [...list].sort((a, b) => {
    const x = key(a), y = key(b)
    if (x === null && y === null) return b.count - a.count
    if (x === null) return 1
    if (y === null) return -1
    const c = typeof x === 'string' ? x.localeCompare(String(y)) : x - (y as number)
    return c * dir || b.count - a.count
  })
}

export interface Insight { level: 'info' | 'warning' | 'critical'; code: string; message: string; hint?: string; link?: { /** A Studio analytics tab: requests or queries. */ tab: string; params?: Record<string, string> } }

export function overview(c: Collector, f: Filter, r: ResolvedRange, s: EffectiveAnalytics, approx = new Approx()) {
  const v: View = { c, f, r, approx }
  noteCubeCoverage(v)
  const totals = totalsFor(v)
  const p = prev(r)
  const previous = totalsFor(v, p)
  const cmp = compareOf(r)
  const compare = cmp ? totalsFor(v, cmp) : null
  const groups = breakdownFor(v, 'grp')
  const actorKinds = breakdownFor(v, 'principal')
  const datasets = breakdownFor(v, 'dataset').filter((d) => d.key)
  const { routes, resolution: stats } = routesFor(v)
  const { rows: queries } = queriesFor(v, f.actorKind ? { actorKind: f.actorKind } : {})
  const agents = agentReport(c, f, r, approx)
  const fw = firewallReport(c, f, r, totals)
  const slow = sortQueries(queries.filter((q) => q.count >= 3), 'slowest')
  const top = <T>(xs: T[], n = 5) => xs.slice(0, n)
  const queryMs = queries.reduce((a, q) => a + (q.totalMs ?? 0), 0)
  const t = filtered(f) ? c.store().cubeTable(r, r.step, c.opts.minuteStatsHours) : c.store().rollupTable(r, r.step, c.opts.minuteDays)
  const [sources, origins, clients, tags, types] = topValues(v, [{ dim: 'source', limit: 7 }, { dim: 'origin', limit: 5 }, { dim: 'client', limit: 5 }, { dim: 'tag', limit: 5 }, { dim: 'types', limit: 5 }])
  return {
    range: { ...rangeOut(r, t), statsResolution: stats },
    settings: s,
    totals, previous,
    change: { requests: change(totals.requests, previous.requests), p95: change(totals.p95, previous.p95), errorRate: change(totals.errorRate, previous.errorRate) },
    // TES-362: the comparison period the reader asked for (compare=previous|yearAgo or compareFrom/compareTo).
    ...(compare ? { compare: { totals: compare, change: { requests: change(totals.requests, compare.requests), p95: change(totals.p95, compare.p95), errorRate: change(totals.errorRate, compare.errorRate) } } } : {}),
    statusMix: { '2xx': totals.s2, '3xx': totals.s3, '4xx': totals.s4, '5xx': totals.s5 },
    groups, actorKinds, datasets,
    // TES-361: where the traffic comes from (filterable rollups).
    sources, origins, clients, tags, types,
    routes: { top: top(routes), slowest: top([...routes].filter((x) => x.requests >= 3).sort((a, b) => (b.p95 ?? 0) - (a.p95 ?? 0))), failing: top(routes.filter((x) => x.errors > 0).sort((a, b) => b.errors - a.errors)) },
    queries: { distinct: queries.length, executions: queries.reduce((a, q) => a + q.count, 0), totalMs: round(queryMs), top: top(sortQueries(queries, 'count')).map(slim), slowest: top(slow).map(slim), expensive: top(sortQueries(queries, 'expensive')).map((q) => ({ ...slim(q), share: ratio(q.totalMs ?? 0, queryMs) })) },
    agents: { calls: agents.totals.calls, errors: agents.totals.errors, denied: agents.totals.denied, approvals: agents.totals.approvals, tools: top(agents.tools, 3) },
    firewall: { ...fw, filtered: !filtered(f) },
    insights: insights(totals, previous, routes, queries, slow, queryMs, agents.totals, fw, s),
    alerts: alertSummary(c, f.project, r, f.scope),
    recentErrors: c.store().requests(f, { limit: 10, since: r.from, until: r.to, failed: true }),
  }
}

/** WS-A (TES-253): alerts firing now and the fired / resolved events of the range (one project, or all when null). */
export function alertSummary(c: Collector, project: string | null, r: Range, scope: string[] | null = null, limit = 10): { firing: (AlertStatus & { project: string; projectName: string })[]; recent: AlertEvent[] } {
  if (project === '') return { firing: [], recent: [] }
  try {
    const projects = project === null ? c.app.admin.listProjects() : [c.app.admin.project(project)].filter((p) => !!p)
    const names = new Map(projects.map((p) => [p.id, p.name]))
    // Dataset-scoped readers only see rules limited to one of their datasets (other rules count traffic they cannot read).
    const visibleRules = scope && project !== null ? new Set(alertVisibleRules(c, project, scope)) : null
    const firing = projects.flatMap((p) => c.alerts.status(p).filter((x) => x.state === 'firing' && (!visibleRules || visibleRules.has(x.id))).map((x) => ({ ...x, project: p.id, projectName: p.name })))
    const recent = c.alerts.events(project, { since: r.from, limit: visibleRules ? 500 : limit }).filter((e) => !visibleRules || visibleRules.has(e.rule)).slice(0, limit)
      .map((e) => (project === null ? { ...e, projectName: names.get(e.project) ?? null } : e))
    return { firing, recent }
  } catch {
    return { firing: [], recent: [] }
  }
}

/** Ids of the rules a dataset-scoped reader may see: those limited to one of the reader's datasets. */
export function alertVisibleRules(c: Collector, project: string, scope: string[]): string[] {
  const p = c.app.admin.project(project)
  return (p?.settings.analytics?.alerts?.rules ?? []).filter((r) => r.dataset && scope.includes(r.dataset)).map((r) => r.id)
}

const slim = (q: any) => ({ fingerprint: q.fingerprint, text: q.text, count: q.count, avgMs: q.avgMs, p95: q.p95, totalMs: q.totalMs, cacheHitRatio: q.cacheHitRatio, errors: q.errors })
const change = (a: number | null, b: number | null) => (a === null || b === null || !b ? null : Math.round(((a - b) / b) * 1000) / 1000)

function insights(t: Totals, p: Totals, routes: ReturnType<AnalyticsStore['routes']>, queries: any[], slow: any[], queryMs: number,
  ag: { calls: number; errors: number; denied: number }, fw: { blocked: number; rateLimited: number }, s: EffectiveAnalytics): Insight[] {
  const out: Insight[] = []
  const pct = (v: number) => `${Math.round(v * 1000) / 10}%`
  if (!t.requests) {
    out.push({ level: 'info', code: 'no_traffic', message: 'No requests were recorded in this range.', hint: s.enabled ? 'Pick a longer range, or check that the website points at this project' : 'Analytics is turned off for this project (settings.analytics.enabled)' })
    return out
  }
  if (t.s5 > 0) {
    const worst = routes.filter((r) => r.serverErrors > 0).sort((a, b) => b.serverErrors - a.serverErrors)[0]
    out.push({ level: t.s5 / t.requests > 0.01 ? 'critical' : 'warning', code: 'server_errors', message: `${t.s5} server error${t.s5 === 1 ? '' : 's'} (5xx)${worst ? `, most on ${worst.method} ${worst.route}` : ''}.`,
      hint: 'Open the request log filtered to 5xx; the server log has the details for each errorId', link: { tab: 'requests', params: { status: '5xx' } } })
  }
  if (t.errorRate > 0.05 && t.s4 > 20) {
    const worst = routes.filter((r) => r.errors > 0).sort((a, b) => b.errors - a.errors)[0]
    out.push({ level: 'warning', code: 'client_errors', message: `${pct(t.errorRate)} of requests failed${worst ? `; ${worst.method} ${worst.route} has the most errors (${worst.errors})` : ''}.`,
      hint: '401/403 usually mean a missing or narrow token, 404 a wrong id or slug, 429 a rate limit', link: { tab: 'requests', params: { status: 'error' } } })
  }
  for (const q of slow.filter((x) => (x.p95 ?? 0) >= s.slowQueryMs).slice(0, 3)) {
    out.push({ level: (q.p95 ?? 0) >= s.slowQueryMs * 5 ? 'critical' : 'warning', code: 'slow_query', message: `Query ${q.fingerprint} is slow: p95 ${q.p95} ms over ${q.count} runs (cache hits ${q.cacheHitRatio === null ? 'n/a' : pct(q.cacheHitRatio)}).`,
      hint: 'Filter by _type first, slice the result ([0...20]), project only the fields you need and avoid derefs (->) inside large lists', link: { tab: 'queries', params: { fingerprint: q.fingerprint } } })
  }
  const heavy = queries.length > 1 ? [...queries].sort((a, b) => (b.totalMs ?? 0) - (a.totalMs ?? 0))[0] : null
  if (heavy && queryMs > 0 && (heavy.totalMs ?? 0) / queryMs > 0.4 && heavy.count > 20) {
    out.push({ level: 'info', code: 'expensive_query', message: `One query takes ${pct((heavy.totalMs ?? 0) / queryMs)} of all query time (${heavy.count} runs, avg ${heavy.avgMs} ms).`,
      hint: 'Make it cheaper or cache it longer on the website (Next.js revalidate / CDN s-maxage)', link: { tab: 'queries', params: { fingerprint: heavy.fingerprint } } })
  }
  const lookups = t.cacheHits + t.cacheMisses
  if (lookups > 100 && (t.cacheHitRatio ?? 1) < 0.5) {
    out.push({ level: 'info', code: 'low_cache_hit_ratio', message: `Only ${pct(t.cacheHitRatio ?? 0)} of queries were answered from the query cache.`,
      hint: 'Every content write invalidates the dataset\'s cache; queries using now() expire quickly. Pass stable params and let the website cache responses (ETag/304)' })
  }
  if (t.p95 !== null && p.p95 !== null && p.requests > 50 && t.p95 > p.p95 * 1.5 && t.p95 > 50) {
    out.push({ level: 'warning', code: 'latency_regression', message: `p95 latency rose to ${t.p95} ms from ${p.p95} ms in the previous period.`, hint: 'Compare the slowest routes and queries with the previous range' })
  }
  if (p.requests > 100 && t.requests > p.requests * 2) out.push({ level: 'info', code: 'traffic_spike', message: `Traffic is ${Math.round(t.requests / p.requests * 10) / 10}× the previous period (${t.requests} vs ${p.requests} requests).` })
  if (fw.blocked + fw.rateLimited > 0) out.push({ level: 'info', code: 'firewall_activity', message: `The firewall blocked ${fw.blocked} and rate-limited ${fw.rateLimited} requests.`, link: { tab: 'requests', params: { 'not.firewall': 'allowed' } } })
  if (ag.calls > 0 && (ag.errors + ag.denied) / ag.calls > 0.2) {
    out.push({ level: 'warning', code: 'agent_failures', message: `${ag.errors + ag.denied} of ${ag.calls} agent tool calls failed or were denied.`, hint: 'Group the requests by MCP tool to see which tools fail: denials mean the agent policy or permissions block a tool the agent tries to use', link: { tab: 'requests', params: { groupBy: 'tool', source: 'mcp' } } })
  }
  return out
}

/** Agent (MCP) tool calls. TES-362: tool and actor filters apply (calls are kept per tool and credential); others are reported. */
export function agentReport(c: Collector, f: Filter, r: ResolvedRange, approx?: Approx) {
  const raw = c.store().mcp(f, r, Math.max(r.step, 3600))
  const d = f.dims ?? {}
  const keep = (tool: string, credential: string) => {
    const id = credential.slice(credential.indexOf(':') + 1)
    const ok = (dim: 'tool' | 'actor', v: string) => { const x = d[dim]; return !x || ((!x.in.length || x.in.includes(v)) && !x.not.includes(v)) }
    return ok('tool', tool) && ok('actor', id)
  }
  const narrowed = !!(d.tool || d.actor)
  const all = narrowed ? raw.all.filter((x) => keep(x.tool, x.credential)) : raw.all
  if (approx) for (const dim of usedDims(d)) if (dim !== 'tool' && dim !== 'actor' && dim !== 'project') approx.add(dim, 'Agent tool calls are counted per tool and credential: this filter does not narrow the agent report', 'agents')
  // The series is per outcome only: with a tool or actor filter it is rebuilt from the narrowed rows (hourly totals).
  const series = narrowed ? [] as any[] : raw.series
  const tools = new Map<string, { tool: string; calls: number; errors: number; denied: number; approvals: number; msSum: number; credentials: Set<string> }>()
  const creds = new Map<string, { credential: string; kind: string; label: string | null; calls: number; errors: number; denied: number; approvals: number; tools: Set<string> }>()
  const totals = { calls: 0, ok: 0, errors: 0, denied: 0, approvals: 0, msSum: 0 }
  for (const x of all) {
    const t = tools.get(x.tool) ?? { tool: x.tool, calls: 0, errors: 0, denied: 0, approvals: 0, msSum: 0, credentials: new Set<string>() }
    tools.set(x.tool, t)
    const k = creds.get(x.credential) ?? { credential: x.credential, kind: x.cred_kind, label: x.label, calls: 0, errors: 0, denied: 0, approvals: 0, tools: new Set<string>() }
    creds.set(x.credential, k)
    for (const o of [t, k, totals]) {
      o.calls += x.n
      if (x.outcome === 'error') o.errors += x.n
      else if (x.outcome === 'denied') o.denied += x.n
      else if (x.outcome === 'approval_required') o.approvals += x.n
    }
    totals.ok += x.outcome === 'ok' ? x.n : 0
    t.msSum += x.ms_sum; totals.msSum += x.ms_sum
    t.credentials.add(x.credential); k.tools.add(x.tool)
  }
  const step = Math.max(r.step, 3600)
  const pts = new Map<number, { t: number; ok: number; error: number; denied: number; approval: number }>()
  for (let t = Math.floor(r.from / 1000 / step) * step; t < r.to / 1000; t += step) pts.set(t, { t: t * 1000, ok: 0, error: 0, denied: 0, approval: 0 })
  if (narrowed) for (const x of c.store().mcpByBucket(f, r, step)) if (keep(x.tool, x.credential)) series.push(x)
  for (const x of series) {
    const p = pts.get(x.t as number)
    if (!p) continue
    const key = x.outcome === 'approval_required' ? 'approval' : x.outcome === 'ok' ? 'ok' : x.outcome === 'denied' ? 'denied' : 'error'
    p[key] += x.n as number
  }
  return {
    range: rangeOut({ ...r, step }),
    totals: { calls: totals.calls, ok: totals.ok, errors: totals.errors, denied: totals.denied, approvals: totals.approvals, avgMs: totals.calls ? round(totals.msSum / totals.calls) : null },
    tools: [...tools.values()].sort((a, b) => b.calls - a.calls).map(({ msSum, credentials, ...t }) => ({ ...t, avgMs: round(msSum / t.calls), credentials: credentials.size })),
    credentials: [...creds.values()].sort((a, b) => b.calls - a.calls).map(({ tools: ts, ...k }) => ({ ...k, tools: ts.size, topTools: [...ts].slice(0, 5) })),
    series: [...pts.values()],
  }
}

export function firewallReport(c: Collector, f: Filter, r: ResolvedRange, totals: Totals) {
  const rows = c.store().firewall(f, r)
  const website = rows.filter((x) => x.source === 'website')
  const rules = new Map<string, { rule: string; action: string; source: string; count: number }>()
  for (const x of rows) {
    const k = `${x.source}\u0001${x.action}\u0001${x.rule}`
    rules.set(k, { rule: x.rule || '(default)', action: x.action, source: x.source, count: (rules.get(k)?.count ?? 0) + x.n })
  }
  return {
    blocked: totals.blocked, rateLimited: totals.rateLimited, logged: totals.logged,
    website: { blocked: website.filter((x) => x.action === 'block').reduce((a, x) => a + x.n, 0), rateLimited: website.filter((x) => x.action === 'rate_limit').reduce((a, x) => a + x.n, 0) },
    topRules: [...rules.values()].sort((a, b) => b.count - a.count).slice(0, 10),
  }
}

/** CSV export of report rows: the columns of the first row, one writer for every CSV export (src/lib/csv.ts). */
export const rowsToCsv = (rows: Record<string, unknown>[]): string => (rows.length ? toCsv(Object.keys(rows[0]), rows, { formulaSafe: true }) : '')

// ------------------------------------------------------------------------------------------------ query detail (TES-358)
/**
 * A query's parameters for display: each name the query uses (or that was logged), the last logged value, secrets
 * redacted by the redactor of the logs (src/lib/redact.ts redactParam, TES-687), so the query detail hides what the
 * request and activity logs hide.
 */
export function queryParams(text: string, logged: unknown): { name: string; value: unknown; logged: boolean; redacted: boolean }[] {
  const values = logged && typeof logged === 'object' && !Array.isArray(logged) ? (logged as Record<string, unknown>) : {}
  const names = [...new Set([...groqParamNames(text), ...Object.keys(values)])]
  return names.map((name) => {
    if (!(name in values)) return { name, value: null, logged: false, redacted: false }
    return { name, ...redactParam(name, values[name]), logged: true }
  })
}

/** Response size buckets of the sampled runs (upper bounds in bytes; the last one is open). */
const SIZE_BUCKETS: [string, number][] = [['< 1 KB', 1024], ['1–4 KB', 4096], ['4–16 KB', 16384], ['16–64 KB', 65536], ['64–256 KB', 262144], ['256 KB–1 MB', 1048576], ['≥ 1 MB', Infinity]]

/**
 * One query (fingerprint) in depth for the detail page, MCP list_analytics_queries { fingerprint } and GET …/analytics/queries/:fingerprint:
 * numbers with the previous period, the formatted query and its parameters, series, actors, datasets (and projects
 * on the instance), cache behaviour, response sizes, errors, recent runs and recommendations.
 */
export function queryDetail(c: Collector, f: Filter, r: ResolvedRange, fp: string, s: EffectiveAnalytics) {
  const store = c.store()
  const stats = store.statsTable(r, c.opts.minuteStatsHours)
  const q = store.queryStat(f, r, fp, stats)
  if (!q) throw new SepareError(404, 'not_found', `No runs of query ${fp} in this range`, { hint: 'Pick a longer range (range=30d) or list fingerprints with GET …/analytics/queries (MCP: list_analytics_queries)' })
  const p = prev(r)
  const before = store.queryStat(f, p, fp, store.statsTable(p, c.opts.minuteStatsHours))
  const step = stats === 'minute' ? Math.max(60, r.step) : Math.max(3600, r.step)
  const totalMs = store.queryTotalMs(f, r, stats)
  // Actors in the range (hourly rows since 0.31); hours recorded before fall back to the all-time list.
  const inRange = store.queryActorsIn(f, r, fp)
  const actors = inRange.length ? inRange : store.queryActors(f.project, fp).map((x) => ({ ...x, errors: null as number | null }))
  const kinds = new Map<string, number>()
  for (const x of actors) kinds.set(x.actorKind, (kinds.get(x.actorKind) ?? 0) + x.count)
  const actorRuns = [...kinds.values()].reduce((a, n) => a + n, 0)
  const errors = store.queryErrors(f, r, fp)
  const runs = store.queryRuns(f, r, fp)
  const sized = runs.filter((x) => x.status < 300 && x.bytes !== null)
  const sizes = SIZE_BUCKETS.map(([label, to], i) => ({ label, from: i ? SIZE_BUCKETS[i - 1][1] : 0, to: Number.isFinite(to) ? to : null, count: sized.filter((x) => x.bytes! < to && x.bytes! >= (i ? SIZE_BUCKETS[i - 1][1] : 0)).length }))
  const anonymousShare = actorRuns ? (kinds.get('anonymous') ?? 0) / actorRuns : null
  const recommendations = recommend({ sample: q.sample || q.text, count: q.count, errors: q.errors, p50: q.p50, p95: q.p95, maxMs: q.maxMs, avgBytes: q.avgBytes, cacheHits: q.cacheHits, cacheMisses: q.cacheMisses,
    uncached: q.uncached, anonymousShare, slowQueryMs: s.slowQueryMs, topError: errors[0] ?? null })
  const pick = (x: NonNullable<typeof q>) => ({ count: x.count, errors: x.errors, errorRate: x.errorRate, p50: x.p50, p95: x.p95, maxMs: x.maxMs, avgMs: x.avgMs, avgBytes: x.avgBytes, cacheHitRatio: x.cacheHitRatio, totalMs: x.totalMs })
  const cur = pick(q), old = before ? pick(before) : null
  const delta = (k: keyof typeof cur) => (old ? change(cur[k] as number | null, old[k] as number | null) : null)
  const names = f.project === null ? (id: string) => (id ? c.app.admin.storedProject(id)?.name ?? null : '(instance)') : null
  return {
    range: { ...rangeOut({ ...r, step }), resolution: stats },
    slowQueryMs: s.slowQueryMs,
    query: { ...q, share: ratio(q.totalMs ?? 0, totalMs), formatted: formatGroq(q.sample || q.text), formattedText: formatGroq(q.text) },
    params: queryParams(q.sample || q.text, q.params),
    previous: old,
    change: { count: delta('count'), errorRate: delta('errorRate'), p50: delta('p50'), p95: delta('p95'), avgBytes: delta('avgBytes'), cacheHitRatio: delta('cacheHitRatio') },
    series: store.querySeries(f, r, fp, step, stats),
    actors: actors.map((x) => ({ ...x, share: ratio(x.count, actorRuns) })),
    actorsInRange: inRange.length > 0,
    actorKinds: [...kinds].sort((a, b) => b[1] - a[1]).map(([actorKind, count]) => ({ actorKind, count, share: ratio(count, actorRuns) })),
    datasets: store.queryBreakdown(f, r, fp, 'dataset', stats).map(({ key, ...x }) => ({ dataset: key, ...x })),
    ...(names ? { projects: store.queryBreakdown(f, r, fp, 'project', stats).map(({ key, ...x }) => ({ project: key, name: names(key), ...x })) } : {}),
    cache: { hits: q.cacheHits, misses: q.cacheMisses, uncached: q.uncached, errors: q.errors, hitRatio: q.cacheHitRatio,
      sampled: runs.length, notModified: runs.filter((x) => x.status === 304).length },
    sizes: { sampled: sized.length, avgBytes: q.avgBytes, maxBytes: sized.reduce((a, x) => Math.max(a, x.bytes!), 0) || null, buckets: sizes },
    errors,
    recent: store.requests(f, { limit: 25, fingerprint: fp, since: r.from, until: r.to }),
    // TES-363: where the query comes from, from the (sampled) request log of the range.
    sources: { sampled: runs.length, endpoints: store.requestBreakdown(f, r, 'route', fp), origins: store.requestBreakdown(f, r, 'origin', fp), clients: store.requestBreakdown(f, r, 'client', fp),
      tags: store.requestBreakdown(f, r, 'tag', fp), sources: store.requestBreakdown(f, r, 'source', fp) },
    recommendations,
  }
}
