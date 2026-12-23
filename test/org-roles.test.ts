// feat/org-roles: organization custom roles, bulk role changes and bulk invitations (docs/guides/access-control/members.md
// § Organization custom roles, § Bulk changes, § Invite several people). Access control is security-critical: every
// route has its denial cases here, and an organization role is checked to never grant more than its definition, in
// every project of its organization and in none of another.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { expand, normalizeTypes, can, scopeReads, scopeWrites, type CustomRole } from '../src/auth/permissions.ts'
import type { Permission } from '../src/store/types.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
type Session = { cookie: string; csrf: string }
const as = (s: Session) => ({ cookie: s.cookie, csrf: s.csrf })
async function person(email: string): Promise<Session & { id: string; email: string }> {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
  const s = await h.login(email, PW)
  return { id: user.id, email, cookie: s.cookie, csrf: s.csrf }
}
let rpcId = 0
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } } })).json
  const text = r.result?.content?.[0]?.text
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !r.result?.isError && !r.error, data, raw: r }
}
const events = (action: string, where: { organizationId?: string; projectId?: string } = {}) => (app.admin.db.prepare(
  `SELECT * FROM audit_log WHERE action = ? ${where.organizationId ? 'AND organization_id = ?' : ''} ${where.projectId ? 'AND project_id = ?' : ''} ORDER BY ts`,
).all(...([action, where.organizationId, where.projectId].filter(Boolean) as string[])) as { details: string; target_id: string }[]).map((e) => ({ ...e, details: JSON.parse(e.details || '{}') }))

// ------------------------------------------------------------------------------------------------ the setup
// Organization A (the default) with projects PA (the harness project) and PA2; organization B with PB.
const A = app.admin.project(h.pid)!.organizationId
const PA = h.pid
const orgAdmin = await person('orgadmin@a.test')
const orgDev = await person('orgdev@a.test')
const orgMember = await person('orgmember@a.test')
const projAdmin = await person('projadmin@a.test')
const editor = await person('editor@a.test')
const carol = await person('carol@a.test')
const dan = await person('dan@a.test')
const outsider = await person('outsider@elsewhere.test')
app.identity.orgs.setMember(A, orgAdmin.id, 'administrator')
app.identity.orgs.setMember(A, orgDev.id, 'developer')
app.identity.orgs.setMember(A, orgMember.id, 'member')
const B = (await call('POST', '/v1/organizations', { body: { name: 'Beta' } })).json.organization.id as string
const PA2 = (await call('POST', `/v1/organizations/${A}/projects`, { body: { name: 'Second A' } })).json.project.id as string
const PB = (await call('POST', `/v1/organizations/${B}/projects`, { body: { name: 'Beta site' } })).json.project.id as string
for (const [s, role] of [[projAdmin, 'admin'], [editor, 'editor'], [carol, 'viewer'], [dan, 'contributor'], [orgMember, 'viewer']] as const) {
  const r = await call('POST', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', email: s.email, role } })
  assert.equal(r.status, 201, r.text)
}
const owner = app.admin.userByEmail('owner@sec.test')!
const ownerId = owner.id

const CLIENT = { name: 'Client editor', description: 'Edits the client\'s pages', permissions: ['content:read', 'content:write', 'content:publish', 'assets:write'], types: { read: ['page', 'author'], write: ['page'] } }
let roleId = ''

// ------------------------------------------------------------------------------------------------ organization roles: who may manage them
test('an organization administrator creates an organization role; it is recorded at organization level', async () => {
  const r = await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: CLIENT })
  assert.equal(r.status, 201, r.text)
  roleId = r.json.role.id
  assert.match(roleId, /^orl_/)
  assert.equal(r.json.role.source, 'organization')
  assert.equal(r.json.role.organizationId, A)
  assert.deepEqual(r.json.role.types, { read: ['page', 'author'], write: ['page'] })
  assert.equal(r.json.role.members, 0)
  const e = events('organization.role.created', { organizationId: A })
  assert.equal(e.length, 1)
  assert.equal(e[0].details.name, 'Client editor')
  // Everyone in the organization may read the roles; assignments only for administrators.
  const list = await call('GET', `/v1/organizations/${A}/roles`, as(orgMember))
  assert.equal(list.status, 200)
  assert.deepEqual(list.json.roles.map((x: any) => x.name), ['Client editor'])
  assert.ok(!list.json.permissions.includes('admin'))
  assert.equal((await call('GET', `/v1/organizations/${A}/roles/${roleId}`, as(orgMember))).json.assignments, undefined)
  assert.deepEqual((await call('GET', `/v1/organizations/${A}/roles/${roleId}`, as(orgAdmin))).json.assignments, [])
})

test('a project admin, an organization developer or member, project tokens and anonymous callers cannot create or edit organization roles', async () => {
  const body = { name: 'Sneaky', permissions: ['content:read'] }
  for (const s of [projAdmin, orgDev, orgMember]) {
    for (const [m, path, b] of [['POST', `/v1/organizations/${A}/roles`, body], ['PATCH', `/v1/organizations/${A}/roles/${roleId}`, { permissions: ['content:read', 'schema:write'] }], ['DELETE', `/v1/organizations/${A}/roles/${roleId}`, undefined]] as const) {
      const r = await call(m, path, { ...as(s), ...(b ? { body: b } : {}) })
      assert.equal(r.status, 403, `${s.email} ${m} ${path}: ${r.text}`)
    }
  }
  const projectAdminToken = await h.token(['admin'])
  assert.equal((await call('POST', `/v1/organizations/${A}/roles`, { token: projectAdminToken, body })).status, 404, 'a project token cannot see organization routes')
  assert.equal((await call('POST', `/v1/organizations/${A}/roles`, { anonymous: true, body })).status, 401)
  // An administrator of another organization does not see A at all.
  const bAdmin = await person('admin@b.test')
  app.identity.orgs.setMember(B, bAdmin.id, 'administrator')
  assert.equal((await call('POST', `/v1/organizations/${A}/roles`, { ...as(bAdmin), body })).status, 404)
  assert.equal((await call('GET', `/v1/organizations/${A}/roles`, as(bAdmin))).status, 404)
  assert.equal(app.identity.store.orgRoleByName(A, 'Sneaky'), undefined)
  const r = app.identity.store.orgRole(A, roleId)!
  assert.deepEqual(r.permissions, CLIENT.permissions, 'unchanged')
})

test('organization roles have the same limits as project custom roles', async () => {
  const post = (body: unknown) => call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body })
  assert.equal((await post({ name: 'Boss', permissions: ['admin'] })).status, 400)
  assert.equal((await post({ name: 'Boss', permissions: ['content:read'], datasets: ['production'] })).status, 400)
  assert.equal((await post({ name: 'editor', permissions: ['content:read'] })).status, 400)
  assert.equal((await post({ name: 'administrator', permissions: ['content:read'] })).status, 400)
  assert.equal((await post({ name: 'client EDITOR', permissions: ['content:read'] })).json.error.code, 'role_exists')
  assert.equal((await post({ name: 'Nothing', permissions: [] })).status, 400)
  assert.equal((await post({ name: 'Bad', permissions: ['content:read'], types: { write: ['*'] } })).status, 400)
  // A project role cannot take the name of an organization role (names pick roles).
  assert.equal((await call('POST', `/v1/projects/${PA}/roles`, { body: { name: 'Client editor', permissions: ['content:read'] } })).json.error.code, 'role_exists')
})

// ------------------------------------------------------------------------------------------------ offered in every project of the organization, none of another
test('the role is offered in every project of the organization, with its source, and in no project of another', async () => {
  for (const pid of [PA, PA2]) {
    const r = await call('GET', `/v1/projects/${pid}/roles`)
    assert.equal(r.status, 200)
    assert.deepEqual(r.json.organizationRoles.map((x: any) => [x.id, x.source]), [[roleId, 'organization']])
  }
  assert.deepEqual((await call('GET', `/v1/projects/${PB}/roles`)).json.organizationRoles, [])
  // An organization role of A is not assignable in a project of B, by id or by name.
  const carolInB = await call('POST', `/v1/projects/${PB}/members`, { body: { email: carol.email, role: 'viewer' } })
  assert.equal(carolInB.status, 201, carolInB.text)
  for (const role of [roleId, 'Client editor']) {
    const r = await call('PATCH', `/v1/projects/${PB}/members/${carol.id}`, { body: { currentPassword: 'owner-password-1', roleId: role } })
    assert.equal(r.status, 400, r.text)
    assert.equal(r.json.error.code, 'unknown_role')
    assert.ok(!JSON.stringify(r.json).includes(roleId) || role === roleId, 'the allowed list does not name A\'s roles')
  }
  const bulk = await call('PATCH', `/v1/projects/${PB}/members`, { body: { currentPassword: 'owner-password-1', userIds: [carol.id], role: roleId } })
  assert.equal(bulk.status, 400)
  assert.equal(bulk.json.error.code, 'unknown_role')
  assert.equal((await call('POST', `/v1/projects/${PB}/invitations`, { body: { currentPassword: 'owner-password-1', email: 'x@b.test', roleId } })).json.error.code, 'unknown_role')
  assert.equal(app.identity.store.grant(PB, carol.id)!.role, 'viewer')
  assert.equal(app.identity.store.grant(PB, carol.id)!.custom, null)
})

/** What an organization role may give: its permissions (never admin), no dataset scope, its type scope. */
function assertWithinDefinition(pid: string, userId: string, def: CustomRole) {
  const a = app.identity.userAccess(pid, app.admin.userById(userId)!)!
  const allowed = expand(def.permissions.filter((p) => p !== 'admin') as Permission[])
  for (const p of a.perms) assert.ok(allowed.has(p) || p === 'ai:use', `${pid}: ${p} is not in the role "${def.name}"`)
  assert.ok(!a.perms.has('admin'))
  assert.equal(a.datasets, null)
  const types = normalizeTypes(def.types)
  assert.deepEqual(a.types, { ...types, read: types.read && [...types.read, 'separe.privateMedia'] }) // TES-982: and private media, as every member who reads content
  assert.deepEqual(a.customRole, { id: def.id, name: def.name, source: 'organization' })
  assert.equal(can(a, 'admin'), false)
  return a
}

test('an organization role never grants more than its definition, in every project of the organization', async () => {
  for (const pid of [PA, PA2]) {
    const r = await call('PATCH', `/v1/projects/${pid}/members`, { body: { currentPassword: 'owner-password-1', userIds: [dan.id], role: roleId } })
    assert.equal(r.status, 200, r.text)
    const a = assertWithinDefinition(pid, dan.id, app.identity.store.orgRole(A, roleId)!)
    assert.ok(scopeWrites(a, 'page'))
    assert.ok(!scopeWrites(a, 'post'))
    assert.ok(scopeReads(a, 'author'))
    assert.ok(!scopeReads(a, 'post'), 'a type outside the scope is not read, whether the project has it or not')
  }
  // The members list shows the source.
  const m = (await call('GET', `/v1/projects/${PA}/members`)).json.members.find((x: any) => x.id === dan.id)
  assert.deepEqual([m.roleId, m.roleName, m.roleSource, m.role], [roleId, 'Client editor', 'organization', 'viewer'])
  // Editing it takes effect in every project at once (the read cache drops the old grant).
  const e = await call('PATCH', `/v1/organizations/${A}/roles/${roleId}`, { ...as(orgAdmin), body: { permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } })
  assert.equal(e.status, 200, e.text)
  assert.equal(events('organization.role.updated', { organizationId: A }).length, 1)
  for (const pid of [PA, PA2]) {
    const a = assertWithinDefinition(pid, dan.id, app.identity.store.orgRole(A, roleId)!)
    assert.ok(!a.perms.has('content:publish'))
    assert.ok(!scopeReads(a, 'author'))
  }
  // A scoped organization role can never escalate: no tokens, no invitations, no role changes, no organization roles.
  const s = await h.login(dan.email, PW)
  const dans = { cookie: s.cookie, csrf: s.csrf }
  assert.equal((await call('POST', `/v1/projects/${PA}/tokens`, { ...dans, body: { currentPassword: 'member-password-1', label: 'mine', role: 'viewer' } })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { ...dans, body: { email: 'friend@a.test', role: 'viewer' } })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { ...dans, body: { emails: ['friend@a.test'], role: 'viewer' } })).status, 403)
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { ...dans, body: { currentPassword: 'member-password-1', userIds: [dan.id], role: 'admin' } })).status, 403)
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members/${dan.id}`, { ...dans, body: { currentPassword: 'member-password-1', role: 'admin' } })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${PA}/roles`, { ...dans, body: { name: 'Mine', permissions: ['content:read'] } })).status, 403)
  assert.equal(app.identity.store.grant(PA, dan.id)!.custom!.id, roleId)
  // A row that names the role in a project of another organization (a transfer, a stray write) gives the fallback only.
  app.identity.store.setMember(PB, dan.id, 'viewer', null, roleId)
  const inB = app.identity.userAccess(PB, app.admin.userById(dan.id)!)!
  assert.equal(inB.customRole, undefined)
  assert.deepEqual([...inB.perms].sort(), ['content:read', 'discussions:read'])
  app.admin.removeMember(PB, dan.id)
})

// ------------------------------------------------------------------------------------------------ bulk role changes in a project
test('bulk change in a project: a dry run previews who gets what, then it applies, one activity entry per change', async () => {
  const body = { userIds: [editor.id, carol.id, orgMember.id], role: roleId }
  const before = events('member.role_changed', { projectId: PA }).length
  const dry = await call('PATCH', `/v1/projects/${PA}/members`, { body: { ...body, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.ok, true)
  assert.deepEqual(dry.json.changes.map((c: any) => [c.email, c.action, c.from, c.to]), [
    [editor.email, 'change', 'editor', 'Client editor'], [carol.email, 'change', 'viewer', 'Client editor'], [orgMember.email, 'change', 'viewer', 'Client editor']])
  assert.equal(app.identity.store.grant(PA, editor.id)!.role, 'editor', 'a dry run changes nothing')
  assert.equal(events('member.role_changed', { projectId: PA }).length, before)
  const r = await call('PATCH', `/v1/projects/${PA}/members`, { body })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.changed, true)
  for (const s of [editor, carol, orgMember]) assert.equal(app.identity.store.grant(PA, s.id)!.custom!.id, roleId)
  const e = events('member.role_changed', { projectId: PA }).slice(before)
  assert.deepEqual(e.map((x) => [x.target_id, x.details.to, x.details.bulk]).sort(), [editor.id, carol.id, orgMember.id].map((id) => [id, 'Client editor', true]).sort())
  // Again: unchanged, nothing recorded.
  const again = await call('PATCH', `/v1/projects/${PA}/members`, { body })
  assert.deepEqual(again.json.changes.map((c: any) => c.action), ['unchanged', 'unchanged', 'unchanged'])
  assert.equal(events('member.role_changed', { projectId: PA }).length, before + 3)
})

test('bulk changes keep the owner rules: the last owner stays, only owners make or change owners', async () => {
  // A project admin (not an owner) cannot make an owner, nor change one.
  const pa = as(projAdmin)
  const makeOwner = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { currentPassword: 'member-password-1', userIds: [carol.id], role: 'owner' } })
  assert.equal(makeOwner.status, 403, makeOwner.text)
  const dryOwner = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { currentPassword: 'member-password-1', userIds: [carol.id], role: 'owner', dryRun: true } })
  assert.equal(dryOwner.json.ok, false)
  assert.equal(dryOwner.json.problems[0].code, 'forbidden')
  const demote = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { userIds: [ownerId, carol.id], role: 'editor' } })
  assert.equal(demote.status, 403)
  assert.equal(app.identity.store.grant(PA, carol.id)!.custom!.id, roleId, 'all or nothing: carol did not change either')
  // The last owner cannot be demoted or removed, even by an owner.
  const last = await call('PATCH', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', userIds: [ownerId], role: 'admin' } })
  assert.equal(last.status, 409, last.text)
  assert.equal(last.json.error.code, 'last_owner')
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { body: { userIds: [ownerId], remove: true } })).json.error.code, 'last_owner')
  // An owner makes a second owner and demotes the first in one request: there is still an owner.
  const swap = await call('PATCH', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', userIds: [projAdmin.id], role: 'owner' } })
  assert.equal(swap.status, 200, swap.text)
  assert.equal(app.identity.store.ownerCount(PA), 2)
  const back = await call('PATCH', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', userIds: [projAdmin.id], role: 'admin' } })
  assert.equal(back.status, 200, back.text)
  assert.equal(app.identity.store.ownerCount(PA), 1)
})

test('bulk removal previews, then removes; non-members are reported, never added by a project admin from outside', async () => {
  const pa = as(projAdmin)
  const before = events('member.removed', { projectId: PA }).length
  const dry = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { userIds: [orgMember.id], remove: true, dryRun: true } })
  assert.deepEqual(dry.json.changes.map((c: any) => [c.action, c.from]), [['remove', 'Client editor']])
  const r = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { userIds: [orgMember.id], remove: true } })
  assert.equal(r.status, 200, r.text)
  assert.equal(app.identity.store.grant(PA, orgMember.id), undefined)
  assert.equal(events('member.removed', { projectId: PA }).length, before + 1)
  // orgMember is in the organization: a project admin may add them back. The outsider is not: reported as not a member.
  const add = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { userIds: [orgMember.id], role: 'viewer' } })
  assert.equal(add.status, 200, add.text)
  assert.deepEqual(add.json.changes.map((c: any) => c.action), ['add'])
  const out = await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { userIds: [outsider.id], role: 'viewer', dryRun: true } })
  assert.equal(out.json.ok, false)
  assert.equal(out.json.problems[0].code, 'not_member')
  assert.ok(!JSON.stringify(out.json).includes(outsider.email), 'the answer does not reveal the account')
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { ...pa, body: { userIds: [outsider.id], role: 'viewer' } })).status, 404)
  // The superadmin adds anyone (Admin › Users: Add to project with role…).
  const sup = await call('PATCH', `/v1/projects/${PA2}/members`, { body: { currentPassword: 'owner-password-1', userIds: [outsider.id, carol.id], role: roleId } })
  assert.equal(sup.status, 200, sup.text)
  assert.deepEqual(sup.json.changes.map((c: any) => c.action), ['add', 'add'])
  assert.equal(app.identity.store.grant(PA2, outsider.id)!.custom!.id, roleId)
  assert.ok(events('member.added', { projectId: PA2 }).some((e) => e.target_id === outsider.id && e.details.bulk === true))
})

// TES-856: members and roles are a Studio area. Every token is refused: studio_only where it reaches the project or the
// organization, the route's own 404 where it does not (so the answer tells an outsider nothing).
const studioOnly = (r: { status: number; json: any; text: string }) => {
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'studio_only', r.text)
  assert.ok(r.json.error.details.url, r.text)
}
test('tokens and bulk changes: tokens never change members (studio_only in their reach, 404 outside); people do', async () => {
  const adminToken = await h.token(['admin'])
  studioOnly(await call('PATCH', `/v1/projects/${PA}/members`, { token: adminToken, body: { userIds: [carol.id], role: 'viewer', dryRun: true } }))
  assert.equal((await call('PATCH', `/v1/projects/${PA2}/members`, { token: adminToken, body: { userIds: [carol.id], role: 'viewer' } })).status, 404) // TES-743: as for an unknown project
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members`, { token: adminToken, body: { userIds: [carol.id], projectIds: [PA2], role: 'viewer' } })).status, 404, 'a project token cannot reach other projects through the organization route')
  const editorToken = await h.token(['content:read', 'content:write', 'content:publish'])
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { token: editorToken, body: { userIds: [carol.id], role: 'viewer' } })).status, 403)
  const scopedAdmin = await call('POST', `/v1/projects/${PA}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'scoped', role: 'admin', datasets: ['production'] } })
  if (scopedAdmin.status === 201) assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { token: scopedAdmin.json.secret, body: { userIds: [carol.id], role: 'viewer' } })).status, 403)
  // Organization tokens: the administrator role may (admin in every project, not owner); developer may not.
  const orgAdminToken = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', label: 'agent', role: 'administrator' } })).json.secret as string
  const orgDevToken = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', label: 'dev agent', role: 'developer' } })).json.secret as string
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members`, { token: orgDevToken, body: { userIds: [carol.id], projectIds: 'all', role: 'viewer' } })).status, 403)
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { token: orgDevToken, body: { userIds: [carol.id], role: 'viewer' } })).status, 403)
  studioOnly(await call('PATCH', `/v1/organizations/${A}/members`, { token: orgAdminToken, body: { userIds: [carol.id], projectIds: [PA], role: 'owner', dryRun: true } }))
  studioOnly(await call('PATCH', `/v1/organizations/${A}/members`, { token: orgAdminToken, body: { userIds: [carol.id], projectIds: [PA], role: 'contributor' } }))
  assert.equal(app.identity.store.grant(PA, carol.id)!.role, 'viewer', 'unchanged')
  assert.equal((await call('PATCH', `/v1/organizations/${B}/members`, { token: orgAdminToken, body: { userIds: [carol.id], projectIds: [PB], role: 'viewer' } })).status, 404, 'nothing in another organization')
  // The organization administrator makes the change in the Studio: administrator, not owner, so no owners.
  const viaOrg = await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { userIds: [carol.id], projectIds: [PA], role: 'owner', dryRun: true } })
  assert.equal(viaOrg.status, 200, viaOrg.text)
  assert.equal(viaOrg.json.results[0].ok, false, 'an organization administrator is admin, not owner: it cannot make owners')
  const applied = await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { userIds: [carol.id], projectIds: [PA], role: 'contributor' } })
  assert.equal(applied.json.results[0].ok, true, applied.text)
  assert.equal(app.identity.store.grant(PA, carol.id)!.role, 'contributor')
  // MCP: update_members is not a tool; call_api refuses the route.
  const contributor = await h.token(['content:read', 'content:write'])
  for (const t of [contributor, adminToken]) {
    const gone = await tool(t, 'update_members', { userIds: [carol.id], role: 'viewer', dryRun: true })
    assert.equal(gone.raw.error?.data?.code, 'unknown_tool', JSON.stringify(gone.raw))
  }
  const api = await tool(adminToken, 'call_api', { method: 'PATCH', path: `/v1/projects/${PA}/members`, body: { userIds: [carol.id], role: 'viewer' }, dryRun: true })
  assert.equal(api.data?.error?.code, 'studio_only', JSON.stringify(api.raw))
})

// ------------------------------------------------------------------------------------------------ bulk role changes across the organization's projects
test('Set role in projects: per-project results, all or nothing per project, only that organization\'s projects', async () => {
  const body = { userIds: [carol.id, editor.id], projectIds: [PA, PA2], role: 'editor' }
  const dry = await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { ...body, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.results.map((r: any) => [r.project.id, r.ok, r.changes.map((c: any) => c.action)]), [[PA, true, ['change', 'change']], [PA2, true, ['change', 'add']]])
  const r = await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body })
  assert.equal(r.status, 200, r.text)
  for (const pid of [PA, PA2]) for (const s of [carol, editor]) assert.equal(app.identity.store.grant(pid, s.id)!.role, 'editor')
  assert.deepEqual(r.json.summary, { projects: 2, ok: 2, failed: 0 })
  // A project of another organization is not found here.
  const other = await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { ...body, projectIds: [PA, PB] } })
  assert.equal(other.status, 404)
  // One project fails (projAdmin is an owner of PA, and an administrator is not an owner), the other applies.
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members/${projAdmin.id}`, { body: { currentPassword: 'owner-password-1', role: 'owner' } })).status, 200)
  const mixed = await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { userIds: [projAdmin.id, carol.id], projectIds: [PA, PA2], role: 'viewer' } })
  assert.equal(mixed.status, 200, mixed.text)
  const [ra, ra2] = mixed.json.results
  assert.equal(ra.ok, false)
  assert.equal(ra.problems[0].code, 'forbidden')
  assert.equal(app.identity.store.grant(PA, carol.id)!.role, 'editor', 'PA changed nothing')
  assert.equal(ra2.ok, true, JSON.stringify(ra2.problems))
  assert.equal(app.identity.store.grant(PA2, carol.id)!.role, 'viewer')
  assert.equal(app.identity.store.grant(PA2, projAdmin.id)!.role, 'viewer', 'added to PA2')
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members/${projAdmin.id}`, { body: { currentPassword: 'owner-password-1', role: 'admin' } })).status, 200)
  // Project roles are per project; an unknown role is refused.
  const projectRole = (await call('POST', `/v1/projects/${PA}/roles`, { body: { name: 'Proofreader', permissions: ['content:read'] } })).json.role.id
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { ...body, role: projectRole } })).status, 400)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { ...body, role: 'Nope' } })).json.error.code, 'unknown_role')
  // Who may: administrators only.
  for (const s of [orgDev, orgMember, projAdmin]) assert.equal((await call('PATCH', `/v1/organizations/${A}/members`, { ...as(s), body })).status, 403, s.email)
  // MCP for the organization token: no update_members tool, and call_api refuses the route (TES-856, Studio only).
  const t = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', label: 'mcp', role: 'administrator' } })).json.secret as string
  const m = await tool(t, 'update_members', { scope: 'organization', userIds: [carol.id], projectIds: 'all', role: roleId, dryRun: true })
  assert.equal(m.raw.error?.data?.code, 'unknown_tool', JSON.stringify(m.raw))
  const api = await tool(t, 'call_api', { project: PA, method: 'PATCH', path: `/v1/organizations/${A}/members`, body: { userIds: [carol.id], projectIds: 'all', role: roleId }, dryRun: true })
  assert.equal(api.data?.error?.code, 'studio_only', JSON.stringify(api.raw))
})

// ------------------------------------------------------------------------------------------------ deleting an organization role
test('deleting an organization role is refused while assigned (409 with the projects and people), unless a replacement is given', async () => {
  const assigned = app.identity.store.orgRoleAssignments(A, roleId)
  assert.ok(assigned.length >= 2)
  const r = await call('DELETE', `/v1/organizations/${A}/roles/${roleId}`, as(orgAdmin))
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'role_in_use')
  assert.match(r.json.error.hint, /reassign/)
  const projects = r.json.error.details.projects.map((p: any) => p.id).sort()
  assert.deepEqual(projects, [...new Set(assigned.map((x) => x.projectId))].sort())
  assert.ok(r.json.error.details.projects.flatMap((p: any) => p.members.map((m: any) => m.email)).includes(dan.email))
  assert.equal((await call('DELETE', `/v1/organizations/${A}/roles/${roleId}?reassign=owner`, as(orgAdmin))).status, 400)
  assert.equal((await call('DELETE', `/v1/organizations/${A}/roles/${roleId}?reassign=${roleId}`, as(orgAdmin))).status, 400)
  const ok = await call('DELETE', `/v1/organizations/${A}/roles/${roleId}?reassign=contributor`, as(orgAdmin))
  assert.equal(ok.status, 200, ok.text)
  for (const x of assigned) assert.deepEqual([app.identity.store.grant(x.projectId, x.userId)!.role, app.identity.store.grant(x.projectId, x.userId)!.custom], ['contributor', null])
  const e = events('organization.role.deleted', { organizationId: A })
  assert.equal(e.length, 1)
  assert.equal(e[0].details.reassignedTo, 'contributor')
  assert.ok(events('member.role_changed', { projectId: PA }).some((x) => x.target_id === dan.id && x.details.via === 'organization_role_deleted'))
  // An unassigned role goes without a replacement (a person in the Studio).
  const made = await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: { name: 'Temp', permissions: ['content:read'] } })
  assert.equal(made.status, 201, made.text)
  assert.equal((await call('DELETE', `/v1/organizations/${A}/roles/${made.json.role.id}`, as(orgAdmin))).status, 200)
  // TES-856: agents have no role tools (upsert_role and delete_role are gone), call_api refuses the route, list_roles reads.
  const t = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', label: 'mcp2', role: 'administrator' } })).json.secret as string
  const projectToken = await h.token(['admin'])
  for (const [tok, name] of [[t, 'upsert_role'], [t, 'delete_role'], [projectToken, 'upsert_role']] as const) {
    const gone = await tool(tok, name, { scope: 'organization', name: 'Nope', id: 'x', permissions: ['content:read'], confirm: true })
    assert.equal(gone.raw.error?.data?.code, 'unknown_tool', `${name}: ${JSON.stringify(gone.raw)}`)
  }
  const api = await tool(t, 'call_api', { project: PA, method: 'POST', path: `/v1/organizations/${A}/roles`, body: { name: 'Nope', permissions: ['content:read'] }, confirm: true })
  assert.equal(api.data?.error?.code, 'studio_only', JSON.stringify(api.raw))
  const roles = (await tool(t, 'list_roles', { scope: 'organization' })).data.roles
  assert.ok(Array.isArray(roles) && roles.every((x: any) => x.name !== 'Temp' && x.name !== 'Nope'), JSON.stringify(roles))
})

test('a transferred project does not keep roles of its old organization', async () => {
  const r = (await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: { name: 'Mover', permissions: ['content:read', 'content:write'] } })).json.role.id
  assert.equal((await call('PATCH', `/v1/projects/${PA2}/members`, { body: { currentPassword: 'owner-password-1', userIds: [carol.id], role: r } })).status, 200)
  const dry = await call('POST', `/v1/projects/${PA2}/transfer`, { body: { organizationId: B, dryRun: true } })
  assert.deepEqual(dry.json.organizationRoleMembers.map((m: any) => m.email), [carol.email])
  const moved = await call('POST', `/v1/projects/${PA2}/transfer`, { body: { organizationId: B } })
  assert.equal(moved.status, 200, moved.text)
  assert.deepEqual([app.identity.store.grant(PA2, carol.id)!.role, app.identity.store.grant(PA2, carol.id)!.custom], ['viewer', null])
  assert.equal((await call('POST', `/v1/projects/${PA2}/transfer`, { body: { organizationId: A } })).status, 200)
  assert.equal(app.identity.store.grant(PA2, carol.id)!.custom, null, 'moving back does not bring the role back')
})

// ------------------------------------------------------------------------------------------------ bulk invitations
test('bulk invitations to a project: a pasted list, a preview per address, one request, one activity entry per invitation', async () => {
  await call('POST', `/v1/projects/${PA}/invitations`, { body: { email: 'pending@x.test', role: 'viewer' } })
  const list = 'new1@x.test, new2@x.test\nNEW1@x.test; not-an-email\n' + `${editor.email} pending@x.test`
  const before = events('invite.created', { projectId: PA }).length
  const dry = await call('POST', `/v1/projects/${PA}/invitations`, { body: { emails: list, role: 'viewer', dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.results.map((l: any) => [l.email, l.status]), [['new1@x.test', 'invite'], ['new2@x.test', 'invite'], ['not-an-email', 'invalid'], [editor.email, 'member'], ['pending@x.test', 'invited']])
  assert.deepEqual(dry.json.summary, { invite: 2, add: 0, member: 1, invited: 1, invalid: 1, disabled: 0, rate_limited: 0 })
  assert.equal(events('invite.created', { projectId: PA }).length, before, 'a dry run sends nothing')
  const r = await call('POST', `/v1/projects/${PA}/invitations`, { body: { emails: list, role: 'viewer' } })
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.summary.sent, 2)
  assert.equal(events('invite.created', { projectId: PA }).length, before + 2)
  assert.ok(app.identity.store.pendingInvitation(PA, 'new2@x.test'))
  // The cap, and the same denials as single invitations.
  const many = Array.from({ length: 101 }, (_, i) => `p${i}@x.test`)
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { body: { emails: many } })).json.error.code, 'too_many_addresses')
  const ed = await h.login(editor.email, PW)
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { cookie: ed.cookie, csrf: ed.csrf, body: { emails: ['z@x.test'] } })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { token: await h.token(['content:read', 'content:write']), body: { emails: ['z@x.test'] } })).status, 403)
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { ...as(projAdmin), body: { currentPassword: 'member-password-1', emails: ['z@x.test'], role: 'owner' } })).status, 403, 'only owners invite owners')
  assert.equal((await call('POST', `/v1/projects/${PA}/invitations`, { anonymous: true, body: { emails: ['z@x.test'] } })).status, 401)
  // Rate-limited like single invitations: an address that got five invitation emails this hour is held back.
  for (let i = 0; i < 4; i++) await call('POST', `/v1/projects/${PA}/invitations`, { body: { email: 'busy@x.test', role: 'viewer' } })
  await call('POST', `/v1/projects/${PA}/invitations`, { body: { email: 'busy@x.test', role: 'viewer' } })
  const inv = app.identity.store.pendingInvitation(PA, 'busy@x.test')!
  app.identity.store.revokeInvitation(inv.id)
  const limited = await call('POST', `/v1/projects/${PA}/invitations`, { body: { emails: ['busy@x.test'], dryRun: true } })
  assert.equal(limited.json.results[0].status, 'rate_limited')
  assert.ok(limited.json.results[0].retryAfter > 0)
  // TES-856: agents never invite: invite_members is not a tool, and an admin token hears studio_only over HTTP and call_api.
  const adminToken = await h.token(['admin'])
  const m = await tool(adminToken, 'invite_members', { emails: ['agent1@x.test', 'agent2@x.test'], role: 'viewer' })
  assert.equal(m.raw.error?.data?.code, 'unknown_tool', JSON.stringify(m.raw))
  studioOnly(await call('POST', `/v1/projects/${PA}/invitations`, { token: adminToken, body: { emails: ['agent1@x.test'], role: 'viewer' } }))
  const api = await tool(adminToken, 'call_api', { method: 'POST', path: `/v1/projects/${PA}/invitations`, body: { emails: ['agent1@x.test'], role: 'viewer' }, confirm: true })
  assert.equal(api.data?.error?.code, 'studio_only', JSON.stringify(api.raw))
  assert.equal(app.identity.store.pendingInvitation(PA, 'agent1@x.test'), undefined)
})

test('bulk invitations to the organization, with a role in chosen projects', async () => {
  const roleId2 = (await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: { name: 'Client editor', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } })).json.role.id
  const body = { emails: ['fresh@client.test', orgDev.email, 'bad', dan.email], role: 'member', projectIds: [PA], projectRole: roleId2 }
  const dry = await call('POST', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { ...body, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  // dan is a project member (known to the organization) without an organization role: added at once.
  const danOrgRole = app.identity.orgs.role(A, dan.id)
  assert.deepEqual(dry.json.results.map((l: any) => [l.email, l.status]), [['fresh@client.test', 'invite'], [orgDev.email, 'member'], ['bad', 'invalid'], [dan.email, danOrgRole ? 'member' : 'add']])
  assert.deepEqual(dry.json.projects.map((p: any) => [p.projectId, p.role]), [[PA, 'Client editor']])
  const r = await call('POST', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body })
  assert.equal(r.status, 201, r.text)
  const inv = app.identity.store.pendingOrganizationInvitation(A, 'fresh@client.test')!
  assert.deepEqual(inv.projectGrants, [{ projectId: PA, role: 'viewer', roleId: null, orgRoleId: roleId2 }])
  assert.equal(events('organization.invite.created', { organizationId: A }).filter((e) => e.details.email === 'fresh@client.test').length, 1)
  // Accepting gives the organization role and the project role.
  const ticket = new URLSearchParams(new URL(r.json.results[0].inviteUrl).hash.slice(1)).get('ticket')!
  const acc = await call('POST', '/v1/auth/accept-invite', { anonymous: true, body: { ticket, password: 'fresh-password-1', name: 'Fresh' } })
  assert.equal(acc.status, 200, acc.text)
  const fresh = app.admin.userByEmail('fresh@client.test')!
  assert.equal(app.identity.orgs.role(A, fresh.id), 'member')
  assertWithinDefinition(PA, fresh.id, app.identity.store.orgRole(A, roleId2)!)
  // Owners are not given through organization invitations; developers and members cannot invite; projects of B are not found.
  assert.equal((await call('POST', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', ...body, projectRole: 'owner' } })).status, 403)
  assert.equal((await call('POST', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { ...body, projectIds: [PB] } })).status, 404)
  for (const s of [orgDev, orgMember, projAdmin]) assert.equal((await call('POST', `/v1/organizations/${A}/members`, { ...as(s), body: { emails: ['q@client.test'] } })).status, 403, s.email)
  // An agent cannot invite at all (TES-856, Studio only): no administrators in bulk, no tool, not even a dry run.
  const t = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', label: 'inv', role: 'administrator' } })).json.secret as string
  studioOnly(await call('POST', `/v1/organizations/${A}/members`, { token: t, body: { emails: ['boss@client.test'], role: 'administrator' } }))
  studioOnly(await call('POST', `/v1/organizations/${A}/members`, { token: t, body: { emails: ['agent@client.test'], dryRun: true } }))
  const m = await tool(t, 'invite_members', { scope: 'organization', emails: ['agent@client.test'], dryRun: true })
  assert.equal(m.raw.error?.data?.code, 'unknown_tool', JSON.stringify(m.raw))
  assert.equal(app.identity.store.pendingOrganizationInvitation(A, 'boss@client.test'), undefined)
})

// ------------------------------------------------------------------------------------------------ security review (P1, P8)
test('a dry run changes nothing; an agent\'s member change is refused whatever its policy and even as a dry run', async () => {
  // An organization token whose policy asks before every organizations call: members are Studio only (TES-856), so
  // its calls are refused at once (never held), with and without dryRun, and nothing is created.
  const t = await call('POST', `/v1/organizations/${A}/tokens`, { ...as(orgAdmin), body: { currentPassword: 'member-password-1', label: 'gated', role: 'administrator', policy: { requireApproval: ['organizations'] } } })
  assert.equal(t.status, 201, t.text)
  const gated = t.json.secret as string
  for (const dryRun of [false, true]) {
    const r = await tool(gated, 'call_api', { project: PA, method: 'POST', path: `/v1/organizations/${A}/members`, body: { emails: ['gated@x.test'] }, confirm: true, ...(dryRun ? { dryRun } : {}) })
    assert.equal(r.data?.error?.code, 'studio_only', JSON.stringify(r.raw))
    const u = await tool(gated, 'call_api', { project: PA, method: 'PATCH', path: `/v1/organizations/${A}/members`, body: { userIds: [carol.id], projectIds: 'all', role: 'editor' }, confirm: true, ...(dryRun ? { dryRun } : {}) })
    assert.equal(u.data?.error?.code, 'studio_only', JSON.stringify(u.raw))
  }
  assert.equal(app.identity.store.pendingOrganizationInvitation(A, 'gated@x.test'), undefined)
  for (const name of ['invite_members', 'update_members', 'upsert_role', 'delete_role']) {
    assert.equal((await tool(gated, name, { scope: 'organization', dryRun: true })).raw.error?.data?.code, 'unknown_tool', name)
  }
  // A person's dry run over HTTP: one address is a preview, and a known account (a project member) is not added.
  const membersBefore = app.identity.orgs.memberCount(A)
  const http = await call('POST', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { email: 'httpdry@x.test', dryRun: true } })
  assert.equal(http.status, 200, http.text)
  assert.equal(http.json.results[0].status, 'invite', http.text)
  assert.equal(app.identity.store.pendingOrganizationInvitation(A, 'httpdry@x.test'), undefined)
  const known = await person('known@a.test')
  assert.equal((await call('POST', `/v1/projects/${PA}/members`, { body: { email: known.email, role: 'viewer' } })).status, 201)
  app.admin.db.prepare('DELETE FROM organization_members WHERE organization_id = ? AND user_id = ?').run(A, known.id)
  const dryKnown = await call('POST', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { email: known.email, dryRun: true } })
  assert.equal(dryKnown.json.results[0].status, 'add', dryKnown.text)
  assert.equal(app.identity.orgs.role(A, known.id), undefined, 'not added by a dry run')
  assert.equal(app.identity.orgs.memberCount(A), membersBefore)
  const projectDry = await call('POST', `/v1/projects/${PA}/invitations`, { body: { email: 'pdry@x.test', role: 'viewer', dryRun: true } })
  assert.equal(projectDry.status, 200, projectDry.text)
  assert.equal(app.identity.store.pendingInvitation(PA, 'pdry@x.test'), undefined)
  const grantBefore = JSON.stringify(app.identity.store.grant(PA, carol.id))
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { body: { userIds: [carol.id], role: 'editor', dryRun: true } })).status, 200)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members`, { ...as(orgAdmin), body: { userIds: [carol.id], projectIds: 'all', role: 'editor', dryRun: true } })).status, 200)
  assert.equal(JSON.stringify(app.identity.store.grant(PA, carol.id)), grantBefore)
})

test('deleting an organization role: only an owner of every project (the superadmin) moves its members to admin; archived projects fall back to viewer', async () => {
  const r = (await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: { name: 'Reassign me', permissions: ['content:read'] } })).json.role.id as string
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', userIds: [carol.id], role: r } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${PA2}/members`, { body: { currentPassword: 'owner-password-1', userIds: [carol.id], role: r } })).status, 200)
  // An organization administrator who is not an owner: refused, like the project route for a project admin.
  const denied = await call('DELETE', `/v1/organizations/${A}/roles/${r}?reassign=admin`, as(orgAdmin))
  assert.equal(denied.status, 403, denied.text)
  assert.equal(app.identity.store.orgRole(A, r)?.id, r, 'not deleted')
  assert.equal((await call('DELETE', `/v1/projects/${PA}/roles/${(await call('POST', `/v1/projects/${PA}/roles`, { body: { name: 'Proj tmp', permissions: ['content:read'] } })).json.role.id}?reassign=admin`, as(projAdmin))).status, 403, 'the project route agrees')
  // Archive PA2, then reassign to editor: PA moves, PA2 (read-only) falls back to viewer.
  app.admin.setArchived(PA2, true)
  try {
    const ok = await call('DELETE', `/v1/organizations/${A}/roles/${r}?reassign=editor`, as(orgAdmin))
    assert.equal(ok.status, 200, ok.text)
    assert.deepEqual([ok.json.moved, ok.json.toViewer], [1, 1])
    assert.deepEqual([app.identity.store.grant(PA, carol.id)!.role, app.identity.store.grant(PA, carol.id)!.custom], ['editor', null])
    assert.deepEqual([app.identity.store.grant(PA2, carol.id)!.role, app.identity.store.grant(PA2, carol.id)!.custom], ['viewer', null])
    const ev = events('member.role_changed', { projectId: PA2 }).filter((e) => e.details.via === 'organization_role_deleted' && e.target_id === carol.id).at(-1)!
    assert.equal(ev.details.to, 'viewer')
  } finally { app.admin.setArchived(PA2, false) }
  // The superadmin (owner of every project) may move members to admin.
  const r2 = (await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: { name: 'Reassign me 2', permissions: ['content:read'] } })).json.role.id as string
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', userIds: [carol.id], role: r2 } })).status, 200)
  assert.equal((await call('DELETE', `/v1/organizations/${A}/roles/${r2}?reassign=admin`)).status, 200)
  assert.equal(app.identity.store.grant(PA, carol.id)!.role, 'admin')
  assert.equal((await call('PATCH', `/v1/projects/${PA}/members/${carol.id}`, { body: { role: 'viewer' } })).status, 200)
})

test('TES-555: GET /members?role= filters on the server, by a built-in role or a project or organization role (id or name); the denials stand', async () => {
  // Their own people and roles, so the earlier tests' changes do not matter.
  const pr = await call('POST', `/v1/projects/${PA}/roles`, { body: { name: 'Filter copy editor', permissions: ['content:read', 'content:write'] } })
  assert.equal(pr.status, 201, pr.text)
  const or = await call('POST', `/v1/organizations/${A}/roles`, { ...as(orgAdmin), body: { name: 'Filter reviewer', permissions: ['content:read'] } })
  assert.equal(or.status, 201, or.text)
  for (const [email, role] of [['f-proof@a.test', pr.json.role.id], ['f-review@a.test', or.json.role.id], ['f-viewer@a.test', 'viewer']] as const) {
    await person(email)
    const r = await call('POST', `/v1/projects/${PA}/members`, { body: { currentPassword: 'owner-password-1', email, role } })
    assert.equal(r.status, 201, r.text)
  }
  const emails = async (role: string) => {
    const r = await call('GET', `/v1/projects/${PA}/members?role=${encodeURIComponent(role)}`)
    assert.equal(r.status, 200, r.text)
    return { emails: r.json.members.map((m: any) => m.email).sort() as string[], total: r.json.total as number }
  }
  assert.deepEqual((await emails(pr.json.role.id)).emails, ['f-proof@a.test'], 'a project role by id')
  assert.deepEqual((await emails('Filter copy editor')).emails, ['f-proof@a.test'], 'by name')
  assert.deepEqual((await emails(or.json.role.id)).emails, ['f-review@a.test'], 'an organization role by id')
  assert.deepEqual((await emails('Filter reviewer')).emails, ['f-review@a.test'], 'by name')
  // A built-in role matches the members without a custom role (custom roles keep "viewer" as their fallback).
  const viewers = await emails('viewer')
  assert.ok(viewers.emails.includes('f-viewer@a.test'))
  assert.ok(!viewers.emails.includes('f-proof@a.test') && !viewers.emails.includes('f-review@a.test'))
  const all = (await call('GET', `/v1/projects/${PA}/members`)).json.members as any[]
  assert.equal(viewers.total, all.filter((m) => m.role === 'viewer' && !m.roleId).length, 'total counts the filtered members')
  assert.deepEqual((await emails('owner')).emails, all.filter((m) => m.role === 'owner' && !m.roleId).map((m) => m.email).sort())
  // Filtered before paging: the pages of the filter, not of everyone.
  const paged = await call('GET', `/v1/projects/${PA}/members?role=viewer&page=1&pageSize=1`)
  assert.equal(paged.json.total, viewers.total)
  assert.equal(paged.json.members.length, 1)
  // Unknown, or a role of another organization: 400 unknown_role with a hint.
  const bad = await call('GET', `/v1/projects/${PA}/members?role=nope`)
  assert.equal(bad.status, 400)
  assert.equal(bad.json.error.code, 'unknown_role')
  assert.ok(bad.json.error.hint)
  const other = await call('POST', `/v1/organizations/${B}/roles`, { body: { name: 'Beta only', permissions: ['content:read'] } })
  assert.equal(other.status, 201, other.text)
  assert.equal((await call('GET', `/v1/projects/${PA}/members?role=${other.json.role.id}`)).json.error.code, 'unknown_role')
  // The denials of the list stand with the filter: a token without admin, someone outside the project, anonymous.
  const reader = await h.token(['content:read'])
  assert.equal((await call('GET', `/v1/projects/${PA}/members?role=viewer`, { token: reader })).status, 403)
  assert.equal((await call('GET', `/v1/projects/${PA}/members?role=viewer`, as(outsider))).status, 404) // TES-902
  assert.equal((await call('GET', `/v1/projects/${PA}/members?role=viewer`, { anonymous: true })).status, 401)
  // MCP list_members: the same filter for agents.
  const admin = await h.token(['admin'])
  const t = await tool(admin, 'list_members', { role: 'Filter copy editor' })
  assert.ok(t.ok, JSON.stringify(t.raw))
  assert.deepEqual(t.data.members.map((m: any) => m.email), ['f-proof@a.test'])
  const tb = await tool(admin, 'list_members', { role: 'nope' })
  assert.equal(tb.ok, false)
  assert.match(JSON.stringify(tb.raw), /unknown_role/)
})
