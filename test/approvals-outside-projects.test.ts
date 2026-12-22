// TES-694 (0.122): approvals without a project. A server without projects (a fresh install): an agent whose
// connection asks before admin changes holds its call at the instance or at the organization, the administrators of
// that level get an email and decide it in Needs you of the Studio (the routes here), the agent follows it with
// list_tasks { scope }.
// Denials: people who do not administer the level, agents deciding (also their own call), outsiders, anonymous callers,
// a connection limited to some projects; and approval_unavailable when nobody could ever decide.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { MemoryTransport } from '../src/email/mailer.ts'
import { agents } from '../src/agent/index.ts'
import { viewerOf } from '../src/agent/approvals.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-approvals-outside-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-apr'
const http = createHttpApp(app)
const mail = new MemoryTransport()
app.identity.mailer.transport = mail
after(() => rmSync(dir, { recursive: true, force: true }))

type Auth = { token?: string; cookie?: string; csrf?: string }
async function call(method: string, path: string, auth: Auth = {}, body?: unknown) {
  const headers: Record<string, string> = {}
  if (auth.token) headers.authorization = `Bearer ${auth.token}`
  if (auth.cookie) { headers.cookie = auth.cookie; if (auth.csrf) headers['x-csrf-token'] = auth.csrf }
  if (body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: body !== undefined ? JSON.stringify(body) : undefined })
  const text = await res.text()
  let json: any
  try { json = JSON.parse(text) } catch { json = undefined }
  return { status: res.status, json, text }
}
async function login(email: string, password: string): Promise<Auth> {
  const res = await http.request('http://cms.test/v1/auth/login', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email, password }) })
  const json = await res.json() as any
  return { cookie: res.headers.get('set-cookie')?.split(';')[0] ?? '', csrf: json.csrfToken }
}
async function tool(token: string, name: string, args: Record<string, unknown> = {}) {
  const r = await call('POST', '/mcp', { token }, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  const res = r.json?.result
  const data = res?.content?.[0]?.text ? JSON.parse(res.content[0].text) : null
  return { ok: !!res && !res.isError, data, error: res?.isError ? data?.error ?? data : r.json?.error ?? null, raw: r.json }
}
const listed = async (token: string) => ((await call('POST', '/mcp', { token }, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).json.result.tools as { name: string; annotations: Record<string, boolean>; title?: string }[])
const settle = () => new Promise((r) => setTimeout(r, 30))
const sentTo = (addr: string) => mail.sent.filter((m) => [m.to].flat().includes(addr) && m.tag === 'tasks.approval.agent')
const ASK = { requireApproval: ['writes'] }

let owner: Auth
let olga: Auth // administrator of Acme
let mia: Auth // member of Acme
let acme = ''
let ownerAgent = ''
let olgaAgent = ''
let olgaUserId = ''

test('setup: a server without projects, an organization with an administrator and a member', async () => {
  const s = await call('POST', '/v1/auth/setup', {}, { setupToken: 'setup-apr', email: 'owner@apr.test', password: 'owner-password-1' })
  assert.ok(s.status < 300, s.text)
  assert.equal(app.admin.listProjects().length, 0)
  owner = await login('owner@apr.test', 'owner-password-1')
  const { hashPassword } = await import('../src/auth/password.ts')
  acme = app.identity.orgs.create({ name: 'Acme', slug: 'acme' }).id
  const o = app.admin.createUser({ email: 'olga@apr.test', name: 'Olga', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const m = app.admin.createUser({ email: 'mia@apr.test', name: 'Mia', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  app.identity.orgs.setMember(acme, o.id, 'administrator')
  app.identity.orgs.setMember(acme, m.id, 'member')
  olgaUserId = o.id
  olga = await login('olga@apr.test', 'member-password-1')
  mia = await login('mia@apr.test', 'member-password-1')
  const ownerId = app.admin.userByEmail('owner@apr.test')!.id
  ownerAgent = agents(app).credentials.createPersonal({ userId: ownerId, label: 'Laptop', scope: 'instance', policy: ASK }).secret
  olgaAgent = agents(app).credentials.createPersonal({ userId: o.id, label: 'Olga agent', scope: 'organizations', organizations: [{ organizationId: acme }], policy: ASK }).secret
})

let held = ''
test('an instance-level call waits in Needs you, with the email to the instance admins', async () => {
  const names = (await listed(ownerAgent)).map((t) => t.name)
  assert.ok(names.includes('list_tasks'), 'listed on the default URL without projects')
  const r = await tool(ownerAgent, 'create_organization', { name: 'Beta' })
  assert.equal(r.ok, true, JSON.stringify(r.raw))
  assert.equal(r.data.status, 'approval_required')
  assert.equal(r.data.approval.scope, 'instance')
  assert.equal(r.data.approval.url, `http://cms.test/admin/inbox?task=${encodeURIComponent(`call:${r.data.approval.id}`)}`)
  assert.match(r.data.message, /Inbox › Needs you/)
  assert.match(r.data.hint, /list_tasks \{ scope: "instance", id: "call:apr_/)
  held = `call:${r.data.approval.id}`
  assert.ok(!app.identity.orgs.bySlug('beta'), 'nothing ran')
  await settle()
  const m = sentTo('owner@apr.test')
  assert.equal(m.length, 1)
  assert.match(m[0].subject, /^Approval waiting: Create an organization · Server admin$/)
  assert.doesNotMatch(m[0].text, /Beta/, 'the email never quotes the arguments')
  assert.equal(sentTo('olga@apr.test').length, 0, 'not an instance admin')
})

test('the agent follows its own request; it cannot approve or reject it', async () => {
  const mine = await tool(ownerAgent, 'list_tasks', { scope: 'instance' })
  assert.deepEqual(mine.data.tasks.map((a: { id: string }) => a.id), [held])
  assert.equal(mine.data.tasks[0].canDecide, false)
  for (const decision of ['approve', 'reject']) {
    const d = await tool(ownerAgent, 'decide_task', { id: held, decision })
    assert.equal(d.ok, false)
    assert.equal(d.error.code, 'human_required', JSON.stringify(d.raw))
  }
  const other = await tool(olgaAgent, 'list_tasks', { id: held })
  assert.equal(other.error.code, 'not_found', 'another agent does not see it')
})

test('people: only instance admins see and decide what waits at the server', async () => {
  assert.equal((await call('GET', '/v1/inbox/tasks')).status, 401)
  assert.deepEqual((await call('GET', '/v1/inbox/tasks', olga)).json.tasks, [], 'an organization administrator is not an instance admin')
  assert.equal((await call('GET', `/v1/inbox/tasks/${held}`, olga)).status, 404)
  assert.equal((await call('POST', `/v1/inbox/tasks/${held}/decide`, olga, { decision: 'approve' })).status, 404)
  const list = await call('GET', '/v1/inbox/tasks', owner)
  assert.equal(list.status, 200, list.text)
  const a = list.json.tasks.find((x: { id: string }) => x.id === held)
  assert.deepEqual(a.level, { scope: 'instance' })
  assert.equal(a.canDecide, true)
  assert.equal(a.details.preview.title, 'Create an organization')
  assert.equal(list.json.open, 1)
  const done = await call('POST', `/v1/inbox/tasks/${held}/decide`, owner, { decision: 'approve' })
  assert.equal(done.status, 200, done.text)
  assert.equal(done.json.task.status, 'approved')
  assert.ok(app.identity.orgs.bySlug('beta'), 'it ran as the agent')
  assert.equal((await call('POST', `/v1/inbox/tasks/${held}/decide`, owner, { decision: 'reject' })).json.error.code, 'task_closed')
  const seen = await tool(ownerAgent, 'list_tasks', { id: held })
  assert.equal(seen.data.task.status, 'approved')
  assert.ok(seen.data.task.details.result?.organization || seen.data.task.details.result?.id, JSON.stringify(seen.data.task.details.result))
  const ev = app.admin.db.prepare("SELECT target_id, organization_id FROM audit_log WHERE action = 'agent_approval.approved'").all() as { target_id: string }[]
  assert.ok(ev.some((e) => `call:${e.target_id}` === held), 'the decision is in the activity log')
})

let orgHeld = ''
test('an organization call waits in the organization; its administrators (and instance admins) decide it', async () => {
  const r = await tool(olgaAgent, 'create_project', { name: 'Acme site', organizationId: acme })
  assert.equal(r.data?.status, 'approval_required', JSON.stringify(r.raw))
  assert.equal(r.data.approval.scope, 'organization')
  assert.equal(r.data.approval.organization, acme)
  assert.match(r.data.approval.url, /\/admin\/inbox\?task=call%3Aapr_/)
  orgHeld = `call:${r.data.approval.id}`
  assert.equal(app.admin.listProjects().length, 0)
  await settle()
  assert.equal(sentTo('olga@apr.test').length, 1, 'the organization administrator gets the email')
  assert.equal(sentTo('mia@apr.test').length, 0)
  assert.equal(sentTo('owner@apr.test').length, 1, 'instance admins are mailed only when the organization has no administrator')
  // Denials: a member of the organization, a credential of another organization.
  assert.deepEqual((await call('GET', '/v1/inbox/tasks', mia)).json.tasks, [])
  assert.equal((await call('GET', `/v1/inbox/tasks/${orgHeld}`, mia)).status, 404)
  assert.equal((await call('POST', `/v1/inbox/tasks/${orgHeld}/decide`, mia, { decision: 'approve' })).status, 404)
  const beta = app.identity.orgs.bySlug('beta')!.id
  const other = app.identity.orgs.createToken({ organizationId: beta, label: 'Beta bot', role: 'administrator', createdBy: null }).secret
  assert.equal((await call('GET', `/v1/inbox/tasks/${orgHeld}`, { token: other })).status, 404)
  const asOwner = await call('GET', '/v1/inbox/tasks', owner)
  assert.equal(asOwner.json.tasks.find((t: { id: string }) => t.id === orgHeld).canDecide, true, 'an instance admin may decide it too')
  const one = await call('GET', `/v1/inbox/tasks/${orgHeld}`, olga)
  assert.equal(one.status, 200, one.text)
  assert.equal(one.json.task.level.organization.name, 'Acme')
  // TES-791: the preview names the organization; the raw arguments keep its id.
  assert.deepEqual(one.json.task.details.preview.facts, [{ name: 'name', label: 'Name', value: 'Acme site' }, { name: 'organizationId', label: 'Organization', value: 'Acme' }])
  assert.equal(one.json.task.details.args.organizationId, acme)
  const ok = await call('POST', `/v1/inbox/tasks/${orgHeld}/decide`, olga, { decision: 'approve' })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(ok.json.task.status, 'approved', JSON.stringify(ok.json.task.details.result))
  assert.equal(app.admin.listProjects().filter((p) => p.organizationId === acme).length, 1)
})

test('a rejection keeps nothing; the agent withdraws its own request; expired requests close', async () => {
  const a = await tool(olgaAgent, 'create_project', { name: 'Rejected site', organizationId: acme })
  const b = await tool(olgaAgent, 'create_project', { name: 'Withdrawn site', organizationId: acme })
  const c = await tool(olgaAgent, 'create_project', { name: 'Expired site', organizationId: acme })
  for (const x of [a, b, c]) assert.equal(x.data?.status, 'approval_required', JSON.stringify(x.raw))
  const rej = await call('POST', `/v1/inbox/tasks/call:${a.data.approval.id}/decide`, olga, { decision: 'reject', comment: 'Not now' })
  assert.equal(rej.json.task.status, 'rejected')
  // Withdrawing is the agent's own; people reject instead.
  assert.equal((await call('POST', `/v1/inbox/tasks/call:${b.data.approval.id}/decide`, olga, { decision: 'cancel' })).status, 403)
  const w = await tool(olgaAgent, 'decide_task', { id: `call:${b.data.approval.id}`, decision: 'cancel' })
  assert.equal(w.ok, true, JSON.stringify(w.raw))
  assert.equal(w.data.status, 'cancelled')
  app.admin.db.prepare('UPDATE agent_approvals SET expires_at = ? WHERE id = ?').run('2000-01-01T00:00:00.000Z', c.data.approval.id)
  const closed = await call('GET', '/v1/inbox/tasks?status=closed', olga)
  const status = Object.fromEntries(closed.json.tasks.map((x: { id: string; status: string }) => [x.id, x.status]))
  assert.equal(status[`call:${a.data.approval.id}`], 'rejected')
  assert.equal(status[`call:${b.data.approval.id}`], 'cancelled')
  assert.equal(status[`call:${c.data.approval.id}`], 'expired')
  assert.equal(app.admin.listProjects().filter((p) => p.organizationId === acme).length, 1, 'nothing else was created')
  assert.equal((await call('GET', '/v1/inbox/tasks?status=bogus', olga)).status, 400)
})

test('an organization token sees only its own requests and never decides', async () => {
  const { secret } = app.identity.orgs.createToken({ organizationId: acme, label: 'CI', role: 'administrator', createdBy: null, agentPolicy: ASK })
  const r = await tool(secret, 'create_project', { name: 'From CI' })
  assert.equal(r.data?.status, 'approval_required', JSON.stringify(r.raw))
  assert.equal(r.data.approval.scope, 'organization')
  const list = await call('GET', '/v1/inbox/tasks?status=all', { token: secret })
  assert.equal(list.status, 200, list.text)
  assert.deepEqual(list.json.tasks.map((a: { id: string }) => a.id), [`call:${r.data.approval.id}`], 'only its own')
  // Over HTTP a token with a policy writes nothing (TES-528); over MCP it may withdraw, never approve.
  const d = await call('POST', `/v1/inbox/tasks/call:${r.data.approval.id}/decide`, { token: secret }, { decision: 'approve' })
  assert.equal(d.status, 403)
  const viaMcp = await tool(secret, 'decide_task', { id: `call:${r.data.approval.id}`, decision: 'approve' })
  assert.equal(viaMcp.error?.code, 'human_required', JSON.stringify(viaMcp.raw))
  assert.match(viaMcp.error.hint, /Inbox › Needs you/)
  assert.equal((await tool(secret, 'list_tasks', { scope: 'organization' })).data.tasks.length, 1)
  assert.equal((await tool(secret, 'decide_task', { id: `call:${r.data.approval.id}`, decision: 'cancel' })).data.status, 'cancelled')
})

test('a connection limited to some projects reaches nothing outside them', async () => {
  const pid = app.admin.listProjects().find((p) => p.organizationId === acme)!.id
  const { token: pat } = agents(app).credentials.createPersonal({ userId: olgaUserId, label: 'Limited', scope: 'organizations', organizations: [{ organizationId: acme, projects: [pid] }], policy: ASK })
  const user = app.admin.userById(olgaUserId)!
  const p = { kind: 'user' as const, user, agent: { kind: 'token' as const, tokenId: pat.id, label: pat.label, via: 'mcp' }, organizationScope: [acme] }
  assert.throws(() => viewerOf(app, p as never), (e: { status?: number; message?: string }) => e.status === 403 && /limited to some projects/.test(e.message ?? ''))
  // A project token reaches neither level either.
  const t = app.admin.createToken({ projectId: pid, label: 'site', permissions: ['admin'] })
  assert.equal((await call('GET', '/v1/inbox/tasks', { token: t.secret })).status, 403)
  const unknown = await tool(t.secret, 'list_tasks', { scope: 'organization' })
  assert.equal(unknown.error?.code, 'forbidden', JSON.stringify(unknown.raw))
  // Nor does it see or withdraw a call outside projects by its id.
  for (const [name, args] of [['list_tasks', { id: orgHeld }], ['decide_task', { id: orgHeld, decision: 'cancel' }]] as const) assert.equal((await tool(t.secret, name, args)).error?.code, 'forbidden')
})

test('approval_unavailable only when nobody could ever decide', async () => {
  const lonely = app.identity.orgs.create({ name: 'Lonely', slug: 'lonely' }).id
  const { secret } = app.identity.orgs.createToken({ organizationId: lonely, label: 'Bot', role: 'administrator', createdBy: null, agentPolicy: ASK })
  // An organization without administrators still has the instance admins.
  const r = await tool(secret, 'create_project', { name: 'Lonely site' })
  assert.equal(r.data?.status, 'approval_required', JSON.stringify(r.raw))
  // A server without an active instance admin and an organization without administrators: nowhere to wait.
  app.admin.db.prepare('UPDATE users SET is_instance_admin = 0').run()
  try {
    const none = await tool(secret, 'create_project', { name: 'Nobody decides' })
    assert.equal(none.ok, false)
    assert.equal(none.error.code, 'approval_unavailable', JSON.stringify(none.raw))
    assert.ok(none.error.hint)
  } finally {
    app.admin.db.prepare("UPDATE users SET is_instance_admin = 1 WHERE email = 'owner@apr.test'").run()
  }
})

// TES-712: call_api without a project (the scoped variant) reaches the instance and organization routes, and a held call
// waits at that level like the tools it replaces; the decide routes stay people-only through it.
test('call_api: an instance route waits at the instance, an organization route in the organization; without projects it is the scoped variant', async () => {
  const names = (await listed(ownerAgent)).map((t) => t.name)
  assert.ok(names.includes('call_api'), 'listed for an instance admin\'s agent without projects')
  const read = await tool(ownerAgent, 'call_api', { path: '/v1/instance/users', query: { q: 'olga' } })
  assert.equal(read.ok, true, JSON.stringify(read.raw))
  assert.deepEqual(read.data.users?.map((u: { email: string }) => u.email), ['olga@apr.test'], JSON.stringify(read.data).slice(0, 400))
  assert.equal((await tool(ownerAgent, 'call_api', { method: 'PUT', path: '/v1/instance/site-address/reach-probe', body: { url: 'off' } })).error.code, 'confirmation_required')
  const r = await tool(ownerAgent, 'call_api', { method: 'PUT', path: '/v1/instance/site-address/reach-probe', body: { url: 'off' }, confirm: true })
  assert.equal(r.data?.status, 'approval_required', JSON.stringify(r.raw))
  assert.equal(r.data.approval.scope, 'instance')
  const id = r.data.approval.id
  // The agent cannot decide it through call_api either.
  const self = await tool(ownerAgent, 'call_api', { method: 'POST', path: `/v1/inbox/tasks/call:${id}/decide`, body: { decision: 'approve' } })
  assert.equal(self.error?.code, 'path_not_allowed', JSON.stringify(self.raw))
  const done = await call('POST', `/v1/inbox/tasks/call:${id}/decide`, owner, { decision: 'approve' })
  assert.equal(done.json.task.status, 'approved', JSON.stringify(done.json))
  const probe = (await call('GET', '/v1/instance/site-address', owner)).json
  assert.equal(probe.reachProbe?.enabled, false, 'the approved call ran: ' + JSON.stringify(probe.reachProbe))
  assert.equal((await tool(ownerAgent, 'list_tasks', { id: `call:${id}` })).data.task.status, 'approved', 'the agent follows it with list_tasks')
  await call('PUT', '/v1/instance/site-address/reach-probe', owner, { url: 'default' })
  // An organization route of an organization agent waits in that organization (the organization's modules are
  // approval tier); its settings are Studio only.
  const o = await tool(olgaAgent, 'call_api', { method: 'PATCH', path: `/v1/organizations/${acme}/modules`, body: { modules: { forms: false } }, confirm: true })
  assert.equal(o.data?.status, 'approval_required', JSON.stringify(o.raw))
  assert.equal(o.data.approval.scope, 'organization')
  assert.equal(o.data.approval.organization, acme)
  assert.equal((await call('POST', `/v1/inbox/tasks/call:${o.data.approval.id}/decide`, olga, { decision: 'reject' })).json.task.status, 'rejected')
  const settings = await tool(olgaAgent, 'call_api', { method: 'PATCH', path: `/v1/organizations/${acme}`, body: { settings: { personalAgentAccess: false } }, confirm: true })
  assert.equal(settings.error?.code, 'studio_only', JSON.stringify(settings.raw))
  assert.match(settings.error.details.url, new RegExp(`/admin/organizations/${acme}/settings/general$`))
  // Denials: an organization agent never reaches the instance routes; a project path needs "project".
  assert.equal((await tool(olgaAgent, 'call_api', { path: '/v1/instance/users' })).error.code, 'path_not_allowed')
  // A credential that reaches no project (an organization token of an empty organization): the scoped call_api.
  const empty = app.identity.orgs.create({ name: 'Empty', slug: 'empty' }).id
  const { secret: bot } = app.identity.orgs.createToken({ organizationId: empty, label: 'Bot', role: 'administrator', createdBy: null })
  assert.ok((await listed(bot)).some((t) => t.name === 'call_api'), 'listed without projects')
  const own = await tool(bot, 'call_api', { path: `/v1/organizations/${empty}` })
  assert.equal(own.data?.organization?.id, empty, JSON.stringify(own.raw))
  assert.equal((await tool(bot, 'call_api', { path: '/v1/instance/users' })).error.code, 'path_not_allowed')
  assert.equal((await tool(bot, 'call_api', { path: '/v1/projects/nope/members' })).error.code, 'project_required')
  assert.ok(!(await tool(bot, 'call_api', { path: `/v1/organizations/${acme}` })).ok, 'another organization is the route\'s to refuse')
})

test('a credential that reaches several projects follows and withdraws a call outside them by its id alone', async () => {
  for (const name of ['One', 'Two']) assert.equal((await call('POST', '/v1/projects', owner, { name, organizationId: acme })).status, 201)
  const r = await tool(ownerAgent, 'create_organization', { name: 'Gamma' })
  const id = `call:${r.data.approval.id}`
  assert.equal((await tool(ownerAgent, 'list_tasks', {})).error?.code, 'project_required', 'the tasks of a project still need one')
  const seen = await tool(ownerAgent, 'list_tasks', { id })
  assert.equal(seen.data?.task?.status, 'open', JSON.stringify(seen.raw))
  assert.equal((await tool(ownerAgent, 'decide_task', { id, decision: 'cancel' })).data?.status, 'cancelled')
})
