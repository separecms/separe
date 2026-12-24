// WS-W (TES-260): firewall API. Project: /v1/projects/:pid/firewall/*; instance: /v1/instance/firewall/* (instance admins).
// Reading needs firewall:write or analytics:read; changing needs firewall:write (project admins have it). The snapshot
// and report endpoints serve the website helper (withSepareFirewall) with the site's read token.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { can, isScopedAccess, type Access } from '../../auth/permissions.ts'
import { queryInt, type Env, type Http, type Helpers } from './shared.ts'
import { SepareError, badRequest, forbidden } from '../../lib/errors.ts'
import { currentRequest } from '../../identity/request.ts'
import { firewall, assertNoLockout, presetCatalog, type ScopeKey, type SimulatedRequest } from '../../firewall/index.ts'
import { applyFirewallPatch, type FirewallSettings } from '../../firewall/settings.ts'
import { ROUTE_GROUPS, PRINCIPAL_KINDS, parseIp, ipKey } from '../../../sdk/firewall.js'

/** May this access read the firewall (settings, events, bans, test console)? */
export const canReadFirewall = (a: Access) => a.perms.has('firewall:write') || a.perms.has('analytics:read' as never)

/**
 * Validate a firewall patch for a project, check that it locks nobody out, and return the settings to store.
 * PATCH …/firewall is the one write path of a project's firewall (PATCH /v1/projects/:pid refuses `settings.firewall`).
 */
function prepareProjectFirewall(app: App, c: Context<Env>, a: Access, patch: unknown): FirewallSettings {
  const fw = firewall(app)
  const next = applyFirewallPatch(fw.projectSettings(a.projectId), patch, { scope: 'project', geoip: fw.geoipAvailable })
  const req = currentRequest()
  assertNoLockout(fw.lockouts(a.projectId, next, { ip: req.ip, userAgent: req.userAgent ?? c.req.header('user-agent') ?? null, principal: c.get('principal') }))
  const by = a.principal.kind === 'user' ? a.principal.user.email : a.principal.kind === 'token' ? `token:${a.principal.token.label}` : 'unknown'
  return { ...next, updatedAt: new Date().toISOString(), updatedBy: by }
}

const SIM_KEYS = ['ip', 'userAgent', 'path', 'method', 'principal', 'tokenId', 'country', 'headers', 'layer', 'instanceAdmin', 'settings']
function simulated(b: Record<string, unknown>): SimulatedRequest {
  for (const k of Object.keys(b)) if (!SIM_KEYS.includes(k)) throw new SepareError(400, 'invalid_firewall_test', `Unknown field ${k}`, { hint: `Fields: ${SIM_KEYS.join(', ')}` })
  const str = (k: string, max = 2000) => { const v = b[k]; if (v === undefined) return undefined; if (typeof v !== 'string' || v.length > max) throw new SepareError(400, 'invalid_firewall_test', `${k} must be a string of at most ${max} characters`); return v }
  const ip = str('ip', 64)
  if (ip !== undefined && !parseIp(ip)) throw new SepareError(400, 'invalid_firewall_test', `"${ip}" is not an IPv4 or IPv6 address`, { hint: 'Example: { "ip": "203.0.113.7", "userAgent": "GPTBot/1.1", "path": "/p/<project>/v1/data/query/production" }' })
  const path = str('path')
  if (path !== undefined && !path.startsWith('/')) throw new SepareError(400, 'invalid_firewall_test', 'path must start with /')
  const principal = str('principal', 20)
  if (principal !== undefined && !PRINCIPAL_KINDS.includes(principal as never)) throw new SepareError(400, 'invalid_firewall_test', `principal must be one of ${PRINCIPAL_KINDS.join(', ')}`)
  const layer = str('layer', 10)
  if (layer !== undefined && layer !== 'cms' && layer !== 'site') throw new SepareError(400, 'invalid_firewall_test', 'layer must be "cms" or "site"')
  const headers = b.headers
  if (headers !== undefined && (!headers || typeof headers !== 'object' || Array.isArray(headers))) throw new SepareError(400, 'invalid_firewall_test', 'headers must be an object of header names to values')
  return { ip, userAgent: b.userAgent === null ? null : str('userAgent', 1000), path: path ? path.split('?')[0] : undefined, method: str('method', 10), principal: principal as SimulatedRequest['principal'],
    tokenId: str('tokenId', 64), country: str('country', 2), headers: headers as Record<string, string> | undefined, layer: layer as 'cms' | 'site' | undefined, instanceAdmin: b.instanceAdmin === true }
}

function catalog(app: App, scope: 'instance' | 'project') {
  return {
    presets: presetCatalog(scope),
    lists: firewall(app).listsInfo(),
    routeGroups: ROUTE_GROUPS, principals: PRINCIPAL_KINDS,
    geoip: firewall(app).geoipAvailable,
    layers: scope === 'project' ? ['cms', 'site', 'both'] : ['cms'],
  }
}

export function registerFirewall(http: Http, app: App, h: Helpers) {
  const { access, need, body, instanceAdmin } = h
  const fw = () => firewall(app)
  const status = (s: FirewallSettings, key: ScopeKey) => ({ mode: s.mode, enforcing: s.mode === 'enforce', bans: fw().bans(key).length,
    shared: key === '*' ? fw().sharedInfo() : { backend: fw().shared ? 'sqlite' : 'memory' } })
  const reader = (c: Context<Env>) => {
    const a = access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') need(a, 'firewall:write') // 401
    if (!canReadFirewall(a)) throw new SepareError(403, 'forbidden', 'Missing permission: firewall:write (or analytics:read)', { details: { required: 'firewall:write' }, hint: 'Project admins can read and change the firewall; ask one, or use a token with firewall:write' })
    return a
  }
  const writer = (c: Context<Env>) => { const a = access(c, c.req.param('pid')!); need(a, 'firewall:write'); return a }
  /**
   * TES-532 (owner): the events (visitors' IPs, paths, user agents and tokens across every dataset) need unscoped
   * access, like firewall writes: a reader limited to some datasets or types is refused.
   */
  const eventReader = (c: Context<Env>) => {
    const a = reader(c)
    if (isScopedAccess(a)) throw new SepareError(403, 'forbidden', 'Reading firewall events needs access without dataset or type limits', { details: { required: 'firewall:write', scoped: true }, hint: 'Firewall events cover the whole project; use a token or role without dataset or type limits (with firewall:write or analytics:read), or ask a project admin' })
    return a
  }
  const banInput = async (c: Context<Env>) => {
    const b = await body<{ ip?: string; seconds?: number; reason?: string }>(c)
    const p = typeof b.ip === 'string' ? parseIp(b.ip.replace(/\/64$/, '')) : null
    if (!p) throw new SepareError(400, 'invalid_firewall_ban', 'ip must be an IPv4 or IPv6 address (IPv6 bans cover the /64)', { hint: 'Example: { "ip": "203.0.113.7", "seconds": 3600, "reason": "scraping" }' })
    const seconds = b.seconds ?? 3600
    if (!Number.isInteger(seconds) || seconds < 30 || seconds > 30 * 86400) throw new SepareError(400, 'invalid_firewall_ban', 'seconds must be a whole number between 30 and 2592000 (30 days)')
    if (b.reason !== undefined && (typeof b.reason !== 'string' || b.reason.length > 200)) throw new SepareError(400, 'invalid_firewall_ban', 'reason must be a string of at most 200 characters')
    return { ip: ipKey(p), seconds, reason: b.reason?.trim() || 'Banned manually' }
  }
  const eventsQuery = (c: Context<Env>, key: ScopeKey) => {
    const limit = queryInt(c.req.query('limit'), { def: 100, max: 300 })
    const since = Number(c.req.query('since') ?? 0) || undefined
    return { events: fw().events(key, { limit, action: c.req.query('action') || undefined, since }), counters: fw().counters(key) }
  }

  // ---------------------------------------------------------------- project
  const P = '/v1/projects/:pid/firewall'
  http.get(P, (c) => {
    const a = reader(c)
    const s = fw().projectSettings(a.projectId)
    return c.json({ firewall: s, status: status(s, a.projectId), catalog: catalog(app, 'project'), canWrite: can(a, 'firewall:write') })
  })
  http.patch(P, { dryRun: true }, async (c) => {
    const a = writer(c)
    const b = await body<Record<string, unknown>>(c)
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    const { dryRun: _d, ...patch } = b
    const next = prepareProjectFirewall(app, c, a, patch)
    if (dryRun) return c.json({ dryRun: true, firewall: next, status: status(next, a.projectId) })
    fw().saveProjectSettings(a.projectId, next)
    app.activity.record({ action: 'firewall.update', projectId: a.projectId, details: { mode: next.mode, presets: next.presets, rules: next.rules.length, autoBan: next.autoBan.enabled }, actor: a })
    return c.json({ firewall: next, status: status(next, a.projectId) })
  })
  http.post(`${P}/test`, { reads: true }, async (c) => {
    const a = reader(c)
    const b = await body<Record<string, unknown>>(c)
    const input = simulated(b)
    // `settings`: test unsaved changes (a patch on the stored settings), validated like a PATCH.
    const candidate = b.settings !== undefined ? { scope: a.projectId, settings: applyFirewallPatch(fw().projectSettings(a.projectId), b.settings, { scope: 'project', geoip: fw().geoipAvailable }) } : undefined
    const defaultPath = `/p/${a.projectId}/v1/data/query/${app.project(a.projectId).settings.defaultDataset}`
    return c.json(fw().explain({ ...input, path: input.path ?? (input.layer === 'site' ? '/' : defaultPath) }, a.projectId, candidate))
  })
  http.get(`${P}/events`, (c) => { const a = eventReader(c); return c.json(eventsQuery(c, a.projectId)) })
  http.get(`${P}/bans`, (c) => { const a = reader(c); return c.json({ bans: fw().bans(a.projectId) }) })
  http.post(`${P}/bans`, async (c) => {
    const a = writer(c)
    const b = await banInput(c)
    const ban = fw().ban(a.projectId, b.ip, b.seconds, b.reason)
    app.activity.record({ action: 'firewall.ban', projectId: a.projectId, details: { ip: ban.ip, seconds: b.seconds, reason: b.reason }, actor: a })
    return c.json({ ban }, 201)
  })
  http.delete(`${P}/bans`, (c) => {
    const a = writer(c)
    const ip = c.req.query('ip')
    if (!ip) throw badRequest('ip is required', undefined, 'Pass ?ip=<address or IPv6 /64> to lift a ban (GET …/bans lists them)')
    const removed = fw().unban(a.projectId, ip)
    if (removed) app.activity.record({ action: 'firewall.unban', projectId: a.projectId, details: { ip }, actor: a })
    return c.json({ ok: true, removed })
  })
  /** Website helper: the website rules (presets expanded, lists inlined). ETag + 304. */
  http.get(`${P}/snapshot`, (c) => {
    const a = access(c, c.req.param('pid')!)
    const p = a.principal
    if (p.kind === 'anonymous') need(a, 'content:read') // 401
    if (!((p.kind === 'token' && a.perms.has('content:read')) || canReadFirewall(a))) throw forbidden('content:read (an API token of this project)')
    const snap = fw().snapshot(a.projectId)
    const etag = `"${snap.version}"`
    c.header('ETag', etag)
    c.header('Cache-Control', 'private, max-age=60')
    if (c.req.header('if-none-match') === etag) return c.body(null, 304)
    return c.json(snap)
  })
  /** Website helper: aggregated counters `{ counters: [{ ruleId, action, count, monitor? }], from?, to? }`. */
  http.post(`${P}/report`, async (c) => {
    const a = access(c, c.req.param('pid')!)
    const p = a.principal
    if (p.kind === 'anonymous') need(a, 'content:read')
    if (!((p.kind === 'token' && a.perms.has('content:read')) || a.perms.has('firewall:write'))) throw forbidden('content:read (an API token of this project)')
    // TES-450 (R3): an instance token's project view reads but never writes, not even counters.
    if (p.kind === 'token' && p.token.credential === 'instance') throw new SepareError(403, 'forbidden', 'Instance tokens never write: firewall reports need a token of this project', { details: { required: 'content:read (a project token)' }, hint: 'Give the website a project read token (Settings › API › Tokens) for withSepareFirewall' })
    const b = await body<{ counters?: unknown; from?: unknown; to?: unknown }>(c)
    if (!Array.isArray(b.counters) || b.counters.length > 500) throw new SepareError(400, 'invalid_firewall_report', 'counters must be an array of at most 500 { ruleId, action, count } entries', { hint: 'withSepareFirewall sends these; check the helper version' })
    const counters = b.counters.flatMap((x: any) => (x && typeof x.ruleId === 'string' && x.ruleId.length <= 100 && ['block', 'rate_limit', 'log'].includes(x.action) && Number.isInteger(x.count) && x.count > 0 && x.count <= 10_000_000
      ? [{ ruleId: x.ruleId, action: x.action as string, count: x.count as number, monitor: x.monitor === true }] : []))
    fw().report({ projectId: a.projectId, counters, from: typeof b.from === 'string' ? b.from : undefined, to: typeof b.to === 'string' ? b.to : undefined })
    return c.json({ ok: true, accepted: counters.length })
  })

  // ---------------------------------------------------------------- instance (instance admins)
  const I = '/v1/instance/firewall'
  http.get(I, (c) => {
    instanceAdmin(c)
    const s = fw().instanceSettings()
    return c.json({ firewall: s, status: status(s, '*'), catalog: catalog(app, 'instance'), canWrite: true })
  })
  http.patch(I, { dryRun: true }, async (c) => {
    const u = instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    const { dryRun: _d, ...patch } = b
    const next = applyFirewallPatch(fw().instanceSettings(), patch, { scope: 'instance', geoip: fw().geoipAvailable })
    const req = currentRequest()
    assertNoLockout(fw().lockouts('*', next, { ip: req.ip, userAgent: req.userAgent ?? c.req.header('user-agent') ?? null, principal: c.get('principal') }))
    const saved = { ...next, updatedAt: new Date().toISOString(), updatedBy: u.email }
    if (dryRun) return c.json({ dryRun: true, firewall: saved, status: status(saved, '*') })
    fw().saveInstanceSettings(saved)
    app.activity.record({ action: 'firewall.update', projectId: null, details: { scope: 'instance', mode: saved.mode, presets: saved.presets, rules: saved.rules.length }, actor: c.get('principal') })
    return c.json({ firewall: saved, status: status(saved, '*') })
  })
  http.post(`${I}/test`, { reads: true }, async (c) => {
    instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    const input = simulated(b)
    if (input.layer === 'site') throw new SepareError(400, 'invalid_firewall_test', 'The instance firewall has no website layer', { hint: 'Test website rules on a project: POST /v1/projects/:pid/firewall/test' })
    const candidate = b.settings !== undefined ? { scope: '*', settings: applyFirewallPatch(fw().instanceSettings(), b.settings, { scope: 'instance', geoip: fw().geoipAvailable }) } : undefined
    return c.json(fw().explain({ ...input, path: input.path ?? '/v1/auth/login' }, null, candidate))
  })
  http.get(`${I}/events`, (c) => { instanceAdmin(c); return c.json(eventsQuery(c, '*')) })
  http.get(`${I}/bans`, (c) => { instanceAdmin(c); return c.json({ bans: fw().bans('*') }) })
  http.post(`${I}/bans`, async (c) => {
    instanceAdmin(c)
    const b = await banInput(c)
    const ban = fw().ban('*', b.ip, b.seconds, b.reason)
    app.activity.record({ action: 'firewall.ban', projectId: null, target: { type: 'firewall', id: 'instance' }, details: { scope: 'instance', ip: ban.ip, seconds: b.seconds, reason: b.reason }, actor: c.get('principal') })
    return c.json({ ban }, 201)
  })
  http.delete(`${I}/bans`, (c) => {
    instanceAdmin(c)
    const ip = c.req.query('ip')
    if (!ip) throw badRequest('ip is required', undefined, 'Pass ?ip=<address or IPv6 /64> to lift a ban (GET …/bans lists them)')
    const removed = fw().unban('*', ip)
    if (removed) app.activity.record({ action: 'firewall.unban', projectId: null, target: { type: 'firewall', id: 'instance' }, details: { scope: 'instance', ip }, actor: c.get('principal') })
    return c.json({ ok: true, removed })
  })

  // ---------------------------------------------------------------- curated lists (instance admins, TES-269)
  http.get(`${I}/lists`, (c) => { instanceAdmin(c); return c.json({ lists: fw().listsInfo(h.bool(c.req.query('entries'))) }) })
  /**
   * Update the curated user-agent lists: `{ document }` (a lists document), `{ reset: true }` (back to the built-in
   * lists), or `{}` (download SEPARE_FIREWALL_LISTS_URL). `dryRun` shows the change, `force` allows a version that is
   * not newer than the active one.
   */
  http.post(`${I}/lists`, { dryRun: true }, async (c) => {
    const u = instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    for (const k of Object.keys(b)) if (!['document', 'reset', 'dryRun', 'force'].includes(k)) throw new SepareError(400, 'invalid_firewall_lists', `Unknown field ${k}`, { hint: 'Fields: document (a lists document), reset, dryRun, force. Without document and reset, the server downloads SEPARE_FIREWALL_LISTS_URL' })
    for (const k of ['reset', 'dryRun', 'force']) if (b[k] !== undefined && typeof b[k] !== 'boolean') throw new SepareError(400, 'invalid_firewall_lists', `${k} must be true or false`)
    if (b.reset === true && b.document !== undefined) throw new SepareError(400, 'invalid_firewall_lists', 'Send either document or reset, not both')
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    const opts = { dryRun, force: b.force === true, by: u.email }
    if (b.reset === true) return c.json(fw().resetLists({ dryRun, by: u.email, actor: c.get('principal') })) // audited as firewall.lists.reset
    const r = b.document !== undefined ? fw().applyListsDocument(b.document, { source: 'api', by: u.email }, opts) : await fw().updateListsFromUrl(opts)
    if (r.changed && !dryRun) app.activity.record({ action: 'firewall.lists.update', projectId: null, details: { version: r.lists.version, source: r.lists.source, previous: 'previous' in r ? r.previous?.version : undefined }, actor: c.get('principal') })
    return c.json(r)
  })

  // ---------------------------------------------------------------- public list sources (instance admins, WS-R)
  /** The sources (ai.robots.txt, crawler-user-agents), which are selected, and the last check and apply. */
  http.get(`${I}/lists/sources`, (c) => { instanceAdmin(c); return c.json(fw().listSources()) })
  /** `{ sources: [...] }`: choose the sources ([] for none). The lists change when a check is applied. */
  http.put(`${I}/lists/sources`, async (c) => {
    const u = instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    for (const k of Object.keys(b)) if (k !== 'sources') throw new SepareError(400, 'invalid_firewall_list_sources', `Unknown field ${k}`, { hint: 'Send { "sources": ["ai-robots-txt", "crawler-user-agents"] } ([] for none)' })
    return c.json(fw().setListSources(b.sources, { by: u.email, actor: c.get('principal') }))
  })
  /** Dry run: download the selected sources and return the change per list (nothing is applied). */
  http.post(`${I}/lists/check`, async (c) => {
    const u = instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    if (Object.keys(b).length) throw new SepareError(400, 'invalid_firewall_list_sources', `Unknown field ${Object.keys(b)[0]}`, { hint: 'POST /v1/instance/firewall/lists/check takes no fields; choose the sources with PUT /v1/instance/firewall/lists/sources' })
    return c.json(await fw().checkLists({ by: u.email, actor: c.get('principal') }))
  })
  /** `{ checkId }`: apply what that check showed (without it, check and apply in one go). */
  http.post(`${I}/lists/apply`, async (c) => {
    const u = instanceAdmin(c)
    const b = await body<Record<string, unknown>>(c)
    for (const k of Object.keys(b)) if (k !== 'checkId') throw new SepareError(400, 'invalid_firewall_list_sources', `Unknown field ${k}`, { hint: 'Send { "checkId": "<id from POST /v1/instance/firewall/lists/check>" }' })
    return c.json(await fw().applyLists({ checkId: b.checkId as string | undefined, by: u.email, actor: c.get('principal') }))
  })
  /** The activity log of the lists: checks, applies, resets, source changes and document updates (newest first). */
  http.get(`${I}/lists/history`, (c) => {
    instanceAdmin(c)
    return c.json({ entries: fw().listsHistory(queryInt(c.req.query('limit'), { def: 20, max: 100 })) })
  })
}
