// TES-363 (0.32, M1): GET /v1/projects/:pid/analytics/live and GET /v1/instance/analytics/live, Server-Sent Events from the
// collector's in-memory stream (src/analytics/live.ts), with the same filters as every analytics view:
//   event: welcome   once: the filters, the stream limits and the last request id
//   event: request   a request log row (the row of GET …/analytics/requests), `id:` is its log id
//   event: stats     once a second: { rps, requests, errors, errorRate, p95 } over the last minute
//   event: ping      heartbeat every 15 s (the reader's credentials are checked again each time)
//   event: goaway    the stream ends (unauthorized, shutdown); event: reconnect after an hour (max age)
// `after=<id>` (or Last-Event-ID) first sends the logged requests newer than that id (at most 500). At most 5 streams
// per user or token (429 too_many_connections). Dataset-scoped readers only see their datasets. The stream itself
// (frames, slot, maximum age, slow readers, heartbeat) is src/server/sse.ts.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError } from '../../lib/errors.ts'
import { can, isSuperadmin, type Principal } from '../../auth/permissions.ts'
import { analytics } from '../../analytics/index.ts'
import { LIVE, type LiveSubscriber } from '../../analytics/live.ts'
import { filtersOut, parseRange } from '../../analytics/filters.ts'
import type { Env, Http, Helpers } from './shared.ts'
import type { Reader } from './analytics.ts'
import { logQuery } from './analytics.ts'
import { principalRecheck, sseStream } from '../sse.ts'

/** Who a stream counts against (the per-user cap). */
const keyOf = (p: Principal): string =>
  p.kind === 'user' ? `user:${p.user.id}` : p.kind === 'token' ? `token:${p.token.id}` : p.kind === 'personal' ? `personal:${p.credential.id}` : p.kind === 'organization' ? `org:${p.token.id}` : p.kind === 'instance' ? `token:${p.token.id}` : 'anonymous'

export function registerAnalyticsLive(http: Http, app: App, h: Helpers, reader: (c: Context<Env>, pid: string | null) => Reader) {
  const handler = (c: Context<Env>, pid: string | null) => {
    const rd = reader(c, pid)
    const collector = analytics(app)
    if (collector.closed || !collector.opts.enabled) throw new SepareError(503, 'analytics_unavailable', 'Analytics is not recording on this server', { hint: 'The server is shutting down, or its analytics collector is off' })
    const q = c.req.query()
    if (q.range || q.from || q.to) parseRange(q) // validated; a live stream has no range
    const hub = collector.live
    const principal = c.get('principal')
    const slot = hub.admit(keyOf(principal))
    if (!slot) {
      throw new SepareError(429, 'too_many_connections', `Too many open analytics live streams (at most ${LIVE.maxPerUser} per user or token)`, {
        details: { limit: LIVE.maxPerUser }, hint: 'Close live views you no longer watch (other tabs), or poll GET …/analytics/requests?after=<id> instead', headers: { 'Retry-After': '10' },
      })
    }
    // Credentials are checked again on every heartbeat: a revoked token or ended session closes the stream.
    const current = principalRecheck(app, c, (p) => (p.kind === 'user' ? p : null))
    /** Still allowed to read this stream: analytics:read on the project (or an instance admin), the same dataset scope. */
    const check = (): boolean => {
      const pr = current()
      if (!pr) return false
      if (pid === null) return isSuperadmin(pr, { fresh: (id) => app.admin.userById(id) })
      const a = app.identity.access(pr, rd.filter.project!)
      if (!can(a, 'analytics:read')) return false
      const before = rd.filter.scope, now = a.datasets
      return !now || (!!before && before.every((d) => now.includes(d))) // a narrower scope than the stream's ends it
    }
    const after = Number(q.after ?? c.req.header('last-event-id') ?? 0) || 0
    return sseStream(c, {
      slot, maxAgeMs: LIVE.maxAgeMs, check,
      open: (sink) => {
        const sub: LiveSubscriber = { project: rd.filter.project, scope: rd.filter.scope, dims: liveDims(rd), send: sink.send, beat: sink.beat, close: sink.close }
        const unsubscribe = hub.subscribe(sub)
        // Resume: the logged requests newer than `after` (oldest first), then the stream.
        collector.flush()
        const store = collector.store()
        const backlog = after ? store.requestsPage(rd.filter, { ...logQuery({}), since: undefined }, { offset: 0, pageSize: 500, sort: 'time', order: 'desc', after }).items : []
        const latest = store.requestsPage(rd.filter, { ...logQuery({}), since: undefined }, { offset: 0, pageSize: 1, sort: 'time', order: 'desc' }).items[0]?.id ?? null
        sink.send('welcome', { type: 'welcome', filters: filtersOut(rd.filter.dims ?? {}), project: rd.filter.project, lastId: latest, statsEverySeconds: LIVE.statsMs / 1000,
          heartbeatSeconds: LIVE.heartbeatMs / 1000, maxStreams: LIVE.maxPerUser, at: new Date().toISOString() })
        for (const r of [...backlog].reverse()) sink.send('request', r, r.id)
        sink.send('stats', hub.stats(sub))
        return unsubscribe
      },
    })
  }
  http.get('/v1/projects/:pid/analytics/live', (c) => handler(c, c.req.param('pid')))
  http.get('/v1/instance/analytics/live', (c) => handler(c, null))
}

/** The stream's filters: the dimensions plus the single dataset, group or actor kind the reader folded into the filter. */
function liveDims(rd: Reader) {
  const f = rd.filter
  return { ...(f.dataset ? { dataset: { in: [f.dataset], not: [] } } : {}), ...(f.group ? { group: { in: [f.group], not: [] } } : {}), ...(f.actorKind ? { actorKind: { in: [f.actorKind], not: [] } } : {}), ...(f.dims ?? {}) }
}
