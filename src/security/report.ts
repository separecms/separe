// TES-767: the reads of Security › Sign-ins and Live traffic, shared by the HTTP routes (and through them the MCP
// tools and the CLI): a page of events, the summary (totals, the timeline, the top values), the export, and the
// all-traffic view of Live traffic, which reads the analytics request log in the same event shape.
import type { App } from '../server/context.ts'
import { readPaging } from '../lib/paging.ts'
import { NONE } from '../lib/filters.ts'
import { parseRange, rangeOut, type ResolvedRange } from '../analytics/filters.ts'
import { parseFilters } from '../lib/filters.ts'
import { FILTER_DIMS, type Dims } from '../analytics/filters.ts'
import { analytics } from '../analytics/index.ts'
import { requireModule } from '../modules.ts'
import type { RequestRow } from '../analytics/store.ts'
import { SepareError } from '../lib/errors.ts'
import { securityLog } from './log.ts'
import { COLUMN, SECURITY_DIMS, parseSecurityDims, securityFiltersOut, type SecurityDim, type SecurityDims } from './filters.ts'
import { BUCKET_STEPS, type SecurityQuery, type StoredEvent } from './store.ts'
import { TRAFFIC_KINDS, type Hit } from './events.ts'
import { viewEvent, type SecurityEvent } from './view.ts'
import { readUserAgent, uaLabel } from './ua.ts'
import { hostNames } from './client.ts'

export type Screen = 'sign_ins' | 'traffic'
export const SCREEN_KINDS: Record<Screen, readonly string[]> = { sign_ins: ['sign_in'], traffic: ['sign_in', ...TRAFFIC_KINDS] }
const MAX_RANGE_MS = 90 * 86_400_000

/** The period of a request (range=24h by default; the log keeps at most 90 days), and as the store's bounds. */
export function readPeriod(q: Record<string, string | undefined>): { range: ResolvedRange; from: string; to: string | null } {
  const range = parseRange(q)
  if (range.to - range.from > MAX_RANGE_MS) throw new SepareError(400, 'bad_request', 'The period is longer than the security log keeps (90 days at most)', { hint: 'Pass range=24h, 7d or 30d, or from/to at most 90 days apart' })
  // A period that ends now stays open: event times of one busy millisecond step ahead of the clock (strictly increasing).
  const open = range.to >= Date.now() - 1000
  return { range, from: new Date(range.from).toISOString(), to: open ? null : new Date(range.to).toISOString() }
}

/** The period and filters of a request. */
export function readScope(q: Record<string, string | undefined>, screen: Screen): { range: ResolvedRange; dims: SecurityDims; query: SecurityQuery } {
  const { range, from, to } = readPeriod(q)
  const dims = parseSecurityDims(q)
  const kinds = dims.kind?.in.length ? dims.kind.in.filter((k) => SCREEN_KINDS[screen].includes(k)) : SCREEN_KINDS[screen]
  return { range, dims, query: { kinds: kinds.length ? kinds : ['-'], dims, from, to } }
}

const viewer = (app: App) => {
  const log = securityLog(app)
  const lists = log.lists()
  const names = new Map<string, string | null>()
  const name = (id: string) => {
    if (!names.has(id)) { let n: string | null = null; try { const u = app.admin.userById(id); n = u ? u.name || u.email : null } catch { n = null } names.set(id, n) }
    return names.get(id)!
  }
  return (e: StoredEvent) => viewEvent(e, { lists, name })
}

/** A page of events, newest first, with host names of their addresses when reverse DNS is on. */
export async function listEvents(app: App, q: Record<string, string | undefined>, screen: Screen) {
  const { range, dims, query } = readScope(q, screen)
  const p = readPaging(q, { sorts: ['time'], defaultSort: 'time', defaultPageSize: 50, maxPageSize: 200 })
  const log = securityLog(app)
  log.flush()
  const { events, total } = log.store.page(query, { offset: p.offset, pageSize: p.pageSize, order: p.order })
  const view = viewer(app)
  const out = events.map(view)
  const hosts = q.hostNames === 'false' ? {} : await hostNames(app, out.map((e) => e.ip ?? ''))
  return {
    events: out.map((e) => ({ ...e, hostName: e.ip ? hosts[e.ip] ?? null : null })),
    page: p.page, pageSize: p.pageSize, total, pages: Math.max(1, Math.ceil(total / p.pageSize)), sort: 'time', order: p.order,
    filters: securityFiltersOut(dims), range: rangeOut(range),
  }
}

/** The chart step of a period: a minute up to 2 hours, ten minutes up to 12 hours, an hour up to 3 days, else a day. */
export function stepOf(ms: number): number {
  return ms <= 2 * 3600_000 ? 60 : ms <= 12 * 3600_000 ? 600 : ms <= 3 * 86_400_000 ? 3600 : 86_400
}
/** The bucket text of a time (the store's substr of ISO text). */
const bucketText = (t: number, step: number) => new Date(t).toISOString().slice(0, step === 60 ? 16 : step === 600 ? 15 : step === 3600 ? 13 : 10)
const bucketTime = (b: string, step: number) => Date.parse(step === 600 ? `${b}0:00.000Z` : step === 60 ? `${b}:00.000Z` : step === 3600 ? `${b}:00:00.000Z` : `${b}T00:00:00.000Z`)

/** Series of the Sign-ins chart and of the Live traffic chart. */
const SERIES: Record<Screen, { expr: string; names: string[] }> = {
  sign_ins: {
    expr: "CASE WHEN result = 'success' THEN 'signIns' WHEN result = 'locked' THEN 'lockouts' WHEN result = 'unknown_account' THEN 'unknownAccounts' WHEN result = 'address_not_allowed' THEN 'other' WHEN result IS NOT NULL THEN 'failures' ELSE 'other' END",
    names: ['signIns', 'failures', 'lockouts', 'unknownAccounts', 'other'],
  },
  traffic: { expr: 'hit', names: ['person', 'bot', 'agent', 'warning', 'blocked'] },
}

/** Totals, the timeline and the top values of a period (every number counts folded rows with their count). */
export function summarize(app: App, q: Record<string, string | undefined>, screen: Screen) {
  const { range, dims, query } = readScope(q, screen)
  const log = securityLog(app)
  log.flush()
  const s = SERIES[screen]
  const step = BUCKET_STEPS.includes(Number(q.interval)) ? Number(q.interval) : stepOf(range.to - range.from)
  const rows = log.store.timeline(query, step, s.expr)
  const points = new Map<string, Record<string, number>>()
  for (let t = Math.floor(range.from / (step * 1000)) * step * 1000; t < range.to; t += step * 1000) points.set(bucketText(t, step), Object.fromEntries(s.names.map((n) => [n, 0])))
  const totals: Record<string, number> = {} // from the timeline's rows: one scan less
  for (const r of rows) { const p = points.get(r.bucket); if (p) p[r.series] = (p[r.series] ?? 0) + r.n; totals[r.series] = (totals[r.series] ?? 0) + r.n }
  const top = log.store.top(query, screen === 'sign_ins'
    ? [{ name: 'ips', col: 'ip', label: 'country' }, { name: 'countries', col: 'country' }, { name: 'accounts', col: 'identifier', label: 'user_id' }, { name: 'userAgents', col: 'user_agent' }, { name: 'results', col: 'result' }, { name: 'methods', col: 'method' }]
    : [{ name: 'ips', col: 'ip', label: 'country' }, { name: 'countries', col: 'country' }, { name: 'paths', col: 'path' }, { name: 'rules', col: 'rule' }, { name: 'userAgents', col: 'user_agent' }, { name: 'kinds', col: 'kind' }], 10)
  const lists = log.lists()
  return {
    range: rangeOut(range, { interval: step }), filters: securityFiltersOut(dims),
    totals: Object.fromEntries(s.names.map((n) => [n, totals[n] ?? 0])),
    timeline: [...points].map(([b, v]) => ({ time: new Date(bucketTime(b, step)).toISOString(), ...v })),
    top: { ...top, userAgents: top.userAgents.map((u) => { const i = readUserAgent(u.value, lists); return { ...u, label: uaLabel(i), class: i.class } }) } as Record<string, { value: string | null; label?: string | null; count: number; class?: string }[]>,
  }
}

/** The values of one dimension with the other filters applied (the suggestions of the Studio's filter menu). */
export function facets(app: App, q: Record<string, string | undefined>, screen: Screen, dim: string, limit = 50) {
  if (!(SECURITY_DIMS as readonly string[]).includes(dim) || dim === 'q') throw new SepareError(400, 'bad_request', `Unknown dimension ${dim}`, { hint: `dim is one of ${SECURITY_DIMS.filter((d) => d !== 'q').join(', ')}` })
  const d = dim as Exclude<SecurityDim, 'q'>
  const { dims, query } = readScope(q, screen)
  const rest = { ...dims }
  delete rest[d]
  const log = securityLog(app)
  log.flush()
  const values = log.store.top({ ...query, dims: rest, kinds: d === 'kind' ? SCREEN_KINDS[screen] : query.kinds }, [{ name: 'v', col: COLUMN[d] }], Math.min(200, Math.max(1, limit))).v
  return { dim, values: values.filter((v) => v.value !== null).map((v) => ({ value: String(v.value), count: v.count })) }
}

/** Every matching event (newest first) for an export, viewed. */
export function* exportEvents(app: App, q: Record<string, string | undefined>, screen: Screen): Generator<Record<string, unknown>> {
  const { query } = readScope(q, screen)
  const log = securityLog(app)
  log.flush()
  const view = viewer(app)
  for (const e of log.store.iterate(query)) {
    const v = view(e)
    yield {
      id: v.id, time: v.time, lastTime: v.lastTime, count: v.count, kind: v.kind, action: v.action, result: v.result, label: v.label, method: v.method, factor: v.factor, userId: v.userId, account: v.account,
      ip: v.ip, network: v.network, country: v.country, userAgent: v.userAgent, browser: v.ua.label, uaClass: v.ua.class, bot: v.ua.bot?.name ?? null,
      httpMethod: v.httpMethod, path: v.path, status: v.status, rule: v.rule, scope: v.scope, requestId: v.requestId, sessionId: v.sessionId, sentence: v.sentence,
    }
  }
}

// ------------------------------------------------------------------------------------------------ all traffic
/** The analytics filters an all-traffic read can apply (the rest are reported as ignored). */
const ALL_TRAFFIC_DIMS: Partial<Record<keyof SecurityDims & string, (typeof FILTER_DIMS)[number]>> = { ip: 'ip', status: 'status', httpMethod: 'method', q: 'q' }

/** The type of a request in Live traffic. */
export function hitOf(r: { status: number; firewall: { action: string } | null; actorKind: string; userAgent: string | null }, lists?: Record<string, string[]>): Hit {
  if (r.firewall && (r.firewall.action === 'block' || r.firewall.action === 'rate_limit')) return 'blocked'
  if (r.status === 401 || r.status === 403 || r.status === 429 || r.firewall) return 'warning'
  if (r.actorKind === 'agent' || r.actorKind === 'personal') return 'agent'
  const ua = readUserAgent(r.userAgent, lists)
  if (ua.bot?.list === 'ai-assistants') return 'agent'
  return ua.class === 'browser' || ua.class === 'unknown' ? 'person' : 'bot'
}

/** An analytics request row as a Live traffic event. */
export function requestEvent(r: RequestRow, lists?: Record<string, string[]>): SecurityEvent {
  const e: StoredEvent = {
    id: `req_${r.id}`, time: r.time, lastTime: r.time, count: 1, kind: 'request', action: 'request', hit: hitOf(r, lists), result: null, method: null, factor: null,
    userId: r.actorKind === 'user' ? r.actor : null, account: null, ip: r.ip, country: null, userAgent: r.userAgent, uaClass: readUserAgent(r.userAgent, lists).class,
    httpMethod: r.method, path: r.path ?? r.route, status: r.status, rule: r.firewall?.rule ?? null, scope: r.project || null, requestId: r.requestId, sessionId: null, auditId: null,
    details: { ms: r.ms, bytes: r.bytes, route: r.route, group: r.group, dataset: r.dataset, ...(r.referer ? { referer: r.referer } : {}), ...(r.origin ? { origin: r.origin } : {}),
      ...(r.query ? { query: r.query } : {}), ...(r.actorLabel ? { actor: r.actorLabel } : {}), actorKind: r.actorKind, ...(r.firewall ? { firewall: r.firewall.action } : {}), analyticsId: r.id },
  }
  return viewEvent(e, { lists })
}

/** The analytics dimensions of an all-traffic read, and the security filters it cannot apply. */
export function allTrafficDims(q: Record<string, string | undefined>): { dims: Dims; ignored: string[] } {
  const sec = parseSecurityDims(q)
  const mapped: Record<string, string | undefined> = {}
  const ignored: string[] = []
  for (const [k, v] of Object.entries(sec)) {
    const to = ALL_TRAFFIC_DIMS[k as keyof typeof ALL_TRAFFIC_DIMS]
    if (!to) { if (v && (v.in.length || v.not.length)) ignored.push(k); continue }
    if (v?.in.length) mapped[to] = v.in.filter((x) => x !== NONE).join(',') || undefined
    if (v?.not.length) mapped[`not.${to}`] = v.not.filter((x) => x !== NONE).join(',') || undefined
  }
  return { dims: parseFilters(mapped, { dims: FILTER_DIMS, check: (_d, x) => x }) as Dims, ignored }
}

/** A page of every request (the analytics request log), as Live traffic events. */
export async function listAllTraffic(app: App, q: Record<string, string | undefined>) {
  const range = parseRange(q)
  const p = readPaging(q, { sorts: ['time'], defaultSort: 'time', defaultPageSize: 50, maxPageSize: 200 })
  requireModule(app, 'analytics') // all traffic is the analytics request log
  const col = analytics(app)
  if (col.closed || !col.opts.enabled) throw new SepareError(503, 'analytics_unavailable', 'Analytics is not recording on this server', { hint: 'All traffic reads the analytics request log; switch back to security traffic (all=false)' })
  const { dims, ignored } = allTrafficDims(q)
  const page = await col.read('requests', { f: { project: null, scope: null, dims }, q: { since: range.from, until: range.to }, page: { offset: p.offset, pageSize: p.pageSize, sort: 'time', order: p.order } })
  const lists = securityLog(app).lists()
  const events = page.items.map((r) => requestEvent(r, lists))
  const hosts = q.hostNames === 'false' ? {} : await hostNames(app, events.map((e) => e.ip ?? ''))
  return {
    events: events.map((e) => ({ ...e, hostName: e.ip ? hosts[e.ip] ?? null : null })), all: true, ignoredFilters: ignored,
    page: p.page, pageSize: p.pageSize, total: page.total, pages: Math.max(1, Math.ceil(page.total / p.pageSize)), sort: 'time', order: p.order,
    filters: securityFiltersOut(parseSecurityDims(q)), range: rangeOut(range),
    note: 'Addresses are stored as the analytics settings say (settings.analytics.ip): truncated or hashed addresses match only those forms',
  }
}
