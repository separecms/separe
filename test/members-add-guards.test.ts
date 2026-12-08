// TES-750: POST /v1/projects/:pid/members with an owner's address, or with the instance admin's known account.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const org = app.admin.project(pid)!.organizationId!
const owner = app.admin.userByEmail('owner@sec.test')!
const admin = await h.member('admin@sec.test', 'admin')
const editor = await h.member('editor@sec.test', 'editor')
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })
const add = (email: string, o: Record<string, unknown> = {}, role = 'editor') => call('POST', `/v1/projects/${pid}/members`, { ...o, body: { email, role, currentPassword: 'member-password-1' } })

test('an owner\'s address: 409 already_owner with a hint, for an admin and for an owner; the role stays', async () => {
  for (const o of [as(admin), {}]) {
    const r = await add(owner.email, o)
    assert.equal(r.status, 409, r.text)
    assert.equal(r.json.error.code, 'already_owner')
    assert.match(r.json.error.message, /already an owner/)
    assert.match(r.json.error.hint, /PATCH \/v1\/projects\/.+\/members\//)
  }
  assert.equal(app.identity.store.grant(pid, owner.id)?.role, 'owner')
  // Without admin it is the usual 403.
  assert.equal((await add(owner.email, as(editor))).status, 403)
})

test('the instance admin\'s account the organization knows: 409 instance_admin_not_member, no seat; an unknown one is invited like any address', async () => {
  const root = app.admin.createUser({ email: 'root2@sec.test', name: 'Root', passwordHash: await hashPassword('member-password-1'), status: 'active', isInstanceAdmin: true })
  const plain = app.admin.createUser({ email: 'plain@sec.test', name: 'Plain', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  // Not known to the organization: both get an invitation, the same answer.
  const [a, b] = [await add(root.email, as(admin)), await add(plain.email, as(admin))]
  assert.equal(a.status, 201, a.text)
  assert.equal(b.status, 201, b.text)
  assert.deepEqual(Object.keys(a.json).sort(), Object.keys(b.json).sort())
  assert.equal(a.json.member, null)
  // Known to the organization (its member list shows who is the instance admin): refused, nothing changes.
  app.identity.orgs.setMember(org, root.id, 'member')
  const seats = app.identity.orgs.memberCount(org)
  const r = await add(root.email, as(admin))
  assert.equal(r.status, 409, r.text)
  assert.equal(r.json.error.code, 'instance_admin_not_member')
  assert.match(r.json.error.hint, /Server admin › Projects/)
  assert.equal(app.identity.store.grant(pid, root.id), undefined)
  assert.equal(app.identity.orgs.memberCount(org), seats)
  // An ordinary known account is still added.
  app.identity.orgs.setMember(org, plain.id, 'member')
  const ok = await add(plain.email, as(admin))
  assert.equal(ok.status, 201, ok.text)
  assert.equal(ok.json.member.id, plain.id)
})
