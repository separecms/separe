// WS-N (TES-256): analytics for agents. Read-only tools over the analytics API (run in-process as the agent, so the
// route's analytics:read check and dataset scope apply). Descriptions are written so an agent can answer "why is my site
// slow?" or "which agent is failing?" without reading the docs.
import { ANN, registerToolProvider, toolHelpers, type Tool } from '../registry.ts'
import { callApi } from '../dispatch.ts' // TES-357
import { apiTool, bool, enc, int, objectArg, str, strs } from './_api.ts'
import { SepareError } from '../../lib/errors.ts'
import { FILTER_DIMS } from '../../analytics/filters.ts'
import { GROUP_DIMS } from '../../analytics/explore.ts'
import { filterParams } from '../../lib/filters.ts' // TES-517 (B17): the grammar shared with the activity tools

const RANGE = str('Time range: 15m, 1h, 6h, 24h (default), 7d, 30d, 90d, 1y, today, yesterday, thisMonth or lastMonth (calendar ranges in tz)', { enum: ['15m', '1h', '6h', '24h', '7d', '30d', '90d', '1y', 'today', 'yesterday', 'thisMonth', 'lastMonth'] })
// TES-362 (0.32): the filter model shared by every analytics tool (the same parameters as the HTTP API). TES-517 (B17):
// one grammar with the activity tools (actor, actorKind), and the request log has no filters of its own.
const DIMS = FILTER_DIMS.filter((d) => d !== 'project') // a project's tools always cover that one project
const FILTER_PROPS = {
  filters: objectArg('Only requests matching these dimensions, e.g. { "source": "website", "tag": "website.blog*", "status": ["4xx", "5xx"], "ms": "200.." }. A list (or a comma-separated string) is OR; ' +
    'different dimensions are AND (the same grammar as the activity log). Dimensions: dataset, group (route group), actorKind (anonymous, token, agent, user), actor (user, token or agent credential id), ' +
    'source (studio, website, server, mcp, cli, plugin, scanner: probes for secret files and scripts, and anonymous requests for missing paths without a known client; other), origin (https://www.example.com), client (separe-js/0, chrome/131, claude-code/2), tag (request tag; a trailing * matches a prefix), method, route (template), ' +
    'status (2xx, 4xx, 5xx, error or a code), type (document type), tool (MCP tool), cache (hit, miss, bypass, 304), firewall (allowed, blocked, limited, logged; exclude allowed for everything the firewall acted on); ' +
    'request log only: ms (a range of milliseconds: "200.." at least 200, "..50" at most 50, "100..500"; slow requests: "<slowQueryMs>.." with the threshold every answer reports as slowQueryMs), fingerprint (query fingerprint), requestId (X-Request-Id), error (error code such as not_found), ' +
    'q (text in the route, path, tag, actor label, tool, user agent, error, request id or 5xx errorId). "(none)" matches requests without a value.'),
  exclude: objectArg('Leave out requests matching these dimensions (the same names and values as filters), e.g. { "source": ["studio", "scanner"] } (what the Studio leaves out by default)'),
  from: str('Start of a custom range (ISO 8601 or epoch ms) instead of range'), to: str('End of a custom range (default now)'),
  tz: str('IANA time zone for calendar ranges and day buckets, e.g. Europe/Bratislava (default UTC)'),
  compare: str('Also return the period to compare with: previous (the same length before) or yearAgo', { enum: ['previous', 'yearAgo'] }),
}
const PAGE_PROPS = { page: int('Page, from 1 (default 1)'), pageSize: int('Items per page (default 20, max 500)') }
/** Filter arguments to query parameters (filters.x is x, exclude.x is not.x). */
function filterQuery(a: any): Record<string, string | undefined> {
  return { range: a.range, from: a.from, to: a.to, tz: a.tz, compare: a.compare, ...filterParams(a, DIMS) }
}
const pageQuery = (a: any, def = 20) => ({ page: a.page, pageSize: Math.min(Number(a.pageSize ?? def), 500) })
const DATASET = str('Only this dataset')
/** SIZE-8 (0.121): the large reads answer a summary unless the agent asks for every row. */
const DETAIL = bool('Every row in full (large)')
const pick = (o: any, keys: string[]) => Object.fromEntries(keys.filter((k) => o?.[k] !== undefined).map((k) => [k, o[k]]))
const ROUTE_KEYS = ['method', 'route', 'requests', 'errors', 'errorRate', 'p95', 'totalMs']
const QUERY_KEYS = ['fingerprint', 'count', 'errors', 'avgMs', 'p95', 'totalMs', 'cacheHitRatio']
const short = (t: unknown) => (typeof t === 'string' && t.length > 160 ? `${t.slice(0, 160)}…` : t)
/** get_analytics_overview without detail: three rows of each top list, five recent errors, short rows. */
function overviewSummary(r: any) {
  const lists = (o: any, keys: string[], text = false) => (o && typeof o === 'object' ? Object.fromEntries(Object.entries(o).map(([k, v]) => [k, Array.isArray(v) ? v.slice(0, 3).map((x: any) => ({ ...pick(x, keys), ...(text ? { text: short(x.text) } : {}) })) : v])) : o)
  return { ...r, routes: lists(r.routes, ROUTE_KEYS), queries: lists(r.queries, QUERY_KEYS, true),
    recentErrors: Array.isArray(r.recentErrors) ? r.recentErrors.slice(0, 5).map((x: any) => pick(x, ['id', 'time', 'method', 'route', 'status', 'error', 'errorMessage', 'requestId'])) : r.recentErrors }
}
/** list_analytics_queries { fingerprint } without detail: no series, five recent runs in short rows. */
function querySummary(r: any) {
  const { series: _s, recent, ...rest } = r
  return { ...rest, recent: Array.isArray(recent) ? recent.slice(0, 5).map((x: any) => pick(x, ['id', 'time', 'actorKind', 'actor', 'ms', 'status', 'bytes', 'error', 'requestId'])) : recent }
}
const GROUPABLE = GROUP_DIMS.filter((d) => d !== 'project')

export const registerAnalyticsTools = () => registerToolProvider((tc): Tool[] => {
  const p = (path: string) => `/v1/projects/${tc.project.id}/analytics${path}`
  return [
    apiTool(tc, {
      name: 'get_analytics_overview', toolset: 'analytics', untrustedOutput: true, title: 'Analytics overview', group: 'analytics', module: 'analytics', perm: 'analytics:read', ann: 'read',
      description: 'Traffic and performance of this project\'s API for a time range, compared with the previous range of the same length: ' +
        'requests, error rate and status mix (2xx–5xx), latency (avg, p50, p95, p99 in ms), bytes, query cache hit ratio, 304s, firewall blocks; ' +
        'breakdowns by route group, actor kind and dataset; the busiest, slowest and failing routes; the most frequent, slowest and most expensive GROQ queries (by fingerprint); ' +
        'agent (MCP) tool usage; "insights": plain-language findings with a hint and a link (slow_query, server_errors, client_errors, low_cache_hit_ratio, latency_regression, traffic_spike, firewall_activity, agent_failures); ' +
        'and "alerts": alert rules firing now and the alerts fired or resolved in the range. ' +
        'Start here for "why is my site slow?", "is anything failing?" or "who is using the API?". Then drill down with list_analytics_queries { fingerprint } or list_analytics_requests (filters, id). ' +
        'A summary by default (the top 3 routes and queries of each list, the 5 newest errors, in short rows); detail: true returns every row in full. ' +
        'Rollups are per minute (30 days) and per hour (13 months); route and query statistics are per minute for ranges up to 6 hours (15m, 1h, 6h) and hourly otherwise.',
      props: { range: RANGE, ...FILTER_PROPS, detail: DETAIL },
      call: (a) => ({ method: 'GET', path: p('/overview'), query: filterQuery(a) }),
      out: (r, a) => (a.detail === true ? r : overviewSummary(r)),
    }),
    // TES-362 (0.32): explore and usage (0.121: the endpoints and the top values of a dimension are query_analytics { groupBy }).
    apiTool(tc, {
      name: 'query_analytics', toolset: 'analytics', untrustedOutput: true, title: 'Explore analytics', group: 'analytics', module: 'analytics', perm: 'analytics:read', ann: 'read',
      description: 'This project\'s API traffic: metrics over time and as a table, grouped by up to two dimensions, with filters and a comparison period. ' +
        'Metrics: requests, errors, errorRate, s4 (4xx), s5 (5xx), avgMs, p50, p95, p99, maxMs, bytes, cacheHitRatio, notModified (304), blocked, rateLimited. ' +
        `groupBy: ${GROUPABLE.join(', ')}; or file alone: the busiest media files by UTC day, with downloads, plays (video starts, estimated), origins, missing and findings; only requests that reached Separe, not a CDN. ` +
        'Examples: "which endpoints are slow or failing" is groupBy ["method", "route"], sort "p95" or "errorRate"; "which website pages are slowest" is groupBy ["tag"], filters { source: "website" }, sort "p95"; "who calls the API" is groupBy ["source", "client"]; "errors by endpoint this week vs last" is groupBy ["route"], metrics ["requests", "errors", "errorRate"], range "7d", compare "previous". ' +
        'Returns totals, a paged table and compare (totals and per-group metrics of the compare period); series: true adds the chart (points per interval, one series per top group up to seriesLimit plus "(other)"). ' +
        'A group value "(none)" counts requests without one, "(other)" values past 200 distinct per hour. "where does the traffic come from" is groupBy ["origin"] (or client, tag, source, type). ' +
        '"approximate" lists filters that could only be applied to part of the range. Statistics are per minute for 48 hours, then per hour.',
      props: { metrics: strs('Metrics to return (default requests, errors, errorRate, p50, p95, bytes, cacheHitRatio)'), groupBy: strs('Up to two dimensions to group by'), range: RANGE, ...FILTER_PROPS,
        interval: int('Chart step in seconds: 60, 300, 900, 3600, 21600 or 86400 (default from the range)', { enum: [60, 300, 900, 3600, 21600, 86400] }),
        sort: str('Table column to sort by: a metric or key (default requests)'), order: str('desc (default) or asc', { enum: ['desc', 'asc'] }), series: bool('Also the points over time (large)'), seriesLimit: int('With series: groups that get their own series (default 10, max 20)'), ...PAGE_PROPS },
      call: (a) => ({ method: 'GET', path: p('/explore'), query: { ...filterQuery(a), metrics: Array.isArray(a.metrics) ? a.metrics.join(',') : a.metrics, groupBy: Array.isArray(a.groupBy) ? a.groupBy.join(',') : a.groupBy,
        interval: a.interval, sort: a.sort, order: a.order, seriesLimit: a.seriesLimit, ...pageQuery(a) } }),
      // 0.121: the chart's points are most of the answer (10 series × 169 points for 7d): only on request.
      out: (r, a) => {
        if (a.series === true) return r
        const { series: _s, compare, ...rest } = r
        const { points: _p, ...cmp } = (compare ?? {}) as Record<string, unknown>
        return { ...rest, compare: compare ? cmp : compare }
      },
    }),
    apiTool(tc, {
      name: 'get_analytics_usage', toolset: 'analytics', title: 'Analytics usage', group: 'analytics', module: 'analytics', perm: 'analytics:read', ann: 'read',
      description: 'This project\'s usage per month (like Sanity\'s Usage page): requests (and by source: studio, website, server, mcp, cli, plugin, scanner, other), the cached share (query cache hits and 304s), bytes out and MCP tool calls; ' +
        'plus documents, assets and asset bytes per dataset from a daily snapshot (the last snapshot of each month, and "current"). Answers "how much do we use?" and "how did it grow month over month?".',
      props: { months: int('Months including the current one (default 13, max 25)'), tz: str('IANA time zone for month boundaries (default UTC)'), dataset: DATASET },
      call: (a) => ({ method: 'GET', path: p('/usage'), query: { months: a.months, tz: a.tz, dataset: a.dataset } }),
    }),
    apiTool(tc, {
      // TES-358, 0.121: fingerprint reads one query in depth.
      name: 'list_analytics_queries', toolset: 'analytics', title: 'Query analytics', group: 'analytics', module: 'analytics', perm: 'analytics:read', ann: 'read',
      description: 'GROQ queries run against this project, grouped by fingerprint (the query with literal values replaced by "?"; parameters keep their $names, document types and projection keys stay). ' +
        'Each entry: count, errors, avg/p50/p95/p99/max ms, total ms (count × time = cost), average result size in bytes, query cache hit ratio, datasets, first/last seen, number of distinct actors and a sample text; the answer has totalMs (all query time in the range). ' +
        'sort (default count): slowest or p95, p50, max, avg, expensive (total time), errors, errorRate, size, cache, recent. ' +
        'Filters: q (the query text, a fingerprint prefix and the requests that ran it; searchIn: "text" only the GROQ text), failing, and filters / exclude: dataset and actorKind apply to the statistics, the others are matched through the sampled request log (listed in "approximate"). Paged: page, pageSize. ' +
        'fingerprint (16 characters, range default 7d): that query in depth: its last text pretty-printed ("formatted") and parameters (secret-looking values redacted), runs, errors, latency, result size, cache and share of all query time against the previous period, a series, actors, datasets, errors by code, recent runs, ' +
        'a summary by default (detail: true adds the series and the 25 recent runs in full), and "recommendations" (no_projection, no_type_filter, unbounded_list, deref_in_list, literal_values, slow, low_cache_hit_ratio, …) each with level, detail, fix and usually a rewritten example to test with the query tool; 404 not_found when it has no runs in the range.',
      props: { fingerprint: str('One query in depth (16 characters)'), range: RANGE, sort: str('Column to sort by (default count)', { enum: ['count', 'slowest', 'p50', 'p95', 'max', 'avg', 'expensive', 'errors', 'errorRate', 'size', 'cache', 'recent'] }),
        order: str('desc (default) or asc', { enum: ['desc', 'asc'] }), q: str('Only queries whose text contains this (or, with searchIn all, whose fingerprint or requests match)'), searchIn: str('text: q matches only the GROQ text; all (default): also the fingerprint and the requests', { enum: ['all', 'text'] }),
        failing: bool('Only queries with at least one failed run'), detail: DETAIL, dataset: str('With fingerprint: only this dataset (the list filters with filters.dataset)'),
        ...FILTER_PROPS, ...PAGE_PROPS },
      call: (a) => (a.fingerprint ? { method: 'GET', path: p(`/queries/${enc(a.fingerprint)}`), query: { range: a.range ?? '7d', dataset: a.dataset } }
        : { method: 'GET', path: p('/queries'), query: { ...filterQuery(a), sort: a.sort, order: a.order, q: a.q, searchIn: a.searchIn, failing: a.failing ? '1' : undefined,
          page: a.page, pageSize: Math.min(Number(a.pageSize ?? 20), 500) } }),
      out: (r, a) => (a.fingerprint ? (a.detail === true ? r : querySummary(r)) : { filters: r.filters, range: r.range, approximate: r.approximate, slowQueryMs: r.slowQueryMs, totalMs: r.totalMs, items: r.items, page: r.page, pageSize: r.pageSize, total: r.total, pages: r.pages, sort: r.sort, order: r.order }),
    }),
    {
      // TES-357, 0.121: id or requestId reads one request in depth.
      name: 'list_analytics_requests', toolset: 'analytics', untrustedOutput: true, title: 'Request log', group: 'analytics', module: 'analytics', perm: 'analytics:read', annotations: { title: 'Request log', ...ANN.read },
      description: 'The raw request log of this project, newest first, for a time range (default 24h): time, log id, request id (X-Request-Id), method, route template, path and query string (secrets redacted), status, ms, bytes, cache, actorKind and actor, MCP tool, firewall action and rule, client IP (truncated or hashed), user agent, ' +
        'query fingerprint, error code and message, tag, client, origin, source and types. Headers and bodies are never stored. ' +
        'filters / exclude as in every analytics and activity tool: e.g. { "status": "5xx" }, { "ms": "500.." }, { "actor": "<token id>" }, { "firewall": ["blocked", "limited"] }, { "fingerprint": "<16 hex>" }, { "error": "not_found" }, { "q": "text or a 5xx errorId" }. ' +
        'Paged: page and pageSize (default 20); sort time (default), ms, bytes or status; after = the newest id you have polls for newer ones, before pages backwards. The log is sampled (settings.analytics.sampleRate) and kept settings.analytics.retentionDays (default 7). ' +
        'id (a log id, or an X-Request-Id looked up in range, default 7d): that request in depth: its error code, message, hint and details (the stack trace of a 5xx for admins), timing phases in ms (auth, query.parse, query.evaluate, …), the GROQ text, params and fingerprint of a query, and related requests (the same request id, the same actor within 5 minutes).',
      inputSchema: toolHelpers.obj({ id: { type: ['integer', 'string'], description: 'One request: its log id, or its X-Request-Id' }, range: RANGE, before: int('Return requests older than this id (paging)'), after: int('Return only requests newer than this id (polling)'), ...FILTER_PROPS,
        sort: str('time (default), ms, bytes or status', { enum: ['time', 'ms', 'bytes', 'status'] }), order: str('desc (default) or asc', { enum: ['desc', 'asc'] }), ...PAGE_PROPS }),
      run: async (a) => {
        let id = a.id
        if (typeof id === 'string' && !/^\d+$/.test(id)) {
          const requestId = id
          const list = await callApi(tc.app, tc.access.principal, { method: 'GET', path: p('/requests'), query: { requestId, range: a.range ?? '7d', pageSize: 1 } })
          id = list.items?.[0]?.id
          if (!id) throw new SepareError(404, 'not_found', `No request with id ${requestId} in the log`, { hint: 'The log is sampled and kept for the project\'s retention period; try range: "30d", or filters { q: "…" }' })
        }
        if (id) return callApi(tc.app, tc.access.principal, { method: 'GET', path: p(`/requests/${Number(id)}`) })
        const r = await callApi(tc.app, tc.access.principal, { method: 'GET', path: p('/requests'), query: { ...filterQuery(a), before: a.before, after: a.after,
          sort: a.sort, order: a.order, page: a.page, pageSize: Math.min(Number(a.pageSize ?? 20), 500) } })
        return { filters: r.filters, approximate: r.approximate, items: r.items, page: r.page, pageSize: r.pageSize, total: r.total, pages: r.pages, latestId: r.latestId, nextBefore: r.nextBefore }
      },
    },
    // WS-A (TES-253): alerts.
    apiTool(tc, {
      name: 'list_analytics_alerts', toolset: 'analytics', title: 'Analytics alerts', group: 'analytics', module: 'analytics', perm: 'analytics:read', ann: 'read',
      description: 'Alert rules of this project with their state (ok, firing, disabled, unknown = not evaluated yet), the last measured value, since when, and the last notification; ' +
        'plus the alerts firing now and the history of fired / resolved alerts in the range (default 7d), each with the value, the threshold and where the notification went. ' +
        'Rules watch error_rate (share of 4xx + 5xx), p95 (latency in ms) or server_errors (number of 5xx) over a window of minutes. Configure them with update_settings { section: "analytics" }.',
      props: { range: RANGE, ...PAGE_PROPS, order: str('desc (newest first, default) or asc', { enum: ['desc', 'asc'] }) },
      call: (a) => ({ method: 'GET', path: p('/alerts'), query: { range: a.range ?? '7d', page: a.page, pageSize: a.pageSize, order: a.order } }),
    }),
    // WS-A (TES-252): erase on demand.
  ]
})
