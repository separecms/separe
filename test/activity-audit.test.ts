// TES-485: the activity log and analytics audit. (1) Filters: IP addresses (readers of the log only), the derived
// actor kinds (token kinds by credential, automations and plugins by surface) and "admin as user"; saved filters over
// HTTP and MCP, private to whoever saved them. (2) Events of write paths that recorded nothing before (route rules).
// (3) What is logged: categories, agents' reads, the raw request log's reads and agents, and the instance's logging
// limits (refused above, clamped when read, exports off).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type Res } from './security-helpers.ts'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const flush = () => (app.admin.db as unknown as { flush?: () => void }).flush?.()
const activity = (q = '', opts: { token?: string; cookie?: string; csrf?: string } = {}) => call('GET', `/v1/projects/${pid}/activity${q}`, opts)
const events = async (q: string) => { flush(); return ok(await activity(q)).events as any[] }
const last = async (action: string) => (await events(`?action=${action}&pageSize=1`))[0]
let rpcId = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  return r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] }
}
const toolJson = (r: { structuredContent?: any; content: { text: string }[] }) => r.structuredContent ?? JSON.parse(r.content[0].text)

let editor: { cookie: string; csrf: string }

test('setup: schema and an editor', async () => {
  ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } }))
  editor = await h.member('editor@audit.test', 'editor')
})

// ------------------------------------------------------------------------------------------------ filters
test('filters: ip (exact and prefix), refused for readers who do not see addresses', async () => {
  app.activity.record({ action: 'project.updated', projectId: pid, ip: '198.51.100.23', target: { type: 'project', id: pid } })
  app.activity.record({ action: 'project.updated', projectId: pid, ip: '198.51.10.7', target: { type: 'project', id: pid } })
  const exact = await events('?ip=198.51.100.0')
  assert.ok(exact.length >= 1 && exact.every((e) => e.ip === '198.51.100.0'), 'the stored (truncated) address')
  const prefix = await events(`?ip=${encodeURIComponent('198.51.100.*')}`)
  assert.ok(prefix.length >= 1 && prefix.every((e) => e.ip.startsWith('198.51.100.')), '198.51.100.* does not match 198.51.10.x')
  const not = await events(`?not.ip=${encodeURIComponent('198.51.100.*')}&action=project.updated`)
  assert.ok(not.every((e) => !String(e.ip ?? '').startsWith('198.51.100.')))
  assert.equal((await activity('?ip=bad%20value')).status, 400)
  // The per-document activity hides addresses; filtering by one would reveal them.
  const doc = await call('GET', `/v1/projects/${pid}/activity/documents/x1?dataset=production&ip=198.51.100.0`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.ok(doc.status === 403 || doc.status === 404, doc.text)
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'x1', _type: 'post', title: 'One' } }] } }))
  const denied = await call('GET', `/v1/projects/${pid}/activity/documents/x1?dataset=production&ip=198.51.100.0`, { cookie: editor.cookie, csrf: editor.csrf })
  assert.equal(denied.status, 403, denied.text)
  assert.equal(denied.json.error.details.required, 'activity:read')
  const facets = ok(await activity('/facets?dim=ip'))
  assert.ok(facets.facets.ip.some((f: any) => f.value === '198.51.100.0'))
})

test('filters: derived actor kinds (instance token, automation, plugin) and admin_as_user', async () => {
  const it = ok(await call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', label: 'Reader', scope: 'read', expiresInDays: 30 } }), 201)
  // A write refused for the read-only instance token is a request.denied event with the token as actor.
  assert.equal((await call('POST', `/p/${pid}/v1/data/mutate/production`, { token: it.secret, body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })).status, 403)
  await new Promise((r) => setTimeout(r, 20))
  const inst = await events('?actorKind=instance_token')
  assert.ok(inst.length >= 1 && inst.every((e) => e.actor.id.startsWith('itk_')), JSON.stringify(inst.map((e) => e.actor)))
  assert.equal((await events('?actorKind=organization_token')).length, 0)
  app.activity.record({ action: 'document.published', projectId: pid, via: 'automation', actor: { kind: 'user', id: 'usr_x', label: 'Runner' } })
  app.activity.record({ action: 'document.published', projectId: pid, via: 'plugin', actor: { kind: 'system', id: null, label: null } })
  assert.ok((await events('?actorKind=automation')).every((e) => e.via === 'automation'))
  assert.ok((await events('?actorKind=plugin')).every((e) => e.via === 'plugin'))
  assert.ok((await events('?not.actorKind=automation,plugin&action=document.published')).every((e) => e.via !== 'automation' && e.via !== 'plugin'))
  // TES-493: an administrator acting as another person is the actor (`actor.as`), the person is in details.asUser.
  // (Requests in "See as another user" get it from the request context: test/see-as.test.ts.)
  const owner = app.admin.userByEmail('owner@sec.test')!
  const person = app.admin.userByEmail('editor@audit.test')!
  app.activity.record({ action: 'project.updated', projectId: pid, actor: { kind: 'user', id: owner.id, label: `${owner.email} as ${person.name || person.email}`, as: { id: person.id, label: person.name || person.email } } })
  const as = (await events('?actorKind=admin_as_user'))[0]
  assert.equal(as.actor.kind, 'user')
  assert.equal(as.actor.id, owner.id)
  assert.equal(as.actor.as.id, person.id)
  assert.match(as.actor.label, / as /)
  assert.deepEqual(as.details.asUser, { id: person.id, label: person.name || person.email })
  const bad = await activity('?actorKind=robot')
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.hint, /instance_token/)
})

// ------------------------------------------------------------------------------------------------ saved filters
test('saved filters: save, list, replace by name, apply with MCP; private to the owner; denials', async () => {
  const scope = `project:${pid}`
  const F = '/v1/views/activity'
  const saved = ok(await call('POST', `${F}?scope=${scope}`, { body: { name: 'Agent writes', query: { via: 'mcp', 'not.outcome': 'success', range: '7d' } } }), 201)
  assert.match(saved.view.id, /^flt_/)
  assert.deepEqual([saved.view.kind, saved.view.scope, saved.created], ['activity', scope, true])
  const again = ok(await call('POST', F, { body: { scope, name: 'Agent writes', query: { via: 'mcp,api' } } }))
  assert.equal(again.view.id, saved.view.id)
  assert.deepEqual(again.view.query, { via: 'mcp,api' })
  const list = ok(await call('GET', `${F}?scope=${scope}`))
  assert.deepEqual(list.views.map((f: any) => f.name), ['Agent writes'])
  assert.equal(ok(await call('GET', `${F}/${saved.view.id}`)).view.name, 'Agent writes')
  assert.equal(ok(await call('GET', `/v1/views/analytics?scope=${scope}`)).views.length, 0, 'each log has its own filters')
  // By id: the name and the query are replaced; a dry run stores nothing; another filter's name is refused.
  const dry = ok(await call('PUT', `${F}/${saved.view.id}?dryRun=true`, { body: { name: 'Renamed', query: { via: 'cli' } } }))
  assert.deepEqual([dry.dryRun, dry.created, dry.view.name], [true, false, 'Renamed'])
  assert.equal(ok(await call('GET', `${F}/${saved.view.id}`)).view.name, 'Agent writes')
  const other = ok(await call('POST', `${F}?scope=${scope}`, { body: { name: 'Other', query: {} } }), 201)
  assert.equal((await call('PUT', `${F}/${other.view.id}`, { body: { name: 'Agent writes', query: {} } })).status, 409)
  assert.equal((await call('PUT', `${F}/flt_nothing`, { body: { name: 'x', query: {} } })).json.error.code, 'view_not_found')
  assert.equal(ok(await call('DELETE', `${F}/${other.view.id}`)).deleted, true)
  assert.equal((await call('GET', `/v1/views/nope?scope=${scope}`)).status, 400)
  // Invalid parameters and values are refused with the allowed ones.
  const unknown = await call('POST', `${F}?scope=${scope}`, { body: { name: 'x', query: { colour: 'blue' } } })
  assert.equal(unknown.status, 400)
  assert.match(unknown.json.error.hint, /actorKind/)
  assert.equal((await call('POST', `${F}?scope=${scope}`, { body: { name: 'x', query: { outcome: 'maybe' } } })).status, 400)
  // An editor cannot save filters of a log they cannot read, and does not see or delete the owner's.
  const denied = await call('POST', `${F}?scope=${scope}`, { cookie: editor.cookie, csrf: editor.csrf, body: { name: 'Mine', query: {} } })
  assert.equal(denied.status, 403)
  assert.equal(ok(await call('GET', F, { cookie: editor.cookie, csrf: editor.csrf })).views.length, 0)
  assert.equal((await call('DELETE', `${F}/${saved.view.id}`, { cookie: editor.cookie, csrf: editor.csrf })).status, 404)
  assert.equal((await call('GET', F, { anonymous: true })).status, 401)
  assert.equal((await call('POST', `${F}?scope=instance`, { cookie: editor.cookie, csrf: editor.csrf, body: { name: 'All', query: {} } })).status, 403)
  // MCP: an agent token with activity:read saves and applies its own filter.
  const agent = await h.token(['content:read', 'activity:read'], { label: 'Auditor' })
  const s = toolJson(await mcp(agent, 'upsert_view', { kind: 'activity', name: 'Denied', query: { outcome: 'denied' } }))
  assert.equal(s.view.name, 'Denied')
  const r = toolJson(await mcp(agent, 'list_activity', { savedFilter: 'Denied', pageSize: 5 }))
  assert.deepEqual(r.filters.outcome, ['denied'])
  assert.ok(r.events.every((e: any) => e.outcome === 'denied'))
  const own = toolJson(await mcp(agent, 'list_views', { kind: 'activity' }))
  assert.deepEqual(own.views.map((f: any) => f.name), ['Denied'], 'only the token\'s own filters')
  const missing = await mcp(agent, 'list_activity', { savedFilter: 'Agent writes' })
  assert.equal(missing.isError, true, 'the owner\'s filter is not the agent\'s')
  assert.equal(toolJson(await mcp(agent, 'delete_view', { kind: 'activity', id: s.view.id, confirm: true })).deleted, true)
  ok(await call('DELETE', `${F}/${saved.view.id}`))
  assert.equal(ok(await call('GET', `${F}?scope=${scope}`)).views.length, 0)
})

// ------------------------------------------------------------------------------------------------ events
test('events: write paths that recorded nothing before are recorded (and dry runs are not)', async () => {
  ok(await call('POST', `/v1/projects/${pid}/redirects/production`, { body: { from: '/old', to: '/new', status: 301 } }), 201)
  const created = await last('redirect.created')
  assert.equal(created.category, 'content')
  assert.equal(created.target.label, '/old')
  ok(await call('PATCH', `/v1/projects/${pid}/redirect-settings`, { body: { auto: false } }))
  assert.equal((await last('redirect.settings_updated')).category, 'settings')
  ok(await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'nav.home': { messages: { en: 'Home' } } } } }))
  const dict = await last('dictionary.updated')
  assert.deepEqual(dict.details.created, ['nav.home'])
  ok(await call('PUT', `/v1/projects/${pid}/i18n/dictionary`, { body: { entries: { 'nav.home': { messages: { en: 'Home' } } } } }))
  assert.equal((await events('?action=dictionary.updated')).length, 1, 'a save that changed nothing is not an event')
  ok(await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live', dryRun: true } }))
  assert.equal((await events('?action=schema.owner_changed')).length, 0, 'dry runs are not events')
  ok(await call('PUT', `/v1/projects/${pid}/schema/owner`, { body: { owner: 'live' } }))
  assert.equal((await last('schema.owner_changed')).category, 'schema')
  ok(await call('PUT', `/v1/projects/${pid}/structure`, { body: { structure: { items: [] } } }))
  assert.ok(await last('structure.updated'))
  ok(await call('POST', `/v1/projects/${pid}/cache/invalidate`, { body: { dataset: 'production' } }))
  assert.ok(await last('cache.invalidated'))
  const hook = ok(await call('POST', `/v1/projects/${pid}/hooks`, { body: { name: 'Site', url: 'https://hooks.example.invalid/hook', dataset: 'production' } }), 201).hook
  await call('POST', `/v1/projects/${pid}/hooks/${hook.id}/test`)
  assert.equal((await last('webhook.tested'))?.target.id, hook.id)
  // Instance firewall bans (the project's were recorded already).
  ok(await call('POST', '/v1/instance/firewall/bans', { body: { ip: '203.0.113.9', seconds: 60, reason: 'test' } }), 201)
  flush()
  const ban = ok(await call('GET', '/v1/instance/activity?action=firewall.ban&pageSize=1')).events[0]
  assert.equal(ban.details.scope, 'instance')
  assert.equal(ban.category, 'security')
  ok(await call('DELETE', '/v1/instance/firewall/bans?ip=203.0.113.9'))
  flush()
  assert.equal(ok(await call('GET', '/v1/instance/activity?action=firewall.unban')).total, 1)
  // Data leaving the server: form submission exports and analytics exports.
  ok(await call('GET', `/v1/projects/${pid}/analytics/export?view=requests&format=csv&range=24h`))
  const exp = await last('analytics.exported')
  assert.equal(exp.category, 'data')
  assert.equal(exp.details.view, 'requests')
  // Denied writes stay request.denied, not the rule's action.
  const bad = await call('POST', `/v1/projects/${pid}/redirects/production`, { cookie: editor.cookie, csrf: editor.csrf, body: { from: '/x', to: '/y' } })
  if (bad.status === 403) assert.equal((await events('?action=redirect.created')).length, 1)
})

test('events: translation settings record the default provider', async () => {
  const r = await call('PATCH', `/v1/projects/${pid}/translation/settings`, { body: { defaultProvider: 'agent' } })
  assert.notEqual(r.status, 404, r.text)
  ok(r)
  const e = await last('translation.settings_updated')
  assert.deepEqual(e.details.fields, ['defaultProvider'])
  assert.equal(e.details.defaultProvider, 'agent')
})

// ------------------------------------------------------------------------------------------------ what is logged
test('settings: categories turned off are not recorded; security and access always are', async () => {
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { categories: ['content', 'schema'] } }))
  assert.deepEqual((await last('activity.settings_updated')).details.categories, ['content', 'schema', 'access', 'security'], 'turning settings off is itself recorded')
  const s = ok(await call('GET', `/v1/projects/${pid}/activity/settings`))
  assert.deepEqual(s.settings.categories, ['content', 'schema', 'access', 'security'])
  assert.equal(s.stored.categories.length, 4)
  const before = (await events('?category=settings')).length
  app.activity.record({ action: 'project.updated', projectId: pid, target: { type: 'project', id: pid } })
  app.activity.record({ action: 'auth.login_failed', projectId: pid })
  assert.equal((await events('?category=settings')).length, before, 'settings events are off')
  assert.ok((await events('?action=activity.settings_updated')).length >= 1, 'changing what is logged is always recorded')
  assert.ok((await events('?action=auth.login_failed')).length >= 1, 'security events stay on')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { categories: ['nope'] } })).status, 400)
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { categories: null } }))
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity/settings`)).settings.categories.length, 11)
  // Only admins change them.
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { cookie: editor.cookie, csrf: editor.csrf, body: { categories: ['content'] } })).status, 403)
})

test('settings: agentReads records MCP read calls as mcp.read events (off by default)', async () => {
  const agent = await h.token(['content:read'], { label: 'Reader agent' })
  await mcp(agent, 'query_documents', { query: '*[_type == "post"][0..1]' }).catch(() => null)
  await mcp(agent, 'get_schema', {})
  assert.equal((await events('?action=mcp.read')).length, 0)
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { agentReads: true } }))
  await mcp(agent, 'get_schema', {})
  const e = await last('mcp.read')
  assert.equal(e.category, 'agents')
  assert.equal(e.target.id, 'get_schema')
  assert.equal(e.via, 'mcp')
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { agentReads: null } }))
})

test('limits: instance admins set them; values above are refused, stored ones clamped, exports turned off', async () => {
  // Only instance admins (a project admin is not one).
  const padmin = await h.member('padmin@audit.test', 'admin')
  assert.equal((await call('GET', '/v1/instance/logging', { cookie: padmin.cookie, csrf: padmin.csrf })).status, 403)
  assert.equal((await call('PUT', '/v1/instance/logging', { cookie: padmin.cookie, csrf: padmin.csrf, body: { activity: { exports: false } } })).status, 403)
  assert.equal((await call('PUT', '/v1/instance/logging', { body: { analytics: { everything: true } } })).json.error.code, 'invalid_logging_limits')
  // TES-823: IP addresses are not a logging limit or setting; the refusal names the client details policy.
  const maxIp = await call('PUT', '/v1/instance/logging', { body: { maxIp: 'truncate' } })
  assert.equal(maxIp.json.error.code, 'invalid_logging_limits')
  assert.match(maxIp.json.error.hint, /client-details/)
  const anIp = await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { ip: 'full' } })
  assert.equal(anIp.json.error.code, 'invalid_analytics_settings')
  assert.match(anIp.json.error.hint, /client-details/)
  assert.equal((await call('PATCH', '/v1/instance/activity/settings', { body: { ip: 'full' } })).json.error.code, 'invalid_activity_settings')
  // A project stores generous settings first; then the instance limits them.
  ok(await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logParams: true } }))
  ok(await call('PATCH', `/v1/projects/${pid}/retention`, { body: { analytics: 60, activity: 400 } })) // TES-517 (B14): the one write path
  const lim = ok(await call('PUT', '/v1/instance/logging', { body: { activity: { maxRetentionDays: 180, requiredCategories: ['settings'], exports: false, agentReads: false }, analytics: { maxRetentionDays: 14, logParams: false } } }))
  assert.deepEqual(lim.limits.activity.requiredCategories.sort(), ['access', 'security', 'settings'])
  flush()
  assert.ok(ok(await call('GET', '/v1/instance/activity?action=instance.logging_limits_updated')).total >= 1)
  const an = ok(await call('GET', `/v1/projects/${pid}/analytics/settings`))
  assert.deepEqual(an.ip, { mode: 'truncated', follows: 'client_details' })
  assert.equal(an.settings.ip, undefined)
  assert.equal(an.settings.retentionDays, 14)
  assert.equal(an.settings.logParams, false)
  assert.equal(an.stored.logParams, true, 'the stored value stays; it is read as the limit')
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/activity/settings`)).settings.retentionDays, 180)
  // New values above the limits are refused with the limit.
  const over = await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logParams: true } })
  assert.equal(over.status, 400)
  assert.equal(over.json.error.code, 'logging_limit_exceeded')
  assert.equal(over.json.error.details.limit, false)
  const tooLong = await call('PATCH', `/v1/projects/${pid}/retention`, { body: { activity: 365 } })
  assert.equal(tooLong.json.error.code, 'invalid_retention')
  assert.equal(tooLong.json.error.details.max, 180, 'the retention list caps at the instance limit')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { categories: ['content'] } })).json.error.code, 'logging_limit_exceeded')
  assert.equal((await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { agentReads: true } })).json.error.code, 'logging_limit_exceeded')
  // A required category cannot be turned off even by stored settings.
  app.activity.record({ action: 'project.updated', projectId: pid, ip: '192.0.2.77', target: { type: 'project', id: pid } })
  const ev = await last('project.updated')
  assert.equal(ev.ip, '192.0.2.0', 'project events follow the client details IP policy (truncated)')
  // Exports and archive downloads are off for projects (instance admins still export the instance log).
  const ex = await call('GET', `/v1/projects/${pid}/activity/export?format=csv`)
  assert.equal(ex.status, 403)
  assert.equal(ex.json.error.code, 'activity_export_disabled')
  assert.equal((await call('GET', '/v1/instance/activity/export?format=ndjson')).status, 200)
  // MCP for instance admins.
  const r = ok(await call('PUT', '/v1/instance/logging', { body: null }))
  assert.equal(r.limits.maxIp, undefined)
  ok(await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logParams: false } }))
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { categories: null, agentReads: null, archiveEnabled: null, archiveMonths: null } }))
  ok(await call('PATCH', `/v1/projects/${pid}/retention`, { body: { analytics: 7, activity: 90 } }))
})

test('analytics: logReads and logAgents keep reads and agents out of the raw request log (rollups count them)', async () => {
  ok(await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logReads: false } }))
  const col = (await import('../src/analytics/index.ts')).analytics(app)
  col.invalidate(pid)
  const marker = `marker${Date.now()}`
  await call('GET', `/p/${pid}/v1/data/query/production?query=${encodeURIComponent(`*[_id == "${marker}"]`)}`)
  await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: marker, _type: 'post', title: 'x' } }] } })
  col.flush()
  const rows = ok(await call('GET', `/v1/projects/${pid}/analytics/requests?range=1h&pageSize=500&studio=show`)).items as any[]
  assert.ok(!rows.some((x) => x.method === 'GET' && String(x.route).includes('query')), 'no reads')
  assert.ok(rows.some((x) => x.method === 'POST' && String(x.route).includes('mutate')), 'writes stay')
  ok(await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logReads: true, logAgents: false } }))
  assert.equal(ok(await call('GET', `/v1/projects/${pid}/analytics/settings`)).settings.logAgents, false)
  assert.equal((await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logReads: 'no' } })).json.error.code, 'invalid_analytics_settings')
  ok(await call('PATCH', `/v1/projects/${pid}/analytics/settings`, { body: { logAgents: true } }))
})

test('MCP: update_settings section activity and the instance logging tools', async () => {
  const agent = await h.token(['admin'], { label: 'Admin agent' })
  assert.ok(!(await mcp(agent, 'update_settings', { section: 'activity', value: { archiveMonths: 24 } })).isError)
  // TES-517 (B14): retention is set in section retention; the activity section refuses another value with the way there.
  const refused = await mcp(agent, 'update_settings', { section: 'activity', value: { retentionDays: 30 } })
  assert.ok(refused.isError && /Data retention/.test(refused.content[0].text) && /retention/.test(JSON.parse(refused.content[0].text).error.details.use), JSON.stringify(refused))
  const set = await mcp(agent, 'update_settings', { section: 'retention', value: { activity: 30 } }); assert.ok(!set.isError, JSON.stringify(set))
  const g = toolJson(await mcp(agent, 'get_settings', { section: 'activity' }))
  assert.equal(g.retentionDays, 30)
  assert.equal(g.archiveMonths, 24)
  ok(await call('PATCH', `/v1/projects/${pid}/activity/settings`, { body: { categories: null, agentReads: null, archiveEnabled: null, archiveMonths: null } }))
  assert.equal(toolJson(await mcp(agent, 'get_settings', { section: 'activity' })).retentionDays, 30, 'a reset keeps the retention (it is set on Data retention)')
  ok(await call('PATCH', `/v1/projects/${pid}/retention`, { body: { activity: 90 } }))
})
