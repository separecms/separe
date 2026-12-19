// TES-878: h.levelCaller, the one check of routes served at the instance, an organization and a project. The helper's
// options (the module at the caller's level, limited callers, the two ways an organization write is refused), and the
// denials of every route family that uses it, at each level.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import type { Context } from 'hono'
import { securityHarness } from './security-helpers.ts'
import { levelCaller, type Level, type LevelOptions } from '../src/server/routes/levels.ts'
import { assertCan, type Principal } from '../src/auth/permissions.ts'
import { SepareError, forbidden, unauthorized } from '../src/lib/errors.ts'
import type { Env } from '../src/server/routes/shared.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const oid = app.admin.project(pid)!.organizationId!
const editor = await h.member('editor@levels.test', 'editor')
const stranger = await (async () => {
  const { hashPassword } = await import('../src/auth/password.ts')
  app.admin.createUser({ email: 'stranger@levels.test', name: 'Stranger', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  return h.login('stranger@levels.test', 'member-password-1')
})()
const as = (s: { cookie: string; csrf: string }) => ({ cookie: s.cookie, csrf: s.csrf })
assert.equal((await call('PATCH', '/v1/instance/modules', { body: { modules: { notifications: true, digests: true } } })).status, 200)

// ------------------------------------------------------------------------------------------------ the helper itself
const helpers = {
  access: (c: Context<Env>, p: string) => app.identity.access(c.get('principal'), app.project(p).id),
  need: (a: ReturnType<typeof app.identity.access>, perm: Parameters<typeof assertCan>[1]) => { if (a.principal.kind === 'anonymous') throw unauthorized(); assertCan(a, perm) },
  instanceAdmin: (c: Context<Env>) => { const p = c.get('principal'); if (p.kind !== 'user' || !p.user.isInstanceAdmin) throw forbidden('instance:admin'); return p.user },
}
const caller = levelCaller(app, helpers)
const ctx = (principal: Principal) => ({ get: (k: string) => (k === 'principal' ? principal : undefined), req: { param: (k: string) => (k === 'pid' ? pid : k === 'oid' ? oid : undefined) } }) as unknown as Context<Env>
const ownerUser = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const asUser = (email: string): Principal => ({ kind: 'user', user: app.admin.listUsers().find((u) => u.email === email)! })
const refusal = (level: Level, p: Principal, o?: LevelOptions): SepareError => {
  try { caller(ctx(p), level, o) } catch (e) { if (e instanceof SepareError) return e; throw e }
  return assert.fail('expected a refusal')
}

test('levelCaller: each level answers who the caller is and whether it manages the level', () => {
  const owner: Principal = { kind: 'user', user: ownerUser }
  const inst = caller(ctx(owner), 'instance')
  assert.deepEqual([inst.level, inst.projectId, inst.organizationId, inst.manage, inst.user?.id], ['instance', null, null, true, ownerUser.id])
  const org = caller(ctx(owner), 'organization')
  assert.equal(org.organizationId, oid)
  assert.equal(org.org?.organization.id, oid)
  assert.equal(org.manage, true)
  const prj = caller(ctx(owner), 'project')
  assert.equal(prj.projectId, pid)
  assert.equal(prj.access?.projectId, pid)
  assert.equal(prj.manage, true)
  // An editor reads at the project with content:read, and does not manage it.
  const ed = caller(ctx(asUser('editor@levels.test')), 'project', { project: 'content:read' })
  assert.equal(ed.manage, false)
})

test('levelCaller: denials at each level (anonymous 401, not enough 403, an outsider\'s organization 404)', () => {
  const anon: Principal = { kind: 'anonymous' }
  assert.equal(refusal('project', anon).status, 401)
  assert.equal(refusal('organization', anon).status, 401)
  assert.equal(refusal('instance', anon).code, 'forbidden')
  const ed = asUser('editor@levels.test')
  assert.equal(refusal('project', ed).code, 'forbidden')
  assert.equal(refusal('organization', ed).code, 'forbidden') // a project member sees the organization, is no administrator
  assert.equal(refusal('instance', ed).code, 'forbidden')
  assert.equal(refusal('organization', asUser('stranger@levels.test')).code, 'organization_not_found')
  assert.ok(caller(ctx(ed), 'organization', { organization: 'read' }).org)
})

test('levelCaller: the module is checked at the caller\'s level, the organization\'s switch included', async () => {
  const owner: Principal = { kind: 'user', user: ownerUser }
  const off = await call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { notifications: false } } })
  assert.equal(off.status, 200, off.text)
  try {
    const e = refusal('organization', owner, { module: 'notifications' })
    assert.deepEqual([e.status, e.code], [404, 'module_disabled'])
    assert.ok(caller(ctx(owner), 'instance', { module: 'notifications' })) // the instance's switch is still on
    assert.equal(refusal('project', owner, { module: 'notifications' }).code, 'module_disabled') // the project inherits the organization's
  } finally {
    assert.equal((await call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { notifications: null } } })).status, 200)
  }
})

test('levelCaller: an organization write is refused by orgCaller (read-only 403, suspended 423) or, with refuse, by manage only', async () => {
  app.admin.createUser({ email: 'org-admin@levels.test', name: 'Org admin', status: 'active' })
  const add = await call('POST', `/v1/organizations/${oid}/members`, { body: { currentPassword: 'owner-password-1', email: 'org-admin@levels.test', role: 'administrator' } })
  assert.ok(add.status < 300, add.text)
  const orgAdmin = asUser('org-admin@levels.test')
  assert.ok(caller(ctx(orgAdmin), 'organization', { write: true }).manage)
  // A read-only agent credential reads and does not manage; a write is refused by orgCaller, or with the route's own error.
  const readOnly = { ...orgAdmin, organizationReadOnly: true } as Principal
  assert.equal(caller(ctx(readOnly), 'organization').manage, false)
  assert.equal(refusal('organization', readOnly, { write: true }).message, 'This agent credential cannot change organizations (its permissions do not include admin)')
  const own = new SepareError(403, 'forbidden', 'Changing this needs an administrator of the organization')
  assert.equal(refusal('organization', readOnly, { write: true, refuse: () => own }), own)
  // A suspended organization: orgCaller's write check refuses its administrators (not the superadmin); `refuse` does not.
  app.identity.orgs.update(oid, { suspended: { at: new Date().toISOString(), by: ownerUser.id } })
  try {
    assert.deepEqual([refusal('organization', orgAdmin, { write: true }).status, refusal('organization', orgAdmin, { write: true }).code], [423, 'organization_suspended'])
    assert.ok(caller(ctx(orgAdmin), 'organization', { write: true, refuse: () => own }).manage)
    assert.ok(caller(ctx({ kind: 'user', user: ownerUser }), 'organization', { write: true }))
  } finally {
    app.identity.orgs.update(oid, { suspended: { at: null, by: null } })
  }
})

// ------------------------------------------------------------------------------------------------ the route families
/** The read route of each family at each level, and what a project editor may read there. */
const FAMILIES: { name: string; path: (base: string) => string; editorReads: { organization: boolean; project: boolean } }[] = [
  { name: 'notification channels', path: (b) => `${b}/notification-channels`, editorReads: { organization: false, project: false } },
  { name: 'digests', path: (b) => `${b}/digests`, editorReads: { organization: false, project: false } },
  { name: 'client details', path: (b) => `${b}/client-details`, editorReads: { organization: false, project: false } },
  { name: 'AI instructions', path: (b) => `${b}/ai/instructions`, editorReads: { organization: true, project: true } },
  { name: 'AI agents pause', path: (b) => `${b}/ai/agents/pause`, editorReads: { organization: true, project: true } },
  { name: 'two-factor policy', path: (b) => `${b}/two-factor`, editorReads: { organization: false, project: false } },
  { name: 'activity', path: (b) => `${b}/activity`, editorReads: { organization: false, project: false } },
]
const BASES = { instance: '/v1/instance', organization: `/v1/organizations/${oid}`, project: `/v1/projects/${pid}` } as const

for (const f of FAMILIES) {
  test(`${f.name}: anonymous 401, a project editor and an outsider refused where they must be, the owner reads at every level`, async () => {
    for (const [level, base] of Object.entries(BASES) as [Level, string][]) {
      const path = f.path(base)
      const owner = await call('GET', path)
      assert.equal(owner.status, 200, `${level} owner: ${owner.text}`)
      const anon = await call('GET', path, { anonymous: true })
      assert.equal(anon.status, 401, `${level} anonymous: ${anon.text}`)
      const ed = await call('GET', path, as(editor))
      const reads = level === 'instance' ? false : f.editorReads[level]
      assert.equal(ed.status, reads ? 200 : 403, `${level} editor: ${ed.text}`)
      if (level === 'organization') {
        const out = await call('GET', path, as(stranger))
        assert.deepEqual([out.status, out.json.error?.code ?? out.json.code], [404, 'organization_not_found'], out.text)
      }
    }
  })
}

test('AI personas and agent templates: the organization routes need its people, and an outsider gets 404', async () => {
  for (const path of [`/v1/organizations/${oid}/ai/personas`, `/v1/organizations/${oid}/ai/agent-templates`]) {
    const out = await call('GET', path, as(stranger))
    assert.equal(out.status, 404, out.text)
    assert.equal((await call('GET', path, { anonymous: true })).status, 401)
  }
  // Changing them needs an administrator of the organization.
  const ed = await call('PATCH', `/v1/organizations/${oid}/ai/personas`, { ...as(editor), body: {} })
  assert.equal(ed.status, 403, ed.text)
})

test('notifications and digests: an organization with the module off answers 404 module_disabled (checked by the route)', async () => {
  assert.equal((await call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { notifications: false, digests: false } } })).status, 200)
  try {
    for (const path of [`/v1/organizations/${oid}/notification-channels`, `/v1/organizations/${oid}/digests`]) {
      const r = await call('GET', path)
      assert.equal(r.status, 404, r.text)
      assert.equal(r.json.error?.code ?? r.json.code, 'module_disabled')
    }
  } finally {
    assert.equal((await call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { notifications: null, digests: null } } })).status, 200)
  }
})
