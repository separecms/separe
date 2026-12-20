// 0.18 (WS-O1): organizations (docs/guides/organizations.md): the model and migration, access rules
// (administrators are admin of every project, developers create projects, members see only the people they share a
// project with, the superadmin does everything, suspended organizations are read-only), the HTTP routes with their
// denials, quotas, transfers, organization tokens, scoped agent credentials, MCP tools and module switches.
// The cross-organization leak suite is test/organizations-isolation.test.ts.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { SQLITE_ONLY } from './engines.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)

/** A user with a password (no memberships) and a session. */
async function person(email: string) {
  const user = app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
  const s = await h.login(email, PW)
  return { user, cookie: s.cookie, csrf: s.csrf }
}
type Session = { cookie: string; csrf: string }
const as = (s: Session) => ({ cookie: s.cookie, csrf: s.csrf })
let rpcId = 0
const rpc = async (token: string, method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpcId, method, params } })).json
const tool = async (token: string, name: string, args: Record<string, unknown> = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  const text = r.result?.content?.[0]?.text
  let data: any
  try { data = JSON.parse(text) } catch { data = text }
  return { ok: !r.result?.isError && !r.error, data, raw: r }
}

const A = app.admin.project(h.pid)!.organizationId // the default organization ("Default": localhost-like test URL keeps it)
let B = ''
let projectB = ''
let projectA2 = ''

test('a new instance: one default organization holds the projects; the first admin is its administrator', { skip: SQLITE_ONLY('the trigger message; Postgres: NOT NULL, checked in WS-O3') }, () => {
  assert.equal(A, 'org_default')
  const org = app.identity.orgs.get(A)!
  assert.equal(org.name, 'cms.test') // named after SEPARE_PUBLIC_URL's host at startup
  const owner = app.admin.userByEmail('owner@sec.test')!
  assert.equal(app.identity.orgs.role(A, owner.id), 'administrator')
  assert.equal(app.admin.project(h.pid)!.organizationId, A)
  // The database refuses a project without an organization (SQLite trigger; NOT NULL on Postgres).
  assert.throws(() => app.admin.db.prepare("INSERT INTO projects (id,name,settings,created_at,updated_at) VALUES ('nope1234','x','{}','t','t')").run(), /organization_id is required/)
})

test('the default organization is named after the instance once: a later start does not rename it', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-org-name-'))
  after(() => rmSync(dir, { recursive: true, force: true }))
  const first = new App(loadConfig({ dataDir: dir, publicUrl: 'https://cms.acme.example' }))
  const orgs = first.identity.orgs
  assert.deepEqual(orgs.list().map((o) => [o.id, o.name, o.slug]), [['org_default', 'cms.acme.example', 'cms-acme-example']])
  orgs.update('org_default', { name: 'Old Co' }) // the name is the administrators' to change
  first.admin.db.close()
  const again = new App(loadConfig({ dataDir: dir, publicUrl: 'https://other.example' }))
  assert.equal(again.identity.orgs.get('org_default')!.name, 'Old Co')
  again.admin.db.close()
})

// ------------------------------------------------------------------------------------------------ people
const aAdmin = await person('admin@a.test')
const aDev = await person('dev@a.test')
const aMember = await person('member@a.test')
const aMember2 = await person('member2@a.test')
const bAdmin = await person('admin@b.test')
const multi = await person('multi@ab.test')

test('superadmin: creates an organization with its first administrator; only the superadmin may', async () => {
  const denied = await call('POST', '/v1/organizations', { ...as(aAdmin), body: { name: 'Nope' } })
  assert.equal(denied.status, 403)
  const r = await call('POST', '/v1/organizations', { body: { currentPassword: 'owner-password-1', name: 'Beta Studio', administratorEmail: 'admin@b.test' } })
  assert.equal(r.status, 201, r.text)
  B = r.json.organization.id
  assert.equal(r.json.organization.slug, 'beta-studio')
  assert.equal(r.json.administrator.email, 'admin@b.test')
  assert.equal((await call('POST', '/v1/organizations', { body: { name: 'Other', slug: 'beta-studio' } })).json.error.code, 'slug_taken')
  // Members of A are added by the superadmin (an administrator of A could do it too).
  for (const [s, role] of [[aAdmin, 'administrator'], [aDev, 'developer'], [aMember, 'member'], [aMember2, 'member'], [multi, 'developer']] as const) {
    const m = await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: s.user.email, role } })
    assert.equal(m.status, 201, m.text)
  }
  // WS-O3 (O3-03): an account B does not know yet is invited, not added (the answer looks like one for a new address);
  // it joins when it accepts.
  const mb = await call('POST', `/v1/organizations/${B}/members`, { ...as(bAdmin), body: { email: 'multi@ab.test', role: 'developer' } })
  assert.equal(mb.status, 201, mb.text)
  assert.equal(mb.json.member, null)
  assert.equal(mb.json.invitation.email, 'multi@ab.test')
  assert.equal(app.identity.orgs.role(B, multi.user.id) ?? null, null)
  const ticket = new URLSearchParams(new URL(mb.json.inviteUrl).hash.slice(1)).get('ticket')
  const acc = await call('POST', '/v1/auth/accept-invite', { ...as(multi), body: { ticket } })
  assert.equal(acc.status, 200, acc.text)
  assert.equal(acc.json.organizationId, B)
  // B's project, created by its administrator.
  const p = await call('POST', `/v1/organizations/${B}/projects`, { ...as(bAdmin), body: { name: 'Beta site' } })
  assert.equal(p.status, 201, p.text)
  projectB = p.json.project.id
  assert.equal(app.admin.project(projectB)!.organizationId, B)
})

test('GET /v1/organizations lists the caller\'s organizations with roles; the superadmin sees all', async () => {
  const mine = await call('GET', '/v1/organizations', as(multi))
  assert.deepEqual(mine.json.organizations.map((o: any) => [o.id, o.role]).sort(), [[A, 'developer'], [B, 'developer']].sort())
  const a = await call('GET', '/v1/organizations', as(aMember))
  assert.deepEqual(a.json.organizations.map((o: any) => o.id), [A])
  const all = await call('GET', '/v1/organizations')
  assert.ok(all.json.organizations.length >= 2)
  assert.ok(all.json.organizations.every((o: any) => o.role === 'administrator'))
  assert.equal((await call('GET', '/v1/organizations', { anonymous: true })).status, 401)
  const me = await call('GET', '/v1/auth/me', as(multi))
  assert.equal(me.json.organizations.length, 2)
})

test('an outsider gets 404 organization_not_found, whether the organization exists or not', async () => {
  for (const path of [`/v1/organizations/${B}`, `/v1/organizations/${B}/members`, `/v1/organizations/${B}/projects`, '/v1/organizations/org_missing']) {
    const r = await call('GET', path, as(aMember))
    assert.equal(r.status, 404, path)
    assert.equal(r.json.error.code, 'organization_not_found', path)
    assert.ok(r.json.error.hint)
  }
})

test('developers create projects; members cannot; several organizations need organizationId', async () => {
  const member = await call('POST', '/v1/projects', { ...as(aMember), body: { name: 'Member project' } })
  assert.equal(member.status, 403)
  const dev = await call('POST', '/v1/projects', { ...as(aDev), body: { name: 'Dev project' } })
  assert.equal(dev.status, 201, dev.text)
  projectA2 = dev.json.project.id
  assert.equal(dev.json.project.organization.id, A)
  assert.equal(app.identity.store.grant(projectA2, aDev.user.id)?.role, 'owner', 'the creator owns the project')
  const required = await call('POST', '/v1/projects', { ...as(multi), body: { name: 'Where?' } })
  assert.equal(required.status, 400)
  assert.equal(required.json.error.code, 'organization_required')
  assert.equal(required.json.error.details.organizations.length, 2)
  const named = await call('POST', '/v1/projects', { ...as(multi), body: { name: 'In B', organizationId: B } })
  assert.equal(named.status, 201, named.text)
  assert.equal(named.json.project.organizationId, B)
  // A developer of A cannot create in B (cannot even see it).
  assert.equal((await call('POST', '/v1/projects', { ...as(aDev), body: { name: 'x', organizationId: B } })).json.error.code, 'organization_not_found')
  // Members of A join through the project: aMember edits the Security project, aMember2 the developer's project.
  assert.equal((await call('POST', `/v1/projects/${h.pid}/members`, { body: { email: 'member@a.test', role: 'editor' } })).status, 201)
  assert.equal((await call('POST', `/v1/projects/${projectA2}/members`, { ...as(aDev), body: { email: 'member2@a.test', role: 'viewer' } })).status, 201)
})

test('organization administrators are admin of every project of their organization, and of no other', async () => {
  const list = await call('GET', '/v1/projects', as(aAdmin))
  const ids = list.json.projects.map((p: any) => p.id)
  assert.ok(ids.includes(h.pid) && ids.includes(projectA2))
  assert.ok(!ids.includes(projectB))
  assert.ok(list.json.projects.every((p: any) => p.organization.id === A))
  const view = await call('GET', `/v1/projects/${h.pid}`, as(aAdmin))
  assert.equal(view.json.role, 'admin')
  assert.equal(view.json.organizationRole, 'administrator')
  assert.equal(view.json.organization.id, A)
  assert.equal((await call('PATCH', `/v1/projects/${projectA2}`, { ...as(aAdmin), body: { name: 'Renamed by org admin' } })).status, 200)
  // Not in B.
  assert.equal((await call('GET', `/v1/projects/${projectB}`, as(aAdmin))).status, 404) // TES-743: as for an unknown project
  assert.equal((await call('GET', `/v1/projects/${projectB}/members`, as(aAdmin))).status, 404)
  // A developer has no project access through the organization role: outside the project, as for an unknown one (TES-902).
  assert.equal((await call('GET', `/v1/projects/${h.pid}`, as(aDev))).status, 404)
})

test('members see the people they share a project with and the administrators, by name; administrators see everyone', async () => {
  const m = await call('GET', `/v1/organizations/${A}/members`, as(aMember))
  const uid = (email: string) => app.admin.userByEmail(email)!.id
  const ids = m.json.members.map((x: any) => x.userId)
  assert.ok(ids.includes(uid('member@a.test')) && ids.includes(uid('owner@sec.test')))
  assert.ok(!ids.includes(uid('member2@a.test')), 'no shared project with member2')
  assert.ok(ids.includes(uid('admin@a.test')), 'TES-865: the administrators, whom a member asks for access')
  assert.ok(m.json.members.every((x: any) => !('email' in x) && !('status' in x)), 'TES-865: names only, emails stay with administrators')
  assert.deepEqual(m.json.invitations, [])
  assert.equal(m.json.visibility, 'shared-projects')
  const admin = await call('GET', `/v1/organizations/${A}/members`, as(aAdmin))
  assert.ok(admin.json.members.some((x: any) => x.email === 'member2@a.test'))
  assert.equal(admin.json.visibility, 'all')
  // Members see only the projects they can open.
  const projects = await call('GET', `/v1/organizations/${A}/projects`, as(aMember))
  assert.deepEqual(projects.json.projects.map((p: any) => p.id), [h.pid])
})

test('member management: invitations, roles, the last administrator, denials', async () => {
  // A member cannot invite; a developer cannot either.
  for (const s of [aMember, aDev]) assert.equal((await call('POST', `/v1/organizations/${A}/members`, { ...as(s), body: { email: 'x@a.test' } })).status, 403)
  const inv = await call('POST', `/v1/organizations/${A}/members`, { ...as(aAdmin), body: { email: 'new@a.test', role: 'developer' } })
  assert.equal(inv.status, 201, inv.text)
  assert.equal(inv.json.member, null)
  assert.equal(inv.json.invitation.role, 'developer')
  assert.ok(inv.json.inviteUrl, 'no email transport: the administrator gets the link')
  // Accepting creates the account with the organization role.
  const ticket = new URLSearchParams(new URL(inv.json.inviteUrl).hash.slice(1)).get('ticket')!
  const preview = await call('POST', '/v1/auth/accept-invite/check', { anonymous: true, body: { ticket } })
  assert.equal(preview.json.invitation.organization.id, A)
  const acc = await call('POST', '/v1/auth/accept-invite', { anonymous: true, body: { ticket, password: 'new-password-123', name: 'New' } })
  assert.equal(acc.status, 200, acc.text)
  assert.equal(acc.json.organizationId, A)
  assert.equal(app.identity.orgs.role(A, acc.json.user.id), 'developer')
  // Instance-level invitation lists do not show organization invitations.
  assert.ok(!(await call('GET', '/v1/instance/invitations')).json.invitations.some((i: any) => i.email === 'new@a.test'))
  assert.equal((await call('POST', `/v1/organizations/${A}/members`, { ...as(aAdmin), body: { email: 'dev@a.test' } })).json.error.code, 'already_member')
  // The last administrator of B cannot be demoted or removed.
  const demote = await call('PATCH', `/v1/organizations/${B}/members/${bAdmin.user.id}`, { ...as(bAdmin), body: { role: 'member' } })
  assert.equal(demote.status, 409)
  assert.equal(demote.json.error.code, 'last_administrator')
  assert.equal((await call('DELETE', `/v1/organizations/${B}/members/${bAdmin.user.id}`)).json.error.code, 'last_administrator')
  // Role changes and removal (removal drops the person's memberships in the organization's projects).
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members/${acc.json.user.id}`, { ...as(aAdmin), body: { role: 'member' } })).status, 200)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/members/${acc.json.user.id}`, { ...as(aDev), body: { currentPassword: 'member-password-1', role: 'administrator' } })).status, 403)
  assert.equal((await call('DELETE', `/v1/organizations/${A}/members/${acc.json.user.id}`, as(aAdmin))).status, 204)
  assert.equal(app.identity.orgs.role(A, acc.json.user.id), undefined)
})

test('PATCH: developers rename, administrators change settings, only the superadmin sets quotas and suspends', async () => {
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { ...as(aMember), body: { name: 'X' } })).status, 403)
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { ...as(aDev), body: { name: 'Alpha' } })).status, 200)
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { ...as(aDev), body: { settings: { defaultRole: 'none' } } })).status, 403)
  const s = await call('PATCH', `/v1/organizations/${A}`, { ...as(aAdmin), body: { settings: { defaultRole: 'member' } } })
  assert.equal(s.status, 200, s.text)
  // TES-677: the switches have their own routes; PATCH refuses them before anything is saved (the default role too).
  const before = JSON.stringify(h.app.identity.orgs.get(A)!.settings)
  for (const [k, route] of [['plugins', 'plugins'], ['modules', 'modules']] as const) {
    const r = await call('PATCH', `/v1/organizations/${A}`, { ...as(aAdmin), body: { settings: { defaultRole: 'none', [k]: { seo: false, automations: false } } } })
    assert.deepEqual([r.status, r.json.error.code, r.json.error.details.section], [400, 'bad_request', k], r.text)
    assert.match(r.json.error.hint, new RegExp(`PATCH /v1/organizations/${A}/${route} .*update_settings \\{ scope: "organization", section: "${k}" \\}`))
    assert.equal(JSON.stringify(h.app.identity.orgs.get(A)!.settings), before, `${k}: nothing was written`)
  }
  const sw = await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aAdmin), body: { plugins: { seo: false } } })
  assert.deepEqual(sw.json.stored, { seo: false }) // TES-517 (B12): the shape of every level
  const back = await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aAdmin), body: { plugins: { seo: true } } })
  assert.deepEqual(back.json.stored, {}, 'true inherits the server again: nothing is stored')
  assert.equal((await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aAdmin), body: { plugins: { seo: { enabled: false } } } })).status, 400, 'one shape: true, false or null')
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { ...as(aAdmin), body: { quotas: { projects: 1 } } })).status, 403)
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { ...as(aAdmin), body: { suspended: true } })).status, 403)
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { ...as(aAdmin), body: { quotas: { projects: -1 } } })).status, 403)
  assert.equal((await call('PATCH', `/v1/organizations/${A}`, { body: { quotas: { projects: -1 } } })).status, 400)
})

test('quotas: projects and members (409 quota_exceeded with details), API requests (429); usage', async () => {
  const q = await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { projects: 2, members: 2 } } })
  assert.equal(q.status, 200, q.text)
  const over = await call('POST', `/v1/organizations/${B}/projects`, { ...as(bAdmin), body: { name: 'Third' } })
  assert.equal(over.status, 409)
  assert.equal(over.json.error.code, 'quota_exceeded')
  assert.deepEqual(over.json.error.details, { quota: 'projects', limit: 2, usage: 2 })
  assert.ok(over.json.error.hint)
  const members = await call('POST', `/v1/organizations/${B}/members`, { ...as(bAdmin), body: { email: 'someone@b.test' } })
  assert.equal(members.json.error.code, 'quota_exceeded')
  assert.equal(members.json.error.details.quota, 'members')
  assert.equal((await call('GET', `/v1/projects/${projectB}`, as(bAdmin))).status, 200) // a served request (refused ones do not count: WS-O3)
  const usage = await call('GET', `/v1/organizations/${B}`, as(bAdmin)) // 0.121: the organization read holds its quotas and usage
  assert.equal(usage.status, 200)
  assert.deepEqual(usage.json.organization.quotas, { projects: 2, members: 2 })
  assert.equal(usage.json.usage.projects, 2)
  assert.equal(usage.json.usage.members, 2)
  assert.equal(typeof usage.json.usage.storageBytes, 'number')
  assert.ok(usage.json.usage.apiRequestsThisMonth > 0, 'project requests are counted')
  // API requests: past the monthly quota, project routes answer 429 to tokens, agents and anonymous callers; people
  // signed in to the Studio and the superadmin are never locked out (WS-O3: their requests still count).
  const bToken = (await call('POST', `/v1/projects/${projectB}/tokens`, { ...as(bAdmin), body: { currentPassword: 'member-password-1', label: 'site', role: 'viewer' } })).json.secret as string
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { apiRequestsPerMonth: 1 } } })
  const r = await call('GET', `/v1/projects/${projectB}`, { token: bToken })
  assert.equal(r.status, 429)
  assert.equal(r.json.error.code, 'quota_exceeded')
  assert.equal(r.json.error.details.quota, 'apiRequestsPerMonth')
  assert.equal((await call('GET', `/v1/projects/${projectB}`)).status, 200)
  assert.equal((await call('GET', `/v1/projects/${projectB}`, as(bAdmin))).status, 200)
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: null } })
  assert.equal((await call('GET', `/v1/projects/${projectB}`, as(bAdmin))).status, 200)
  // Storage: an upload that would pass the quota is refused.
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { storageBytes: 10 } } })
  const svg = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"><rect width="4" height="4" fill="red"/></svg>')
  const up = await call('POST', `/p/${projectB}/v1/assets/images/production?filename=a.svg`, { ...as(bAdmin), raw: svg, headers: { 'content-type': 'image/svg+xml' } })
  assert.equal(up.status, 409, up.text)
  assert.equal(up.json.error.details.quota, 'storageBytes')
  // Members: adding someone new to a project of B counts toward B's members.
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { members: app.identity.orgs.memberCount(B) } } })
  const join = await call('POST', `/v1/projects/${projectB}/members`, { ...as(bAdmin), body: { email: 'member@a.test', role: 'viewer' } })
  assert.equal(join.status, 409)
  assert.equal(join.json.error.details.quota, 'members')
  assert.equal((await call('POST', `/v1/projects/${projectB}/invitations`, { ...as(bAdmin), body: { email: 'fresh@b.test', role: 'viewer' } })).json.error.code, 'quota_exceeded')
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: null } })
})

test('a suspended organization: its projects are read-only (423), reads keep working, the superadmin lifts it', async () => {
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { body: { suspended: true } })).status, 200)
  const write = await call('PATCH', `/v1/projects/${projectB}`, { ...as(bAdmin), body: { name: 'Nope' } })
  assert.equal(write.status, 423)
  assert.equal(write.json.error.code, 'organization_suspended')
  assert.ok(write.json.error.hint)
  const mutate = await call('POST', `/p/${projectB}/v1/data/mutate/production`, { ...as(bAdmin), body: { mutations: [{ create: { _type: 'post', title: 'x' } }] } })
  assert.equal(mutate.status, 423)
  assert.equal((await call('GET', `/v1/projects/${projectB}`, as(bAdmin))).status, 200)
  assert.equal((await call('POST', `/v1/organizations/${B}/projects`, { ...as(bAdmin), body: { name: 'x' } })).json.error.code, 'organization_suspended')
  assert.equal((await call('GET', '/v1/organizations', as(bAdmin))).json.organizations[0].suspended, true)
  assert.equal((await call('PATCH', `/v1/organizations/${B}`, { body: { suspended: false } })).status, 200)
  assert.equal((await call('PATCH', `/v1/projects/${projectB}`, { ...as(bAdmin), body: { name: 'Beta site' } })).status, 200)
})

test('transfer: needs administrator in the source and administrator or developer in the target; dry run first', async () => {
  // aAdmin is administrator of A but not a member of B: not allowed (B is invisible: 404).
  const noTarget = await call('POST', `/v1/projects/${projectA2}/transfer`, { ...as(aAdmin), body: { organizationId: B, dryRun: true } })
  assert.equal(noTarget.json.error.code, 'organization_not_found')
  // multi is developer in both, not a member of the project: outside it, as for an unknown project (TES-902).
  const notAdmin = await call('POST', `/v1/projects/${projectA2}/transfer`, { ...as(multi), body: { organizationId: B } })
  assert.equal(notAdmin.status, 404)
  assert.equal(notAdmin.json.error.code, 'not_found')
  // Make multi administrator of A: allowed (developer in B).
  await call('PATCH', `/v1/organizations/${A}/members/${multi.user.id}`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', role: 'administrator' } })
  const dry = await call('POST', `/v1/projects/${projectA2}/transfer`, { ...as(multi), body: { organizationId: B, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.to.id, B)
  assert.ok(dry.json.membersJoining.includes('member2@a.test'))
  assert.equal(app.admin.project(projectA2)!.organizationId, A, 'a dry run changes nothing')
  // The target's project quota applies.
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: { projects: 2 } } })
  assert.equal((await call('POST', `/v1/projects/${projectA2}/transfer`, { ...as(multi), body: { organizationId: B } })).json.error.code, 'quota_exceeded')
  await call('PATCH', `/v1/organizations/${B}`, { body: { quotas: null } })
  const done = await call('POST', `/v1/projects/${projectA2}/transfer`, { ...as(multi), body: { organizationId: B } })
  assert.equal(done.status, 200, done.text)
  assert.equal(app.admin.project(projectA2)!.organizationId, B)
  assert.equal(app.identity.orgs.role(B, aMember2.user.id), 'member', 'project members join the target organization')
  // aAdmin lost the organization access to it; B's administrator gained it.
  assert.equal((await call('GET', `/v1/projects/${projectA2}`, as(aAdmin))).status, 404) // TES-743: a project of another organization
  assert.equal((await call('GET', `/v1/projects/${projectA2}`, as(bAdmin))).json.role, 'admin')
  // The superadmin moves it back.
  const back = await call('POST', `/v1/projects/${projectA2}/transfer`, { body: { organizationId: A } })
  assert.equal(back.status, 200, back.text)
  assert.equal(app.admin.project(projectA2)!.organizationId, A)
})

test('organization tokens: the agents\' master token, valid only inside their organization', async () => {
  // Only people create them (and only administrators).
  assert.equal((await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aDev), body: { currentPassword: 'member-password-1', role: 'developer' } })).status, 403)
  const t = await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', label: 'A agent', role: 'administrator' } })
  assert.equal(t.status, 201, t.text)
  const admin = t.json.secret as string
  assert.match(admin, /^tsg_/)
  const dev = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', label: 'A dev', role: 'developer' } })).json.secret as string
  assert.equal((await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', role: 'owner' } })).json.error.code, 'unknown_role')
  // Inside A: every project, admin (administrator) or developer.
  const list = await call('GET', '/v1/projects', { token: admin })
  assert.deepEqual(list.json.projects.map((p: any) => p.id).sort(), [...app.identity.orgs.projectIds(A)].sort())
  assert.equal((await call('GET', `/v1/projects/${h.pid}/members`, { token: admin })).status, 200)
  assert.equal((await call('GET', `/v1/projects/${h.pid}/members`, { token: dev })).status, 403, 'developer: no members')
  assert.equal((await call('GET', `/v1/projects/${h.pid}/schema`, { token: dev })).status, 200)
  const created = await call('POST', '/v1/projects', { token: dev, body: { name: 'Made by an agent' } })
  assert.equal(created.status, 201, created.text)
  assert.equal(created.json.project.organizationId, A)
  // Outside A: nothing.
  assert.equal((await call('GET', `/v1/projects/${projectB}`, { token: admin })).status, 404) // TES-743
  assert.equal((await call('GET', `/v1/projects/${projectB}/tokens`, { token: admin })).status, 404)
  assert.equal((await call('GET', `/p/${projectB}/v1/data/query/production?query=*&perspective=drafts`, { token: admin })).status, 404) // TES-902
  assert.equal((await call('GET', `/v1/organizations/${B}`, { token: admin })).json.error.code, 'organization_not_found')
  assert.equal((await call('POST', '/v1/projects', { token: admin, body: { name: 'x', organizationId: B } })).json.error.code, 'organization_not_found')
  // A token cannot mint or revoke organization tokens (Studio only, TES-856), and a developer token cannot manage members.
  const mint = await call('POST', `/v1/organizations/${A}/tokens`, { token: admin, body: { role: 'administrator' } })
  assert.deepEqual([mint.status, mint.json.error.code], [403, 'studio_only'], mint.text)
  assert.match(mint.json.error.details.url, new RegExp(`/admin/organizations/${A}/settings/tokens$`))
  assert.equal((await call('POST', `/v1/organizations/${A}/members`, { token: dev, body: { email: 'z@a.test' } })).status, 403)
  // Revoked tokens stop working.
  const id = t.json.token.id
  assert.equal((await call('DELETE', `/v1/organizations/${A}/tokens/${id}`, as(aAdmin))).status, 204)
  assert.equal((await call('GET', '/v1/projects', { token: admin })).status, 401)
})

// TES-532 (owner): organization tokens get a rate limit like project and instance tokens (REST and MCP).
test('organization tokens: a rate limit set on creation and changed later; 429 when spent', async () => {
  const bad = await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', label: 'bad', role: 'developer', rateLimit: 0 } })
  assert.equal(bad.status, 400, bad.text)
  const t = await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', label: 'limited', role: 'developer', rateLimit: 2 } })
  assert.equal(t.status, 201, t.text)
  assert.equal(t.json.token.rateLimit, 2)
  const secret = t.json.secret as string
  assert.equal((await call('GET', '/v1/projects', { token: secret })).status, 200)
  assert.equal((await call('GET', '/v1/projects', { token: secret })).status, 200)
  const over = await call('GET', '/v1/projects', { token: secret })
  assert.equal(over.status, 429, over.text)
  assert.equal(over.json.error.code, 'rate_limited')
  assert.match(over.json.error.hint, /Tokens & connections/)
  // MCP spends the same budget.
  const rpc = await call('POST', '/mcp', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.equal(rpc.status, 429)
  // Changed later (people only), alone or with the policy; null removes it.
  const id = t.json.token.id
  assert.equal((await call('PATCH', `/v1/organizations/${A}/tokens/${id}`, { ...as(aAdmin), body: { rateLimit: 100001 } })).status, 400)
  const up = await call('PATCH', `/v1/organizations/${A}/tokens/${id}`, { ...as(aAdmin), body: { rateLimit: null, policy: { requireApproval: ['content.publish'] } } })
  assert.equal(up.status, 200, up.text)
  assert.deepEqual([up.json.token.rateLimit, up.json.token.agentPolicy], [null, { requireApproval: ['content.publish'] }])
  const keep = await call('PATCH', `/v1/organizations/${A}/tokens/${id}`, { ...as(aAdmin), body: { rateLimit: 500 } })
  assert.deepEqual([keep.json.token.rateLimit, keep.json.token.agentPolicy], [500, { requireApproval: ['content.publish'] }], 'a key left out keeps its value')
  assert.equal((await call('GET', '/v1/projects', { token: secret })).status, 200)
  const listed = (await call('GET', `/v1/organizations/${A}/tokens`, as(aAdmin))).json.tokens.find((x: any) => x.id === id)
  assert.equal(listed.rateLimit, 500)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/tokens/${id}`, { token: secret, body: { rateLimit: 1 } })).status, 403, 'not by a token')
})

test('organization tokens on MCP: list_organizations, create_project in the organization, no other organization', async () => {
  const dev = (await call('POST', `/v1/organizations/${A}/tokens`, { ...as(aAdmin), body: { currentPassword: 'member-password-1', label: 'mcp dev', role: 'developer' } })).json.secret as string
  const orgsList = await tool(dev, 'list_organizations')
  assert.ok(orgsList.ok, JSON.stringify(orgsList.raw))
  assert.deepEqual(orgsList.data.organizations.map((o: any) => o.id), [A])
  const lp = await tool(dev, 'list_projects')
  assert.ok(lp.data.projects.every((p: any) => p.organization.id === A))
  assert.equal(lp.data.canCreateProjects, true)
  const made = await tool(dev, 'create_project', { name: 'MCP made' })
  assert.ok(made.ok, JSON.stringify(made.raw))
  assert.equal(app.admin.project(made.data.project.id)!.organizationId, A)
  const other = await tool(dev, 'create_project', { name: 'x', organizationId: B })
  assert.equal(other.ok, false)
  // call_api reaches the project's organization routes, never another organization's.
  const own = await tool(dev, 'call_api', { project: h.pid, method: 'GET', path: `/v1/organizations/${A}` })
  assert.ok(own.ok, JSON.stringify(own.raw))
  const foreign = await tool(dev, 'call_api', { project: h.pid, method: 'GET', path: `/v1/organizations/${B}` })
  assert.equal(foreign.ok, false)
})

test('personal agent tokens reach chosen organizations (TES-446: or all of them); the superadmin keeps the instance scope', async () => {
  // TES-446: no organization_required any more: without a choice a token reaches every organization of its user.
  const everywhere = await call('POST', '/v1/auth/agent-tokens', { ...as(multi), body: { currentPassword: 'member-password-1', label: 'x' } })
  assert.equal(everywhere.status, 201, everywhere.text)
  assert.equal(everywhere.json.token.scope, 'all')
  const both = await tool(everywhere.json.secret, 'list_organizations')
  assert.ok(both.data.organizations.length > 1, JSON.stringify(both.data))
  const pat = await call('POST', '/v1/auth/agent-tokens', { ...as(multi), body: { currentPassword: 'member-password-1', label: 'B only', organizations: [{ id: B }] } })
  assert.equal(pat.status, 201, pat.text)
  assert.deepEqual(pat.json.token.organizations.map((o: any) => o.id), [B])
  const lp = await tool(pat.json.secret, 'list_projects')
  assert.ok(lp.data.projects.length > 0)
  assert.ok(lp.data.projects.every((p: any) => p.organization.id === B), JSON.stringify(lp.data.projects))
  const lo = await tool(pat.json.secret, 'list_organizations')
  assert.deepEqual(lo.data.organizations.map((o: any) => o.id), [B])
  // Its organization scope holds on organization routes too.
  const foreign = await tool(pat.json.secret, 'get_organization', { organizationId: A })
  assert.equal(foreign.ok, false)
  assert.equal(foreign.data.code ?? foreign.data.error?.code ?? 'organization_not_found', 'organization_not_found')
  // Projects of a part must be in its organization.
  assert.equal((await call('POST', '/v1/auth/agent-tokens', { ...as(multi), body: { currentPassword: 'member-password-1', label: 'x', organizations: [{ id: B, projects: [h.pid] }] } })).status, 400, 'a project of another organization')
  // The superadmin: instance scope without organizations (create_organization available), or limited to some.
  const root = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'root' } })
  assert.equal(root.json.token.scope, 'instance')
  const tools = (await rpc(root.json.secret, 'tools/list')).result.tools.map((t: any) => t.name)
  for (const n of ['create_organization', 'create_project', 'list_organizations', 'call_api']) assert.ok(tools.includes(n), n)
  // TES-856: users and their roles are a Studio area: no set_user_role, and call_api refuses the route with studio_only.
  assert.ok(!tools.includes('set_user_role'), 'set_user_role is not a tool')
  const role = await tool(root.json.secret, 'call_api', { method: 'PATCH', path: `/v1/instance/users/${multi.user.id}`, body: { isInstanceAdmin: true }, confirm: true })
  assert.equal(role.data?.error?.code, 'studio_only', JSON.stringify(role.raw))
  assert.equal(app.admin.userById(multi.user.id)!.isInstanceAdmin, false)
  const scoped = await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'root in B', organizations: [{ id: B }] } })
  const scopedTools = (await rpc(scoped.json.secret, 'tools/list')).result.tools.map((t: any) => t.name)
  assert.ok(!scopedTools.includes('create_organization'), 'an organization-scoped credential is not the instance master token')
  // TES-712: nor does its call_api reach the instance routes.
  assert.equal((await tool(scoped.json.secret, 'call_api', { path: '/v1/instance/users' })).data.error.code, 'path_not_allowed')
  const sp = await tool(scoped.json.secret, 'list_projects')
  assert.ok(sp.data.projects.every((p: any) => p.organization.id === B))
})

test('MCP organizations tool set: get_organization, usage, create_organization; invitations and transfers are the Studio\'s', async () => {
  const root = (await call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'root tools' } })).json.secret as string
  const g = await tool(root, 'get_organization', { organizationId: B })
  assert.ok(g.ok, JSON.stringify(g.raw))
  assert.equal(g.data.organization.id, B)
  assert.ok(g.data.usage)
  assert.equal(g.data.usage.projects, app.identity.orgs.projectCount(B))
  assert.ok('quotas' in g.data.organization, 'usage and quotas are part of get_organization (0.121)')
  // TES-856: invitations are a Studio area: invite_members is not a tool, call_api refuses the route, a person invites.
  const inv = await tool(root, 'invite_members', { scope: 'organization', organizationId: B, emails: ['agent-invited@b.test'], role: 'member' })
  assert.equal(inv.ok, false)
  assert.equal(inv.raw.error?.data?.code, 'unknown_tool', JSON.stringify(inv.raw))
  const invApi = await tool(root, 'call_api', { method: 'POST', path: `/v1/organizations/${B}/members`, body: { emails: ['agent-invited@b.test'], role: 'member' }, confirm: true })
  assert.equal(invApi.data?.error?.code, 'studio_only', JSON.stringify(invApi.raw))
  assert.match(invApi.data.error.details.url, new RegExp(`/admin/organizations/${B}/settings/members$`))
  const invPerson = await call('POST', `/v1/organizations/${B}/members`, { ...as(bAdmin), body: { email: 'agent-invited@b.test', role: 'member' } })
  assert.ok(invPerson.status < 300, invPerson.text)
  // A transfer is Studio only too: call_api refuses it, also as a dry run; a person's dry run answers.
  const transfer = (more: Record<string, unknown>) => tool(root, 'call_api', { project: projectA2, method: 'POST', path: `/v1/projects/${projectA2}/transfer`, body: { organizationId: B }, ...more })
  const noConfirm = await transfer({})
  assert.equal(noConfirm.ok, false)
  const dry = await transfer({ dryRun: true })
  assert.equal(dry.data?.error?.code, 'studio_only', JSON.stringify(dry.raw))
  assert.equal(app.admin.project(projectA2)!.organizationId, A, 'not moved')
  const personDry = await call('POST', `/v1/projects/${projectA2}/transfer`, { body: { organizationId: B, dryRun: true } })
  assert.equal(personDry.json.dryRun, true, personDry.text)
  const org = await tool(root, 'create_organization', { name: 'Gamma', quotas: { projects: 1 } })
  assert.ok(org.ok, JSON.stringify(org.raw))
  assert.deepEqual(org.data.organization.quotas, { projects: 1 })
  // The tool set is listed with ?toolsets=organizations (TES-517). TES-875: an account (a personal credential, an
  // organization token) keeps list_projects, list_organizations and create_project in its default list; the rest of the set is not core.
  const core = (await call('POST', '/mcp', { token: root, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools.map((t: any) => t.name)
  for (const n of ['list_projects', 'list_organizations', 'create_project', 'whoami']) assert.ok(core.includes(n), n)
  assert.ok(!core.includes('get_organization') && !core.includes('create_organization'))
  const orgSet = (await call('POST', '/mcp?toolsets=organizations', { token: root, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })).json.result.tools.map((t: any) => t.name)
  for (const n of ['list_organizations', 'get_organization', 'create_organization', 'create_project']) assert.ok(orgSet.includes(n), n)
  // Delete: only empty organizations.
  // Only the superadmin deletes an organization; its own administrator cannot.
  const byOrgAdmin = await call('DELETE', `/v1/organizations/${B}`, as(bAdmin))
  assert.equal(byOrgAdmin.status, 403)
  assert.equal(byOrgAdmin.json.error.details.required, 'instance:admin')
  assert.equal((await call('DELETE', `/v1/organizations/${B}`)).json.error.code, 'organization_not_empty')
  assert.equal((await call('DELETE', `/v1/organizations/${org.data.organization.id}`, as(aAdmin))).status, 404)
  assert.equal((await call('DELETE', `/v1/organizations/${org.data.organization.id}`)).status, 204)
})

test('modules per organization: within the instance setting; projects follow their organization', async () => {
  await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: false, forms: false, automations: true, firewall: false, translation: false, analytics: true, profiles: false, calendar: false } } })
  // An organization only turns modules off: true for one the server keeps off is accepted and changes nothing.
  const inherit = await call('PATCH', `/v1/organizations/${A}/modules`, { ...as(aAdmin), body: { modules: { firewall: true } } })
  assert.equal(inherit.status, 200, inherit.text)
  assert.deepEqual(inherit.json.stored, {})
  assert.deepEqual(inherit.json.modules.find((m: any) => m.name === 'firewall'), { name: 'firewall', enabled: false, source: 'instance' })
  assert.equal((await call('PATCH', `/v1/organizations/${A}/modules`, { ...as(aAdmin), body: { enabled: ['analytics'] } })).status, 400, 'the list of 0.68 is gone')
  assert.equal((await call('PATCH', `/v1/organizations/${A}/modules`, { ...as(aAdmin), body: { modules: { nope: false } } })).status, 400)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/modules`, { ...as(aDev), body: { modules: { automations: false } } })).status, 403)
  const ok = await call('PATCH', `/v1/organizations/${A}/modules`, { ...as(aAdmin), body: { modules: { automations: false } } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.stored, { automations: false })
  assert.deepEqual((await call('GET', `/v1/organizations/${A}`, as(aAdmin))).json.organization.settings.modules, { automations: false })
  const mods = (await call('GET', `/v1/projects/${h.pid}`)).json.modules as { name: string; enabled: boolean; source: string }[]
  assert.equal(mods.find((m) => m.name === 'analytics')!.enabled, true)
  assert.deepEqual(mods.find((m) => m.name === 'automations'), { name: 'automations', enabled: false, source: 'organization' })
  assert.equal((await call('GET', `/v1/projects/${h.pid}/automations`)).json.error.code, 'module_disabled')
  // B is not limited: automations on there.
  assert.equal((await call('GET', `/v1/projects/${projectB}`)).json.modules.find((m: any) => m.name === 'automations').enabled, true)
  await call('PATCH', `/v1/organizations/${A}/modules`, { ...as(aAdmin), body: { modules: { automations: null } } })
  // Plugins take the same body on the same kind of route.
  assert.equal((await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aDev), body: { plugins: { seo: false } } })).status, 403)
  assert.equal((await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aAdmin), body: { plugins: { 'not a name': false } } })).status, 400)
  const pl = await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aAdmin), body: { plugins: { seo: false } } })
  assert.equal(pl.status, 200, pl.text)
  assert.deepEqual(pl.json.stored, { seo: false })
  assert.deepEqual(h.app.identity.orgs.get(A)!.settings.plugins, { seo: false })
  assert.equal((await call('PATCH', `/v1/organizations/${A}/plugins`, { ...as(aAdmin), body: { plugins: { seo: null } } })).json.stored.seo, undefined)
  await call('PATCH', '/v1/instance/modules', { body: { modules: { ai: false, forms: false, automations: false, firewall: false, translation: false, analytics: false, profiles: false, calendar: false } } })
})

test('organization audit log: administrators read their organization\'s entries only', async () => {
  const a = await call('GET', `/v1/organizations/${A}/activity?pageSize=500`, as(aAdmin))
  assert.equal(a.status, 200)
  assert.ok(a.json.events.length > 0)
  assert.ok(a.json.events.every((e: any) => e.organizationId === A), 'no entries of other organizations')
  assert.equal((await call('GET', `/v1/organizations/${A}/activity`, as(aMember))).status, 403)
  assert.equal((await call('GET', `/v1/organizations/${B}/activity`, as(aAdmin))).status, 404)
  const inst = await call('GET', `/v1/instance/activity?organization=${B}&pageSize=500`)
  assert.ok(inst.json.events.length > 0 && inst.json.events.every((e: any) => e.organizationId === B))
})

test('the superadmin creating a project without organizationId: their own organization (the one they are a member of)', async () => {
  const r = await call('POST', '/v1/projects', { body: { name: 'Superadmin default' } })
  assert.equal(r.status, 201, r.text)
  assert.equal(r.json.project.organizationId, A)
})

test('TES-350: the superadmin creating a project in another organization does not become its member', async () => {
  const owner = app.admin.userByEmail('owner@sec.test')!
  assert.equal(app.identity.orgs.role(B, owner.id) ?? null, null)
  const r = await call('POST', `/v1/organizations/${B}/projects`, { body: { name: 'Superadmin in Beta' } })
  assert.equal(r.status, 201, r.text)
  assert.equal(app.admin.membership(r.json.project.id, owner.id), 'owner')
  assert.equal(app.identity.orgs.role(B, owner.id) ?? null, null, 'no organization role from the project ownership')
  // The switcher's data: Beta stays "Superadmin" (not a member); A keeps the real administrator membership.
  const list = (await call('GET', '/v1/organizations')).json.organizations
  const beta = list.find((o: any) => o.id === B)
  assert.deepEqual([beta.role, beta.member], ['administrator', false])
  assert.equal(list.find((o: any) => o.id === A).member, true)
  // Their own organization is still the only one they are a member of.
  const own = await call('POST', '/v1/projects', { body: { name: 'Superadmin default again' } })
  assert.equal(own.status, 201, own.text)
  assert.equal(own.json.project.organizationId, A)
  // Other people still join the organization through a project (with its default role).
  const joined = await call('POST', `/v1/projects/${r.json.project.id}/members`, { body: { email: aMember.user.email, role: 'editor' } })
  assert.equal(joined.status, 201, joined.text)
  assert.equal(app.identity.orgs.role(B, aMember.user.id), 'member')
})

test('TES-831: lastMonths counts back across a year', async () => {
  const { lastMonths } = await import('../src/organizations/usage.ts')
  assert.deepEqual(lastMonths(3, new Date('2027-02-10T12:00:00Z')), ['2026-12', '2027-01', '2027-02'])
  assert.equal(lastMonths(12).length, 12)
})
