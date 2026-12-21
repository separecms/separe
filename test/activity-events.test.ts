// TES-517 (B18): activity is recorded by the handlers and services, not by rules over routes. Until 0.68 a request
// middleware matched about 75 route patterns and built an event from the request and the response. This test lists the
// event kinds those rules covered (RULE_ACTIONS), makes each call over HTTP and reads the event it left, and checks that
// the same writes made by an agent over MCP leave the same events, which the rules could not see.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { securityHarness, type Res } from './security-helpers.ts'
import { activityEvents } from './activity-helpers.ts'
import type { ActivityEvent } from '../src/activity/types.ts'
import { definePlugin } from '../sdk/schema.js'
import { assistant } from '../src/ai/assistant/service.ts'
import { MODULES, onlyModules, setInstanceModules } from '../src/modules.ts'
import { translation } from '../src/i18n/translation/index.ts'

/** Every action a route rule recorded in 0.68 (src/activity/route-rules.ts and RULES in src/server/routes/identity.ts). */
const RULE_ACTIONS = [
  'project.created', 'project.updated', 'project.trashed', 'project.restored', 'project.deleted', 'instance.project_trash_updated', 'token.created', 'token.deleted', 'cors.added', 'cors.removed',
  'dataset.created', 'dataset.updated', 'dataset.deleted', 'dataset.copied',
  'webhook.created', 'webhook.updated', 'webhook.secret_rotated', 'webhook.deleted', 'webhook.tested', 'webhook.delivery_retried',
  'translation.settings_updated', 'translation.job_created', 'translation.job_cancelled', 'translation.job_resumed',
  'translation.glossary_created', 'translation.glossary_updated', 'translation.glossary_deleted',
  'redirect.settings_updated', 'redirect.created', 'redirect.imported', 'redirect.deleted', 'redirect.updated',
  'structure.updated', 'structure.reset', 'project.sites_updated', 'project.i18n_updated', 'project.routes_rebuilt',
  'dictionary.updated', 'dictionary.deleted', 'schema.owner_changed', 'form.created', 'form.updated', 'cache.invalidated',
  'backup_schedule.update', 'backup_schedule.run', 'snapshot.prune', 'snapshot.copy', 'snapshot.download', 'submissions.exported',
  'oauth.request_approved', 'oauth.request_denied', 'firewall.ban', 'firewall.unban', 'organization.invite.resent', 'email.test_sent', 'ai.conversation_deleted',
] as const
type RuleAction = typeof RULE_ACTIONS[number]

const noop = definePlugin({ name: 'noop', version: '0.1.0' })
const h = await securityHarness({}, { plugins: [noop] })
const extra = mkdtempSync(join(tmpdir(), 'separe-events-'))
after(() => { h.cleanup(); rmSync(extra, { recursive: true, force: true }) })
const { app, call, pid } = h
setInstanceModules(app, onlyModules([...MODULES]), { replace: true })
const ok = (r: Res, status = 200) => { assert.equal(r.status, status, r.text.slice(0, 400)); return r.json }
const P = `/v1/projects/${pid}`
const seen = new Set<string>()
const count = (action: string) => activityEvents(app, { action, limit: 500 }).length
/** Run a call and return the one event of `action` it recorded. */
async function recorded(action: RuleAction | (string & {}), fn: () => Promise<unknown>) {
  const before = count(action)
  await fn()
  assert.equal(count(action), before + 1, `${action}: one event`)
  seen.add(action)
  return activityEvents(app, { action, limit: 1 })[0] as ActivityEvent & { details: Record<string, any> }
}
/** A call that must not record `action` (dry runs, calls that change nothing). */
async function silent(action: string, fn: () => Promise<unknown>) {
  const before = count(action)
  await fn()
  assert.equal(count(action), before, `${action}: no event`)
}
let rpcId = 1
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: rpcId++, method: 'tools/call', params: { name, arguments: args } } })
  assert.equal(r.status, 200, r.text)
  const res = r.json.result as { isError?: boolean; structuredContent?: any; content: { text: string }[] }
  assert.ok(!res.isError, res.content?.[0]?.text)
  return res.structuredContent ?? JSON.parse(res.content[0].text)
}

test('setup: two languages, a translated type, a document', async () => {
  ok(await call('PATCH', `${P}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } }))
  ok(await call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] }] } } }))
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'hello', _type: 'post', _lang: 'en', title: 'Hello world', body: 'A first post.' } }] } }))
})

test('projects, tokens, CORS, datasets', async () => {
  const owner = ok(await call('GET', '/v1/auth/me')).user
  let second = ''
  const created = await recorded('project.created', async () => { second = ok(await call('POST', '/v1/projects', { body: { name: 'Second' } }), 201).project.id })
  assert.equal(created.projectId, second)
  assert.equal(created.actor.id, owner.id)
  assert.equal(created.details.name, 'Second')
  assert.equal(created.via, 'studio')
  const updated = await recorded('project.updated', async () => ok(await call('PATCH', `/v1/projects/${second}`, { body: { name: 'Renamed', settings: { exposeSchema: true } } })))
  assert.deepEqual(updated.details, { name: 'Renamed', settings: ['exposeSchema'] })
  // TES-925: to the trash, back, and for good
  const drop = `/v1/projects/${second}?confirm=${second}`, inTrash = `/v1/organizations/${created.organizationId}/deleted-projects/${second}`
  await silent('project.trashed', async () => ok(await call('DELETE', `/v1/projects/${second}?dryRun=true`)))
  assert.equal((await recorded('project.trashed', async () => ok(await call('DELETE', drop)))).details.name, 'Renamed')
  await silent('project.restored', async () => ok(await call('POST', `${inTrash}/restore`, { body: { dryRun: true } })))
  await recorded('project.restored', async () => ok(await call('POST', `${inTrash}/restore`)))
  await silent('project.deleted', async () => ok(await call('DELETE', drop)))
  const deleted = await recorded('project.deleted', async () => ok(await call('DELETE', `${inTrash}?confirm=Renamed`)))
  assert.equal(deleted.details.name, 'Renamed')
  assert.ok(deleted.organizationId, 'the event of a deleted project keeps its organization')
  assert.equal((await recorded('instance.project_trash_updated', async () => ok(await call('PATCH', '/v1/instance/deleted-projects', { body: { days: 30 } })))).details.days, 30)

  let tok: any
  const t = await recorded('token.created', async () => { tok = ok(await call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'Website', permissions: ['content:read'] } }), 201) })
  assert.equal(t.target.id, tok.token.id)
  assert.equal(t.details.label, 'Website')
  assert.ok(!JSON.stringify(t).includes(tok.secret), 'never the secret')
  const td = await recorded('token.deleted', async () => ok(await call('DELETE', `${P}/tokens/${tok.token.id}`)))
  assert.equal(td.details.label, 'Website')

  const added = await recorded('cors.added', async () => ok(await call('POST', `${P}/cors`, { body: { origin: 'https://site.example' } }), 201))
  assert.equal(added.details.origin, 'https://site.example')
  const origin = ok(await call('GET', `${P}/cors`)).origins.find((o: any) => o.origin === 'https://site.example')
  assert.equal((await recorded('cors.removed', async () => ok(await call('DELETE', `${P}/cors/${origin.id}`)))).details.origin, 'https://site.example')

  const ds = await recorded('dataset.created', async () => ok(await call('POST', `${P}/datasets`, { body: { name: 'staging' } }), 201))
  assert.equal(ds.dataset, 'staging')
  assert.equal((await recorded('dataset.updated', async () => ok(await call('PATCH', `${P}/datasets/staging`, { body: { visibility: 'private' } })))).details.changes[0].to, 'private')
  await silent('dataset.copied', async () => ok(await call('POST', `${P}/datasets/staging/copy`, { body: { to: 'scratch', dryRun: true } })))
  assert.deepEqual((await recorded('dataset.copied', async () => ok(await call('POST', `${P}/datasets/staging/copy`, { body: { to: 'scratch' } }), 201))).details, { from: 'staging', to: 'scratch' })
  await silent('dataset.deleted', async () => ok(await call('DELETE', `${P}/datasets/scratch?dryRun=true`)))
  assert.equal((await recorded('dataset.deleted', async () => ok(await call('DELETE', `${P}/datasets/scratch?confirm=scratch`)))).target.id, 'scratch')
})

test('webhooks', async () => {
  let hook: any
  const c = await recorded('webhook.created', async () => { hook = ok(await call('POST', `${P}/hooks`, { body: { name: 'Site', url: 'https://hooks.example.invalid/hook?key=abc', dataset: 'production' } }), 201).hook })
  assert.equal(c.target.label, 'Site')
  assert.equal(c.details.url, 'https://hooks.example.invalid/hook', 'the URL without its query')
  assert.ok(!JSON.stringify(c).includes(hook.secret), 'never the signing secret')
  assert.deepEqual((await recorded('webhook.updated', async () => ok(await call('PATCH', `${P}/hooks/${hook.id}`, { body: { name: 'Website' } })))).details.fields, ['name'])
  assert.equal((await recorded('webhook.secret_rotated', async () => ok(await call('POST', `${P}/hooks/${hook.id}/secret`, { body: {} })))).target.label, 'Website')
  assert.equal((await recorded('webhook.tested', async () => ok(await call('POST', `${P}/hooks/${hook.id}/test`)))).target.id, hook.id)
  ok(await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'second', _type: 'post', _lang: 'en', title: 'Second' } }] } }))
  const delivery = app.admin.deliveries(hook.id, 5)[0]
  assert.ok(delivery, 'a published document queued a delivery')
  assert.equal((await recorded('webhook.delivery_retried', async () => ok(await call('POST', `${P}/hooks/deliveries/${delivery.id}/retry`)))).target.id, delivery.id)
  assert.equal((await recorded('webhook.deleted', async () => ok(await call('DELETE', `${P}/hooks/${hook.id}`)))).details.name, 'Website')
})

test('translation: settings, jobs, glossary', async () => {
  const s = await recorded('translation.settings_updated', async () => ok(await call('PATCH', `${P}/translation/settings`, { body: { defaultProvider: 'agent' } })))
  assert.equal(s.details.defaultProvider, 'agent')
  await silent('translation.settings_updated', async () => ok(await call('PATCH', `${P}/translation/settings`, { body: { defaultProvider: null, dryRun: true } })))

  let job: any
  await silent('translation.job_created', async () => ok(await call('POST', `${P}/translation/jobs`, { body: { type: 'post', targetLocales: ['sk'], provider: 'agent', scope: 'all', dryRun: true } })))
  const jc = await recorded('translation.job_created', async () => { job = ok(await call('POST', `${P}/translation/jobs`, { body: { type: 'post', targetLocales: ['sk'], provider: 'agent', scope: 'all' } }), 201) })
  assert.equal(jc.target.id, job.id)
  assert.equal(jc.details.provider, 'agent')
  await translation(app).idle?.()
  assert.equal((await recorded('translation.job_cancelled', async () => ok(await call('POST', `${P}/translation/jobs/${job.id}/cancel`)))).target.id, job.id)
  assert.equal((await recorded('translation.job_resumed', async () => ok(await call('POST', `${P}/translation/jobs/${job.id}/resume`)))).target.id, job.id)
  await translation(app).idle?.()

  let term: any
  await silent('translation.glossary_created', async () => ok(await call('POST', `${P}/translation/glossary`, { body: { term: 'Separe', doNotTranslate: true, dryRun: true } })))
  assert.equal((await recorded('translation.glossary_created', async () => { term = ok(await call('POST', `${P}/translation/glossary`, { body: { term: 'Separe', doNotTranslate: true } }), 201).entry })).target.label, 'Separe')
  assert.equal((await recorded('translation.glossary_updated', async () => ok(await call('PUT', `${P}/translation/glossary/${term.id}`, { body: { note: 'The product' } })))).target.id, term.id)
  assert.equal((await recorded('translation.glossary_deleted', async () => ok(await call('DELETE', `${P}/translation/glossary/${term.id}`)))).target.label, 'Separe')
})

test('redirects, structure, sites, languages, routes, dictionary', async () => {
  assert.equal((await recorded('redirect.settings_updated', async () => ok(await call('PATCH', `${P}/redirect-settings`, { body: { auto: false } })))).category, 'settings')
  let r: any
  await silent('redirect.created', async () => ok(await call('POST', `${P}/redirects/production`, { body: { from: '/old', to: '/new', dryRun: true } })))
  const c = await recorded('redirect.created', async () => { r = ok(await call('POST', `${P}/redirects/production`, { body: { from: '/old', to: '/new', status: 301 } }), 201).redirect })
  assert.equal(c.target.label, '/old')
  assert.equal(c.dataset, 'production')
  assert.deepEqual((await recorded('redirect.updated', async () => ok(await call('PATCH', `${P}/redirects/production/${r.id}`, { body: { to: '/newer' } })))).details.fields, ['to'])
  assert.equal((await recorded('redirect.imported', async () => ok(await call('POST', `${P}/redirects/production/import`, { body: { redirects: [{ from: '/a', to: '/b' }] } })))).details.created, 1)
  assert.deepEqual((await recorded('redirect.deleted', async () => ok(await call('POST', `${P}/redirects/production/delete`, { body: { ids: [r.id] } })))).details.ids, [r.id])

  await silent('schema.owner_changed', async () => ok(await call('PUT', `${P}/schema/owner`, { body: { owner: 'live', dryRun: true } })))
  assert.equal((await recorded('schema.owner_changed', async () => ok(await call('PUT', `${P}/schema/owner`, { body: { owner: 'live' } })))).details.owner, 'live')
  assert.ok(await recorded('structure.updated', async () => ok(await call('PUT', `${P}/structure`, { body: { structure: { items: [] } } }))))
  await silent('structure.updated', async () => ok(await call('PUT', `${P}/structure`, { body: { structure: { items: [] } } }))) // unchanged
  assert.ok(await recorded('structure.reset', async () => ok(await call('DELETE', `${P}/structure`))))

  const sites = await recorded('project.sites_updated', async () => ok(await call('PUT', `${P}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.example' }] } })))
  assert.deepEqual(sites.details.sites, ['main'])
  const i18n = ok(await call('GET', `${P}/i18n`)).i18n
  assert.deepEqual((await recorded('project.i18n_updated', async () => ok(await call('PATCH', `${P}/i18n`, { body: { i18n: { fallbacks: i18n.fallbacks ?? {} } } })))).details.fields, ['fallbacks'])
  assert.ok(await recorded('project.routes_rebuilt', async () => ok(await call('POST', `${P}/routes/rebuild`))))

  assert.deepEqual((await recorded('dictionary.updated', async () => ok(await call('PUT', `${P}/i18n/dictionary`, { body: { entries: { 'nav.home': { messages: { en: 'Home' } }, 'nav.blog': { messages: { en: 'Blog' } } } } })))).details.created, ['nav.home', 'nav.blog'])
  await silent('dictionary.updated', async () => ok(await call('PUT', `${P}/i18n/dictionary`, { body: { entries: { 'nav.home': { messages: { en: 'Home' } } } } }))) // unchanged
  const del = await recorded('dictionary.deleted', async () => ok(await call('PUT', `${P}/i18n/dictionary`, { body: { entries: { 'nav.home': null } } })))
  assert.equal(del.target.id, 'nav.home')
  assert.equal(count('dictionary.updated'), 1, 'a delete is dictionary.deleted, not also dictionary.updated')
})

test('forms, the cache, plugins', async () => {
  let type = ''
  await silent('form.created', async () => ok(await call('POST', `${P}/forms`, { body: { title: 'Contact', fields: [{ name: 'email', type: 'email', required: true }], dryRun: true } })))
  const fc = await recorded('form.created', async () => { type = ok(await call('POST', `${P}/forms`, { body: { title: 'Contact', fields: [{ name: 'email', type: 'email', required: true }] } }), 201).types[0].name })
  assert.equal(fc.target.id, type)
  const fu = await recorded('form.updated', async () => ok(await call('PATCH', `${P}/forms/${type}`, { body: { notify: ['leads@events.test'] } })))
  assert.deepEqual(fu.details.fields, ['notify'])
  assert.ok(!JSON.stringify(fu).includes('leads@events.test'), 'names of the changed settings, not their values')
  const ex = await recorded('submissions.exported', async () => { assert.equal((await call('GET', `/p/${pid}/v1/forms/production/${type}/export`)).status, 200) })
  assert.equal(ex.category, 'data')
  assert.equal(ex.details.format, 'csv')

  assert.equal((await recorded('cache.invalidated', async () => ok(await call('POST', `${P}/cache/invalidate`, { body: { dataset: 'production' } })))).dataset, 'production')
  const pl = await recorded('project.plugins', async () => ok(await call('PATCH', `${P}/plugins`, { body: { plugins: { noop: true } } })))
  assert.equal(pl.category, 'plugins')
  assert.deepEqual(pl.details, { changes: { noop: true } })
})

test('backup schedules and snapshots', async () => {
  const target = ok(await call('POST', `${P}/backup/targets`, { body: { name: 'offsite', kind: 'local', config: { path: extra } } }), 201).target
  const schedule = ok(await call('POST', `${P}/backup/schedules`, { body: { cron: '0 3 * * *', target: 'local' } }), 201).schedule
  assert.equal((await recorded('backup_schedule.update', async () => ok(await call('PATCH', `${P}/backup/schedules/${schedule.id}`, { body: { cron: '0 4 * * *' } })))).details.cron, '0 4 * * *')
  let snap: any
  const run = await recorded('backup_schedule.run', async () => { snap = ok(await call('POST', `${P}/backup/schedules/${schedule.id}/run`)).snapshot })
  assert.equal(run.details.snapshot, snap.id)
  assert.deepEqual((await recorded('snapshot.copy', async () => ok(await call('POST', `${P}/snapshots/${snap.id}/copy`, { body: { to: target.id } }), 201))).details, { from: 'local', to: target.id })
  const dl = await recorded('snapshot.download', async () => { const r = await h.http.request(`http://cms.test${P}/snapshots/${snap.id}/download`, { headers: { cookie: h.owner.cookie } }); assert.equal(r.status, 200); await r.arrayBuffer() })
  assert.equal(dl.category, 'data')
  assert.ok(await recorded('snapshot.prune', async () => ok(await call('POST', `${P}/snapshots/prune`, { body: {} }))))
})

test('consent, instance firewall bans, organization invitations, the test email, AI conversations', async () => {
  const REDIRECT = 'http://127.0.0.1:43110/callback'
  const clientId = ok(await call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'Claude Code', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } }), 201).client_id as string
  const request = async () => {
    const challenge = createHash('sha256').update(randomBytes(32).toString('base64url')).digest('base64url')
    const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', scope: 'content:read', resource: `http://cms.test/mcp?project=${pid}` })
    const a = await call('GET', `/oauth/authorize?${q}`, { anonymous: true })
    assert.equal(a.status, 302, a.text)
    return new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  }
  const one = await request()
  const approved = await recorded('oauth.request_approved', async () => ok(await call('POST', `/v1/oauth/requests/${encodeURIComponent(one)}/approve`, { body: { currentPassword: 'owner-password-1', projectId: pid, permissions: ['content:read'] } })))
  assert.equal(approved.category, 'access')
  assert.equal(approved.projectId, pid)
  const two = await request()
  assert.equal((await recorded('oauth.request_denied', async () => ok(await call('POST', `/v1/oauth/requests/${encodeURIComponent(two)}/deny`)))).target.id, two)

  const ban = await recorded('firewall.ban', async () => ok(await call('POST', '/v1/instance/firewall/bans', { body: { ip: '203.0.113.9', seconds: 60, reason: 'test' } }), 201))
  assert.equal(ban.details.scope, 'instance')
  assert.equal(ban.projectId, null)
  assert.ok(await recorded('firewall.unban', async () => ok(await call('DELETE', '/v1/instance/firewall/bans?ip=203.0.113.9'))))
  await silent('firewall.unban', async () => ok(await call('DELETE', '/v1/instance/firewall/bans?ip=203.0.113.9'))) // nothing to lift

  const oid = app.identity.orgs.ofProject(pid)!
  const invited = ok(await call('POST', `/v1/organizations/${oid}/members`, { body: { email: 'new@events.test', role: 'member' } }), 201)
  const resent = await recorded('organization.invite.resent', async () => ok(await call('POST', `/v1/organizations/${oid}/invitations/${invited.invitation.id}/resend`)))
  assert.equal(resent.organizationId, oid)
  assert.equal(resent.category, 'access')
  assert.equal(resent.actor.kind, 'user')
  assert.equal(count('invite.resent'), 0, 'one event per resend')

  assert.equal((await recorded('email.test_sent', async () => ok(await call('POST', '/v1/instance/email/test', { body: {} })))).details.scope, 'instance')

  const owner = ok(await call('GET', '/v1/auth/me')).user
  const cv = assistant(app).store.create({ projectId: pid, userId: owner.id, dataset: 'production', title: 'Draft a post' })
  assert.equal((await recorded('ai.conversation_deleted', async () => ok(await call('DELETE', `/p/${pid}/v1/ai/assistant/conversations/${cv.id}`)))).target.id, cv.id)
})

test('every event kind the route rules covered was recorded', () => {
  assert.deepEqual(RULE_ACTIONS.filter((a) => !seen.has(a)), [])
})

test('an agent over MCP leaves the same events as HTTP (the rules only saw HTTP routes)', async () => {
  const agent = await h.token(['content:read', 'content:write', 'content:publish'], { label: 'Editor agent' })
  const viaMcp = async (action: string, fn: () => Promise<unknown>) => {
    const e = await recorded(action, fn)
    assert.equal(e.via, 'mcp', action)
    assert.equal(e.actor.kind, 'agent', action)
    assert.equal(e.actor.label, 'Editor agent', action)
    assert.ok(e.details.tool, `${action} names the tool`)
    return e
  }
  const tools = count('mcp.tool')
  let r: any
  await silent('redirect.created', async () => mcp(agent, 'update_redirects', { upsert: [{ from: '/mcp-old', to: '/mcp-new' }], dryRun: true }))
  const c = await viaMcp('redirect.created', async () => { r = (await mcp(agent, 'update_redirects', { upsert: [{ from: '/mcp-old', to: '/mcp-new' }] })).upsert[0].redirect })
  assert.equal(c.target.label, '/mcp-old')
  await viaMcp('redirect.updated', async () => mcp(agent, 'update_redirects', { upsert: [{ id: r.id, to: '/mcp-newer' }] }))
  await viaMcp('redirect.deleted', async () => mcp(agent, 'update_redirects', { delete: [r.id], confirm: true }))
  await viaMcp('redirect.imported', async () => mcp(agent, 'update_redirects', { import: { redirects: [{ from: '/mcp-a', to: '/mcp-b' }] } }))
  await viaMcp('dictionary.updated', async () => mcp(agent, 'set_dictionary_entries', { entries: { 'footer.imprint': { messages: { en: 'Imprint' } } } }))
  await viaMcp('dictionary.deleted', async () => mcp(agent, 'set_dictionary_entries', { entries: { 'footer.imprint': null }, confirm: true }))
  let term: any
  // 0.121: the glossary is call_api (the glossary tools only forwarded to its routes).
  const G = `/v1/projects/${pid}/translation/glossary`
  await viaMcp('translation.glossary_created', async () => { term = (await mcp(agent, 'call_api', { method: 'POST', path: G, body: { term: 'Studio', doNotTranslate: true } })).entry })
  await viaMcp('translation.glossary_updated', async () => mcp(agent, 'call_api', { method: 'PUT', path: `${G}/${term.id}`, body: { term: 'Studio', note: 'The editor' } }))
  await viaMcp('translation.glossary_deleted', async () => mcp(agent, 'call_api', { method: 'DELETE', path: `${G}/${term.id}`, confirm: true }))
  // Each call is its module's event; the dry run is the one generic mcp.tool event.
  assert.equal(count('mcp.tool'), tools + 1)
})
