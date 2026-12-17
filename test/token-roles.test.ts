// 0.17 (WS-C): roles like Sanity's. Tokens carry a role (viewer, contributor, editor, developer, admin); a permission
// list is the advanced layer and is stored as the matching role when it equals one. Members can be contributors and
// developers. Denial paths: role escalation, contributors cannot publish, developers cannot manage tokens.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { ROLE_PERMISSIONS, roleForPermissions, tokenRolePermissions } from '../src/auth/permissions.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/v1/projects/${h.pid}`
const D = `/p/${h.pid}/v1/data`

test('roleForPermissions maps exact role permission sets and leaves custom lists alone', () => {
  assert.equal(roleForPermissions(['content:read', 'discussions:read']), 'viewer')
  assert.equal(roleForPermissions(['content:read', 'content:write', 'content:private-fields', 'assets:write', 'discussions:write']), 'contributor')
  assert.equal(roleForPermissions(['content:read', 'content:write', 'assets:write', 'discussions:write']), null, 'TES-858: without private fields it is a custom list')
  assert.equal(roleForPermissions(['content:read']), null, 'TES-585: viewers also read discussions')
  assert.equal(roleForPermissions(['admin']), 'admin')
  assert.equal(roleForPermissions(ROLE_PERMISSIONS.developer), 'developer')
  assert.equal(roleForPermissions(['content:create']), null)
  assert.equal(roleForPermissions(['content:read', 'schema:write']), null)
})

test('tokens are created with a role and carry its permissions', async () => {
  for (const role of ['viewer', 'contributor', 'editor', 'developer', 'admin']) {
    const r = await h.call('POST', `${P}/tokens`, { body: { label: role, role, currentPassword: 'owner-password-1' } })
    assert.equal(r.status, 201, r.text)
    assert.equal(r.json.token.role, role)
    assert.deepEqual(r.json.token.permissions, tokenRolePermissions(role as 'viewer'))
  }
  // A custom list equal to a role becomes that role; another list stays custom (role null).
  const same = await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'same', permissions: ['content:read', 'discussions:read'] } })
  assert.equal(same.json.token.role, 'viewer')
  const custom = await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'custom', permissions: ['content:read', 'schema:write'] } })
  assert.equal(custom.status, 201)
  assert.equal(custom.json.token.role, null)
  const listed = await h.call('GET', `${P}/tokens`)
  assert.ok(listed.json.tokens.some((t: any) => t.label === 'developer' && t.role === 'developer'))
})

test('bad role input: unknown role, role and permissions together, admin limited to datasets', async () => {
  const unknown = await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', role: 'superuser' } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'unknown_role')
  assert.ok(unknown.json.error.hint)
  assert.equal((await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', role: 'viewer', permissions: ['content:read'] } })).status, 400)
  assert.equal((await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', role: 'admin', datasets: ['production'] } })).status, 400)
})

test('a contributor token writes drafts but cannot publish', async () => {
  const secret = (await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'agent', role: 'contributor' } })).json.secret
  assert.equal((await h.call('POST', `${P}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })).status, 200)
  const draft = await h.call('POST', `${D}/mutate/production`, { token: secret, body: { mutations: [{ create: { _id: 'drafts.r1', _type: 'post', title: 'Draft' } }] } })
  assert.equal(draft.status, 200, draft.text)
  const pub = await h.call('POST', `${D}/actions/production`, { token: secret, body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'r1' }] } })
  assert.equal(pub.status, 403)
})

test('no escalation: a developer member cannot create tokens; members get the new roles', async () => {
  const dev = await h.member('dev@sec.test', 'developer')
  const denied = await h.call('POST', `${P}/tokens`, { cookie: dev.cookie, csrf: dev.csrf, body: { label: 'mine', role: 'admin' } })
  assert.equal(denied.status, 403)
  // A developer changes the schema (schema:write) but not project settings (admin).
  const view = await h.call('GET', P, { cookie: dev.cookie, csrf: dev.csrf })
  assert.equal(view.json.role, 'developer')
  assert.ok(view.json.permissions.includes('schema:write'))
  assert.ok(!view.json.permissions.includes('admin'))
  assert.equal((await h.call('PATCH', P, { cookie: dev.cookie, csrf: dev.csrf, body: { name: 'Renamed' } })).status, 403)
  const contrib = await h.member('contrib@sec.test', 'contributor')
  const cv = await h.call('GET', P, { cookie: contrib.cookie, csrf: contrib.csrf })
  assert.equal(cv.json.role, 'contributor')
  assert.ok(!cv.json.permissions.includes('content:publish'))
  // An admin token cannot mint a token beyond the project, and a viewer token cannot mint any.
  const viewer = (await h.call('POST', `${P}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'v', role: 'viewer' } })).json.secret
  assert.equal((await h.call('POST', `${P}/tokens`, { token: viewer, body: { label: 'up', role: 'editor' } })).status, 403)
})

test('invitations accept the new roles', async () => {
  const r = await h.call('POST', `${P}/invitations`, { body: { email: 'new-dev@sec.test', role: 'developer' } })
  assert.ok(r.status === 201 || r.status === 200, r.text)
})
