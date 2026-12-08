// Names like WordPress's user edit: first, middle and last name, nickname and the display style;
// the account's `name` is derived from them (src/identity/names.ts). Who may change them (the person, instance admins),
// what is refused (422 invalid_name with a hint), where they show (the member route, the export) and what never reaches
// a website (the parts). Also: an account with a single name keeps it, and the role of a member changes as before.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'
import { applyNames, nameOptions, composeName } from '../src/identity/names.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const V = `/v1/projects/${h.pid}`
let ada: Awaited<ReturnType<typeof h.member>>
let bob: Awaited<ReturnType<typeof h.member>>
let carol: Awaited<ReturnType<typeof h.member>>
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })

test('setup: members (an editor, a viewer, an admin), the profiles module on', async () => {
  ada = await h.member('ada.names@sec.test', 'editor')
  bob = await h.member('bob.names@sec.test', 'viewer')
  carol = await h.member('carol.names@sec.test', 'admin')
  h.app.admin.updateUser(ada.user.id, { name: 'Ada Lovelace' })
  setInstanceModules(h.app, onlyModules(['profiles']), { replace: true })
})

test('the model: combinations, the middle name only where set, the default style, trimming', () => {
  assert.deepEqual(nameOptions({ firstName: 'Ada', lastName: 'Lovelace', nickname: 'Countess' }).map((o) => o.name), ['Ada Lovelace', 'Lovelace Ada', 'Ada', 'Lovelace', 'Countess'])
  assert.deepEqual(nameOptions({ firstName: 'Ada', middleName: 'King', lastName: 'Lovelace' }).map((o) => o.display), ['firstLast', 'lastFirst', 'firstMiddleLast', 'lastFirstMiddle', 'first', 'last'])
  assert.equal(composeName({ firstName: 'Ada', middleName: 'King', lastName: 'Lovelace' }, 'lastFirstMiddle'), 'Lovelace Ada King')
  assert.deepEqual(applyNames(null, { firstName: '  Ada ', lastName: 'Lovelace' }), { parts: { firstName: 'Ada', lastName: 'Lovelace', display: 'firstLast' }, name: 'Ada Lovelace' })
  assert.deepEqual(applyNames(null, { nickname: 'Countess' }).name, 'Countess')
  // A part change keeps the chosen style while it still works, and falls back when it does not.
  const cur = applyNames(null, { firstName: 'Ada', lastName: 'Lovelace', display: 'lastFirst' }).parts
  assert.equal(applyNames(cur, { lastName: 'Byron' }).name, 'Byron Ada')
  assert.equal(applyNames(cur, { lastName: null }).name, 'Ada')
})

test('PATCH /v1/auth/me: the person sets the parts; name is derived; the member route and /me return them', async () => {
  const r = await h.call('PATCH', '/v1/auth/me', { ...as(ada), body: { names: { firstName: 'Augusta', middleName: 'Ada', lastName: 'King', nickname: 'Ada', display: 'nickname' } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.user.name, 'Ada')
  assert.deepEqual(r.json.user.names, { firstName: 'Augusta', middleName: 'Ada', lastName: 'King', nickname: 'Ada', display: 'nickname' })
  const m = await h.call('GET', `${V}/members/${ada.user.id}`, as(bob))
  assert.equal(m.status, 200, m.text)
  assert.deepEqual([m.json.member.name, m.json.member.names.lastName], ['Ada', 'King'])
  // A second change: only the display.
  const d = await h.call('PATCH', '/v1/auth/me', { ...as(ada), body: { names: { display: 'firstMiddleLast' } } })
  assert.equal(d.json.user.name, 'Augusta Ada King')
})

test('invalid_name: a display the parts do not make, nothing to show, an unknown field, a long part; name alone while parts exist', async () => {
  const no = async (body: unknown, field: string) => {
    const r = await h.call('PATCH', '/v1/auth/me', { ...as(ada), body })
    assert.equal(r.status, 422, r.text)
    assert.equal(r.json.error.code, 'invalid_name')
    assert.equal(r.json.error.details.field, field)
    assert.ok(r.json.error.hint, 'a hint')
    return r.json.error
  }
  const e = await no({ names: { firstName: 'Ada', lastName: null, middleName: null, nickname: null, display: 'firstLast' } }, 'display')
  assert.deepEqual(e.details.allowed.map((o: any) => o.display), ['first'])
  await no({ names: { firstName: null, lastName: null, nickname: null } }, 'firstName')
  await no({ names: { title: 'Countess' } }, 'title')
  await no({ names: { firstName: 'x'.repeat(101) } }, 'firstName')
  await no({ names: { display: 'everything' } }, 'display')
  await no({ name: 'Just Ada' }, 'name')
  assert.equal(h.app.admin.userById(ada.user.id)!.name, 'Augusta Ada King', 'nothing changed')
  // names: null with a name goes back to a single name.
  const back = await h.call('PATCH', '/v1/auth/me', { ...as(ada), body: { names: null, name: 'Ada Lovelace' } })
  assert.equal(back.status, 200, back.text)
  assert.equal(back.json.user.name, 'Ada Lovelace')
  assert.equal(back.json.user.names, undefined)
})

test('an account with a single name keeps it: nothing is split or derived until parts are set', async () => {
  const u = h.app.admin.userById(bob.user.id)!
  assert.equal(u.names, undefined)
  const r = await h.call('PATCH', '/v1/auth/me', { ...as(bob), body: { name: 'Bob Builder' } })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual([r.json.user.name, r.json.user.names], ['Bob Builder', undefined])
})

test('who may change them: instance admins (PATCH /v1/instance/users/:id); a project admin may not; tokens may not', async () => {
  const r = await h.call('PATCH', `/v1/instance/users/${bob.user.id}`, { body: { names: { firstName: 'Robert', lastName: 'Builder', nickname: 'Bob', display: 'nickname' } } })
  assert.equal(r.status, 200, r.text)
  assert.equal(h.app.admin.userById(bob.user.id)!.name, 'Bob')
  const denied = await h.call('PATCH', `/v1/instance/users/${bob.user.id}`, { ...as(carol), body: { names: { firstName: 'Mallory' } } })
  assert.equal(denied.status, 403, denied.text)
  // The profile route (a project admin, an organization administrator) never changes the account's name parts.
  const profile = await h.call('PATCH', `${V}/profiles/${bob.user.id}`, { ...as(carol), body: { names: { firstName: 'Mallory' } } })
  assert.ok(profile.status >= 400, profile.text)
  const tok = await h.token(['content:read', 'content:write'])
  const t = await h.call('PATCH', `/v1/instance/users/${bob.user.id}`, { token: tok, body: { names: { firstName: 'Mallory' } } })
  assert.ok(t.status === 401 || t.status === 403, t.text)
  assert.equal(h.app.admin.userById(bob.user.id)!.names!.firstName, 'Robert')
})

test('the export has the parts; a website never gets them, only the public display name', async () => {
  const csv = await h.call('GET', `${V}/members/export?ids=${bob.user.id}`, as(carol))
  assert.equal(csv.status, 200, csv.text)
  const [head, row] = csv.text.replace(/^﻿/, '').split('\r\n')
  assert.match(head, /^id,name,firstName,middleName,lastName,nickname,nameDisplay,email,/)
  assert.match(row, /,Bob,Robert,,Builder,Bob,nickname,bob\.names@sec\.test,/)
  // Public: the profile's public name only, never the parts.
  assert.equal((await h.call('PATCH', `${V}/profiles/${bob.user.id}`, { ...as(bob), body: { public: true } })).status, 200)
  const site = await h.call('GET', `/p/${h.pid}/v1/profiles/production/${bob.user.id}`, {})
  assert.equal(site.status, 200, site.text)
  assert.equal(site.json.profile.name, 'Bob')
  assert.ok(!site.text.includes('Robert') && !site.text.includes('Builder'), site.text)
})

test('the member list: profilePublic per member and profile=public|private (module on); left out while the module is off', async () => {
  const list = async (q = '', who: { cookie: string; csrf: string } = bob) => h.call('GET', `${V}/members${q}`, as(who))
  const all = await list()
  assert.equal(all.status, 200, all.text)
  const flag = (r: any, id: string) => r.json.members.find((m: any) => m.id === id)?.profilePublic
  assert.equal(flag(all, bob.user.id), true, 'made public above')
  assert.equal(flag(all, carol.user.id), false)
  const pub = await list('?profile=public')
  assert.ok(pub.json.members.every((m: any) => m.profilePublic === true) && pub.json.members.some((m: any) => m.id === bob.user.id))
  const priv = await list('?profile=private&sort=profile')
  assert.ok(priv.json.members.every((m: any) => m.profilePublic === false))
  assert.equal((await list('?profile=everyone')).status, 400)
  assert.equal((await h.call('GET', `${V}/members/${bob.user.id}`, as(bob))).json.member.profilePublic, true)
  // A token without admin gets nothing (the list's rule).
  const tok = await h.token(['content:read'])
  assert.equal((await h.call('GET', `${V}/members`, { token: tok })).status, 403)
  // The export names it too.
  const csv = await h.call('GET', `${V}/members/export?ids=${bob.user.id}`, as(carol))
  assert.match(csv.text.split('\r\n')[0], /,profile,slug/)
  assert.match(csv.text, /,public,/)
  // Module off: no flag, the filter is refused.
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  try {
    const off = await list()
    assert.equal(off.json.members.some((m: any) => 'profilePublic' in m), false)
    assert.equal((await list('?profile=public')).status, 404)
  } finally { setInstanceModules(h.app, onlyModules(['profiles']), { replace: true }) }
})

test('the role of a member changes through PATCH …/members/:uid as before: admin only, owners for owner', async () => {
  const denied = await h.call('PATCH', `${V}/members/${bob.user.id}`, { ...as(ada), body: { role: 'editor' } })
  assert.equal(denied.status, 403, denied.text)
  const ok = await h.call('PATCH', `${V}/members/${bob.user.id}`, { ...as(carol), body: { role: 'contributor' } })
  assert.equal(ok.status, 200, ok.text)
  assert.equal(h.app.identity.store.members(h.pid).find((m) => m.id === bob.user.id)?.role, 'contributor')
  const owner = await h.call('PATCH', `${V}/members/${bob.user.id}`, { ...as(carol), body: { role: 'owner' } })
  assert.equal(owner.status, 403, 'only owners grant owner')
})
