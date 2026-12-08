// TES-528 (TES-503, TES-504): the owner's decisions on profiles. An organization administrator changes the basic fields of
// people who belong to that organization only (nobody else's); a `profile.updated` webhook names the profile and the
// fields that changed (never their values); an agent credential that acts as a person changes a profile only with
// content:write.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const V = `/v1/projects/${h.pid}`
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })

let dave: Awaited<ReturnType<typeof h.member>>
let eve: Awaited<ReturnType<typeof h.member>>
let orgAdmin: { cookie: string; csrf: string; user: { id: string } }
let editor: Awaited<ReturnType<typeof h.member>>
let oid = ''

test('setup: an organization with an administrator, a member of it only, a member of two organizations', async () => {
  setInstanceModules(h.app, onlyModules(['profiles']), { replace: true })
  oid = h.app.identity.orgs.ofProject(h.pid)!
  assert.ok(oid)
  dave = await h.member('dave@sec.test', 'viewer')
  eve = await h.member('eve@sec.test', 'viewer')
  editor = await h.member('erin@sec.test', 'editor')
  const other = h.app.identity.orgs.create({ name: 'Other', slug: 'other-528' })
  h.app.identity.orgs.setMember(other.id, eve.user.id, 'member')
  const { hashPassword } = await import('../src/auth/password.ts')
  const u = h.app.admin.createUser({ email: 'orgadmin@sec.test', name: 'Olga', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  h.app.identity.orgs.setMember(oid, u.id, 'administrator')
  const login = await h.login('orgadmin@sec.test', 'member-password-1')
  orgAdmin = { cookie: login.cookie, csrf: login.csrf, user: { id: u.id } }
})

test('an organization administrator changes the basic fields of people of that organization only', async () => {
  // The form's values come with the account part.
  const read = await h.call('GET', `/v1/profiles/${dave.user.id}`, as(orgAdmin))
  assert.equal(read.status, 200, read.text)
  assert.equal(read.json.edit?.can.account, true, JSON.stringify(read.json).slice(0, 300))
  const r = await h.call('PATCH', `/v1/profiles/${dave.user.id}`, { ...as(orgAdmin), body: { title: 'Field reporter', bio: 'Set by the organization' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.changed.sort(), ['bio', 'title'])
  // The project route says so too, and lets them change it there.
  const inProject = await h.call('GET', `${V}/profiles/${dave.user.id}`, as(orgAdmin))
  assert.equal(inProject.json.edit?.can.account, true)
  assert.equal((await h.call('PATCH', `${V}/profiles/${dave.user.id}`, { ...as(orgAdmin), body: { pronouns: 'he/him' } })).status, 200)
  assert.equal((await h.call('DELETE', `/v1/profiles/${dave.user.id}/avatar`, as(orgAdmin))).status, 200)
  // Denied: a person who also belongs to another organization, an instance admin, and the administrator's own colleagues
  // who are not administrators.
  for (const target of [eve.user.id, h.app.admin.userByEmail('owner@sec.test')!.id]) {
    const denied = await h.call('PATCH', `/v1/profiles/${target}`, { ...as(orgAdmin), body: { bio: 'Not mine' } })
    assert.deepEqual([denied.status, denied.json.error?.code], [403, 'forbidden'], denied.text)
    assert.equal((await h.call('DELETE', `/v1/profiles/${target}/avatar`, as(orgAdmin))).status, 403)
    assert.equal((await h.call('GET', `/v1/profiles/${target}`, as(orgAdmin))).json.edit, undefined)
  }
  const byEditor = await h.call('PATCH', `/v1/profiles/${dave.user.id}`, { ...as(editor), body: { bio: 'Not mine' } })
  assert.deepEqual([byEditor.status, byEditor.json.error?.code], [403, 'forbidden'])
  // A project admin who is not an organization administrator keeps changing the project part only.
  const projectAdmin = await h.member('pam@sec.test', 'admin')
  const pa = await h.call('PATCH', `${V}/profiles/${dave.user.id}`, { ...as(projectAdmin), body: { bio: 'x' } })
  assert.deepEqual([pa.status, pa.json.error?.code], [403, 'forbidden'])
  // Joining a project of another organization ends it.
  const p2 = await h.call('POST', '/v1/projects', { body: { name: 'Elsewhere', organizationId: (h.app.identity.orgs.forUser(eve.user.id).find((o) => o.organization.id !== oid))!.organization.id } })
  assert.ok(p2.status < 300, p2.text)
  assert.equal((await h.call('POST', `/v1/projects/${p2.json.project?.id ?? p2.json.id}/members`, { body: { email: 'dave@sec.test', role: 'viewer' } })).status < 300, true)
  const after = await h.call('PATCH', `/v1/profiles/${dave.user.id}`, { ...as(orgAdmin), body: { bio: 'Again' } })
  assert.equal(after.status, 403, after.text)
})

test('profile.updated: a webhook with the profile and the names of the fields that changed, never their values', async () => {
  const hook = await h.call('POST', `${V}/hooks`, { body: { name: 'Profiles', url: 'https://hooks.example.test/p', events: ['profile.updated'] } })
  assert.equal(hook.status, 201, hook.text)
  const plain = await h.call('POST', `${V}/hooks`, { body: { name: 'Documents', url: 'https://hooks.example.test/d', events: ['published'] } })
  assert.equal(plain.status, 201, plain.text)
  const deliveries = (id: string) => h.app.admin.db.prepare('SELECT operation, body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid').all(id) as { operation: string; body: string }[]
  // A profile that is not public on the website: a change to its project part still names the project.
  const me = await h.call('PATCH', `${V}/profiles/me`, { ...as(editor), body: { public: true } })
  assert.equal(me.status, 200, me.text)
  const bio = await h.call('PATCH', `/v1/profiles/me`, { ...as(editor), body: { bio: 'Secret words' } })
  assert.equal(bio.status, 200, bio.text)
  const sent = deliveries(hook.json.hook?.id ?? hook.json.id)
  assert.ok(sent.length >= 2, JSON.stringify(sent))
  for (const d of sent) assert.equal(d.operation, 'profile.updated')
  const bodies = sent.map((d) => JSON.parse(d.body))
  assert.ok(bodies.some((b) => b.changed.includes('public') && b.profile.public === true && b.profile.slug))
  const last = bodies.at(-1)
  assert.deepEqual([last._operation, last.projectId, last.profile._id, last.changed], ['profile.updated', h.pid, editor.user.id, ['bio']])
  assert.ok(!sent.some((d) => d.body.includes('Secret words') || d.body.includes('erin@sec.test')), 'no values, no email')
  assert.equal(deliveries(plain.json.hook?.id ?? plain.json.id).length, 0, 'only hooks that subscribe')
  // The event is offered in the events list and validated.
  const bad = await h.call('POST', `${V}/hooks`, { body: { name: 'x', url: 'https://hooks.example.test/x', events: ['profile.deleted'] } })
  assert.equal(bad.status, 400)
})

test('an agent credential changes its person\'s profile only with content:write', async () => {
  const mcp = async (secret: string, name: string, args: unknown) => {
    const r = (await h.call('POST', `/mcp?toolsets=all&project=${h.pid}`, { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
    const res = r.result
    return { isError: !res || !!res.isError, out: res ? (res.structuredContent ?? JSON.parse(res.content[0].text)) : r.error }
  }
  const reader = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'read-only agent', projects: [h.pid], permissions: ['content:read'] } })
  assert.equal(reader.status, 201, reader.text)
  const denied = await mcp(reader.json.secret, 'update_profile', { title: 'By a reader' })
  assert.equal(denied.isError, true, JSON.stringify(denied.out))
  // The route refuses it too (call_api reaches it with the same credential).
  const viaApi = await mcp(reader.json.secret, 'call_api', { method: 'PATCH', path: `${V}/profiles/me`, body: { title: 'By a reader' } })
  assert.equal(viaApi.isError, true)
  assert.match(JSON.stringify(viaApi.out), /content:write/)
  assert.equal((await mcp(reader.json.secret, 'get_profile', {})).isError, false, 'reading stays allowed')
  const writer = await h.call('POST', '/v1/auth/agent-tokens', { ...as(editor), body: { label: 'writing agent', projects: [h.pid], permissions: ['content:read', 'content:write'] } })
  assert.equal(writer.status, 201, writer.text)
  const ok = await mcp(writer.json.secret, 'update_profile', { title: 'By the agent' })
  assert.equal(ok.isError, false, JSON.stringify(ok.out))
  assert.equal(ok.out.profile.title, 'By the agent')
  // People are not limited by it: a viewer changes their own profile in the Studio.
  assert.equal((await h.call('PATCH', '/v1/profiles/me', { ...as(dave), body: { title: 'Viewer' } })).status, 200)
})
