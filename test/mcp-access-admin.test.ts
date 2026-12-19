// 0.121 (workstream D): access and administration over MCP with every kind of credential. get_project_context is a
// start, not a catalog; a credential without a project is told what it can do; get_settings without a section stays
// small; one activity tool per log (project, organization, instance); one resolver names the author of a write.
import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { authorLabels } from '../src/identity/author-label.ts'
import { forbiddenHint } from '../src/lib/errors.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const pid = h.pid
const oid = h.app.project(pid).organizationId

let id = 0
const rpc = async (token: string, method: string, params?: unknown, toolsets = 'all') =>
  (await h.call('POST', `/mcp?toolsets=${toolsets}`, { token, body: { jsonrpc: '2.0', id: ++id, method, ...(params ? { params } : {}) } })).json
const tool = async (token: string, name: string, args: Record<string, unknown> = {}, toolsets = 'all') => {
  const r = await rpc(token, 'tools/call', { name, arguments: args }, toolsets)
  if (r.error) return { ok: false, data: r.error.data ?? r.error, unknown: r.error.code === -32602, chars: 0 }
  const text = r.result.content[0].text as string
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !r.result.isError, data: r.result.isError ? data.error : data, unknown: false, chars: text.length }
}

const roleToken = async (role: string) => (await h.call('POST', `/v1/projects/${pid}/tokens`, { body: { label: role, role, currentPassword: 'owner-password-1' } })).json.secret as string
const admin = await roleToken('admin')
const viewer = await roleToken('viewer')
const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'Ops agent' } })).json.secret as string
const narrow = (await h.call('POST', '/v1/auth/agent-tokens', { body: { label: 'One project agent', organizations: [{ id: oid, projects: [pid] }], permissions: ['content:read', 'content:write'] } })).json
const orgAdmin = (await h.call('POST', `/v1/organizations/${oid}/tokens`, { body: { label: 'Org admin', role: 'administrator', currentPassword: 'owner-password-1' } })).json.secret as string
const ops = (await h.call('POST', '/v1/instance/tokens', { body: { scope: 'ops', expiresInDays: 30, label: 'Ops', currentPassword: 'owner-password-1' } })).json.secret as string

async function oauth(approve: Record<string, unknown>): Promise<string> {
  const REDIRECT = 'http://localhost:55830/callback'
  const reg = await h.call('POST', '/oauth/register', { anonymous: true, body: { client_name: 'Test client', redirect_uris: [REDIRECT], token_endpoint_auth_method: 'none' } })
  const verifier = randomBytes(32).toString('base64url')
  const q = new URLSearchParams({ response_type: 'code', client_id: reg.json.client_id, redirect_uri: REDIRECT, code_challenge: createHash('sha256').update(verifier).digest('base64url'), code_challenge_method: 'S256', state: 's',
    scope: 'content:read content:write content:publish schema:write admin', resource: 'http://cms.test/mcp' })
  const a = await h.call('GET', `/oauth/authorize?${q}`, { anonymous: true })
  const request = new URL(a.headers.get('location')!, 'http://cms.test').searchParams.get('request')!
  const ok = await h.call('POST', `/v1/oauth/requests/${encodeURIComponent(request)}/approve`, { body: { ...approve, currentPassword: 'owner-password-1' } })
  assert.equal(ok.status, 200, ok.text)
  const code = new URL(ok.json.redirectTo).searchParams.get('code')!
  const t = await h.call('POST', '/oauth/token', { anonymous: true, raw: new URLSearchParams({ grant_type: 'authorization_code', code, code_verifier: verifier, redirect_uri: REDIRECT, client_id: reg.json.client_id, resource: 'http://cms.test/mcp' }).toString(),
    headers: { 'content-type': 'application/x-www-form-urlencoded' } })
  assert.equal(t.status, 200, t.text)
  return t.json.access_token
}

test('get_project_context is a start: counts per toolset, the setup progress, the token role; names and the checklist on request', async () => {
  const ctx = await tool(admin, 'get_project_context', {}, 'core')
  assert.equal(ctx.ok, true, JSON.stringify(ctx.data))
  assert.equal(ctx.data.role, 'admin', 'a project token reports its role')
  assert.ok(!('enabled' in ctx.data.tools) && !('credential' in ctx.data) && !('policy' in ctx.data), 'what tools/list and whoami say is not repeated')
  assert.ok(ctx.data.tools.loaded.includes('get_schema'))
  const media = ctx.data.toolsets.available.find((t: any) => t.name === 'media')
  assert.ok(media && media.count > 0 && !('tools' in media), JSON.stringify(ctx.data.toolsets.available))
  assert.ok(ctx.data.toolsets.available.every((t: any) => !ctx.data.tools.loaded.includes(t.name)))
  assert.deepEqual(Object.keys(ctx.data.setup).sort(), ['complete', 'done', 'next', 'open', 'total'])
  assert.ok(Array.isArray(ctx.data.modules.on) && Array.isArray(ctx.data.modules.off))
  assert.ok(ctx.chars < 12_000, `small (${ctx.chars} characters)`)
  const full = await tool(admin, 'get_project_context', { tools: true, setup: true }, 'core')
  assert.ok(full.data.toolsets.available.find((t: any) => t.name === 'media').tools.includes('get_asset'))
  assert.ok(Array.isArray(full.data.setup.items))
  assert.equal((await tool(admin, 'get_project_context', { setup: false }, 'core')).data.setup, undefined)
  // whoami reports the token's role too.
  assert.equal((await tool(admin, 'whoami', {}, 'core')).data.projects[0].role, 'admin')
  // A viewer gets the same shape for what it may do; a write-only token reads nothing (denial).
  assert.equal((await tool(viewer, 'get_project_context', {}, 'core')).data.role, 'viewer')
  const writeOnly = await h.token(['content:create'], { types: { write: ['note'] } }).catch(() => null)
  if (writeOnly) assert.equal((await tool(writeOnly, 'get_project_context', {}, 'core')).ok, false)
})

test('a connection that started without a project: a project tool says how to get one; after create_project the tools answer at once', async () => {
  const empty = (await h.call('POST', '/v1/organizations', { body: { name: 'Empty' } })).json
  const emptyId = empty.organization?.id ?? empty.id
  const t = await oauth({ organizations: [{ id: emptyId }], permissions: ['content:read', 'content:write', 'content:publish', 'schema:write', 'admin'] })
  const init = await rpc(t, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 't', version: '1' } }, 'core')
  assert.match(init.result.instructions, /no project yet.*get_project_context/s)
  const before = await tool(t, 'get_project_context', {}, 'core')
  assert.equal(before.unknown, true)
  assert.match(before.data.hint, /reaches no project yet.*create_project/)
  const made = await tool(t, 'create_project', { name: 'First', organizationId: emptyId }, 'core')
  assert.equal(made.ok, true, JSON.stringify(made.data))
  assert.deepEqual(Object.keys(made.data.project).sort(), ['defaultDataset', 'id', 'name', 'organizationId', 'schemaOwner'], 'the new project, not its whole settings')
  assert.match(made.data.hint, /get_project_context/)
  // The client still has its first tools/list and instructions; the project tools answer by name.
  const ctx = await tool(t, 'get_project_context', {}, 'core')
  assert.equal(ctx.ok, true, JSON.stringify(ctx.data))
  assert.equal(ctx.data.project.id, made.data.project.id)
})

test('get_settings without a section stays small: larger sections come as their keys, by section in full', async () => {
  const all = await tool(admin, 'get_settings')
  assert.equal(all.ok, true, JSON.stringify(all.data))
  const omitted = Object.entries(all.data).filter(([, v]: [string, any]) => v && v.omitted)
  for (const [, v] of omitted as [string, any][]) assert.ok(v.chars > 2_000 && Array.isArray(v.keys))
  if (omitted.length) assert.match(all.data.hint, /get_settings \{ section:/)
  for (const [n] of omitted) assert.equal((await tool(admin, 'get_settings', { section: n })).ok, true, n)
  assert.ok(Object.values(all.data).every((v: any) => typeof v === 'string' || JSON.stringify(v).length <= 2_000 || v.omitted))
})

test('TES-856: tokens are changed by a person in the Studio; agents list them (list_tokens { id }) and the token tools do not exist', async () => {
  const names = ((await rpc(admin, 'tools/list')).result.tools as { name: string }[]).map((t) => t.name)
  assert.ok(names.includes('list_tokens'))
  for (const gone of ['create_token', 'update_token', 'revoke_token']) {
    assert.ok(!names.includes(gone), `${gone} is not listed`)
    const r = await rpc(admin, 'tools/call', { name: gone, arguments: { label: 'Website', role: 'viewer' } })
    assert.equal(r.error?.data?.code, 'unknown_tool', JSON.stringify(r))
  }
  // A person creates and changes the token.
  const made = await h.call('POST', `/v1/projects/${pid}/tokens`, { body: { label: 'Website', role: 'viewer', currentPassword: 'owner-password-1' } })
  assert.equal(made.status, 201, made.text)
  const tid = made.json.token.id
  const up = await h.call('PATCH', `/v1/projects/${pid}/tokens/${tid}`, { body: { rateLimit: 120, currentPassword: 'owner-password-1' } })
  assert.equal(up.status, 200, up.text)
  const listed = await tool(admin, 'list_tokens', { id: tid })
  assert.equal(listed.ok, true, JSON.stringify(listed.data))
  assert.equal(listed.data.token.id, tid)
  assert.equal(listed.data.token.rateLimit, 120)
  // The agent's change of the route is refused with the Studio address; a viewer's is refused too.
  for (const who of [admin, viewer]) {
    const denied = await h.call('PATCH', `/v1/projects/${pid}/tokens/${tid}`, { token: who, body: { rateLimit: 1 } })
    assert.equal(denied.status, 403, denied.text)
    assert.equal(denied.json.error.code, 'studio_only')
    assert.match(denied.json.error.details.url, /\/settings\/api\/tokens$/)
  }
  assert.equal((await tool(admin, 'list_tokens', { id: tid })).data.token.rateLimit, 120, 'unchanged')
})

test('one activity tool per log: project, organization and instance by scope; each credential reaches only its own', async () => {
  assert.equal((await tool(admin, 'list_instance_activity')).unknown, true, 'list_instance_activity is gone: list_activity { scope: "instance" }')
  assert.equal((await tool(admin, 'list_activity', { pageSize: 2 })).ok, true)
  const org = await tool(orgAdmin, 'list_activity', { scope: 'organization', pageSize: 2 })
  assert.equal(org.ok, true, JSON.stringify(org.data))
  assert.ok(org.data.events.length <= 2)
  const inst = await tool(pat, 'list_activity', { scope: 'instance', pageSize: 1, filters: { project: '(none)' } })
  assert.equal(inst.ok, true, JSON.stringify(inst.data))
  assert.ok(inst.data.events.every((e: any) => !e.projectId))
  const ev = await tool(pat, 'get_activity_event', { scope: 'instance', id: inst.data.events[0].id })
  assert.equal(ev.ok, true, JSON.stringify(ev.data))
  assert.equal(inst.data.exportUrl.startsWith('http://cms.test/v1/instance/activity/export'), true)
  assert.equal((await tool(pat, 'export_activity', { scope: 'instance' })).unknown, true, 'export_activity is gone: list_activity answers exportUrl')
  // Denials: a project token outside its project, an organization token at the instance, a viewer without activity:read.
  for (const [who, args] of [[admin, { scope: 'organization' }], [admin, { scope: 'instance' }], [orgAdmin, { scope: 'instance' }], [viewer, {}]] as const) {
    const r = await tool(who, 'list_activity', args)
    assert.equal(r.ok, false, JSON.stringify(args))
    assert.equal(r.data.code, 'forbidden')
  }
  assert.equal((await tool(pat, 'list_activity', { scope: 'instance', document: 'x' })).data.code, 'bad_request', 'one document\'s activity is a project read')
  // The ops instance token reads no activity log, and the hint says why (not "ask a project admin").
  const o = await tool(ops, 'list_activity', { scope: 'instance' })
  assert.equal(o.data.code, 'forbidden')
  assert.match(o.data.hint, /instance admin/)
  assert.doesNotMatch(o.data.hint, /project admin/)
})

test('an agent credential without admin does not read the organization\'s activity log (any path)', async () => {
  const viaTool = await tool(narrow.secret, 'list_activity', { scope: 'organization', organizationId: oid })
  assert.equal(viaTool.ok, false)
  assert.equal(viaTool.data.code, 'forbidden')
  const viaApi = await tool(narrow.secret, 'call_api', { project: pid, method: 'GET', path: `/v1/organizations/${oid}/activity` })
  assert.equal(viaApi.ok, false)
  // Its own project log needs activity:read, which it does not have either.
  assert.equal((await tool(narrow.secret, 'list_activity', { project: pid })).data.code, 'forbidden')
})

test('get_instance_status: an ops token reads its parts and is told which parts need an instance admin', async () => {
  const r = await tool(ops, 'get_instance_status', {})
  assert.equal(r.ok, true, JSON.stringify(r.data))
  assert.ok(r.data.health && !r.data.health.error)
  assert.equal(r.data.setup.error, 'forbidden')
  assert.match(r.data.setup.hint, /ops instance token reads health/)
  const one = await tool(ops, 'get_instance_status', { part: 'storage' })
  assert.equal(one.ok, false)
  assert.match(one.data.hint, /instance admin/)
  // TES-875: a project token has no instance tools; the tool exists, so it hears why (tool_not_granted), not unknown_tool.
  const noInstance = await tool(admin, 'get_instance_status')
  assert.equal(noInstance.data.code, 'tool_not_granted', JSON.stringify(noInstance.data))
  assert.match(noInstance.data.message, /instance tools need/)
})

test('one author resolver: members, project tokens, personal agent credentials, the server; never a raw credential id', async () => {
  const label = authorLabels(h.app, pid, { email: true })
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  assert.equal(label(owner.id).kind, 'user')
  assert.equal(authorLabels(h.app, pid)(owner.id).name, owner.name || 'A member', 'no email unless the caller shows emails')
  assert.equal(label(narrow.token.id).name, 'One project agent')
  assert.equal(label('pat_gone').name, 'Deleted connection')
  assert.equal(label('tok_gone').name, 'Deleted token')
  assert.equal(label('usr_gone').name, 'Deleted user')
  assert.equal(label('system').name, 'Separe')
  assert.equal(label(null).kind, 'system')
  // A write by a personal agent token: the dataset's last write and the Structure name it.
  const w = await tool(narrow.secret, 'create_document', { project: pid, type: 'note', attributes: { title: 'By an agent' } })
  if (w.ok) {
    const detail = await h.call('GET', `/v1/projects/${pid}/datasets/production`)
    assert.equal(detail.json.lastWrite.author.name, 'One project agent')
  }
})

test('get_organization is the one organization read: quotas and usage, the home with overview: true', async () => {
  const g = await tool(orgAdmin, 'get_organization')
  assert.equal(g.ok, true, JSON.stringify(g.data))
  assert.ok('quotas' in g.data.organization && typeof g.data.usage.projects === 'number')
  const home = await tool(orgAdmin, 'get_organization', { overview: true })
  assert.equal(home.ok, true, JSON.stringify(home.data))
  assert.ok(home.data.projects && home.data.can)
  assert.match(home.data.activity.hint, /list_activity/)
  for (const gone of ['get_organization_overview', 'get_organization_usage']) assert.equal((await tool(orgAdmin, gone)).unknown, true, gone)
  assert.equal((await h.call('GET', `/v1/organizations/${oid}/usage`)).status, 404, 'the usage route is gone: GET /v1/organizations/:oid has it')
  const noOrg = await tool(admin, 'get_organization')
  assert.equal(noOrg.data.code, 'tool_not_granted', 'a project token has no organization tools (TES-875: and hears why)')
  assert.match(noOrg.data.message, /organization tools need/)
})

test('forbidden hints: instance rights are not a project admin\'s to grant', () => {
  assert.match(forbiddenHint('instance:admin'), /instance admin/)
  assert.doesNotMatch(forbiddenHint('instance:admin'), /project admin/)
})

// ------------------------------------------------------------------------------------------------ round 2 (the audit)
test('CON-1: no tool declares "project" (the router takes it); a tool\'s project filter is projectId and reaches the route', async () => {
  const listed = (await rpc(pat, 'tools/list')).result.tools as { name: string; inputSchema: { properties?: Record<string, unknown> } }[]
  for (const n of ['get_server_backups']) assert.ok('projectId' in (listed.find((t) => t.name === n)!.inputSchema.properties ?? {}), n)
  const hist = await tool(pat, 'get_server_backups', { part: 'history', projectId: 'zzzzzzzz' })
  assert.equal(hist.ok, true, JSON.stringify(hist.data))
  assert.equal(hist.data.total, 0, 'the filter reached the route')
  assert.equal((await tool(pat, 'get_server_backups', { projectId: pid })).data.code, 'bad_request', 'filters go with part history')
})

test('a default hint on every not_found, and confirm: true is accepted by a tool that needs none', async () => {
  const r = await h.call('GET', `/v1/instance/users/usr_nope`)
  assert.equal(r.json.error.code, 'not_found')
  assert.ok(r.json.error.hint, JSON.stringify(r.json))
  const frozen = await tool(admin, 'update_dataset', { dataset: 'production', frozen: true, dryRun: true, confirm: true })
  assert.equal(frozen.ok, true, JSON.stringify(frozen.data))
})

test('FAM-8: update_dataset creates and changes a dataset; deleting one is a person\'s, in the Studio (delete_dataset does not exist)', async () => {
  const dry = await tool(admin, 'update_dataset', { create: 'staging2', visibility: 'private', dryRun: true })
  assert.deepEqual([dry.data.dryRun, dry.data.create, dry.data.visibility], [true, 'staging2', 'private'])
  assert.equal(h.app.admin.dataset(pid, 'staging2'), undefined)
  const made = await tool(admin, 'update_dataset', { create: 'staging2', visibility: 'private', frozen: true, note: 'Review' })
  assert.equal(made.ok, true, JSON.stringify(made.data))
  assert.equal(h.app.admin.dataset(pid, 'staging2')!.visibility, 'private')
  assert.ok(h.app.admin.dataset(pid, 'staging2')!.frozen)
  assert.equal((await tool(admin, 'update_dataset', { create: 'staging2' })).data.code, 'dataset_exists')
  assert.equal((await tool(admin, 'update_dataset', { dataset: 'staging2', frozen: false })).ok, true)
  assert.equal((await tool(viewer, 'update_dataset', { dataset: 'staging2', frozen: true })).data.code, 'forbidden')
  assert.equal((await tool(admin, 'update_dataset', { dataset: 'staging2' })).data.code, 'invalid_arguments')
  assert.equal((await tool(admin, 'delete_dataset', { dataset: 'staging2', confirm: true })).data.code, 'unknown_tool')
  const agentDelete = await h.call('DELETE', `/v1/projects/${pid}/datasets/staging2?confirm=staging2`, { token: admin })
  assert.equal(agentDelete.status, 403, agentDelete.text)
  assert.equal(agentDelete.json.error.code, 'studio_only')
  assert.match(agentDelete.json.error.details.url, /\/settings\/data\/datasets$/)
  assert.ok(h.app.admin.dataset(pid, 'staging2'), 'the dataset is still there')
  // A person deletes it: a dry run first, then with the confirmation.
  const wouldDelete = await h.call('DELETE', `/v1/projects/${pid}/datasets/staging2?dryRun=true`)
  assert.ok(wouldDelete.json.wouldDelete, wouldDelete.text)
  assert.equal((await h.call('DELETE', `/v1/projects/${pid}/datasets/staging2`)).status, 400, 'no delete without ?confirm')
  assert.equal((await h.call('DELETE', `/v1/projects/${pid}/datasets/staging2?confirm=staging2`)).status, 200)
  assert.equal(h.app.admin.dataset(pid, 'staging2'), undefined)
  assert.equal((await tool(admin, 'set_dataset_frozen', { frozen: true })).unknown, true, 'set_dataset_frozen is gone')
})

test('FAM-9: one set of member and role reads for the project and its organization; members and roles change in the Studio', async () => {
  // A person makes the role; agents read it (list_roles) and cannot change it (the tools do not exist, the routes say studio_only).
  const made = await h.call('POST', `/v1/projects/${pid}/roles`, { body: { name: 'Proofreader', permissions: ['content:read', 'content:write'] } })
  assert.equal(made.status, 201, made.text)
  const roleId = made.json.role.id
  assert.ok((await tool(admin, 'list_roles')).data.roles.some((r: any) => r.id === roleId))
  for (const who of [admin, viewer]) {
    const r = await h.call('POST', `/v1/projects/${pid}/roles`, { token: who, body: { name: 'Nope', permissions: ['content:read'] } })
    assert.equal(r.status, 403, r.text)
    assert.equal(r.json.error.code, 'studio_only')
  }
  const del = await h.call('DELETE', `/v1/projects/${pid}/roles/${roleId}`, { token: admin })
  assert.equal(del.json.error?.code, 'studio_only', del.text)
  assert.equal((await h.call('DELETE', `/v1/projects/${pid}/roles/${roleId}`)).status, 200, 'a person deletes it')
  assert.ok(!(await tool(admin, 'list_roles')).data.roles.some((r: any) => r.id === roleId))
  const orgMembers = await tool(orgAdmin, 'list_members', { scope: 'organization' })
  assert.equal(orgMembers.ok, true, JSON.stringify(orgMembers.data))
  assert.ok(Array.isArray(orgMembers.data.members))
  assert.equal((await tool(admin, 'list_members', { scope: 'organization' })).data.code, 'forbidden', 'a project token reaches no organization')
  for (const gone of ['upsert_role', 'delete_role', 'update_members', 'invite_members', 'set_user_role']) assert.equal((await tool(admin, gone)).data.code, 'unknown_tool', gone)
  for (const gone of ['invite_organization_member', 'update_organization_members', 'list_org_roles', 'upsert_org_role', 'delete_org_role', 'update_members', 'upsert_role']) assert.equal((await tool(orgAdmin, gone)).data.code, 'unknown_tool', gone)
})

test('TOOL-3, DUP-6: describe_api lists groups, filters routes and describes one route; the guide is llms.txt', async () => {
  const groups = await tool(admin, 'describe_api')
  assert.ok(groups.data.routes > 50 && groups.data.groups['admin.integrations'] > 0, JSON.stringify(groups.data).slice(0, 300))
  assert.ok(groups.chars < 3_000)
  const cors = await tool(admin, 'describe_api', { route: `POST /v1/projects/${pid}/cors` })
  assert.equal(cors.ok, true, JSON.stringify(cors.data))
  assert.match(cors.data.body, /origin/)
  assert.ok(cors.data.example && cors.data.docs.path.startsWith('reference/http-api/'), JSON.stringify(cors.data.docs))
  assert.equal((await tool(admin, 'describe_api', { route: 'POST /v1/projects/:pid/snapshots/:id/restore' })).data.confirm, true)
  assert.equal((await tool(admin, 'describe_api', { route: 'GET /v1/projects/:pid/nope' })).data.code, 'not_found')
  assert.equal((await tool(admin, 'describe_api', { route: 'nonsense' })).data.code, 'invalid_arguments')
  assert.equal((await tool(admin, 'describe_api', { routes: true })).data.code, 'invalid_arguments', 'routes: true is gone')
})

test('TOOL-4: the cors settings section adds, replaces and previews origins (approval tier: held until a person approves); a viewer cannot', async () => {
  const origins = async () => (await tool(admin, 'get_settings', { section: 'cors' })).data.origins.map((o: any) => o.origin).sort()
  /** TES-856: CORS is approval tier: the call waits in Tasks, the owner approves it, then it runs. */
  const approved = async (args: Record<string, unknown>) => {
    const held = await tool(admin, 'update_settings', args)
    assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
    const yes = await h.call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })
    assert.equal(yes.status, 200, yes.text)
    assert.equal(yes.json.results?.[0]?.ok ?? true, true, yes.text)
    return yes.json
  }
  const dry = await tool(admin, 'update_settings', { section: 'cors', value: { origins: [{ origin: 'https://www.example.com' }] }, dryRun: true })
  assert.deepEqual(dry.data.add, [{ origin: 'https://www.example.com', allowCredentials: false }], 'a dry run answers at once')
  const both = { section: 'cors', value: { origins: [{ origin: 'https://www.example.com' }, { origin: 'https://preview.example.com', allowCredentials: true }] } }
  const held = await tool(admin, 'update_settings', both)
  assert.equal(held.data.status, 'approval_required', JSON.stringify(held.data))
  assert.deepEqual(await origins(), [], 'nothing changes before a person approves')
  assert.equal((await h.call('POST', `/v1/projects/${pid}/tasks/decide`, { body: { ids: [`call:${held.data.approval.id}`], decision: 'approve' } })).status, 200)
  assert.deepEqual(await origins(), ['https://preview.example.com', 'https://www.example.com'])
  await approved({ section: 'cors', value: { origins: [{ origin: 'https://www.example.com' }] }, mode: 'replace' })
  assert.deepEqual((await tool(admin, 'get_settings', { section: 'cors' })).data.origins.map((o: any) => ({ origin: o.origin, allowCredentials: o.allowCredentials })), [{ origin: 'https://www.example.com', allowCredentials: false }])
  assert.equal((await tool(viewer, 'get_settings', { section: 'cors' })).data.code, 'forbidden')
  const denied = await tool(viewer, 'update_settings', { section: 'cors', value: { origins: [{ origin: 'https://evil.example' }] } })
  assert.equal(denied.ok, false, 'a viewer\'s call is refused, not held')
  assert.equal(denied.data.code, 'forbidden', JSON.stringify(denied.data))
})

test('TOOL-2: call_api reaches the project\'s saved views, dashboards and plugin routes, never another project\'s', async () => {
  const views = await tool(admin, 'call_api', { path: '/v1/views/activity', query: { scope: `project:${pid}` } })
  assert.equal(views.ok, true, JSON.stringify(views.data))
  assert.equal((await tool(admin, 'call_api', { path: '/v1/views/activity', query: { scope: 'project:zzzzzzzz' } })).data.code, 'project_not_allowed')
  assert.equal((await tool(admin, 'call_api', { path: '/v1/views/activity' })).data.code, 'path_not_allowed')
  assert.equal((await tool(admin, 'call_api', { path: `/plugins/seo/zzzzzzzz/x` })).data.code, 'project_not_allowed')
})

test('HTTP-2: one archive route with { archived }; /unarchive is gone', async () => {
  const p2 = (await h.call('POST', '/v1/projects', { body: { name: 'Archive me', organizationId: oid } })).json.project.id
  assert.equal((await h.call('POST', `/v1/projects/${p2}/archive`, { body: {} })).json.changed, true)
  assert.ok(h.app.project(p2).archivedAt)
  assert.equal((await h.call('POST', `/v1/projects/${p2}/unarchive`, { body: {} })).status, 404)
  assert.equal((await h.call('POST', `/v1/projects/${p2}/archive`, { body: { archived: false } })).json.changed, true)
  assert.ok(!h.app.project(p2).archivedAt)
  assert.equal((await h.call('POST', `/v1/projects/${p2}/archive`, { body: { archived: 'no' } })).status, 400)
})

test('CON-7: get_settings names every section of every scope; DUP-1: no firewall section', async () => {
  const { SECTION_LIST } = await import('../src/mcp/tools/settings.ts')
  const desc = ((await rpc(admin, 'tools/list')).result.tools as any[]).find((t) => t.name === 'get_settings').description as string
  assert.ok(desc.includes(SECTION_LIST))
  for (const n of ['retention', 'dashboard', 'clientDetails', 'cors']) assert.ok(SECTION_LIST.includes(n), n)
  assert.ok(!/\bfirewall\b/.test(SECTION_LIST), 'the firewall is get_firewall')
})

test('CON-5: routes and MCP add no new error without a hint (a ratchet: the count only goes down)', async () => {
  const { readdirSync, readFileSync } = await import('node:fs')
  let missing = 0
  for (const dir of ['src/server/routes', 'src/mcp', 'src/mcp/tools']) {
    for (const f of readdirSync(new URL(`../${dir}/`, import.meta.url)).filter((x) => x.endsWith('.ts'))) {
      for (const line of readFileSync(new URL(`../${dir}/${f}`, import.meta.url), 'utf8').split('\n')) if (line.includes('new SepareError(') && !line.includes('hint')) missing++
    }
  }
  assert.ok(missing <= HINTLESS_MAX, `${missing} SepareErrors without a hint on their line (at most ${HINTLESS_MAX}); add a hint, or lower HINTLESS_MAX when you fix some`)
})
/** CON-5: lines constructing a SepareError without a hint in src/server/routes and src/mcp (2026-12-02). Only lower it. */
const HINTLESS_MAX = 155

test('modules: requires is enforced; a module whose required module is off is off, and the answer names it', async () => {
  const { moduleEnabled, moduleStates, moduleOff, setModuleDefaults, DEFAULT_ON } = await import('../src/modules.ts')
  const before = [...DEFAULT_ON]
  try {
    await h.call('PATCH', `/v1/instance/modules`, { body: { modules: { ai: false, agents: true } } })
    assert.equal(moduleEnabled(h.app, 'ai', pid), false, 'ai is off')
    {
      assert.equal(moduleEnabled(h.app, 'agents', pid), false, 'agents needs ai')
      assert.equal(moduleStates(h.app, pid).find((m) => m.name === 'agents')!.missing, 'ai')
      const e = moduleOff(h.app, 'agents', pid)
      assert.equal(e.code, 'module_disabled')
      assert.match(e.hint ?? '', /AI module on/)
    }
  } finally {
    await h.call('PATCH', `/v1/instance/modules`, { body: { modules: { ai: null, agents: null } } })
    setModuleDefaults(before)
  }
})
