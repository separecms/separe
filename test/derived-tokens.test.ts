// TES-976: revoking an organization token or a personal agent token, and the project tokens that came from it. They
// stay, as always, unless the person asks for them too (?derived=true); a dry run says which ones there are. Only tokens
// of projects the person administers are named and revoked, and each revocation is in its project's activity log.
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { quickPasswordHash } from './password-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const PW = 'member-password-1', OWNER_PW = 'owner-password-1'
const org = app.identity.orgs.ofProject(pid)!
/** A second organization with its own project and administrator. */
const other = (await call('POST', '/v1/organizations', { body: { name: 'Other', slug: 'other' } })).json.organization.id as string
const otherProject = app.admin.createProject({ name: 'Elsewhere', organizationId: other, datasets: [{ name: 'production', visibility: 'public' }] } as never).id
const second = app.admin.createProject({ name: 'Second', organizationId: org, datasets: [{ name: 'production', visibility: 'public' }] } as never).id

const person = async (email: string, orgRole: string): Promise<CallOpts & { id: string }> => {
  const u = app.admin.createUser({ email, name: email, passwordHash: quickPasswordHash(PW), status: 'active' })
  const r = await call('POST', `/v1/organizations/${org}/members`, { body: { email, role: orgRole, currentPassword: OWNER_PW } })
  assert.ok(r.status < 300, r.text)
  const s = await h.login(email, PW)
  return { id: u.id, cookie: s.cookie, csrf: s.csrf }
}
const boss = await person('boss@acme.test', 'administrator')
const member = await person('member@acme.test', 'member')

type Credential = { id: string; secret: string }
const orgToken = async (label: string): Promise<Credential> => {
  const r = await call('POST', `/v1/organizations/${org}/tokens`, { ...boss, body: { label, role: 'administrator', currentPassword: PW } })
  assert.equal(r.status, 201, r.text)
  return { id: r.json.token.id, secret: r.json.secret }
}
/** A project token as `by` created it before tokens became the Studio's (the origin the server wrote). */
const from = (by: { kind: 'token' | 'personal'; id: string; label: string }, label: string, projectId = pid) =>
  app.admin.createToken({ projectId, label, permissions: ['content:read'], origin: by }).token
const works = (projectId: string, id: string) => app.admin.tokens(projectId).some((t) => t.id === id)
const events = async (projectId: string, id: string) => (await call('GET', `/v1/projects/${projectId}/activity?action=token.deleted&pageSize=100`)).json.events.filter((e: any) => e.target?.id === id)

test('an organization token: the dry run names its project tokens, and without the parameter they stay', async () => {
  const t = await orgToken('Deploy robot')
  const by = { kind: 'token' as const, id: t.id, label: 'Deploy robot' }
  const site = from(by, 'Website'), inSecond = from(by, 'Second website', second)
  const grandchild = from({ kind: 'token', id: site.id, label: 'Website' }, 'Made by the website token')
  const foreign = from({ kind: 'token', id: `${t.id}x`, label: 'x' }, 'Another creator')
  const moved = from(by, 'Moved away', otherProject) // its project belongs to another organization by now
  const path = `/v1/organizations/${org}/tokens/${t.id}`

  const dry = await call('DELETE', `${path}?dryRun=true`, boss)
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.derivedTokens.map((x: any) => `${x.label} in ${x.project.name}`).sort(), ['Made by the website token in Security', 'Second website in Second', 'Website in Security'])
  assert.deepEqual(Object.keys(dry.json.derivedTokens[0]).sort(), ['automations', 'createdAt', 'id', 'label', 'lastUsedAt', 'prefix', 'project', 'role'])
  assert.equal(dry.json.otherDerivedTokens, 1, 'a project the administrator does not administer is only counted')
  assert.ok(!dry.text.includes('Moved away') && !dry.text.includes('Elsewhere'))
  assert.equal((await call('GET', '/v1/auth/me', { token: t.secret })).status, 200, 'a dry run revokes nothing')
  assert.equal((await call('DELETE', `${path}?derived=yes`, boss)).status, 400)

  const r = await call('DELETE', path, boss)
  assert.equal(r.status, 204, r.text)
  for (const [p, x] of [[pid, site], [second, inSecond], [pid, grandchild], [pid, foreign], [otherProject, moved]] as const) assert.ok(works(p, x.id), x.label)
  assert.equal((await call('GET', '/v1/auth/me', { token: t.secret })).status, 401)
})

test('with derived=true they go with it: what the person administers, each in its project\'s activity log', async () => {
  const t = await orgToken('Second robot')
  const by = { kind: 'token' as const, id: t.id, label: 'Second robot' }
  const site = from(by, 'Website 2'), inSecond = from(by, 'Second website 2', second), moved = from(by, 'Moved away 2', otherProject)
  const untouched = from({ kind: 'token', id: 'otk_someoneelse', label: 'x' }, 'Untouched')
  const r = await call('DELETE', `/v1/organizations/${org}/tokens/${t.id}?derived=true`, boss)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.ok, r.json.derivedTokens.map((x: any) => x.id).sort(), r.json.otherDerivedTokens], [true, [site.id, inSecond.id].sort(), 1])
  assert.deepEqual([works(pid, site.id), works(second, inSecond.id), works(otherProject, moved.id), works(pid, untouched.id)], [false, false, true, true])
  assert.equal((await call('GET', '/v1/auth/me', { token: t.secret })).status, 401)
  for (const [p, x] of [[pid, site], [second, inSecond]] as const) {
    const [e, ...more] = await events(p, x.id)
    assert.equal(more.length, 0)
    assert.equal(e.actor.id, boss.id)
    assert.deepEqual(e.details.revokedWith, { type: 'organization_token', id: t.id, label: 'Second robot' })
  }
  const parent = (await call('GET', `/v1/organizations/${org}/activity?action=organization.token.deleted&pageSize=100`)).json.events.find((e: any) => e.target?.id === t.id)
  assert.deepEqual(parent.details.derivedTokens.sort(), [site.id, inSecond.id].sort())
})

test('a personal agent token: only what its owner may revoke, and only its owner', async () => {
  // The member administers "Second", not the harness project.
  assert.ok((await call('POST', `/v1/projects/${second}/members`, { body: { email: 'member@acme.test', role: 'admin', currentPassword: OWNER_PW } })).status < 300)
  const made = await call('POST', '/v1/auth/agent-tokens', { ...member, body: { label: 'My agent', organizations: [org], currentPassword: PW } })
  assert.equal(made.status, 201, made.text)
  const pat = made.json.token.id as string
  const by = { kind: 'personal' as const, id: pat, label: 'My agent' }
  const mine = from(by, 'Mine', second), notMine = from(by, 'Not mine', pid)
  const path = `/v1/auth/agent-tokens/${pat}`
  // Nobody else reads or revokes it; a token never does (agents: tokens are the Studio's).
  for (const q of ['?dryRun=true', '?derived=true']) {
    assert.equal((await call('DELETE', path + q, boss)).status, 404)
    assert.equal((await call('DELETE', path + q, { token: made.json.secret })).status, 401)
    assert.equal((await call('DELETE', path + q, { anonymous: true })).status, 401)
  }
  const dry = await call('DELETE', `${path}?dryRun=true`, member)
  assert.deepEqual([dry.json.derivedTokens.map((x: any) => x.id), dry.json.otherDerivedTokens], [[mine.id], 1], dry.text)
  assert.ok(!dry.text.includes('Not mine'))
  const r = await call('DELETE', `${path}?derived=true`, member)
  assert.deepEqual([r.status, r.json.ok, r.json.derivedTokens.length, r.json.otherDerivedTokens], [200, true, 1, 1], r.text)
  assert.deepEqual([works(second, mine.id), works(pid, notMine.id)], [false, true], 'a project the owner does not administer keeps its token')
  assert.deepEqual((await events(second, mine.id))[0].details.revokedWith, { type: 'agent_token', id: pat, label: 'My agent' })
  assert.equal((await events(pid, notMine.id)).length, 0)
})

test('only administrators of the organization ask or revoke', async () => {
  const t = await orgToken('Third robot')
  const x = from({ kind: 'token', id: t.id, label: 'Third robot' }, 'Website 3')
  for (const q of ['?dryRun=true', '?derived=true']) {
    const path = `/v1/organizations/${org}/tokens/${t.id}${q}`
    assert.equal((await call('DELETE', path, member)).status, 403)
    assert.equal((await call('DELETE', path, { token: t.secret })).json.error.code, 'studio_only')
    assert.equal((await call('DELETE', path, { anonymous: true })).status, 401)
    assert.equal((await call('DELETE', `/v1/organizations/${other}/tokens/${t.id}${q}`)).status, 404, 'not a token of that organization')
  }
  assert.ok(works(pid, x.id))
  assert.equal((await call('GET', '/v1/auth/me', { token: t.secret })).status, 200)
})

test('what an agent creates today: the run-as credential of an automation it enabled, named with the automation', async () => {
  const org1 = await orgToken('Automation robot')
  const personal = (await call('POST', '/v1/auth/agent-tokens', { ...boss, body: { label: 'Boss agent', organizations: [org], currentPassword: PW } })).json
  for (const [id, secret, path] of [[org1.id, org1.secret, `/v1/organizations/${org}/tokens/${org1.id}`], [personal.token.id, personal.secret, `/v1/auth/agent-tokens/${personal.token.id}`]]) {
    const name = `weekly-${id.slice(0, 3)}`
    const tool = async (tool: string, args: object) => {
      const r = await call('POST', '/mcp?toolsets=all', { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: tool, arguments: { project: pid, ...args } } } })
      assert.ok(r.json.result && !r.json.result.isError, r.text)
    }
    await tool('upsert_automation', { definition: { id: name, title: 'Weekly report', trigger: { type: 'manual' }, steps: [{ id: 's', type: 'set', with: { a: 1 } }] } })
    await tool('set_automation_enabled', { id: name, enabled: true })
    const dry = await call('DELETE', `${path}?dryRun=true`, boss)
    assert.deepEqual(dry.json.derivedTokens.map((x: any) => [x.label, x.automations]), [['Automation: Weekly report', [{ id: name, title: 'Weekly report' }]]], dry.text)
    assert.equal((await call('DELETE', `${path}?derived=true`, boss)).status, 200)
    assert.match((await call('POST', `/v1/projects/${pid}/automations/${name}/run`, { body: {} })).text, /run_as_missing/)
  }
})
