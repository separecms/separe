// TES-416 (0.43): GET /v1/organizations/:oid/overview and the MCP tool get_organization { overview: true }: the organization
// home's data. Administrators see every project, the pending invitations and the organization's activity; a member sees
// only the projects they can open, no invitations and no activity without activity:read; outsiders, anonymous callers
// and project tokens are refused; nothing from another organization leaks into the answer.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'overview-password-1'
const pwHash = await hashPassword(PW)
const A = app.admin.project(h.pid)!.organizationId

async function person(email: string) {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
  const s = await h.login(email, PW)
  return { user, cookie: s.cookie, csrf: s.csrf }
}
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })

const boss = await person('boss@ov.test')
const editor = await person('editor@ov.test')
const outsider = await person('outsider@ov.test')
let B = ''
let p1 = ''
let p2 = ''

test('setup: an organization with two projects, an administrator, a member in one project and a pending invitation', async () => {
  const r = await call('POST', '/v1/organizations', { body: { currentPassword: 'owner-password-1', name: 'Overview Org', administratorEmail: boss.user.email, quotas: { projects: 5 } } })
  assert.equal(r.status, 201, r.text)
  B = r.json.organization.id
  for (const name of ['Alpha site', 'Beta site']) {
    const p = await call('POST', `/v1/organizations/${B}/projects`, { ...as(boss), body: { name } })
    assert.equal(p.status, 201, p.text)
    if (!p1) p1 = p.json.project.id
    else p2 = p.json.project.id
  }
  assert.equal((await call('POST', `/v1/organizations/${B}/members`, { body: { email: editor.user.email, role: 'member' } })).status, 201)
  assert.equal((await call('POST', `/v1/projects/${p1}/members`, { ...as(boss), body: { email: editor.user.email, role: 'editor' } })).status, 201)
  const inv = await call('POST', `/v1/organizations/${B}/members`, { ...as(boss), body: { email: 'new-person@ov.test', role: 'developer' } })
  assert.equal(inv.status, 201, inv.text)
  // Activity in the other organization must never show up in B's overview.
  assert.equal((await call('PATCH', `/v1/projects/${h.pid}`, { body: { name: 'Security (renamed for the overview test)' } })).status, 200)
})

test('an administrator sees every project, health and setup, members, invitations, usage and the organization\'s activity', async () => {
  const r = await call('GET', `/v1/organizations/${B}/overview`, as(boss))
  assert.equal(r.status, 200, r.text)
  const o = r.json
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.equal(o.organization.id, B)
  assert.equal(o.role, 'administrator')
  assert.equal(o.superadmin, false)
  assert.equal(o.member, true)
  assert.deepEqual(o.can, { createProject: true, invite: true, manageSettings: true, readActivity: true })
  assert.equal(o.projects.total, 2)
  assert.equal(o.projects.active, 2)
  assert.equal(o.projects.partial, false)
  assert.deepEqual(o.projects.items.map((x: any) => x.id).sort(), [p1, p2].sort())
  for (const x of o.projects.items) {
    assert.ok(x.status.total > 0 && x.status.done <= x.status.total, 'setup progress per project')
    assert.ok(x.status.health, 'administrators get the health')
    assert.equal(x.status.members, app.admin.members(x.id).length, 'and the member count')
  }
  assert.equal(o.projects.health.healthy + o.projects.health.warning + o.projects.health.error + o.projects.health.setup + o.projects.health.unknown, 2)
  assert.equal(o.projects.health.setup, 2, 'TES-791: new, empty projects are not set up, not healthy')
  assert.equal(o.projects.setup.total, o.projects.items.reduce((n: number, x: any) => n + x.status.total, 0))
  assert.equal(o.members.count, 2)
  assert.equal(o.members.pendingInvitations, 1)
  assert.equal(o.quotas.projects, 5)
  assert.equal(o.usage.projects, 2)
  assert.equal(o.activity.scope, 'organization')
  assert.ok(o.activity.events.length > 0 && o.activity.events.length <= 6)
  for (const e of o.activity.events) {
    assert.equal(e.organizationId, B)
    assert.notEqual(e.projectId, h.pid)
    assert.equal(e.ip, null)
  }
  assert.ok(o.activity.events.some((e: any) => e.project?.id === p1 || e.project?.id === p2), 'project events carry the project')
  assert.equal(typeof o.tasks.open, 'number')
  assert.ok(Array.isArray(o.tasks.items) && Array.isArray(o.submissions.byProject))
})

test('a member sees only the projects they can open, no invitations, no activity and no admin actions', async () => {
  const r = await call('GET', `/v1/organizations/${B}/overview`, as(editor))
  assert.equal(r.status, 200, r.text)
  const o = r.json
  assert.equal(o.role, 'member')
  assert.deepEqual(o.can, { createProject: false, invite: false, manageSettings: false, readActivity: false })
  assert.deepEqual(o.projects.items.map((x: any) => x.id), [p1])
  assert.equal(o.projects.total, 1)
  assert.equal(o.projects.items[0].status.health, undefined, 'health is for project admins')
  assert.equal(o.projects.items[0].status.members, undefined, 'the member count is for project admins')
  assert.equal(o.projects.health.unknown, 1)
  assert.equal(o.members.pendingInvitations, null)
  assert.equal(o.activity.scope, 'none')
  assert.deepEqual(o.activity.events, [])
})

test('a project admin reads the activity of their project only', async () => {
  assert.equal((await call('PATCH', `/v1/projects/${p1}/members/${editor.user.id}`, { ...as(boss), body: { currentPassword: 'overview-password-1', role: 'admin' } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${p2}`, { ...as(boss), body: { name: 'Beta site renamed' } })).status, 200)
  const o = (await call('GET', `/v1/organizations/${B}/overview`, as(editor))).json
  assert.equal(o.activity.scope, 'projects')
  assert.equal(o.can.readActivity, true)
  assert.ok(o.activity.events.length > 0)
  assert.ok(o.activity.events.every((e: any) => e.projectId === p1), 'no events of projects they cannot open, nor organization-level events')
  assert.equal(o.can.invite, false)
})

test('denied: outsiders, an unknown organization, anonymous callers and project tokens', async () => {
  for (const [path, opts] of [[`/v1/organizations/${B}/overview`, as(outsider)], ['/v1/organizations/org_missing/overview', as(boss)], [`/v1/organizations/${A}/overview`, as(boss)]] as const) {
    const r = await call('GET', path, opts)
    assert.equal(r.status, 404, path)
    assert.equal(r.json.error.code, 'organization_not_found')
    assert.ok(r.json.error.hint)
  }
  assert.equal((await call('GET', `/v1/organizations/${B}/overview`, { anonymous: true })).status, 401)
  const token = await h.token(['content:read', 'content:write', 'admin'], {}, p1)
  assert.equal((await call('GET', `/v1/organizations/${B}/overview`, { token })).status, 404)
})

test('the superadmin sees any organization, marked as not a member', async () => {
  const o = (await call('GET', `/v1/organizations/${B}/overview`)).json
  assert.equal(o.superadmin, true)
  assert.equal(o.member, false)
  assert.equal(o.role, 'administrator')
  assert.equal(o.projects.total, 2)
})

test('MCP: get_organization { overview: true } is the organization home, without the activity (list_activity reads it)', async () => {
  const secret = (await call('POST', '/v1/auth/agent-tokens', { ...as(boss), body: { currentPassword: 'overview-password-1', label: 'overview agent' } })).json.secret as string
  const list = (await call('POST', '/mcp?toolsets=organizations', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools
  const t = list.find((x: any) => x.name === 'get_organization')
  assert.ok(!list.some((x: any) => x.name === 'get_organization_overview' || x.name === 'get_organization_usage'), 'one organization read (0.121)')
  assert.ok(t, 'listed')
  assert.equal(t.annotations.readOnlyHint, true)
  const r = (await call('POST', '/mcp?toolsets=organizations', { token: secret, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'get_organization', arguments: { organizationId: B, overview: true } } } })).json
  assert.ok(!r.result?.isError, JSON.stringify(r))
  const o = JSON.parse(r.result.content[0].text)
  assert.equal(o.organization.id, B)
  assert.equal(o.projects.total, 2)
  assert.ok(!Array.isArray(o.activity.events) && /list_activity/.test(o.activity.hint))
})
