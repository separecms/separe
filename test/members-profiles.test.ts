// Members and profiles: one member (GET …/members/:uid), the member export (CSV and JSON, all or
// the selected ones, with the profile fields the caller may see), the phone number of a profile (never on a website,
// private by default) and a free slug suggested when a slug is taken (documents, profiles, organizations).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`

const SCHEMA = { types: [
  { name: 'memberProfile', type: 'object', profile: true, title: 'Profile', fields: [
    { name: 'tagline', type: 'string', audience: 'public' },
    { name: 'desk', type: 'string', audience: 'members' },
    { name: 'shoeSize', type: 'string', audience: 'private' },
  ] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug', options: { source: 'title' } }] },
] }

let ada: Awaited<ReturnType<typeof h.member>>
let bob: Awaited<ReturnType<typeof h.member>>
let carol: Awaited<ReturnType<typeof h.member>>
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })

test('setup: schema, members (an editor, a viewer, an admin), the profiles module on', async () => {
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  ada = await h.member('ada@sec.test', 'editor')
  bob = await h.member('bob@sec.test', 'viewer')
  carol = await h.member('carol@sec.test', 'admin')
  h.app.admin.updateUser(ada.user.id, { name: '=HYPERLINK("http://evil.test")' })
  setInstanceModules(h.app, onlyModules(['profiles']), { replace: true })
})

// ---------------------------------------------------------------- the phone number
test('phone: a basic field, private by default; the person sees it, the team and project admins do not', async () => {
  const r = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { phone: '+421 2 5550 0101', title: 'Engineer' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.profile.phone, '+421 2 5550 0101')
  assert.equal((await h.call('GET', '/v1/profiles/me', as(ada))).json.edit.visibility.phone, 'private')
  const seen = async (who: { cookie: string; csrf: string } | null) => (await h.call('GET', `${V}/profiles/${ada.user.id}`, who ? as(who) : {})).json.profile.phone ?? null
  assert.equal(await seen(ada), '+421 2 5550 0101', 'the person')
  assert.equal(await seen(null), '+421 2 5550 0101', 'an instance admin (the owner of the test instance)')
  assert.equal(await seen(bob), null, 'a member of the team')
  assert.equal(await seen(carol), null, 'a project admin: the account part like a member')
  // Shared with the team: members see it.
  assert.equal((await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { phone: 'members' } } })).status, 200)
  assert.equal(await seen(bob), '+421 2 5550 0101')
})

test('phone: never public (422 not_in_list), never on a website or to a project token; a bad number is invalid_phone', async () => {
  const pub = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { phone: 'public' } } })
  assert.equal(pub.status, 422, pub.text)
  assert.deepEqual(pub.json.error.details.map((i: any) => [i.path, i.code]), [['visibility.phone', 'not_in_list']])
  assert.match(pub.json.error.details[0].hint, /members/)
  const bad = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { phone: 'call me maybe' } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.details[0].code, 'invalid_phone')
  // A public profile: the website and a project token read it without the phone.
  assert.equal((await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { public: true } })).status, 200)
  const site = await h.call('GET', `${P}/profiles/production/${ada.user.id}`, { anonymous: true })
  assert.equal(site.status, 200, site.text)
  assert.equal(site.json.profile.phone, undefined)
  assert.equal(site.json.profile.title, 'Engineer')
  const tok = await h.token(['content:read'])
  assert.equal((await h.call('GET', `${V}/profiles/${ada.user.id}`, { token: tok })).json.profile.phone, undefined)
})

// ---------------------------------------------------------------- one member
test('GET …/members/:uid: a member for whoever may list the members, with the organization role; 404 for others', async () => {
  const r = await h.call('GET', `${V}/members/${ada.user.id}`, as(bob))
  assert.equal(r.status, 200, r.text)
  assert.ok(!('email' in r.json.member), 'TES-865: a viewer sees names, not emails')
  assert.equal((await h.call('GET', `${V}/members/${bob.user.id}`, as(bob))).json.member.email, 'bob@sec.test', 'their own email')
  assert.equal((await h.call('GET', `${V}/members/${ada.user.id}`, as(carol))).json.member.email, 'ada@sec.test', 'an admin sees it')
  assert.equal(r.json.member.role, 'editor')
  // TES-743 (F4): account details (sign-ins, second factor, status) are for admins; others get the joined date.
  assert.ok(!('lastLoginAt' in r.json.member) && !('twoFactor' in r.json.member) && 'joinedAt' in r.json.member)
  assert.ok('organization' in r.json.member)
  assert.equal((await h.call('GET', `${V}/members/me`, as(ada))).json.member.id, ada.user.id)
  const missing = await h.call('GET', `${V}/members/usr_nobody`, as(bob))
  assert.deepEqual([missing.status, missing.json.error.code], [404, 'not_found'])
  assert.ok(missing.json.error.hint)
})

test('GET …/members/:uid: denied to a token without admin and to anonymous callers', async () => {
  const tok = await h.token(['content:read'])
  const r = await h.call('GET', `${V}/members/${ada.user.id}`, { token: tok })
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.code, 'forbidden')
  assert.equal((await h.call('GET', `${V}/members/${ada.user.id}`, { anonymous: true })).status, 401)
  const admin = await h.token(['admin'])
  assert.equal((await h.call('GET', `${V}/members/${ada.user.id}`, { token: admin })).status, 200)
})

// ---------------------------------------------------------------- export
test('export: CSV of every member with the profile fields; formula cells kept as text', async () => {
  assert.equal((await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { ...as(carol), body: { fields: { tagline: '+1 for docs', desk: 'B2', shoeSize: 'EU 38 wide' } } })).status, 200)
  const r = await h.call('GET', `${V}/members/export?format=csv`, as(carol))
  assert.equal(r.status, 200, r.text)
  assert.match(r.headers.get('content-type')!, /^text\/csv/)
  assert.match(r.headers.get('content-disposition')!, /attachment; filename="members-.+\.csv"/)
  const lines = r.text.replace(/^﻿/, '').trim().split('\r\n')
  const header = lines[0].split(',')
  for (const k of ['name', 'email', 'role', 'status', 'joined', 'title', 'profile', 'slug', 'fields.tagline', 'fields.desk', 'fields.shoeSize']) assert.ok(header.includes(k), k)
  assert.equal(lines.length, 1 + 4, 'the owner and three members')
  const adaLine = lines.find((l) => l.includes('ada@sec.test'))!
  assert.ok(adaLine.includes(`"'=HYPERLINK(""http://evil.test"")"`), adaLine) // the name starts with "=": prefixed with '
  assert.ok(adaLine.includes("'+1 for docs"), adaLine)
  assert.ok(adaLine.includes('38'), 'an admin sees the private custom field')
  // The activity log records the export (never its content).
  const log = await h.call('GET', '/v1/instance/activity?pageSize=200')
  const ev = (log.json.events ?? []).find((e: any) => e.action === 'member.exported')
  assert.ok(ev, log.text.slice(0, 500))
  assert.deepEqual([ev.category, ev.details.format, ev.details.count], ['data', 'csv', 4])
  assert.ok(!JSON.stringify(ev).includes('ada@sec.test'))
})

test('export: a member (no admin) gets the team fields only; JSON of the selected members', async () => {
  const r = await h.call('GET', `${V}/members/export?format=json&ids=${ada.user.id},${bob.user.id}`, as(bob))
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.count, 2)
  assert.deepEqual(r.json.members.map((m: any) => m.email ?? null).sort(), ['bob@sec.test', null], 'TES-865: a viewer exports their own email only')
  const a = r.json.members.find((m: any) => m.id === ada.user.id)
  assert.deepEqual(Object.keys(a.profile.fields).sort(), ['desk', 'tagline'], 'no private custom field for a member')
  assert.equal(a.profile.phone, '+421 2 5550 0101', 'shared with the team above')
  assert.deepEqual(r.json.definition.map((f: any) => f.name).sort(), ['desk', 'tagline'])
  const csv = await h.call('GET', `${V}/members/export?ids=${ada.user.id}`, as(bob))
  assert.ok(!csv.text.split('\r\n')[0].includes('fields.shoeSize'))
  assert.ok(!csv.text.includes('EU 38 wide')) // the private value (ids and dates may contain digits)
})

test('export: denied to a token without admin, to anonymous callers; bad format and too many ids are 400', async () => {
  const tok = await h.token(['content:read'])
  const r = await h.call('GET', `${V}/members/export`, { token: tok })
  assert.deepEqual([r.status, r.json.error.code], [403, 'forbidden'])
  assert.equal((await h.call('GET', `${V}/members/export`, { anonymous: true })).status, 401)
  const bad = await h.call('GET', `${V}/members/export?format=xlsx`)
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request'])
  assert.ok(bad.json.error.hint)
  const many = await h.call('GET', `${V}/members/export?ids=${Array.from({ length: 1001 }, (_, i) => `usr_${i}`).join(',')}`)
  assert.equal(many.status, 400)
})

test('export: with the profiles module off, the member columns only', async () => {
  setInstanceModules(h.app, onlyModules([]), { replace: true })
  try {
    const r = await h.call('GET', `${V}/members/export?format=json`)
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.members[0].profile, undefined)
    assert.equal(r.json.definition, undefined)
    const csv = await h.call('GET', `${V}/members/export`)
    assert.deepEqual(csv.text.replace(/^﻿/, '').split('\r\n')[0].split(','), ['id', 'name', 'firstName', 'middleName', 'lastName', 'nickname', 'nameDisplay', 'email', 'role', 'status', 'joined', 'lastSignIn', 'twoFactor'])
    assert.equal((await h.call('GET', `${V}/members/${ada.user.id}`)).status, 200, 'the member page works without the module')
  } finally { setInstanceModules(h.app, onlyModules(['profiles']), { replace: true }) }
})

// ---------------------------------------------------------------- taken slugs
test('a taken slug suggests a free one: documents (validation) and profiles (409, also on a dry run)', async () => {
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'p1', _type: 'post', title: 'Hello', slug: { _type: 'slug', current: 'hello' } } },
    { create: { _id: 'p2', _type: 'post', title: 'Hello again', slug: { _type: 'slug', current: 'hello-2' } } },
  ] } })
  assert.equal(m.status, 200, m.text)
  const v = await h.call('POST', `${P}/data/validate/production`, { body: { documents: [{ _id: 'p3', _type: 'post', title: 'x', slug: { _type: 'slug', current: 'hello' } }] } })
  const issue = v.json.results[0].errors.find((i: any) => i.code === 'unique')
  assert.ok(issue, v.text)
  assert.equal(issue.path, 'slug.current')
  assert.equal(issue.suggestion, 'hello-3')
  assert.match(issue.hint, /hello-3/)
  // Profiles: the slug of another member's profile is taken; a dry run says so before anything is saved.
  const taken = (await h.call('GET', `${V}/profiles/${ada.user.id}`)).json.profile.slug
  const r = await h.call('PATCH', `${V}/profiles/me`, { ...as(bob), body: { slug: taken, dryRun: true } })
  assert.deepEqual([r.status, r.json.error.code], [409, 'profile_slug_taken'])
  assert.equal(r.json.error.details.suggestion, `${taken}-2`)
  assert.match(r.json.error.hint, new RegExp(`${taken}-2`))
})

test('organizations: a taken slug answers 409 slug_taken with a free suggestion', async () => {
  const a = await h.call('POST', '/v1/organizations', { body: { name: 'Beta', slug: 'beta-studio' } })
  assert.equal(a.status, 201, a.text)
  const b = await h.call('POST', '/v1/organizations', { body: { name: 'Beta again', slug: 'beta-studio' } })
  assert.deepEqual([b.status, b.json.error.code, b.json.error.details.suggestion], [409, 'slug_taken', 'beta-studio-2'])
  assert.match(b.json.error.hint, /beta-studio-2/)
})
