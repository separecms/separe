// WS-O (TES-200..205): agents can operate the whole system over MCP, with per-credential permissions.
// Part 1 builds a site over MCP JSON-RPC calls (after a person creates one personal agent token); people, tokens and
// restores are a person's in the Studio (TES-856), and approval-tier calls run once the owner approves them.
// Part 2 checks every permission dimension of agent credentials, and that no tool escalates privileges.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { decideTask } from './task-helpers.ts'

const ROOT = resolve(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'separe-mcp-mgmt-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-o'
await app.plugins.loadFromConfig(join(ROOT, 'plugins', 'separe.config.mjs'))
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
interface Res { status: number; json: any }
async function call(method: string, path: string, opts: { body?: unknown; token?: string; form?: Record<string, string>; noAuth?: boolean } = {}): Promise<Res> {
  const headers: Record<string, string> = {}
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (!opts.noAuth && cookie) { headers.cookie = cookie; headers['x-csrf-token'] = csrf }
  let body: string | undefined
  if (opts.form) { headers['content-type'] = 'application/x-www-form-urlencoded'; body = new URLSearchParams(opts.form).toString() }
  else if (opts.body !== undefined) { headers['content-type'] = 'application/json'; body = JSON.stringify(opts.body) }
  const res = await http.request(`http://cms.test${path}`, { method, headers, body })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  try { return { status: res.status, json: JSON.parse(text) } } catch { return { status: res.status, json: text } }
}
let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
/** One tools/call: { ok, data } where data is the parsed result or the error envelope's `error`. */
async function tool(token: string, name: string, args: Record<string, unknown> = {}): Promise<{ ok: boolean; data: any; raw: any }> {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  if (r.error) return { ok: false, data: { code: `jsonrpc_${r.error.code}`, message: r.error.message }, raw: r }
  const parsed = JSON.parse(r.result.content[0].text)
  return { ok: !r.result.isError, data: r.result.isError ? parsed.error : parsed, raw: r }
}
const ok = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await tool(token, name, args)
  assert.ok(r.ok, `${name} failed: ${JSON.stringify(r.data)}`)
  return r.data
}
const names = async (token: string) => (await rpc(token, 'tools/list')).result.tools.map((t: any) => t.name) as string[]

let pat = ''          // the instance admin's personal agent token (all projects)
let homePid = ''      // project created by the setup flow
let sitePid = ''      // project created over MCP
let ownerId = ''

test('setup: an instance admin creates one personal agent token in the Studio (the only non-MCP step)', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-o', email: 'owner@agency.test', password: 'password1234', projectName: 'Home' } })
  assert.equal(s.status, 201, JSON.stringify(s.json))
  csrf = s.json.csrfToken
  homePid = s.json.project.id
  ownerId = s.json.user.id
  const t = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'Claude Code (laptop)' } })
  assert.equal(t.status, 201, JSON.stringify(t.json))
  pat = t.json.secret
  assert.match(pat, /^tsu_/)
  assert.equal(t.json.token.scope, 'instance', 'an instance admin\'s token without organizations has the instance scope')
  assert.match(t.json.mcp.claudeCode ?? JSON.stringify(t.json.mcp), /mcp/)
  // Personal tokens only work on the MCP endpoint.
  assert.equal((await call('GET', `/v1/projects/${homePid}`, { token: pat })).status, 401)
})

test('MCP: every tool has a title and all four annotations; the catalogue covers system management', async () => {
  const init = await rpc(pat, 'initialize', { protocolVersion: '2025-11-25' })
  assert.match(init.result.instructions, /Home/)
  const list = (await rpc(pat, 'tools/list')).result.tools
  for (const t of list) {
    assert.ok(t.title, `${t.name} has a title`)
    for (const k of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint']) assert.equal(typeof t.annotations[k], 'boolean', `${t.name}.${k}`)
    assert.equal(t.inputSchema.type, 'object')
  }
  const all = list.map((t: any) => t.name)
  // 0.17: named tools for content and schema; everything else (CORS, webhooks, plugins, backups …) through call_api.
  for (const n of ['list_projects', 'get_project_context', 'describe_api', 'create_project', 'get_settings', 'update_settings', 'upsert_type',
    'upload_asset', 'create_document', 'publish', 'run_document_actions', 'call_api', 'list_tokens', 'list_members',
    'create_snapshot', 'import_archive']) assert.ok(all.includes(n), `missing ${n}`)
  // TES-856: tokens, people and restores are Studio only: their write tools do not exist.
  for (const n of ['create_token', 'update_token', 'revoke_token', 'restore_snapshot', 'set_user_role', 'invite_members', 'upsert_role']) assert.ok(!all.includes(n), `${n} is not a tool`)
  assert.ok(all.length >= 60, `only ${all.length} tools`)
  // Destructive management tools advertise confirm.
  const del = list.find((t: any) => t.name === 'delete_type')
  assert.ok(del.inputSchema.properties.confirm)
  assert.equal(del.annotations.destructiveHint, true)
})

test('build a site over MCP: project, locales, schema, media, content, integrations, plugins, backups, audit; people, tokens and restores are a person\'s', async () => {
  // Where can I act?
  const before = await ok(pat, 'list_projects')
  assert.deepEqual(before.projects.map((p: any) => p.id), [homePid])
  assert.equal(before.canCreateProjects, true)

  // 1. a project
  const created = await ok(pat, 'create_project', { name: 'Agency site' })
  sitePid = created.project.id
  const after = await ok(pat, 'list_projects')
  assert.equal(after.projects.length, 2)
  // With two projects, project tools need the project argument.
  const missing = await tool(pat, 'get_schema', {})
  assert.equal(missing.data.code, 'project_required')
  const P = { project: sitePid }
  const ctx = await ok(pat, 'get_project_context', P)
  assert.equal(ctx.project.id, sitePid)
  assert.ok(ctx.permissions.includes('admin'))
  assert.ok(ctx.tools.loaded.includes('call_api'))
  assert.ok(!('enabled' in ctx.tools) && !('credential' in ctx), 'the context leaves out what tools/list and whoami say (0.121)')
  // call_api reaches every route; describe_api lists them with their policy group.
  const routes = (await ok(pat, 'describe_api', { ...P, filter: 'members' })).routes
  assert.ok(routes.some((r: any) => r.method === 'POST' && r.path === `/v1/projects/${sitePid}/members` && r.group === 'admin.members'))
  const api = (method: string, path: string, body?: unknown, extra: Record<string, unknown> = {}) => ok(pat, 'call_api', { ...P, method, path: `/v1/projects/${sitePid}${path}`, ...(body !== undefined ? { body } : {}), ...extra })

  // 2. locales and house rules
  const loc = await ok(pat, 'update_settings', { ...P, section: 'i18n', value: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovenčina' }], defaultLanguage: 'en' } } })
  assert.deepEqual(loc.i18n.languages.map((l: any) => l.id), ['en', 'sk'])
  await ok(pat, 'update_settings', { ...P, section: 'project', value: { settings: { timeZone: 'Europe/Vienna' } } })
  assert.equal((await ok(pat, 'get_settings', { ...P, section: 'project' })).settings.timeZone, 'Europe/Vienna')

  // 3. schema (the whole schema through call_api PUT …/schema: destructive, confirmation first)
  const schema = { types: [
    { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }, { name: 'photo', type: 'image' }] },
    { name: 'post', type: 'document', fields: [
      { name: 'title', type: 'string', localized: true, validation: { required: true } },
      { name: 'slug', type: 'slug', options: { source: 'title' } },
      { name: 'cover', type: 'image' },
      { name: 'author', type: 'reference', to: [{ type: 'author' }] },
      { name: 'body', type: 'array', of: [{ type: 'block' }] },
    ] },
  ] }
  // TES-468: a new project is edited live from the start, so the agent models it without a takeover.
  const own = await ok(pat, 'set_schema_owner', { ...P, owner: 'live', dryRun: true })
  assert.equal(own.changed, false)
  assert.equal(own.saved, false)
  const put = { ...P, method: 'PUT', path: `/v1/projects/${P.project}/schema`, body: { schema } }
  const noConfirm = await tool(pat, 'call_api', put)
  assert.equal(noConfirm.data.code, 'confirmation_required')
  const dry = await ok(pat, 'call_api', { ...put, dryRun: true })
  assert.equal(dry.saved, false)
  assert.ok(dry.changes.length > 0)
  await ok(pat, 'call_api', { ...put, confirm: true })
  await ok(pat, 'upsert_type', { ...P, definition: { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] } })
  const full = (await ok(pat, 'get_schema', { ...P, format: 'full' })).types
  assert.deepEqual(full.filter((t: any) => !t.plugin).map((t: any) => t.name).sort(), ['author', 'page', 'post'])
  assert.deepEqual(full.filter((t: any) => t.plugin).map((t: any) => t.name).sort(), ['geoEntity', 'geoFaq', 'geoHowTo', 'geoSettings', 'seo', 'seoJsonLd', 'seoSite', 'seoSitePage', 'seoSiteType']) // the built-in SEO plugin's types

  // 4. media from a data URL
  const png = await sharp({ create: { width: 8, height: 6, channels: 3, background: '#3366ff' } }).png().toBuffer()
  const up = await ok(pat, 'upload_asset', { ...P, dataUrl: `data:image/png;base64,${png.toString('base64')}`, filename: 'cover.png', altText: 'Blue' })
  assert.equal(up.asset.kind, 'image')
  assert.equal(up.asset.dimensions.width, 8)

  // 5. content, then publish
  await ok(pat, 'create_document', { ...P, type: 'author', id: 'ada', attributes: { name: 'Ada' } })
  await ok(pat, 'create_document', { ...P, type: 'post', id: 'hello', attributes: { title: { en: 'Hello', sk: 'Ahoj' }, cover: up.imageValue, author: 'ada', body: 'Built **entirely** by an agent.' } })
  await ok(pat, 'publish', { ...P, ids: ['ada', 'hello'] })
  const live = await ok(pat, 'query', { ...P, query: '*[_type == "post"][0]{title, "author": author->name, "w": cover.asset->metadata.dimensions.width}', perspective: 'published' })
  assert.deepEqual(live.result, { title: { en: 'Hello', sk: 'Ahoj' }, author: 'Ada', w: 8 })

  // 6. people are a person's (TES-856): the agent's call_api is refused with the Studio address; the owner adds a
  // custom role and an invitation in the Studio; the agent reads them (the invite link is never returned to agents).
  const studioOnly = async (method: string, path: string, body?: unknown, extra: Record<string, unknown> = {}) => {
    const r = await tool(pat, 'call_api', { ...P, method, path: `/v1/projects/${sitePid}${path}`, ...(body !== undefined ? { body } : {}), ...extra })
    assert.equal(r.data?.code, 'studio_only', `${method} ${path}: ${JSON.stringify(r.data)}`)
    assert.match(r.data.details.url, new RegExp(`^http://cms\\.test/admin/p/${sitePid}/`))
    return r.data
  }
  await studioOnly('POST', '/roles', { name: 'Blog editor', permissions: ['content:read'] })
  await studioOnly('POST', '/invitations', { email: 'writer@agency.test' })
  const role = (await call('POST', `/v1/projects/${sitePid}/roles`, { body: { name: 'Blog editor', permissions: ['content:read', 'content:write', 'content:publish'], types: { write: ['post'] } } })).json
  assert.ok(role.role?.id, JSON.stringify(role))
  const inv = await call('POST', `/v1/projects/${sitePid}/invitations`, { body: { email: 'writer@agency.test', role: role.role.id, currentPassword: 'password1234' } })
  assert.ok(inv.status < 300, JSON.stringify(inv.json))
  const invites = await api('GET', '/invitations')
  assert.equal(invites.invitations[0].roleName, 'Blog editor')
  assert.ok(invites.invitations.every((i: any) => i.inviteUrl === undefined), 'call_api never returns invite links')

  // 7. a scoped, read-only token for the website: create_token is not a tool and the route refuses the agent; the owner makes it
  assert.equal((await tool(pat, 'create_token', { ...P, label: 'Website', role: 'viewer' })).data.code, 'jsonrpc_-32602')
  await studioOnly('POST', '/tokens', { label: 'Website', role: 'viewer', datasets: ['production'] })
  const tok = (await call('POST', `/v1/projects/${sitePid}/tokens`, { body: { currentPassword: 'password1234', label: 'Website', role: 'viewer', datasets: ['production'] } })).json
  assert.match(tok.secret, /^tsk_/, JSON.stringify(tok))
  assert.equal(tok.token.role, 'viewer')
  const webTools = await names(tok.secret)
  assert.ok(webTools.includes('query') && !webTools.includes('create_document') && !webTools.includes('create_token'))

  // 8. integrations wait for a person (TES-856): the webhook and the CORS origin run once the owner approves them
  const approveCall = async (held: any) => {
    assert.equal(held.status, 'approval_required', JSON.stringify(held))
    const yes = await decideTask(call, `/v1/projects/${sitePid}/tasks`, `call:${held.approval.id}`, { body: { decision: 'approve' } })
    assert.equal(yes.status, 200, JSON.stringify(yes.json))
    return yes
  }
  await approveCall(await api('POST', '/hooks', { name: 'Revalidate', url: 'https://www.agency.test/api/revalidate', events: ['published'], filter: '_type == "post"', headers: { 'x-api-key': 'k-123' } }))
  const hooks = await api('GET', '/hooks')
  assert.equal(hooks.hooks.length, 1, JSON.stringify(hooks))
  assert.deepEqual(hooks.hooks[0].headers, ['x-api-key'], 'TES-450: header names only')
  assert.ok(!JSON.stringify(hooks).includes('k-123'))
  assert.equal(hooks.hooks[0].secret, undefined, 'lists never carry the secret')
  assert.equal(hooks.hooks[0].secretSet, true)
  await approveCall(await api('POST', '/cors', { origin: 'https://www.agency.test' }))
  assert.ok(JSON.stringify(await api('GET', '/cors')).includes('https://www.agency.test'))

  // 9. a plugin: the project switch waits for a person; a secret option is Studio only and never echoed
  const plugins = (await api('GET', '/plugins')).plugins
  assert.ok(plugins.some((x: any) => x.name === 'seo-insights'))
  // TES-677: the switch is update_settings section "plugins", like the instance and the organization.
  await approveCall(await ok(pat, 'update_settings', { ...P, section: 'plugins', value: { 'seo-insights': true } }))
  assert.equal((await api('GET', '/plugins')).plugins.find((x: any) => x.name === 'seo-insights').enabled, true)
  const ownKey = await tool(pat, 'update_plugin_settings', { ...P, plugin: 'seo-insights', section: 'connection', values: { serviceAccountKey: 'secret-service-account-key' }, confirm: true })
  assert.equal(ownKey.ok, false)
  assert.ok(!JSON.stringify(ownKey.data).includes('secret-service-account-key'))
  assert.match(JSON.stringify(ownKey.data), /studio_only|plugin_option_instance_only/)

  // 10. snapshot, a bad edit; the restore's dry run is the agent's, the restore itself a person's
  const snap = await ok(pat, 'create_snapshot', { ...P, label: 'before experiment' })
  await ok(pat, 'edit_document', { ...P, id: 'hello', set: { 'title.en': 'Oops' } })
  await ok(pat, 'publish', { ...P, ids: ['hello'] })
  assert.equal((await tool(pat, 'restore_snapshot', { ...P, id: snap.id, dryRun: true })).data.code, 'jsonrpc_-32602', 'restore_snapshot is not a tool')
  const rdry = await api('POST', `/snapshots/${snap.id}/restore`, { dryRun: true }, { dryRun: true }) // the route's dryRun in the body decides the tier
  assert.equal(rdry.dryRun, true)
  await studioOnly('POST', `/snapshots/${snap.id}/restore`, {}, { confirm: true })
  assert.equal((await ok(pat, 'query', { ...P, query: '*[_id == "hello"][0].title.en', perspective: 'published' })).result, 'Oops', 'not restored by the agent')
  const restored = await call('POST', `/v1/projects/${sitePid}/snapshots/${snap.id}/restore`, { body: {} })
  assert.equal(restored.status, 200, JSON.stringify(restored.json))
  assert.ok(restored.json.safetySnapshot)
  assert.equal((await ok(pat, 'query', { ...P, query: '*[_id == "hello"][0].title.en', perspective: 'published' })).result, 'Hello')

  // 11. the audit log shows the agent's calls, with credential and outcome
  const log = await api('GET', '/activity', undefined, { query: { action: 'mcp.tool', pageSize: 200 } })
  const entries = log.events
  const replace = entries.filter((e: any) => e.details?.tool === 'call_api' && e.details.args?.path?.endsWith('/schema'))
  assert.ok(replace.some((e: any) => e.details.outcome === 'error' && e.details.error === 'confirmation_required'))
  assert.ok(replace.some((e: any) => e.details.outcome === 'ok'))
  assert.ok(entries.every((e: any) => e.actor.kind === 'agent' && e.details.credential.label === 'Claude Code (laptop)'))
  assert.ok(entries.some((e: any) => e.details?.tool === 'call_api' && e.details.error === 'studio_only' && e.details.args?.path?.endsWith('/roles')), 'refused calls are audited')
  // 0.34 (TES-365): a call that changed something is that change's event (here the approved webhook), tagged with the tool and its arguments.
  const everything = await api('GET', '/activity', undefined, { query: { pageSize: 500 } })
  assert.ok(everything.events.some((e: any) => e.details?.tool === 'call_api' && e.details.args?.path?.endsWith('/hooks') && e.action !== 'mcp.tool'), 'call_api writes are audited with their arguments')
  const people = await api('GET', '/activity', undefined, { query: { action: 'token.created' } })
  assert.equal(people.events[0].details.label, 'Website')
})

// ------------------------------------------------------------------------------------------------ permission dimensions
let agentA = ''          // project token on sitePid, admin, policy varies per test
let agentAId = ''
const setPolicy = async (policy: unknown) => {
  const r = await call('PATCH', `/v1/projects/${sitePid}/tokens/${agentAId}`, { body: { policy, currentPassword: 'password1234' } }) // TES-596: fewer approvals on an admin token ask for step-up
  assert.equal(r.status, 200, JSON.stringify(r.json))
}

test('setup: an admin token on the site project', async () => {
  const t = await call('POST', `/v1/projects/${sitePid}/tokens`, { body: { currentPassword: 'password1234', label: 'Agent A', permissions: ['admin'] } })
  assert.equal(t.status, 201)
  agentA = t.json.secret
  agentAId = t.json.token.id
})

test('policy: only requireApproval; removed fields are refused; "writes" covers every change', async () => {
  for (const removed of [{ allow: ['content.read'] }, { deny: ['publish'] }, { readOnly: true }, { maxDocumentsPerCall: 2 }, { callsPerMinute: 2 }]) {
    const r = await call('PATCH', `/v1/projects/${sitePid}/tokens/${agentAId}`, { body: { policy: removed } })
    assert.equal(r.status, 400, JSON.stringify(removed))
    assert.match(r.json.error.message, /Unknown policy fields/)
  }
  await setPolicy({ requireApproval: ['writes'] })
  const r = await tool(agentA, 'create_document', { type: 'author', attributes: { name: 'X' } })
  assert.equal(r.data?.status, 'approval_required', JSON.stringify(r))
  await ok(agentA, 'get_project_context', { setup: false }) // reads never wait
  // call_api waits for approval by the group of the route it calls: a read runs, a write waits.
  assert.ok((await tool(agentA, 'call_api', { path: `/v1/projects/${sitePid}/activity` })).ok)
  assert.equal((await tool(agentA, 'call_api', { method: 'PATCH', path: `/v1/projects/${sitePid}/redirect-settings`, body: { auto: true } })).data?.status, 'approval_required')
  await setPolicy(null)
})

test('approval: required tools are queued; only a person can approve; the agent sees the outcome', async () => {
  await setPolicy({ requireApproval: ['content.publish'] })
  await ok(agentA, 'edit_document', { id: 'hello', set: { 'title.en': 'Hello again' } })
  const q = await ok(agentA, 'publish', { ids: ['hello'] })
  assert.equal(q.status, 'approval_required')
  assert.equal((await ok(agentA, 'query', { query: '*[_id == "hello"][0].title.en', perspective: 'published' })).result, 'Hello', 'not published yet')
  // A dry run never needs approval.
  assert.equal((await ok(agentA, 'publish', { ids: ['hello'], dryRun: true })).dryRun, true)
  // The tool description says so.
  const pub = (await rpc(agentA, 'tools/list')).result.tools.find((t: any) => t.name === 'publish')
  assert.match(pub.description, /Requires human approval/)
  // Agents cannot decide approvals over HTTP.
  const byAgent = await decideTask(call, `/v1/projects/${sitePid}/tasks`, `call:${q.approval.id}`, { token: agentA, body: { decision: 'approve' } })
  assert.equal(byAgent.status, 403)
  assert.equal(byAgent.json.error.code, 'agent_policy_requires_mcp') // TES-528: a token with a policy writes over MCP only
  // The queue lists it (args redacted for display), the person approves, it runs as the agent.
  const queue = await call('GET', `/v1/projects/${sitePid}/tasks?kind=tool_call`)
  assert.equal(queue.json.tasks[0].details.tool, 'publish')
  const yes = await decideTask(call, `/v1/projects/${sitePid}/tasks`, `call:${q.approval.id}`, { body: { decision: 'approve' } })
  assert.equal(yes.status, 200, JSON.stringify(yes.json))
  assert.equal(yes.json.task.status, 'approved')
  assert.equal((await ok(agentA, 'query', { query: '*[_id == "hello"][0].title.en', perspective: 'published' })).result, 'Hello again')
  const mine = await ok(agentA, 'list_tasks', { status: 'all', kind: ['tool_call'] })
  assert.equal(mine.tasks[0].status, 'approved')
  // Twice is not possible.
  assert.equal((await decideTask(call, `/v1/projects/${sitePid}/tasks`, `call:${q.approval.id}`, { body: { decision: 'approve' } })).status, 409)
  // Rejected and cancelled requests never run.
  const q2 = await ok(agentA, 'unpublish', { ids: ['hello'] })
  assert.equal((await decideTask(call, `/v1/projects/${sitePid}/tasks`, `call:${q2.approval.id}`, { body: { decision: 'reject', comment: 'no' } })).json.task.status, 'rejected')
  const q3 = await ok(agentA, 'unpublish', { ids: ['hello'] })
  assert.equal((await ok(agentA, 'decide_task', { id: `call:${q3.approval.id}`, decision: 'cancel' })).status, 'cancelled')
  assert.equal((await ok(agentA, 'query', { query: 'count(*[_id == "hello"])', perspective: 'published' })).result, 1)
  await setPolicy(null)
})

test('denial: confirm is required for destructive tools', async () => {
  const r = await tool(agentA, 'call_api', { method: 'DELETE', path: `/v1/projects/${sitePid}/redirects/x` })
  assert.equal(r.data.code, 'confirmation_required')
  assert.match(r.data.hint, /dryRun/)
  // Deleting a dataset is a person's (TES-856), confirmed or not; the dataset stays.
  const ds = await tool(agentA, 'call_api', { method: 'DELETE', path: `/v1/projects/${sitePid}/datasets/production`, confirm: true })
  assert.equal(ds.data.code, 'studio_only')
  assert.ok(app.admin.dataset(sitePid, 'production'))
  // dryRun only where the route supports it (a DELETE of a CORS origin has none: refused, nothing deleted).
  assert.equal((await tool(agentA, 'call_api', { method: 'DELETE', path: `/v1/projects/${sitePid}/cors/x`, dryRun: true })).data.code, 'dry_run_unsupported')
  // Only this project's routes: no instance routes (a project token), no other project, no tricks with the path.
  assert.equal((await tool(agentA, 'call_api', { path: '/v1/instance/users' })).data.code, 'path_not_allowed')
  assert.equal((await tool(agentA, 'call_api', { path: `/v1/projects/${homePid}/members` })).data.code, 'project_not_allowed')
  assert.equal((await tool(agentA, 'call_api', { path: `/v1/projects/${sitePid}/../../users` })).data.code, 'invalid_path')
})

test('denial: project scope of personal tokens', async () => {
  const t = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'Home only', projects: [homePid] } })
  const home = t.json.secret
  const lp = await ok(home, 'list_projects')
  assert.deepEqual(lp.projects.map((p: any) => p.id), [homePid])
  const r = await tool(home, 'query', { project: sitePid, query: 'count(*)' })
  assert.equal(r.data.code, 'project_not_allowed')
  // One project: the project argument is optional.
  assert.equal(typeof (await ok(home, 'query', { query: 'count(*)' })).result, 'number')
  // Not a member: you cannot scope a token to someone else's project.
  const bad = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'x', projects: ['p_nope'] } })
  assert.equal(bad.status, 403)
})

test('denial: dataset and type scopes, and plain permissions', async () => {
  const scoped = (await call('POST', `/v1/projects/${sitePid}/tokens`, { body: { currentPassword: 'password1234', label: 'authors only', permissions: ['content:read', 'content:write'], datasets: ['production'] } })).json
  await call('PATCH', `/v1/projects/${sitePid}/tokens/${scoped.token.id}`, { body: { types: { write: ['author'] } } })
  await ok(pat, 'call_api', { project: sitePid, method: 'POST', path: `/v1/projects/${sitePid}/datasets/production/copy`, body: { to: 'staging' }, confirm: true })
  await ok(pat, 'call_api', { project: sitePid, method: 'PATCH', path: `/v1/projects/${sitePid}/datasets/staging`, body: { visibility: 'private' } })
  const ds = await tool(scoped.secret, 'query', { query: 'count(*)', dataset: 'staging' })
  assert.equal(ds.data.code, 'forbidden')
  assert.equal(ds.data.details.required, 'dataset:staging')
  const ty = await tool(scoped.secret, 'create_document', { type: 'post', attributes: { title: { en: 'x' } } })
  assert.ok(!ty.ok)
  assert.ok(['type_not_allowed', 'forbidden'].includes(ty.data.code) || /post/.test(ty.data.message), JSON.stringify(ty.data))
  // call_api never widens permissions: the HTTP route checks them (and the dataset scope) as for any request.
  const perm = await tool(scoped.secret, 'call_api', { method: 'POST', path: `/v1/projects/${sitePid}/datasets`, body: { name: 'mine', visibility: 'private' } })
  assert.equal(perm.data.code, 'forbidden', JSON.stringify(perm.data))
  assert.equal((await tool(scoped.secret, 'call_api', { method: 'POST', path: `/v1/projects/${sitePid}/members`, body: { email: 'x@y.test' } })).data.code, 'studio_only', 'members are a person\'s')
  const stagingRead = await tool(scoped.secret, 'call_api', { path: `/p/${sitePid}/v1/data/query/staging`, query: { query: 'count(*)' } })
  assert.equal(stagingRead.data.code, 'forbidden', JSON.stringify(stagingRead.data))
  // Parity: the same request over HTTP with the same token gets the same answer.
  assert.equal((await call('GET', `/p/${sitePid}/v1/data/query/staging?query=count(*)`, { token: scoped.secret })).status, 403)
})

test('no escalation: agents never create or change tokens, members or instance users; tokens stay within their permissions', async () => {
  await setPolicy({ requireApproval: ['schema'] })
  // Tokens are Studio only (TES-856): the tools do not exist and the routes refuse the agent, its own token included.
  for (const name of ['create_token', 'update_token']) assert.equal((await tool(agentA, name, { label: 'child', id: agentAId, permissions: ['content:read'] })).data.code, 'jsonrpc_-32602', name)
  const child = await tool(agentA, 'call_api', { method: 'POST', path: `/v1/projects/${sitePid}/tokens`, body: { label: 'child', permissions: ['content:read', 'schema:write'] } })
  assert.equal(child.data.code, 'studio_only', JSON.stringify(child.data))
  const self = await tool(agentA, 'call_api', { method: 'PATCH', path: `/v1/projects/${sitePid}/tokens/${agentAId}`, body: { policy: { requireApproval: [] } } })
  assert.equal(self.data.code, 'studio_only')
  assert.equal((await tool(agentA, 'call_api', { method: 'PATCH', path: `/v1/projects/${sitePid}/tokens/${agentAId}`, body: { rateLimit: 100000 } })).data.code, 'studio_only')
  const own = (await call('GET', `/v1/projects/${sitePid}/tokens/${agentAId}`)).json
  assert.deepEqual(own.policy.requireApproval, ['schema'], 'its approvals are unchanged')
  await setPolicy(null)
  // A dataset-scoped admin cannot exist (WS-S, TES-211): admin is project-wide, so such a token is refused at creation.
  const dsAdmin = await call('POST', `/v1/projects/${sitePid}/tokens`, { body: { currentPassword: 'password1234', label: 'staging admin', permissions: ['admin'], datasets: ['staging'] } })
  assert.equal(dsAdmin.status, 400)
  const editorTok = (await call('POST', `/v1/projects/${sitePid}/tokens`, { body: { currentPassword: 'password1234', label: 'ed', permissions: ['content:read', 'content:write'] } })).json.secret
  assert.ok(!(await names(editorTok)).includes('create_token'))
  // Agents cannot create personal tokens or decide approvals (people only).
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { token: agentA, body: { label: 'x' } })).status, 403)
  // Owners and instance-admin flags stay with people: members and instance users are Studio only.
  const owner = await tool(agentA, 'call_api', { method: 'POST', path: `/v1/projects/${sitePid}/members`, body: { email: 'someone@agency.test', role: 'owner' } })
  assert.equal(owner.data.code, 'studio_only')
  const promote = await tool(pat, 'call_api', { method: 'PATCH', path: `/v1/instance/users/${ownerId}`, body: { name: 'Owner' }, confirm: true })
  assert.equal(promote.data.code, 'studio_only', JSON.stringify(promote.data))
  assert.match(promote.data.details.url, /\/admin\/instance\/users$/)
  assert.equal(app.admin.userById(ownerId)?.isInstanceAdmin, true)
})

test('instance tools need an instance admin personal token with admin permission', async () => {
  const limited = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'content agent', permissions: ['content:read', 'content:write'] } })).json.secret
  const list = await names(limited)
  assert.ok(!list.includes('create_project') && !list.includes('set_user_role'))
  // TES-712: its call_api does not reach the instance routes (an instance admin's token without admin permission).
  assert.equal((await tool(limited, 'call_api', { path: '/v1/instance/users' })).data.code, 'path_not_allowed')
  assert.ok(list.includes('list_projects'))
  // TES-875: the tool exists, but not for this credential: tool_not_granted with the reason, not unknown_tool.
  const refused = await tool(limited, 'create_project', { name: 'x' })
  assert.equal(refused.data.code, 'tool_not_granted', JSON.stringify(refused.data))
  assert.match(refused.data.message, /create_project exists, but not for a personal agent credential: creating projects needs/)
  // Project tokens never reach instance tools.
  assert.ok(!(await names(agentA)).includes('create_project'))
  const users = await ok(pat, 'call_api', { path: '/v1/instance/users' })
  assert.ok((users.users ?? users).some((u: any) => u.email === 'owner@agency.test'))
})

test('personal tokens: revoked or disabled users stop working at once; policy edits apply immediately', async () => {
  const t = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'password1234', label: 'temp' } })).json
  await ok(t.secret, 'list_projects')
  const patch = await call('PATCH', `/v1/auth/agent-tokens/${t.token.id}`, { body: { currentPassword: 'password1234', policy: { requireApproval: ['writes'] } } })
  assert.equal(patch.json.token.policySummary, 'Asks a person before every change')
  assert.equal((await call('DELETE', `/v1/auth/agent-tokens/${t.token.id}`)).status, 200)
  assert.equal((await call('POST', '/mcp?toolsets=all', { token: t.secret, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401)
  const access = await call('GET', '/v1/auth/agent-access')
  assert.ok(access.json.tokens.every((x: any) => x.id !== t.token.id))
})

// ------------------------------------------------------------------------------------------------ OAuth over several projects
const REDIRECT = 'https://claude.ai/api/mcp/auth_callback'
function pkce() {
  const verifier = randomBytes(32).toString('base64url')
  return { verifier, challenge: createHash('sha256').update(verifier).digest('base64url') }
}

test('OAuth: an admin grant without "Ask me before admin changes" has no policy: create_project runs like any credential', async () => {
  const reg = await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Claude', redirect_uris: [REDIRECT] } })
  const clientId = reg.json.client_id
  const { verifier, challenge } = pkce()
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: 'http://cms.test/mcp' })
  const auth = await http.request(`http://cms.test/oauth/authorize?${q}`)
  const loc = new URL(auth.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const ap = await call('POST', `/v1/oauth/requests/${encodeURIComponent(loc)}/approve`, { body: { currentPassword: 'password1234', projects: '*', permissions: ['content:read', 'content:write', 'admin'] } })
  assert.equal(ap.status, 200, JSON.stringify(ap.json))
  const code = new URL(ap.json.redirectTo).searchParams.get('code')!
  const tok = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: 'http://cms.test/mcp' } })
  assert.equal(tok.status, 200, JSON.stringify(tok.json))
  const create = (await rpc(tok.json.access_token, 'tools/list')).result.tools.find((t: any) => t.name === 'create_project')
  assert.doesNotMatch(create.description, /Requires human approval/)
})

test('OAuth: one grant can cover all of the user\'s projects; admin is opt-in, and "Ask me before admin changes" holds admin changes for approval', async () => {
  const reg = await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Claude', redirect_uris: [REDIRECT] } })
  const clientId = reg.json.client_id
  const { verifier, challenge } = pkce()
  const q = new URLSearchParams({ response_type: 'code', client_id: clientId, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: 'http://cms.test/mcp' })
  const auth = await http.request(`http://cms.test/oauth/authorize?${q}`)
  assert.equal(auth.status, 302)
  const loc = new URL(auth.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(loc)}`)
  assert.equal(info.json.multiProject, true)
  assert.ok(info.json.requested.includes('admin') && !info.json.defaults.includes('admin'))
  const ap = await call('POST', `/v1/oauth/requests/${encodeURIComponent(loc)}/approve`, { body: { currentPassword: 'password1234', projects: '*', permissions: ['content:read', 'content:write', 'admin'], requireApproval: true } }) // opt-in since 2026-11-20
  assert.equal(ap.status, 200, JSON.stringify(ap.json))
  const code = new URL(ap.json.redirectTo).searchParams.get('code')!
  const tok = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: 'http://cms.test/mcp' } })
  assert.equal(tok.status, 200, JSON.stringify(tok.json))
  const access = tok.json.access_token
  const lp = await ok(access, 'list_projects')
  assert.equal(lp.projects.length, 2)
  assert.equal(lp.credential.client, 'Claude')
  // The grant acts as the user (an instance admin here): instance tools are listed, and held for approval.
  const create = (await rpc(access, 'tools/list')).result.tools.find((t: any) => t.name === 'create_project')
  assert.match(create.description, /Requires human approval/)
  // Admin over OAuth with "Ask me before admin changes": admin changes wait for approval; members are Studio only.
  const add = await ok(access, 'create_project', { name: 'Held by consent' })
  assert.equal(add.status, 'approval_required', JSON.stringify(add))
  assert.ok(!app.admin.listProjects().some((p) => p.name === 'Held by consent'), 'nothing created yet')
  const invite = await tool(access, 'call_api', { project: homePid, method: 'POST', path: `/v1/projects/${homePid}/invitations`, body: { email: 'new@agency.test' } })
  assert.equal(invite.data.code, 'studio_only', JSON.stringify(invite.data))
  // The user sees the connection under Account → Connections and can disconnect it.
  const mine = await call('GET', '/v1/auth/agent-access')
  const grant = mine.json.grants.find((g: any) => g.client.name === 'Claude' && g.scope.kind === 'user')
  assert.ok(grant)
  // Refresh keeps working for multi-project grants.
  const ref = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'refresh_token', refresh_token: tok.json.refresh_token, client_id: clientId } })
  assert.equal(ref.status, 200, JSON.stringify(ref.json))
  assert.equal((await call('DELETE', `/v1/auth/agent-grants/${grant.id}`)).status, 200)
  assert.equal((await call('POST', '/mcp?toolsets=all', { token: ref.json.access_token, body: { jsonrpc: '2.0', id: 1, method: 'ping' } })).status, 401)
})

test('0.11: OAuth consent chooses datasets per project; a grant cannot name projects or datasets beyond the user\'s', async () => {
  if (!app.admin.datasets(homePid).some((d) => d.name === 'staging')) app.admin.createDataset(homePid, 'staging', 'private')
  const start = async () => {
    const reg = await call('POST', '/oauth/register', { noAuth: true, body: { client_name: 'Per-project', redirect_uris: [REDIRECT] } })
    const { verifier, challenge } = pkce()
    const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: challenge, code_challenge_method: 'S256', state: 's', resource: 'http://cms.test/mcp' })
    const auth = await http.request(`http://cms.test/oauth/authorize?${q}`)
    return { clientId: reg.json.client_id, verifier, req: new URL(auth.headers.get('location')!, 'http://cms.test').searchParams.get('request')! }
  }
  const { clientId, verifier, req } = await start()
  const info = await call('GET', `/v1/oauth/requests/${encodeURIComponent(req)}`)
  assert.deepEqual(info.json.projects.find((p: any) => p.id === homePid).datasets.map((d: any) => d.name).sort(), ['production', 'staging'])
  const approve = (body: Record<string, unknown>) => call('POST', `/v1/oauth/requests/${encodeURIComponent(req)}/approve`, { body: { currentPassword: 'password1234', permissions: ['content:read'], ...body } })
  // Denials: a project outside the grant, an unknown dataset, an empty list.
  assert.equal((await approve({ projects: [homePid, sitePid], projectDatasets: { prj_nope: ['production'] } })).json.error.code, 'access_denied')
  assert.equal((await approve({ projects: '*', projectDatasets: { [homePid]: ['nope'] } })).json.error.code, 'invalid_request')
  assert.equal((await approve({ projects: '*', projectDatasets: { [homePid]: [] } })).json.error.code, 'invalid_request')
  const ap = await approve({ projects: '*', projectDatasets: { [homePid]: ['production'] } })
  assert.equal(ap.status, 200, JSON.stringify(ap.json))
  const code = new URL(ap.json.redirectTo).searchParams.get('code')!
  const tok = await call('POST', '/oauth/token', { noAuth: true, form: { grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: clientId, resource: 'http://cms.test/mcp' } })
  assert.equal(tok.status, 200, JSON.stringify(tok.json))
  const access = tok.json.access_token
  // The home project is limited to production; the other project keeps every dataset.
  assert.equal((await tool(access, 'query', { project: homePid, dataset: 'staging', query: 'count(*)' })).ok, false)
  assert.equal(typeof (await ok(access, 'query', { project: homePid, dataset: 'production', query: 'count(*)' })).result, 'number')
  assert.equal(typeof (await ok(access, 'query', { project: sitePid, query: 'count(*)' })).result, 'number')
  const grant = (await call('GET', '/v1/auth/agent-access')).json.tokens.find((t: any) => t.oauth?.client === 'Per-project')
  assert.deepEqual(grant.projectDatasets, { [homePid]: ['production'] })
})
