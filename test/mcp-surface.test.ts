// 0.17 (WS-B): the lean MCP surface. Core tool list and tool sets, no project argument for one-project credentials,
// the content model once (server instructions), call_api (same permissions as HTTP, policy by route group, path rules,
// confirm and dry runs), run_document_actions, the settings model (TES-305) and the token endpoint, and TES-309 parity.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { CORE_TOOLS, personTools, moduleOf, parseToolsets } from '../src/mcp/server.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import { parseCall, needsConfirm } from '../src/mcp/api.ts'
import { decideTask } from './task-helpers.ts'

import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const M = `/v1/projects/${h.pid}`
await h.call('POST', `${M}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
] } } })
await h.call('POST', `${P}/data/actions/production`, { body: { actions: [
  { actionType: 'sanity.action.document.create', publishedId: 'p1', attributes: { _type: 'post', title: 'One' } },
  { actionType: 'sanity.action.document.publish', publishedId: 'p1' },
] } })

let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown, path = '/mcp', headers: Record<string, string> = {}) =>
  (await h.call('POST', path, { token, headers, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message } }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed }
}
const names = async (token: string, path = '/mcp', headers: Record<string, string> = {}) => (await rpc(token, 'tools/list', {}, path, headers)).result.tools.map((t: any) => t.name) as string[]

test('the default tools/list is the core set: small, one project, no project argument, the content model once', async () => {
  const admin = await h.token(['admin'])
  const list = (await rpc(admin, 'tools/list')).result.tools
  const listed = list.map((t: any) => t.name).sort()
  assert.deepEqual(listed, CORE_TOOLS.filter((n) => n !== 'list_projects').sort())
  assert.ok(JSON.stringify(list).length < 60_000, `tools/list is ${JSON.stringify(list).length} bytes`)
  for (const t of list) {
    assert.equal(t.inputSchema.properties?.project, undefined, `${t.name} has no project argument`)
    assert.equal(t.annotations.title, undefined, `${t.name}: the title is not repeated in the annotations`)
    assert.ok(t.title, t.name)
  }
  const query = list.find((t: any) => t.name === 'query')
  assert.doesNotMatch(query.description, /post \(/, 'the content model is not in tool descriptions')
  const init = (await rpc(admin, 'initialize', { protocolVersion: '2025-11-25' })).result.instructions
  assert.match(init, /post/)
  assert.match(init, /toolsets/)
})

test('toolsets: the URL or the X-MCP-Toolsets header adds toolsets; unlisted tools are still callable', async () => {
  const admin = await h.token(['admin'])
  const core = await names(admin)
  assert.ok(!core.includes('get_release') && !core.includes('create_snapshot'))
  const more = await names(admin, '/mcp?toolsets=core,releases,admin')
  assert.ok(more.includes('get_release') && more.includes('create_snapshot') && more.includes('query'))
  const onlyAdmin = await names(admin, '/mcp', { 'x-mcp-toolsets': 'admin' })
  assert.ok(onlyAdmin.includes('create_snapshot') && !onlyAdmin.includes('query'), 'core only when asked')
  assert.ok((await names(admin, '/mcp?toolsets=all')).length > 100)
  const i18n = await names(admin, '/mcp?toolsets=i18n')
  assert.ok(i18n.includes('start_translation_job') && i18n.includes('review_translation') && !i18n.includes('query'), 'the toolset of the translation tools')
  // TES-747: a module name is not a toolset: refused with the valid names, never an empty list.
  assert.equal((await rpc(admin, 'tools/list', {}, '/mcp?toolsets=translation')).error.data.code, 'unknown_toolset')
  // Not listed by default, but callable by name.
  const r = await tool(admin, 'get_release', { id: 'nope' })
  assert.equal(r.data.code, 'release_not_found')
  // get_project_context says which tool sets are not loaded.
  const ctx = await tool(admin, 'get_project_context', { setup: false, tools: true })
  assert.ok(ctx.data.toolsets.available.some((g: any) => g.name === 'admin' && g.tools.includes('create_snapshot')))
  // 0.121: each tool is listed under one toolset: its named toolset (releases, media, a plugin), else its group.
  const listed = ctx.data.toolsets.available.flatMap((g: any) => g.tools)
  assert.equal(listed.length, new Set(listed).size, 'a tool belongs to one toolset')
  const releases = ctx.data.toolsets.available.find((g: any) => g.name === 'releases')
  assert.ok(releases?.tools.includes('get_release') && releases.title === 'Releases and schedules', JSON.stringify(releases))
  assert.ok(!ctx.data.toolsets.available.some((g: any) => /^Plugin (releases|media|knowledge)$/.test(g.title)))
  assert.deepEqual([...parseToolsets(null)], ['core'])
  assert.deepEqual([...parseToolsets(' Core, translation.read ')], ['core', 'translation.read'])
})

test('optional modules: their tools declare the module and are filtered with moduleEnabled', () => {
  // TES-644: the module comes from the tool's own definition, never from its group.
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const tools = new Map(personTools(h.app, h.app.project(h.pid), resolveAccess({ kind: 'user', user: owner }, h.pid, () => undefined)).map((t) => [t.name, t]))
  const module = (name: string) => { const t = tools.get(name); assert.ok(t, name); return t.module ?? null }
  assert.equal(module('list_automations'), 'automations')
  assert.equal(module('list_email_messages'), null, 'email is core')
  assert.equal(module('get_analytics_overview'), 'analytics')
  assert.equal(tools.get('get_firewall'), undefined, 'the firewall has no tools (Studio only)')
  assert.equal(module('start_translation_job'), 'translation')
  assert.equal(module('get_translation_status'), null, 'the translation status is core i18n')
  assert.equal(module('query'), null)
  assert.equal(moduleOf({ module: 'forms' }), 'forms')
  assert.equal(moduleOf({}), null)
})

test('call_api: the route decides permissions (no escalation); paths stay inside the project', async () => {
  const reader = await h.token(['content:read'])
  // A reader cannot mint tokens, add members or change settings through call_api: refused as over HTTP (tokens and
  // members are Studio only for every agent; the settings by the route's permission).
  for (const [method, path, body, code] of [['POST', `${M}/tokens`, { label: 'x', permissions: ['admin'] }, 'studio_only'], ['POST', `${M}/members`, { email: 'x@y.test', role: 'admin' }, 'studio_only'], ['PATCH', M, { settings: { timeZone: 'Europe/Vienna' } }, 'forbidden']] as const) {
    const viaMcp = await tool(reader, 'call_api', { method, path, body })
    const viaHttp = await h.call(method, path, { token: reader, body })
    assert.equal(viaMcp.data.code, code, `${method} ${path}`)
    assert.equal(viaHttp.status, 403)
    assert.equal(viaHttp.json.error.code, code, `${method} ${path} over HTTP`)
  }
  // Reads work like HTTP.
  const q = await tool(reader, 'call_api', { path: `${P}/data/query/production`, query: { query: 'count(*[_type == "post"])' } })
  assert.equal(q.data.result, 1)
  // Paths: absolute, this project only, no instance routes (a project token), no traversal or query strings.
  assert.equal((await tool(reader, 'call_api', { path: '/v1/instance/users' })).data.code, 'path_not_allowed')
  assert.equal((await tool(reader, 'call_api', { path: '/v1/projects/other/members' })).data.code, 'project_not_allowed')
  for (const path of [`${M}/../../users`, `${M}/tokens?x=1`, `${M}//tokens`, `${M}/%2e%2e/x`, 'v1/projects']) {
    assert.ok(['invalid_path', 'path_not_allowed'].includes((await tool(reader, 'call_api', { path })).data.code), path)
  }
  // The internal dispatch never authenticates the agent as anyone else: an anonymous MCP call gets nothing.
  assert.equal((await h.call('POST', '/mcp', { anonymous: true, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { path: M } } } })).status, 401)
})

test('call_api: approvals follow the route group; confirm for DELETE and destructive writes; dry runs only where supported', async () => {
  // 0.17 (WS-C): a policy only says which calls wait for a person; call_api is judged by the group of the route it calls.
  const approve = await h.token(['admin'], { policy: { requireApproval: ['admin.datasets'] } })
  assert.ok((await tool(approve, 'call_api', { path: `${M}/datasets` })).ok, 'reads never wait')
  const other = await tool(approve, 'call_api', { method: 'PATCH', path: `${M}/redirect-settings`, body: { auto: true } })
  assert.ok(other.ok, `another group runs: ${JSON.stringify(other.data)}`)
  const queued = await tool(approve, 'call_api', { method: 'POST', path: `${M}/datasets`, body: { name: 'later', visibility: 'private' } })
  assert.equal(queued.data.status, 'approval_required', JSON.stringify(queued.data))
  // An approval-tier route (CORS) waits for a person whatever the policy (TES-856).
  assert.equal((await tool(approve, 'call_api', { method: 'POST', path: `${M}/cors`, body: { origin: 'https://b.test' } })).data.status, 'approval_required')
  // An editor cannot approve it: approving a call needs the permission of its route (admin for datasets).
  const editor = await h.member('editor@surface.test', 'editor')
  const task = `call:${queued.data.approval.id}`
  const byEditor = await decideTask(h.call, `${M}/tasks`, task, { cookie: editor.cookie, csrf: editor.csrf, body: { decision: 'approve' } })
  assert.equal(byEditor.status, 403, byEditor.text)
  const byOwner = await decideTask(h.call, `${M}/tasks`, task, { body: { decision: 'approve' } })
  assert.equal(byOwner.status, 200, byOwner.text)
  const writes = await h.token(['admin'], { policy: { requireApproval: ['writes'] } })
  assert.equal((await tool(writes, 'call_api', { method: 'PATCH', path: `${M}/redirect-settings`, body: { auto: false } })).data.status, 'approval_required')
  const full = await h.token(['admin'])
  assert.equal((await tool(full, 'call_api', { method: 'DELETE', path: `${M}/cors/x` })).data.code, 'confirmation_required')
  assert.equal((await tool(full, 'call_api', { method: 'POST', path: `${M}/redirects/x/delete`, body: {} })).data.code, 'confirmation_required')
  assert.equal((await tool(full, 'call_api', { method: 'POST', path: `${M}/history/prune`, body: {}, confirm: true })).data.code, 'studio_only', 'pruning revisions is a person\'s')
  assert.equal((await tool(full, 'call_api', { method: 'POST', path: `${M}/cors`, body: { origin: 'https://c.test' }, dryRun: true })).data.code, 'dry_run_unsupported')
  const dry = await tool(full, 'call_api', { method: 'PATCH', path: `${M}/i18n`, body: { i18n: { languages: [{ id: 'en' }, { id: 'de' }], defaultLanguage: 'en' } }, dryRun: true })
  assert.equal(dry.data.dryRun, true, JSON.stringify(dry.data))
  assert.deepEqual(h.app.project(h.pid).settings.i18n.languages.map((l) => l.id), ['en'], 'the dry run saved nothing')
  // Parsing: groups and confirm rules.
  assert.equal(parseCall({ method: 'POST', path: `${P}/data/actions/production`, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'p1' }] } }).group, 'content.publish')
  assert.equal(parseCall({ method: 'POST', path: `${P}/data/query/production` }).readOnly, true)
  assert.equal(needsConfirm(parseCall({ method: 'POST', path: `${M}/snapshots/s1/restore` })), true)
  assert.equal(needsConfirm(parseCall({ method: 'POST', path: `${M}/cors` })), false)
})

test('run_document_actions: the Actions API payload, release actions and the short names refused', async () => {
  const writer = await h.token(['content:read', 'content:write', 'content:publish'])
  const dup = await tool(writer, 'run_document_actions', { actions: [{ actionType: 'separe.action.document.duplicate', publishedId: 'p1', newId: 'p1-copy' }] })
  assert.ok(dup.ok, JSON.stringify(dup.data))
  const rel = await tool(writer, 'create_release', { title: 'Two', id: 'two' })
  assert.ok(rel.ok, JSON.stringify(rel.data))
  const owner = await h.token(['content:read', 'content:write'])
  assert.ok((await tool(owner, 'add_to_release', { id: 'two', documents: [{ documentId: 'p1', set: { title: 'A' } }, { documentId: 'p2', type: 'post', document: { title: 'B' } }] })).ok)
  const pub = await tool(writer, 'run_document_actions', { actions: [{ actionType: 'sanity.action.release.publish', releaseId: 'two' }], dryRun: true })
  assert.equal(pub.data.dryRun, true, JSON.stringify(pub.data))
  const bad = await tool(writer, 'run_document_actions', { actions: [{ actionType: 'publish', id: 'p1' }] })
  assert.equal(bad.data.code, 'bad_request', 'short action names are gone')
})

test('TES-305, TES-715: one settings model: PATCH changes the keys sent (null clears one); update_settings uses the same rule', async () => {
  assert.equal((await h.call('PATCH', `${M}/redirect-settings`, { body: { auto: true, autoStatus: 301 } })).status, 200)
  assert.deepEqual((await h.call('PATCH', `${M}/redirect-settings`, { body: { auto: false } })).json.settings, { auto: false, autoStatus: 301 })
  assert.deepEqual((await h.call('PATCH', `${M}/redirect-settings`, { body: { auto: true, autoStatus: null } })).json.settings, { auto: true })
  assert.equal((await h.call('PUT', `${M}/redirect-settings`, { body: { auto: true } })).status, 404, 'no PUT twin')
  const admin = await h.token(['admin'])
  assert.deepEqual((await tool(admin, 'update_settings', { section: 'redirects', value: { autoStatus: 308 } })).data, { auto: true, autoStatus: 308 })
  assert.equal((await tool(admin, 'update_settings', { section: 'redirects', value: { autoStatus: 301 }, mode: 'replace' })).data.code, 'replace_unsupported')
  assert.deepEqual((await tool(admin, 'get_settings', { section: 'redirects' })).data, { auto: true, autoStatus: 308 })
  assert.equal((await tool(admin, 'update_settings', { section: 'nope', value: {} })).data.code, 'unknown_section')
  assert.equal((await tool(admin, 'update_settings', { section: 'i18n', value: {}, mode: 'replace' })).data.code, 'replace_unsupported')
  // DUP-1: the firewall is get_firewall and update_firewall only; no settings section repeats it.
  assert.equal((await tool(admin, 'update_settings', { section: 'firewall', value: { mode: 'enforce' } })).data.code, 'unknown_section')
  assert.equal((await tool(admin, 'get_settings', { section: 'firewall' })).data.code, 'unknown_section')
  const reader = await h.token(['content:read'])
  assert.ok(!(await names(reader)).includes('update_settings'))
  assert.equal((await tool(reader, 'update_settings', { section: 'redirects', value: { auto: false } })).data.code, 'forbidden')
  // The old PUTs that merged are PATCH now.
  for (const path of ['/i18n', '/email', '/translation/settings']) assert.equal((await h.call('PUT', `${M}${path}`, { body: {} })).status, 404, path)
})

test('tokens: one endpoint shape (GET /tokens, GET|PATCH /tokens/:id); tokens never change tokens (Studio only); unknown fields refused', async () => {
  const t = await h.call('POST', `${M}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'agent', permissions: ['admin'] } })
  const id = t.json.token.id
  const list = await h.call('GET', `${M}/tokens`)
  const row = list.json.tokens.find((x: any) => x.id === id)
  assert.ok('effectiveRateLimit' in row && 'policySummary' in row && 'oauth' in row && list.json.defaults)
  // A token never changes tokens, its own included: Studio only (TES-856).
  const self = await h.call('PATCH', `${M}/tokens/${id}`, { token: t.json.secret, body: { rateLimit: 1000 } })
  assert.equal(self.json.error.code, 'studio_only', self.text)
  assert.match(self.json.error.details.url, /\/settings\/api\/tokens$/)
  assert.equal((await h.call('PATCH', `${M}/tokens/${id}`, { body: { rateLimit: 30, policy: { requireApproval: ['content.publish'] } } })).status, 200)
  const one = await h.call('GET', `${M}/tokens/${id}`)
  assert.equal(one.json.token.rateLimit, 30)
  assert.deepEqual(one.json.policy.requireApproval, ['content.publish'])
  assert.equal((await h.call('PATCH', `${M}/tokens/${id}`, { body: { label: 'x' } })).status, 400)
  // TES-528: once it carries a policy the token cannot write over HTTP at all.
  assert.equal((await h.call('PATCH', `${M}/redirect-settings`, { token: t.json.secret, body: { auto: false } })).json.error.code, 'agent_policy_requires_mcp')
  assert.equal((await h.call('PATCH', `${M}/tokens/${id}`, { token: t.json.secret, body: { rateLimit: 1000 } })).status, 403)
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('PATCH', `${M}/tokens/${id}`, { token: reader, body: { rateLimit: null } })).status, 403)
  for (const path of [`${M}/agent/tokens`, `${M}/tokens/${id}/policy`]) assert.equal((await h.call('GET', path)).status, 404, path)
})

test('TES-309: export_dataset and get_translation_work apply the route checks; exports are audited', async () => {
  const reader = await h.token(['content:read'])
  const ex = await tool(reader, 'export_dataset', {})
  assert.ok(ex.ok, JSON.stringify(ex.data))
  const audit = await h.call('GET', `${M}/activity?action=dataops.export`)
  assert.ok(audit.json.events.some((e: any) => e.details?.via === 'mcp'), JSON.stringify(audit.json).slice(0, 300))
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: [] } }).catch(() => null)
  if (writeOnly) assert.ok(!(await tool(writeOnly, 'export_dataset', {})).ok)
})

test('TES-348: required arguments (and their basic types) are checked for every tool before it runs', async () => {
  const admin = await h.token(['admin'])
  for (const [name, args, missing] of [['get_document', {}, 'id'], ['get_asset', { assetId: 'image-x' }, 'id'], ['query', { params: {} }, 'query'], ['update_assets', { set: { altText: 'x' }, ids: null }, 'ids']] as const) {
    const r = await tool(admin, name, args)
    assert.equal(r.ok, false, name)
    assert.equal(r.data.code, 'invalid_arguments', name)
    assert.deepEqual(r.data.details.missing, [missing], name)
    assert.match(r.data.message, new RegExp(`missing required argument "${missing}"`), name)
    assert.match(r.data.hint, new RegExp(`Call ${name} again with ${missing}`), name)
  }
  const wrong = await tool(admin, 'get_document', { id: 42 })
  assert.equal(wrong.data.code, 'invalid_arguments')
  assert.deepEqual(wrong.data.details.invalid, [{ argument: 'id', expected: 'string' }])
  // The check runs before confirmation: a destructive tool without its argument names the argument, not confirm.
  const replace = await tool(admin, 'replace_asset', { source: { url: 'https://example.com/a.png' } })
  assert.deepEqual(replace.data.details?.missing, ['id'])
  // Valid calls still run.
  assert.equal((await tool(admin, 'get_document', { id: 'p1' })).ok, true)
})
