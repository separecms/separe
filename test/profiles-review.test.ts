// TES-483, the 0.62 review: what a profile must not give away at its edges. A project token cannot tell a member whose
// profile is not public from nobody; a picture whose audience gets narrower leaves its old address; an avatar is a
// raster image; and a person who leaves through the organization is gone from cached query results at once.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { setInstanceModules, onlyModules } from '../src/modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
const query = async (q: string, opts: Parameters<typeof h.call>[2] = {}) => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(q)}`, opts)).json.result
const png = async () => new Uint8Array(await sharp({ create: { width: 90, height: 60, channels: 3, background: '#2B3FD8' } }).png().toBuffer())

let ada: Awaited<ReturnType<typeof h.member>>
let bob: Awaited<ReturnType<typeof h.member>>

test('setup', async () => {
  setInstanceModules(h.app, onlyModules(['profiles']), { replace: true })
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: { types: [{ name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'profile', type: 'user' }] }] } } })
  assert.equal(d.status, 200, d.text)
  ada = await h.member('ada@sec.test', 'editor')
  bob = await h.member('bob@sec.test', 'viewer')
  h.app.admin.updateUser(ada.user.id, { name: 'Ada Lovelace' })
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'a', _type: 'author', name: 'A', profile: { _type: 'userRef', id: ada.user.id } } }] } })
  assert.equal(m.status, 200, m.text)
})

test('a project token gets one answer for a member whose profile is not public and for nobody', async () => {
  // Bob chose a slug, but his profile is not public.
  const s = await h.call('PATCH', `${V}/profiles/me`, { ...as(bob), body: { slug: 'bob' } })
  assert.deepEqual([s.status, s.json.profile.slug, s.json.profile.public], [200, 'bob', false])
  for (const token of [await h.token(['content:read']), await h.token(['content:read', 'content:write', 'content:publish'])]) {
    const none = await h.call('GET', `${V}/profiles/nobody`, { token })
    assert.equal(none.status, 404)
    for (const key of ['bob', bob.user.id]) {
      const r = await h.call('GET', `${V}/profiles/${key}`, { token })
      assert.deepEqual([r.status, r.text], [404, none.text], `GET ${key}`)
      const w = await h.call('PATCH', `${V}/profiles/${key}`, { token, body: { public: true } })
      const wNone = await h.call('PATCH', `${V}/profiles/nobody`, { token, body: { public: true } })
      assert.deepEqual([w.status, w.json.error.code, w.text], [403, 'forbidden', wNone.text], `PATCH ${key}`)
    }
  }
  assert.equal((await h.call('GET', `${V}/profiles/me`, as(bob))).json.profile.public, false)
  // People in the project still reach a colleague by slug, and an admin token changes the project part.
  assert.equal((await h.call('GET', `${V}/profiles/bob`, as(ada))).json.profile._id, bob.user.id)
  assert.equal((await h.call('PATCH', `${V}/profiles/bob`, { token: await h.token(['admin']), body: { slug: 'bob', dryRun: true } })).status, 200)
})

test('avatar: a picture whose audience gets narrower moves to a new address; a wider audience keeps it', async () => {
  const up = await h.call('PUT', '/v1/profiles/me/avatar', { ...as(ada), raw: await png(), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 200, up.text)
  const first = up.json.avatar.url as string
  assert.equal((await h.http.request(first)).status, 200)
  // A dry run moves nothing.
  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { avatar: 'members' }, dryRun: true } })
  assert.equal((await h.http.request(first)).status, 200)

  const narrower = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { avatar: 'members' } } })
  assert.equal(narrower.status, 200, narrower.text)
  assert.equal((await h.http.request(first)).status, 404, 'the address the website had no longer answers')
  const second = (await h.call('GET', '/v1/profiles/me', as(ada))).json.profile.avatar.url as string
  assert.notEqual(second, first)
  const img = await h.http.request(second)
  assert.deepEqual([img.status, (await sharp(Buffer.from(await img.arrayBuffer())).metadata()).width], [200, 512])
  assert.equal((await h.call('GET', `${V}/profiles/${ada.user.id}`, as(bob))).json.profile.avatar.url, second, 'the team gets the new address')

  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { avatar: 'private' } } })
  assert.equal((await h.http.request(second)).status, 404)
  const third = (await h.call('GET', '/v1/profiles/me', as(ada))).json.profile.avatar.url as string
  assert.equal('avatar' in (await h.call('GET', `${V}/profiles/${ada.user.id}`, as(bob))).json.profile, false)
  // Wider again: the same file.
  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { avatar: 'public' } } })
  assert.equal((await h.call('GET', '/v1/profiles/me', as(ada))).json.profile.avatar.url, third)
  assert.equal((await h.http.request(third)).status, 200)
})

test('avatar: an SVG is not a picture', async () => {
  const svg = '<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" width="10" height="10"><image xlink:href="file:///etc/hostname" width="10" height="10"/><rect width="10" height="10" fill="red"/></svg>'
  const before = (await h.call('GET', '/v1/profiles/me', as(bob))).json.profile.avatar
  const r = await h.call('PUT', '/v1/profiles/me/avatar', { ...as(bob), raw: new TextEncoder().encode(svg), headers: { 'content-type': 'image/svg+xml' } })
  assert.deepEqual([r.status, r.json.error.code], [415, 'unsupported_media_type'])
  assert.match(r.json.error.hint, /SVG/)
  assert.deepEqual((await h.call('GET', '/v1/profiles/me', as(bob))).json.profile.avatar, before)
  for (const format of ['jpeg', 'webp', 'avif', 'gif'] as const) {
    const bytes = new Uint8Array(await sharp({ create: { width: 40, height: 40, channels: 3, background: '#2B3FD8' } }).toFormat(format).toBuffer())
    assert.equal((await h.call('PUT', '/v1/profiles/me/avatar', { ...as(bob), raw: bytes, headers: { 'content-type': `image/${format}` } })).status, 200, format)
  }
})

test('account part: a PATCH that changes nothing does not answer with the owner\'s view to a colleague', async () => {
  const carol = await h.member('carol@sec.test', 'admin')
  await h.call('PATCH', '/v1/profiles/me', { ...as(bob), body: { pronouns: 'he/him', bio: 'Reads a lot.', visibility: { pronouns: 'private', bio: 'private' } } })
  for (const body of [{}, { dryRun: true }, { dataset: 'production' }]) {
    const r = await h.call('PATCH', `/v1/profiles/${bob.user.id}`, { ...as(carol), body })
    assert.deepEqual([r.status, r.json.error?.code], [403, 'forbidden'], JSON.stringify(body))
    assert.ok(!r.text.includes('he/him') && !r.text.includes('Reads a lot.'), r.text)
  }
  // See as Bob, with changes allowed: still not Bob's own view of the account.
  const start = await h.call('POST', '/v1/see-as', { ...as(carol), body: { userId: bob.user.id, projectId: h.pid, allowChanges: true } })
  assert.equal(start.status, 201, start.text)
  try {
    for (const path of ['/v1/profiles/me', `/v1/profiles/${bob.user.id}`]) {
      const r = await h.call('PATCH', path, { ...as(carol), body: {} })
      assert.ok(r.status === 403 || r.status === 404, `${path}: ${r.status}`)
      assert.ok(!r.text.includes('he/him') && !r.text.includes('Reads a lot.'), r.text)
    }
  } finally { await h.call('DELETE', '/v1/see-as', as(carol)) }
  // The person's own empty PATCH still answers with their profile.
  const own = await h.call('PATCH', '/v1/profiles/me', { ...as(bob), body: {} })
  assert.deepEqual([own.status, own.json.changed, own.json.profile.pronouns], [200, [], 'he/him'])
})

test('GROQ: a person removed through the organization is gone from cached results at once; so is a renamed account\'s old name', async () => {
  await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { public: true } })
  const q = '*[_id == "a"][0]{ "p": profile->name }'
  assert.deepEqual(await query(q, { anonymous: true }), { p: 'Ada Lovelace' })
  assert.deepEqual(await query(q, { anonymous: true }), { p: 'Ada Lovelace' }) // from the query cache
  h.app.admin.updateUser(ada.user.id, { name: 'Ada King' })
  assert.deepEqual(await query(q, { anonymous: true }), { p: 'Ada King' })
  // The organization route deletes the memberships of all its projects in one statement (no project route runs).
  const oid = h.app.identity.orgs.forUser(ada.user.id)[0].organization.id
  const rm = await h.call('DELETE', `/v1/organizations/${oid}/members/${ada.user.id}`)
  assert.ok(rm.status < 300, rm.text)
  assert.equal(h.app.identity.store.grant(h.pid, ada.user.id), undefined)
  assert.deepEqual(await query(q, { anonymous: true }), { p: null })
  assert.equal((await h.call('GET', `${P}/profiles/production/${ada.user.id}`, { anonymous: true })).status, 404)
})
