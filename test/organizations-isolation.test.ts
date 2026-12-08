// 0.18 (WS-O1): isolation between organizations. For every list and lookup an organization's people and credentials
// can call (HTTP and MCP), organization A never sees anything of organization B: not its id, its projects, its
// members, its tokens or its audit entries. The check is generic: B's identifiers must not appear in any response
// body of A's principals. WS-O3 extends this suite.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call } = h
const PW = 'member-password-1'
const pwHash = await hashPassword(PW)
async function person(email: string) {
  app.admin.createUser({ email, name: email.split('@')[0], passwordHash: pwHash, status: 'active' })
  const s = await h.login(email, PW)
  return { cookie: s.cookie, csrf: s.csrf }
}
const A = app.admin.project(h.pid)!.organizationId
const PA = h.pid

// Organization B: its own administrator, member, project, tokens and audit entries.
const bOrg = await call('POST', '/v1/organizations', { body: { name: 'Bravo Secret Org', slug: 'bravo-secret' } })
const B = bOrg.json.organization.id as string
await person('boss@bravo-secret.test')
await call('POST', `/v1/organizations/${B}/members`, { body: { currentPassword: 'owner-password-1', email: 'boss@bravo-secret.test', role: 'administrator' } })
const bAdmin = await h.login('boss@bravo-secret.test', PW)
const PB = (await call('POST', `/v1/organizations/${B}/projects`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf, body: { name: 'Bravo hidden project' } })).json.project.id as string
await person('worker@bravo-secret.test')
await call('POST', `/v1/projects/${PB}/members`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf, body: { email: 'worker@bravo-secret.test', role: 'editor' } })
const bOrgToken = (await call('POST', `/v1/organizations/${B}/tokens`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf, body: { currentPassword: 'member-password-1', label: 'Bravo robot', role: 'administrator' } })).json
const bProjectToken = (await call('POST', `/v1/projects/${PB}/tokens`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf, body: { currentPassword: 'member-password-1', label: 'Bravo website token', role: 'viewer' } })).json
await call('POST', `/v1/organizations/${B}/members`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf, body: { email: 'invitee@bravo-secret.test' } })

/** Everything of B that must never reach A. */
const SECRETS = [B, PB, 'Bravo', 'bravo-secret', bOrgToken.token.id, bOrgToken.token.prefix, bProjectToken.token.id]

// Organization A's principals: administrator, developer, plain member, organization tokens, a scoped agent token.
await person('admin@alpha.test'); await person('dev@alpha.test'); await person('member@alpha.test')
await call('POST', `/v1/organizations/${A}/members`, { body: { currentPassword: 'owner-password-1', email: 'admin@alpha.test', role: 'administrator' } })
await call('POST', `/v1/organizations/${A}/members`, { body: { email: 'dev@alpha.test', role: 'developer' } })
await call('POST', `/v1/projects/${PA}/members`, { body: { email: 'member@alpha.test', role: 'editor' } })
const sessions = {
  administrator: await h.login('admin@alpha.test', PW),
  developer: await h.login('dev@alpha.test', PW),
  member: await h.login('member@alpha.test', PW),
}
const aOrgAdminToken = (await call('POST', `/v1/organizations/${A}/tokens`, { cookie: sessions.administrator.cookie, csrf: sessions.administrator.csrf, body: { currentPassword: 'member-password-1', label: 'Alpha robot', role: 'administrator' } })).json.secret as string
const aOrgDevToken = (await call('POST', `/v1/organizations/${A}/tokens`, { cookie: sessions.administrator.cookie, csrf: sessions.administrator.csrf, body: { currentPassword: 'member-password-1', label: 'Alpha dev robot', role: 'developer' } })).json.secret as string
const aPat = (await call('POST', '/v1/auth/agent-tokens', { cookie: sessions.administrator.cookie, csrf: sessions.administrator.csrf, body: { currentPassword: 'member-password-1', label: 'alpha agent' } })).json.secret as string
const aProjectToken = await h.token(['admin'])

type Who = { label: string; opts: { cookie?: string; csrf?: string; token?: string } }
const people: Who[] = Object.entries(sessions).map(([label, s]) => ({ label, opts: { cookie: s.cookie, csrf: s.csrf } }))
const tokens: Who[] = [{ label: 'organization token (administrator)', opts: { token: aOrgAdminToken } }, { label: 'organization token (developer)', opts: { token: aOrgDevToken } }, { label: 'project token', opts: { token: aProjectToken } }]

/** A's view of every list and lookup: 2xx bodies must not mention B; B's own routes must refuse (403/404). */
const LISTS = [
  '/v1/organizations', '/v1/projects', '/v1/projects?archived=include', '/v1/projects?include=status', '/v1/auth/me', '/v1/auth/agent-access',
  `/v1/organizations/${A}`, `/v1/organizations/${A}/members`, `/v1/organizations/${A}/projects?archived=include`, `/v1/organizations/${A}/tokens`,
  `/v1/organizations/${A}/activity?pageSize=500`,
  `/v1/projects/${PA}`, `/v1/projects/${PA}/members`, `/v1/projects/${PA}/tokens`, `/v1/projects/${PA}/activity?pageSize=500`, `/v1/projects/${PA}/tasks?status=all`,
  `/v1/projects/${PA}/invitations`, '/v1/instance/users', '/v1/instance/activity?pageSize=500', '/v1/instance/invitations', '/v1/agent/tool-groups',
]
const FOREIGN = [
  `/v1/organizations/${B}`, `/v1/organizations/${B}/members`, `/v1/organizations/${B}/projects`, `/v1/organizations/${B}/tokens`, `/v1/organizations/${B}/activity`,
  `/v1/projects/${PB}`, `/v1/projects/${PB}/members`, `/v1/projects/${PB}/tokens`, `/v1/projects/${PB}/activity`, `/v1/projects/${PB}/tasks`, `/v1/projects/${PB}/invitations`,
  `/p/${PB}/v1/data/query/production?query=*&perspective=drafts`,
]

const leaks = (text: string) => SECRETS.filter((s) => text.includes(s))

for (const who of [...people, ...tokens]) {
  test(`${who.label} of A: no list or lookup reveals organization B`, async () => {
    for (const path of LISTS) {
      const r = await call('GET', path, who.opts)
      if (r.status >= 300) continue // refused is fine; what matters is that nothing of B comes back
      assert.deepEqual(leaks(r.text), [], `${who.label} GET ${path} leaks B`)
    }
    for (const path of FOREIGN) {
      const r = await call('GET', path, who.opts)
      assert.ok(r.status === 403 || r.status === 404 || r.status === 401, `${who.label} GET ${path}: ${r.status}`)
      assert.deepEqual(leaks(r.text).filter((s) => !path.includes(s)), [], `${who.label} GET ${path} error leaks B`)
    }
    // Writes into B are refused the same way.
    assert.ok([403, 404].includes((await call('POST', `/v1/organizations/${B}/members`, { ...who.opts, body: { email: 'x@alpha.test' } })).status))
    assert.ok([400, 403, 404].includes((await call('POST', '/v1/projects', { ...who.opts, body: { name: 'into B', organizationId: B } })).status))
    assert.ok([403, 404].includes((await call('POST', `/v1/projects/${PB}/transfer`, { ...who.opts, body: { organizationId: A, dryRun: true } })).status))
  })
}

test('MCP: A\'s credentials list nothing of B (list_projects, list_organizations, describe_api, get_project_context, call_api)', async () => {
  for (const secret of [aOrgAdminToken, aOrgDevToken, aPat, aProjectToken]) {
    let id = 0
    const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: ++id, method, params } })).text
    assert.deepEqual(leaks(await rpc('tools/list')), [])
    assert.deepEqual(leaks(await rpc('resources/list')), [])
    for (const name of ['list_projects', 'list_organizations', 'get_organization']) {
      assert.deepEqual(leaks(await rpc('tools/call', { name, arguments: name === 'list_projects' ? { archived: 'include' } : {} })), [], name)
    }
    assert.deepEqual(leaks(await rpc('tools/call', { name: 'get_project_context', arguments: { project: PA } })), [])
    assert.deepEqual(leaks(await rpc('tools/call', { name: 'describe_api', arguments: { project: PA, filter: 'organizations' } })), [])
    // B's ids in arguments are refused, and the refusal tells nothing new.
    for (const [name, args] of [['get_organization', { organizationId: B }], ['call_api', { project: PA, path: `/v1/organizations/${B}/members` }], ['call_api', { project: PB, path: `/v1/projects/${PB}/members` }],
      ['call_api', { project: PB, method: 'POST', path: `/v1/projects/${PB}/transfer`, body: { organizationId: A }, dryRun: true }], ['create_project', { name: 'x', organizationId: B }]] as const) {
      const text = await rpc('tools/call', { name, arguments: args })
      assert.ok(/"isError":true|"error"/.test(text), `${name} ${JSON.stringify(args)}: ${text.slice(0, 200)}`)
      assert.deepEqual(leaks(text).filter((s) => !JSON.stringify(args).includes(s)), [], `${name} leaks`)
    }
  }
})

test('B\'s audit entries, tokens and members stay in B (the superadmin sees both)', async () => {
  const all = await call('GET', `/v1/instance/activity?organization=${B}&pageSize=500`)
  assert.ok(all.json.events.length > 0)
  const users = await call('GET', `/v1/instance/users?organizationId=${A}`)
  assert.ok(users.json.users.every((u: any) => !u.email.includes('bravo')))
  const bUsers = await call('GET', `/v1/instance/users?organizationId=${B}`)
  assert.ok(bUsers.json.users.some((u: any) => u.email === 'boss@bravo-secret.test'))
  // B's own administrator sees B and not A's people.
  const bm = await call('GET', `/v1/organizations/${B}/members`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf })
  assert.ok(bm.json.members.every((m: any) => !m.email.endsWith('@alpha.test')))
  const bp = await call('GET', '/v1/projects', { cookie: bAdmin.cookie, csrf: bAdmin.csrf })
  assert.deepEqual(bp.json.projects.map((p: any) => p.id), [PB])
})

test('the leak check is not vacuous: the superadmin\'s and B\'s own views do mention B', async () => {
  assert.ok(leaks((await call('GET', '/v1/organizations')).text).includes(B))
  assert.ok(leaks((await call('GET', '/v1/projects')).text).includes(PB))
  assert.ok(leaks((await call('GET', `/v1/organizations/${B}/tokens`, { cookie: bAdmin.cookie, csrf: bAdmin.csrf })).text).includes(bOrgToken.token.id))
  // And A's principals did get real answers (not only refusals) for the lists above.
  assert.equal((await call('GET', `/v1/organizations/${A}/members`, { cookie: sessions.member.cookie, csrf: sessions.member.csrf })).status, 200)
  assert.equal((await call('GET', '/v1/projects', { token: aOrgDevToken })).status, 200)
})
