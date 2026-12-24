// TES-767: Security › Sign-ins (core) and Security › Live traffic (the firewall module), instance admins only.
//
//   GET   /v1/instance/security/settings                 retention, reverse DNS, traffic recording, the sign-in alert
//   PATCH /v1/instance/security/settings                 { retentionDays?, reverseDns?, traffic?, alerts?, alertMinutes?, …, dryRun? }
//   GET   /v1/instance/security/sign-ins                 a page of sign-in events (range, filters, page, pageSize)
//   GET   /v1/instance/security/sign-ins/summary         totals, the timeline and the top values of the period
//   GET   /v1/instance/security/sign-ins/facets?dim=     the values of one dimension with the other filters (suggestions)
//   GET   /v1/instance/security/sign-ins/export          format=csv|ndjson|json
//   GET   /v1/instance/security/sign-ins/live            Server-Sent Events (welcome, event, update, ping)
//   GET   /v1/instance/security/events/:id               one event
//   GET   /v1/instance/security/clients/:ip              one client: network, host name, place, counts, bans
//   GET   /v1/instance/security/clients/:ip/rdap         who holds the network (an outbound RDAP query, cached a day)
//
// For an organization's administrators (people only, src/security/organization.ts):
//   GET   /v1/organizations/:oid/sign-ins                its members' sign-ins and failed attempts, addresses shortened
//
// With the firewall module on (the scope `fw` gates /v1/instance/firewall/*):
//   GET   /v1/instance/firewall/traffic                  security traffic (all=true: every request, from analytics)
//   GET   /v1/instance/firewall/traffic/summary
//   GET   /v1/instance/firewall/traffic/facets?dim=
//   GET   /v1/instance/firewall/traffic/export
//   GET   /v1/instance/firewall/traffic/live             (all=true: every request as it is logged)
//   POST  /v1/instance/firewall/block                    { target, scope?, duration?, reason?, mode?, dryRun? }
//   POST  /v1/instance/firewall/unblock                  { target, scope?, dryRun? }
//   POST  /v1/instance/firewall/allow                    { target, scope?, reason?, dryRun? }
//   GET   /v1/instance/firewall/bans/all                 every ban of every scope, with its hit count
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { SepareError } from '../../lib/errors.ts'
import { isSuperadmin, type Principal } from '../../auth/permissions.ts'
import { principalRecheck, sseStream } from '../sse.ts'
import { analytics } from '../../analytics/index.ts'
import { requireModule } from '../../modules.ts'
import { LIVE, type LiveSubscriber } from '../../analytics/live.ts'
import { SECURITY, securityLog, type SecuritySubscriber } from '../../security/log.ts'
import { securitySettings, patchSecuritySettings, saveSecuritySettings } from '../../security/settings.ts'
import { facets, listEvents, summarize, exportEvents, listAllTraffic, allTrafficDims, requestEvent, readScope, SCREEN_KINDS, type Screen } from '../../security/report.ts'
import { organizationSignIns } from '../../security/organization.ts'
import { studioOnly } from '../../auth/agent-boundaries.ts'
import { cachedHostName, clientAddress, clientDetail, rdapLookup } from '../../security/client.ts'
import { viewEvent } from '../../security/view.ts'
import { attemptedIdentifier } from '../../security/events.ts'
import { allBans, allow, block, blockInput, unblock } from '../../security/block.ts'
import { exportFormat, exportResponse } from '../export-stream.ts'
import { rangeOut } from '../../analytics/filters.ts'
import { securityFiltersOut } from '../../security/filters.ts'

const keyOf = (p: Principal): string => (p.kind === 'user' ? `user:${p.user.id}` : p.kind === 'token' || p.kind === 'instance' || p.kind === 'organization' ? `token:${p.token.id}` : 'other')

export function registerSecurity(http: Http, app: App, h: Helpers) {
  const { instanceAdmin, body } = h
  const fw = http.scope({ module: 'firewall' }) // the traffic; Sign-ins are core
  const S = '/v1/instance/security'
  const F = '/v1/instance/firewall'

  // ---------------------------------------------------------------- settings
  http.get(`${S}/settings`, (c) => { instanceAdmin(c); return c.json({ settings: securitySettings(app) }) })
  http.patch(`${S}/settings`, { dryRun: true }, async (c) => {
    instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    const { next, changed } = patchSecuritySettings(securitySettings(app), b)
    if (dryRun || !changed.length) return c.json({ dryRun, settings: next, changed })
    saveSecuritySettings(app, next)
    app.activity.record({ action: 'instance.security_log_updated', actor: c.get('principal'), target: { type: 'settings', id: 'security' }, details: { changed, ...Object.fromEntries(changed.map((k) => [k, next[k as keyof typeof next]])) } })
    return c.json({ dryRun: false, settings: next, changed })
  })

  // ---------------------------------------------------------------- an organization's members
  http.get('/v1/organizations/:oid/sign-ins', (c) => {
    const org = h.levelCaller(c, 'organization', { limited: false }).org!
    // The boundary guard refuses agents before this (area sign-ins); a credential that reaches it is refused here too.
    if (!org.user || org.agent) throw studioOnly(app, 'sign-ins', { organizationId: org.organization.id }, { read: true })
    c.header('Cache-Control', 'private, no-store')
    return c.json(organizationSignIns(app, org.organization.id, c.req.query()))
  })

  // ---------------------------------------------------------------- lists, summaries, exports
  const lists = (r: Http, screen: Screen, base: string) => {
    r.get(base, async (c) => {
      instanceAdmin(c)
      const q = c.req.query()
      if (screen === 'traffic' && h.bool(q.all)) return c.json(await listAllTraffic(app, q))
      return c.json(await listEvents(app, q, screen))
    })
    r.get(`${base}/summary`, (c) => { instanceAdmin(c); return c.json(summarize(app, c.req.query(), screen)) })
    r.get(`${base}/facets`, (c) => { instanceAdmin(c); const q = c.req.query(); return c.json(facets(app, q, screen, q.dim ?? '', Number(q.limit) || 50)) })
    r.get(`${base}/export`, (c) => {
      instanceAdmin(c)
      const q = c.req.query()
      const format = exportFormat(q.format)
      const { range, dims } = readScope(q, screen)
      app.activity.record({ action: 'security.exported', actor: c.get('principal'), target: { type: 'security', id: screen }, details: { view: screen, format, filters: securityFiltersOut(dims), range: rangeOut(range) } })
      const stamp = (t: number) => new Date(t).toISOString().slice(0, 16).replace(/[:]/g, '').replace('T', '-')
      return exportResponse({ format, items: exportEvents(app, q, screen), filename: `separe-security-${screen.replace('_', '-')}-${stamp(range.from)}_${stamp(range.to)}.${format}`,
        meta: { view: screen, filters: securityFiltersOut(dims), range: rangeOut(range), generatedAt: new Date().toISOString() } })
    })
    r.get(`${base}/live`, (c) => live(c, screen))
  }
  lists(http, 'sign_ins', `${S}/sign-ins`)
  lists(fw, 'traffic', `${F}/traffic`)

  http.get(`${S}/events/:id`, (c) => {
    instanceAdmin(c)
    const log = securityLog(app)
    log.flush()
    const e = log.store.get(c.req.param('id'))
    if (!e) throw new SepareError(404, 'security_event_not_found', 'No such security event', { hint: 'Events are kept for the retention of the security log (Server admin › Live traffic › Sign-ins › Settings); list them with GET /v1/instance/security/sign-ins' })
    return c.json({ event: viewEvent(e, { lists: log.lists(), name: (id) => { const u = app.admin.userById(id); return u ? u.name || u.email : null } }) })
  })

  // ---------------------------------------------------------------- one client
  http.get(`${S}/clients/:ip`, async (c) => {
    instanceAdmin(c)
    const ip = clientAddress(c.req.param('ip'))
    const account = attemptedIdentifier(c.req.query('account')) ?? undefined
    return c.json({ client: await clientDetail(app, ip, { account }) })
  })
  http.get(`${S}/clients/:ip/rdap`, async (c) => {
    instanceAdmin(c)
    const ip = clientAddress(c.req.param('ip'))
    return c.json({ ip, rdap: await rdapLookup(ip) })
  })

  // ---------------------------------------------------------------- blocking (firewall module)
  fw.post(`${F}/block`, { dryRun: true }, async (c) => {
    instanceAdmin(c)
    const r = await block(app, blockInput(app, await body<Record<string, unknown>>(c), { duration: true }), c.get('principal'))
    return c.json(r, r.dryRun ? 200 : 201)
  })
  fw.post(`${F}/unblock`, { dryRun: true }, async (c) => { instanceAdmin(c); return c.json(unblock(app, blockInput(app, await body<Record<string, unknown>>(c), { duration: false }), c.get('principal'))) })
  fw.post(`${F}/allow`, { dryRun: true }, async (c) => { instanceAdmin(c); return c.json(allow(app, blockInput(app, await body<Record<string, unknown>>(c), { duration: false }), c.get('principal'))) })

  // ---------------------------------------------------------------- live
  function live(c: Context<Env>, screen: Screen) {
    instanceAdmin(c)
    const q = c.req.query()
    const all = screen === 'traffic' && h.bool(q.all)
    const { dims } = readScope(q, screen)
    const kinds = dims.kind?.in.length ? dims.kind.in.filter((k) => SCREEN_KINDS[screen].includes(k)) : SCREEN_KINDS[screen]
    const log = securityLog(app)
    if (all) requireModule(app, 'analytics')
    const col = all ? analytics(app) : null
    if (col && (col.closed || !col.opts.enabled)) throw new SepareError(503, 'analytics_unavailable', 'Analytics is not recording on this server', { hint: 'All traffic streams the analytics request log; switch back to security traffic (all=false)' })
    const hub = col ? col.live : log.hub
    const slot = hub.admit(keyOf(c.get('principal')))
    const max = col ? LIVE.maxPerUser : SECURITY.maxPerUser
    if (!slot) throw new SepareError(429, 'too_many_connections', `Too many open live streams (at most ${max} per user)`, { details: { limit: max }, hint: 'Close live views you no longer watch (other tabs)', headers: { 'Retry-After': '10' } })
    const current = principalRecheck(app, c, (p) => (p.kind === 'user' ? p : null))
    const check = () => { const p = current(); return !!p && isSuperadmin(p, { fresh: (id) => app.admin.userById(id) }) }
    return sseStream(c, {
      slot, maxAgeMs: SECURITY.maxAgeMs, check,
      open: (sink) => {
        const welcome = { type: 'welcome', screen, all, filters: securityFiltersOut(dims), heartbeatSeconds: SECURITY.heartbeatMs / 1000, at: new Date().toISOString() }
        if (col) {
          const lists = log.lists()
          const { dims: adims } = allTrafficDims(q)
          const sub: LiveSubscriber = { project: null, scope: null, dims: adims, beat: sink.beat, close: sink.close,
            send: (event, data) => { if (event === 'request') { const e = requestEvent(data as never, lists); sink.send('event', { ...e, hostName: cachedHostName(app, e.ip) }, e.id) } } }
          const off = col.live.subscribe(sub)
          sink.send('welcome', welcome)
          return off
        }
        // Host names from the reverse DNS cache (a miss is looked up for the next event; a stream never waits on DNS).
        const send = (event: string, data: unknown, id?: string) => { const e = data as { ip?: string | null }; sink.send(event, e && typeof e === 'object' && 'ip' in e ? { ...e, hostName: cachedHostName(app, e.ip ?? null) } : data, id) }
        const sub: SecuritySubscriber = { kinds, dims, send, beat: sink.beat, close: sink.close }
        const off = log.hub.subscribe(sub)
        log.flush()
        sink.send('welcome', welcome)
        return off
      },
    })
  }

  fw.get(`${F}/bans/all`, (c) => { instanceAdmin(c); return c.json({ bans: allBans(app) }) })
}
