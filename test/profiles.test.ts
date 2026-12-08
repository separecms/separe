// TES-483: user profiles (the `profiles` module). Off by default; while off every route answers 404 module_disabled, MCP
// has no profile tools and `->` on a user reference stays null. On: the basic fields with a visibility per field, the
// avatar, the project part (public, slug, custom fields from the schema's profile type), who sees and edits what (a
// test for every denial), the website routes (public view only), author archives, GROQ and the activity log.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { MODULES, moduleEnabled, setInstanceModules, onlyModules } from '../src/modules.ts'
import { checkSchema } from '../src/schema/meta.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const V = `/v1/projects/${h.pid}`

const rpc = async (token: string, method: string, params?: unknown) =>
  (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
const toolNames = async (token: string) => (await rpc(token, 'tools/list')).tools.map((t: any) => t.name) as string[]
const tool = async (token: string, name: string, args: unknown = {}) => {
  const r = await rpc(token, 'tools/call', { name, arguments: args })
  return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
}
const as = (m: { cookie: string; csrf: string }) => ({ cookie: m.cookie, csrf: m.csrf })
const query = async (q: string, opts: Parameters<typeof h.call>[2] = {}) => (await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(q)}`, opts)).json.result

const SCHEMA = { types: [
  { name: 'memberProfile', type: 'object', profile: true, title: 'Profile', fields: [
    { name: 'expertise', type: 'array', of: [{ type: 'string' }], audience: 'public' },
    { name: 'tagline', type: 'string', localized: true, audience: 'public', validation: { max: 40 } },
    { name: 'desk', type: 'string' }, // the default audience: members
    { name: 'phone', type: 'string', audience: 'private' },
  ] },
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'profile', type: 'user' }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
  { name: 'note', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'owners', type: 'user', multiple: true }] },
] }

let ada: Awaited<ReturnType<typeof h.member>>
let bob: Awaited<ReturnType<typeof h.member>>
let adminM: Awaited<ReturnType<typeof h.member>>
let ownerId = ''

test('setup: schema with a profile type, members, content', async () => {
  const d = await h.call('POST', `${V}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  ada = await h.member('ada@sec.test', 'editor')
  bob = await h.member('bob@sec.test', 'viewer')
  adminM = await h.member('carol@sec.test', 'admin')
  h.app.admin.updateUser(ada.user.id, { name: 'Ada Lovelace' })
  ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
    { create: { _id: 'author-ada', _type: 'author', name: 'Ada L.', slug: { current: 'ada' }, profile: { _type: 'userRef', id: ada.user.id } } },
    { create: { _id: 'post-1', _type: 'post', title: 'Engines', author: { _type: 'reference', _ref: 'author-ada' } } },
    { create: { _id: 'post-2', _type: 'post', title: 'Notes', author: { _type: 'reference', _ref: 'author-ada' } } },
    { create: { _id: 'note-1', _type: 'note', title: 'Shared note', owners: [{ _type: 'userRef', id: ada.user.id }, { _type: 'userRef', id: bob.user.id }] } },
  ] } })
  assert.equal(m.status, 200, m.text)
})

test('profiles is a module, off by default (also on instances that stored a module list before it existed)', async () => {
  assert.ok(MODULES.includes('profiles'))
  assert.equal(moduleEnabled(h.app, 'profiles', h.pid), false)
  const row = (await h.call('GET', '/v1/instance/modules')).json.modules.find((m: any) => m.name === 'profiles')
  assert.deepEqual([row.enabled, row.source, typeof row.title, typeof row.whenOff], [false, 'default', 'string', 'string'])
  setInstanceModules(h.app, onlyModules(['automations', 'analytics']), { replace: true })
  assert.equal(moduleEnabled(h.app, 'profiles', h.pid), false, 'a stored list without it keeps it off')
})

test('while off: every route answers 404 module_disabled, MCP has no profile tools, -> on a user reference is null', async () => {
  for (const [method, path] of [['GET', '/v1/profiles/me'], ['PATCH', '/v1/profiles/me'], ['PUT', '/v1/profiles/me/avatar'], ['GET', '/v1/profiles/avatars/abcdefghijklmnopqrstuvwx.webp'],
    ['GET', `${V}/profiles`], ['PATCH', `${V}/profiles/me`], ['GET', `${P}/profiles/production`], ['GET', `${P}/profiles/production/ada/content`]] as const) {
    const r = await h.call(method, path, { body: method === 'GET' ? undefined : {} })
    assert.equal(r.status, 404, `${method} ${path}: ${r.text}`)
    assert.equal(r.json.error.code, 'module_disabled')
    assert.equal(r.json.error.details.module, 'profiles')
    assert.match(r.json.error.hint, /"profiles": true/)
  }
  const names = await toolNames(await h.token(['admin']))
  for (const n of ['list_profiles', 'get_profile', 'update_profile']) assert.ok(!names.includes(n), n)
  assert.deepEqual(await query('*[_id == "author-ada"][0]{ "p": profile-> }'), { p: null })
})

test('on: everyone has a profile from the start; the person reads and edits their own', async () => {
  setInstanceModules(h.app, onlyModules(['profiles']), { replace: true })
  const me = await h.call('GET', '/v1/profiles/me', as(ada))
  assert.equal(me.status, 200, me.text)
  assert.deepEqual([me.json.profile._type, me.json.profile._id, me.json.profile.name, me.json.profile.avatar], ['separe.profile', ada.user.id, 'Ada Lovelace', null])
  assert.equal(me.json.edit.can.account, true)
  assert.deepEqual(me.json.edit.visibility, { displayName: 'public', avatar: 'public', title: 'public', bio: 'public', links: 'public', pronouns: 'members', phone: 'private' })
  assert.deepEqual(me.json.projects.map((p: any) => [p.id, p.public, p.slug]), [[h.pid, false, null]])
  assert.ok(!JSON.stringify(me.json).includes('ada@sec.test'), 'a profile never carries the email')

  const dry = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { bio: 'Writes about engines.', dryRun: true } })
  assert.deepEqual([dry.status, dry.json.dryRun, dry.json.changed, dry.json.profile.bio], [200, true, ['bio'], undefined])

  const up = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: {
    displayName: 'Ada L.', title: 'Editor', bio: '  Writes about engines.\n\nAnd ideas.  ', pronouns: 'she/her',
    links: [{ label: 'Website', url: 'https://ada.example' }, 'https://www.example.org/ada'], visibility: { pronouns: 'private', bio: 'public' } } })
  assert.equal(up.status, 200, up.text)
  assert.deepEqual(up.json.changed.sort(), ['bio', 'displayName', 'links', 'pronouns', 'title', 'visibility.pronouns'].sort())
  const p = up.json.profile
  assert.deepEqual([p.name, p.title, p.bio, p.pronouns], ['Ada L.', 'Editor', 'Writes about engines.\n\nAnd ideas.', 'she/her'])
  assert.deepEqual(p.links, [{ label: 'Website', url: 'https://ada.example/' }, { label: 'example.org', url: 'https://www.example.org/ada' }])
  // Clearing: null or "" removes a value; a visibility of null goes back to the default.
  const clear = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { title: '', visibility: { pronouns: null } } })
  assert.deepEqual(clear.json.changed.sort(), ['title', 'visibility.pronouns'])
  assert.equal(clear.json.profile.title, undefined)
  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { title: 'Editor', visibility: { pronouns: 'private' } } })
})

test('basic fields are validated: every problem is listed with its path, nothing is saved', async () => {
  const r = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: {
    bio: 'x'.repeat(2001), displayName: 5, links: [{ url: 'javascript:alert(1)' }, { url: 'nope' }], visibility: { email: 'public', bio: 'everyone' }, nickname: 'A' } })
  assert.equal(r.status, 422, r.text)
  assert.equal(r.json.error.code, 'validation_failed')
  const paths = r.json.error.details.map((d: any) => `${d.path}:${d.code}`).sort()
  assert.deepEqual(paths, ['bio:max', 'displayName:type_mismatch', 'links[0].url:invalid_url', 'links[1].url:invalid_url', 'nickname:unknown_field', 'visibility.bio:not_in_list', 'visibility.email:unknown_field'])
  assert.ok(r.json.error.hint)
  assert.equal((await h.call('GET', '/v1/profiles/me', as(ada))).json.profile.name, 'Ada L.')
  const many = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { links: Array.from({ length: 13 }, (_, i) => `https://e${i}.example`) } })
  assert.equal(many.json.error.details[0].code, 'max')
  // TES-513: language and time zone are not basic fields any more: refused, with the way to keep them.
  for (const body of [{ locale: 'en-GB' }, { timeZone: 'Europe/London' }, { visibility: { locale: 'public' } }] as Record<string, unknown>[]) {
    const gone = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body })
    assert.deepEqual([gone.status, gone.json.error.details.map((d: any) => d.code)], [422, ['unknown_field']], gone.text)
    assert.match(gone.json.error.details[0].hint, /custom field/)
  }
  const mine = await h.call('GET', '/v1/profiles/me', as(ada))
  assert.deepEqual(Object.keys(mine.json.edit.visibility).sort(), ['avatar', 'bio', 'displayName', 'links', 'phone', 'pronouns', 'title'])
  assert.ok(!('locale' in mine.json.profile) && !('timeZone' in mine.json.profile) && !('locale' in mine.json.edit.basic))
  // public, slug and fields belong to a project.
  const wrong = await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { public: true } })
  assert.deepEqual([wrong.status, wrong.json.error.code], [400, 'bad_request'])
  assert.match(wrong.json.error.hint, /projects\/<projectId>\/profiles/)
})

test('account part: who may read and change it (denials)', async () => {
  // Anonymous callers and project tokens have no account.
  assert.equal((await h.call('GET', '/v1/profiles/me', { anonymous: true })).status, 401)
  const token = await h.token(['admin'])
  const viaToken = await h.call('GET', '/v1/profiles/me', { token })
  assert.deepEqual([viaToken.status, viaToken.json.error.code], [403, 'forbidden'])
  assert.match(viaToken.json.error.hint, /list_profiles/)
  assert.equal((await h.call('PATCH', `/v1/profiles/${ada.user.id}`, { token, body: { bio: 'x' } })).status, 403)
  // A colleague (same organization) sees the fields for members, not the private ones, and cannot change anything.
  const seen = await h.call('GET', `/v1/profiles/${ada.user.id}`, as(bob))
  assert.equal(seen.status, 200, seen.text)
  assert.deepEqual([seen.json.profile.name, seen.json.profile.title, seen.json.profile.pronouns, seen.json.edit], ['Ada L.', 'Editor', undefined, undefined])
  for (const who of [bob, adminM]) {
    const r = await h.call('PATCH', `/v1/profiles/${ada.user.id}`, { ...as(who), body: { bio: 'Changed by someone else' } })
    assert.deepEqual([r.status, r.json.error.code], [403, 'forbidden'], r.text)
    assert.equal((await h.call('PUT', `/v1/profiles/${ada.user.id}/avatar`, { ...as(who), raw: new Uint8Array([1, 2, 3]), headers: { 'content-type': 'image/png' } })).status, 403)
    assert.equal((await h.call('DELETE', `/v1/profiles/${ada.user.id}/avatar`, as(who))).status, 403)
  }
  // Someone who shares no organization does not learn that the account exists.
  const { hashPassword } = await import('../src/auth/password.ts')
  h.app.admin.createUser({ email: 'outsider@sec.test', name: 'Outsider', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const outsider = await h.login('outsider@sec.test', 'member-password-1')
  const hidden = await h.call('GET', `/v1/profiles/${ada.user.id}`, as(outsider))
  const missing = await h.call('GET', '/v1/profiles/usr_nobody', as(outsider))
  assert.deepEqual([hidden.status, missing.status, hidden.json.error.message], [404, 404, missing.json.error.message])
  // The instance admin reads and changes anyone's.
  const byAdmin = await h.call('PATCH', `/v1/profiles/${ada.user.id}`, { body: { title: 'Senior editor' } })
  assert.deepEqual([byAdmin.status, byAdmin.json.profile.title, byAdmin.json.profile.pronouns], [200, 'Senior editor', 'she/her'])
})

test('avatar: any image becomes a 512 px WebP; the URL is public and random; removing deletes the file', async () => {
  const png = await sharp({ create: { width: 900, height: 600, channels: 3, background: '#2B3FD8' } }).png().toBuffer()
  const bad = await h.call('PUT', '/v1/profiles/me/avatar', { ...as(ada), raw: new TextEncoder().encode('<svg onload=alert(1)>not an image'), headers: { 'content-type': 'image/png' } })
  assert.deepEqual([bad.status, bad.json.error.code], [415, 'unsupported_media_type'])
  const big = await h.call('PUT', '/v1/profiles/me/avatar', { ...as(ada), raw: new Uint8Array(5 * 1024 * 1024 + 1), headers: { 'content-type': 'image/png' } })
  assert.deepEqual([big.status, big.json.error.code], [413, 'payload_too_large'])
  const up = await h.call('PUT', '/v1/profiles/me/avatar', { ...as(ada), raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 200, up.text)
  assert.match(up.json.avatar.url, /^http:\/\/cms\.test\/v1\/profiles\/avatars\/[A-Za-z0-9_-]{24}\.webp$/)
  const img = await h.http.request(up.json.avatar.url)
  assert.deepEqual([img.status, img.headers.get('content-type'), img.headers.get('x-content-type-options')], [200, 'image/webp', 'nosniff'])
  assert.match(img.headers.get('cache-control')!, /immutable/)
  const meta = await sharp(Buffer.from(await img.arrayBuffer())).metadata()
  assert.deepEqual([meta.format, meta.width, meta.height], ['webp', 512, 512])
  // A second upload replaces the first file.
  const again = await h.call('PUT', '/v1/profiles/me/avatar', { ...as(ada), raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.notEqual(again.json.avatar.url, up.json.avatar.url)
  assert.equal((await h.http.request(up.json.avatar.url)).status, 404)
  assert.equal((await h.call('GET', '/v1/profiles/me', as(ada))).json.profile.avatar.url, again.json.avatar.url)
  assert.equal((await h.call('GET', '/v1/profiles/avatars/..%2F..%2Fsecret.webp', { anonymous: true })).status, 404)
  // Removing: the owner's avatar here, so Ada keeps hers for the next tests.
  await h.call('PUT', '/v1/profiles/me/avatar', { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  const mine = (await h.call('GET', '/v1/profiles/me')).json.profile.avatar.url
  assert.deepEqual((await h.call('DELETE', '/v1/profiles/me/avatar')).json, { ok: true, removed: true })
  assert.equal((await h.http.request(mine)).status, 404)
  assert.deepEqual((await h.call('DELETE', '/v1/profiles/me/avatar')).json, { ok: true, removed: false })
})

test('project part: custom fields from the schema are validated like a document', async () => {
  const one = await h.call('GET', `${V}/profiles/me`, as(ada))
  assert.equal(one.status, 200, one.text)
  assert.deepEqual(one.json.definition.fields.map((f: any) => [f.name, f.type, f.audience, f.localized]), [['expertise', 'array', 'public', false], ['tagline', 'string', 'public', true], ['desk', 'string', 'members', false], ['phone', 'string', 'private', false]])
  assert.deepEqual([one.json.profile.public, one.json.profile.slug, one.json.profile.fields, one.json.edit.can], [false, null, {}, { account: true, project: true }])

  const bad = await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { fields: { expertise: 'engines', tagline: { en: 'x'.repeat(41) }, shoeSize: 38 } } })
  assert.equal(bad.status, 422, bad.text)
  const codes = bad.json.error.details.map((d: any) => `${d.path}:${d.code}`).sort()
  assert.ok(codes.includes('fields.shoeSize:unknown_field'), codes.join())
  assert.ok(codes.some((c: string) => c.startsWith('fields.tagline')), codes.join())
  assert.ok(codes.some((c: string) => c.startsWith('fields.expertise')), codes.join())

  const dry = await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { fields: { desk: '4B' }, dryRun: true } })
  assert.deepEqual([dry.json.dryRun, dry.json.changed, dry.json.profile.fields], [true, ['fields.desk'], {}])
  const ok = await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { fields: { expertise: ['engines', 'mathematics'], tagline: 'Numbers first', desk: '4B', phone: '+44 1' } } })
  assert.equal(ok.status, 200, ok.text)
  assert.deepEqual(ok.json.profile.fields, { expertise: ['engines', 'mathematics'], tagline: { en: 'Numbers first' }, desk: '4B', phone: '+44 1' }, 'a localized field is stored per locale')
  const unset = await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { fields: { desk: null } } })
  assert.deepEqual([unset.json.changed, unset.json.profile.fields.desk], [['fields.desk'], undefined])
  await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { fields: { desk: '4B' } } })
})

test('project part: who sees which field', async () => {
  const fieldsFor = async (opts: Parameters<typeof h.call>[2]) => {
    const r = await h.call('GET', `${V}/profiles/${ada.user.id}`, opts)
    return r.status === 200 ? [Object.keys(r.json.profile.fields).sort().join(','), r.json.profile.pronouns ?? null, !!r.json.edit] : r.status
  }
  assert.deepEqual(await fieldsFor(as(ada)), ['desk,expertise,phone,tagline', 'she/her', true], 'the person: everything')
  assert.deepEqual(await fieldsFor({}), ['desk,expertise,phone,tagline', 'she/her', true], 'an instance admin: everything')
  assert.deepEqual(await fieldsFor(as(adminM)), ['desk,expertise,phone,tagline', null, true], 'a project admin: every custom field, basic fields like a member')
  assert.deepEqual(await fieldsFor(as(bob)), ['desk,expertise,tagline', null, false], 'a member: public and members fields')
  const forAdmin = await h.call('GET', `${V}/profiles/${ada.user.id}`, as(adminM))
  assert.deepEqual(forAdmin.json.edit, { can: { account: false, project: true } }, 'a project admin gets no stored account values')
  assert.ok(!forAdmin.text.includes('she/her'))
  // Tokens are websites and agents: the public view, and only of public profiles.
  const reader = await h.token(['content:read'])
  assert.equal(await fieldsFor({ token: reader }), 404, 'not public yet')
  assert.deepEqual((await h.call('GET', `${V}/profiles`, { token: reader })).json.profiles, [])
  assert.equal((await h.call('GET', `${V}/profiles`, { anonymous: true })).status, 401)
  const members = await h.call('GET', `${V}/profiles`, as(bob))
  // The test harness names members after their address; the owner has no account name, so no name at all (never the email).
  assert.deepEqual(members.json.profiles.map((p: any) => p.name), ['Ada L.', 'bob@sec.test', 'carol@sec.test', null], 'by name, people without a name last')
  assert.ok(!members.text.includes('owner@sec.test'))
  assert.ok(!members.text.includes('+44 1') && !members.text.includes('she/her'), 'no private value in a member\'s list')
})

test('project part: who may change it (denials)', async () => {
  // A member cannot change a colleague's profile; not even a field they may read.
  for (const body of [{ public: true }, { slug: 'x' }, { fields: { desk: '1A' } }, { bio: 'x' }]) {
    const r = await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { ...as(bob), body })
    assert.deepEqual([r.status, r.json.error.code], [403, 'forbidden'], JSON.stringify(body))
  }
  // A project admin changes the project part, never the account part.
  const basic = await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { ...as(adminM), body: { bio: 'Rewritten', fields: { desk: '9Z' } } })
  assert.deepEqual([basic.status, basic.json.error.code, basic.json.error.details.fields], [403, 'forbidden', ['bio']])
  assert.match(basic.json.error.hint, /belong to the account/)
  assert.equal((await h.call('GET', `${V}/profiles/${ada.user.id}`, as(ada))).json.profile.fields.desk, '4B', 'nothing was saved')
  const part = await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { ...as(adminM), body: { fields: { desk: '5C' } } })
  assert.deepEqual([part.status, part.json.profile.fields.desk, part.json.edit.can], [200, '5C', { account: false, project: true }])
  // Tokens: content permissions are not enough; an admin token changes the project part only.
  const writer = await h.token(['content:read', 'content:write', 'content:publish'])
  assert.equal((await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { token: writer, body: { public: true } })).status, 403)
  const adminToken = await h.token(['admin'])
  assert.equal((await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { token: adminToken, body: { displayName: 'Hacked' } })).status, 403)
  assert.equal((await h.call('PATCH', `${V}/profiles/me`, { token: adminToken, body: { public: true } })).status, 404, 'a token is not a person')
  // People outside the project have no profile in it, and a member of another project cannot reach this one.
  assert.equal((await h.call('GET', `${V}/profiles/usr_nobody`)).status, 404)
  const other = await h.call('POST', '/v1/projects', { body: { name: 'Other' } })
  assert.equal(other.status, 201, other.text)
  const stranger = await h.member('dave@sec.test', 'admin', other.json.project.id)
  const reach = await h.call('GET', `${V}/profiles/${ada.user.id}`, as(stranger))
  assert.ok(reach.status === 403 || reach.status === 404, reach.text)
  assert.equal((await h.call('PATCH', `${V}/profiles/${ada.user.id}`, { ...as(stranger), body: { public: true } })).status, reach.status)
  assert.equal((await h.call('GET', `/v1/projects/${other.json.project.id}/profiles/${ada.user.id}`, as(stranger))).status, 404, 'Ada is not a member there')
})

test('public profiles: off by default, a slug when one becomes public, unique per project', async () => {
  assert.equal((await h.call('GET', `${P}/profiles/production/${ada.user.id}`, { anonymous: true })).status, 404)
  assert.deepEqual((await h.call('GET', `${P}/profiles/production`, { anonymous: true })).json, { profiles: [], page: 1, pageSize: 100, total: 0, pages: 1, sort: 'name', order: 'asc' })
  const pub = await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { public: true } })
  assert.deepEqual([pub.status, pub.json.profile.public, pub.json.profile.slug, pub.json.changed.sort()], [200, true, 'ada-l', ['public', 'slug']])
  const bad = await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { slug: 'Ada Lovelace!' } })
  assert.deepEqual([bad.status, bad.json.error.details[0].code], [422, 'invalid_slug'])
  assert.equal((await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { slug: 'ada' } })).json.profile.slug, 'ada')
  const taken = await h.call('PATCH', `${V}/profiles/me`, { ...as(bob), body: { public: true, slug: 'ada' } })
  assert.deepEqual([taken.status, taken.json.error.code], [409, 'profile_slug_taken'])
  assert.equal((await h.call('GET', `${V}/profiles/me`, as(bob))).json.profile.public, false)
})

test('the website reads public profiles: public fields only, never members or private ones, never an email', async () => {
  const one = await h.call('GET', `${P}/profiles/production/ada`, { anonymous: true })
  assert.equal(one.status, 200, one.text)
  const p = one.json.profile
  assert.deepEqual(Object.keys(p).sort(), ['_id', '_type', 'avatar', 'bio', 'fields', 'links', 'name', 'slug', 'title', 'updatedAt'])
  assert.deepEqual([p._id, p.name, p.slug, p.title, p.fields], [ada.user.id, 'Ada L.', 'ada', 'Senior editor', { expertise: ['engines', 'mathematics'], tagline: { en: 'Numbers first' } }])
  assert.match(p.avatar.url, /\/v1\/profiles\/avatars\//)
  for (const secret of ['+44 1', 'she/her', 'en-GB', 'Europe/London', 'ada@sec.test', 'Ada Lovelace']) assert.ok(!one.text.includes(secret), secret)
  // The private desk ("5C"): checked as a field and as a whole JSON value. The bare two characters can occur in a random
  // id or file hash of the response, which made this test fail now and then.
  assert.ok(!('desk' in p.fields) && !('phone' in p.fields), 'private profile fields are absent')
  assert.ok(!one.text.includes('"5C"'), 'the private desk value')
  assert.match(one.headers.get('cache-control')!, /public/)
  assert.ok(one.headers.get('etag'))
  assert.equal((await h.call('GET', `${P}/profiles/production/ada`, { anonymous: true, headers: { 'if-none-match': one.headers.get('etag')! } })).status, 304)
  // By user id too; the list has only public profiles.
  assert.equal((await h.call('GET', `${P}/profiles/production/${ada.user.id}`, { anonymous: true })).json.profile.slug, 'ada')
  const list = await h.call('GET', `${P}/profiles/production`, { anonymous: true })
  assert.deepEqual([list.json.total, list.json.profiles.map((x: any) => x.slug)], [1, ['ada']])
  // A member's session or an admin token gets the same public view on the website routes.
  for (const opts of [as(ada), { token: await h.token(['admin']) }]) assert.equal((await h.call('GET', `${P}/profiles/production/ada`, opts)).text, one.text)
  // One answer for "not public" and "no such person".
  const a = await h.call('GET', `${P}/profiles/production/${bob.user.id}`, { anonymous: true })
  const b = await h.call('GET', `${P}/profiles/production/usr_nobody`, { anonymous: true })
  assert.deepEqual([a.status, b.status, a.text], [404, 404, b.text])
  // A name that is not public is not shown.
  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { displayName: 'members', avatar: 'private' } } })
  const quiet = (await h.call('GET', `${P}/profiles/production/ada`, { anonymous: true })).json.profile
  assert.deepEqual([quiet.name, 'avatar' in quiet], [null, false])
  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { visibility: { displayName: null, avatar: null } } })
})

test('a private dataset keeps its profiles behind a token', async () => {
  const ds = await h.call('POST', `${V}/datasets`, { body: { name: 'internal', visibility: 'private' } })
  assert.ok(ds.status < 300, ds.text)
  const anon = await h.call('GET', `${P}/profiles/internal/ada`, { anonymous: true })
  assert.deepEqual([anon.status, anon.json.error.code], [404, 'not_found']) // TES-743: like a missing dataset
  assert.equal((await h.call('GET', `${P}/profiles/internal`, { anonymous: true })).status, 404)
  const scoped = await h.token(['content:read'], { datasets: ['production'] })
  assert.equal((await h.call('GET', `${P}/profiles/internal/ada`, { token: scoped })).status, 403)
  const reader = await h.token(['content:read'])
  const ok = await h.call('GET', `${P}/profiles/internal/ada`, { token: reader })
  assert.deepEqual([ok.status, ok.json.profile.slug], [200, 'ada'])
  assert.match(ok.headers.get('cache-control')!, /private/)
})

test('author archives: the linked author document and the content that references it', async () => {
  const r = await h.call('GET', `${P}/profiles/production/ada/content`, { anonymous: true })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.linked.map((d: any) => [d._id, d._type, d.title, d.slug]), [['author-ada', 'author', 'Ada L.', 'ada']])
  assert.deepEqual(r.json.documents.map((d: any) => d._id).sort(), ['note-1', 'post-1', 'post-2'])
  assert.equal(r.json.total, 3)
  assert.equal(r.json.profile.slug, 'ada')
  const posts = await h.call('GET', `${P}/profiles/production/ada/content?type=post&pageSize=1`, { anonymous: true })
  assert.deepEqual([posts.json.total, posts.json.documents.length, posts.json.documents[0]._type, posts.json.documents[0].title !== undefined], [2, 1, 'post', true])
  assert.equal((await h.call('GET', `${P}/profiles/production/${bob.user.id}/content`, { anonymous: true })).status, 404, 'not public')
  assert.equal((await h.call('GET', `${P}/profiles/production/ada/content?pageSize=0`, { anonymous: true })).status, 400)
  // Members read it in the Studio API (and over MCP) for any member.
  const studio = await h.call('GET', `${V}/profiles/${bob.user.id}?content=true`, as(ada))
  assert.deepEqual(studio.json.content.documents.map((d: any) => d._id), ['note-1'])
})

test('GROQ: -> on a user reference is the public profile, for every reader; changes show at once', async () => {
  const q = '*[_type == "author"]{ name, "profile": profile->{ _type, name, slug, bio, pronouns, "expertise": fields.expertise, "phone": fields.phone, "desk": fields.desk }, "posts": *[_type == "post" && references(^._id)].title }'
  const expected = [{ name: 'Ada L.', profile: { _type: 'separe.profile', name: 'Ada L.', slug: 'ada', bio: 'Writes about engines.\n\nAnd ideas.', pronouns: null, expertise: ['engines', 'mathematics'], phone: null, desk: null }, posts: ['Engines', 'Notes'] }]
  const anon = await query(q, { anonymous: true })
  assert.deepEqual(anon.map((a: any) => ({ ...a, posts: a.posts.sort() })), expected)
  // The owner and the person herself get the same: GROQ never returns members or private fields.
  assert.deepEqual(await query(q), anon)
  assert.deepEqual(await query(q, as(ada)), anon)
  // An array of user references, and a person whose profile is not public.
  assert.deepEqual(await query('*[_id == "note-1"][0].owners[]->slug', { anonymous: true }), ['ada', null])
  // The query cache follows profile changes and membership.
  await h.call('PATCH', '/v1/profiles/me', { ...as(ada), body: { bio: 'New bio.' } })
  assert.equal((await query(q, { anonymous: true }))[0].profile.bio, 'New bio.')
  await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { public: false } })
  assert.equal((await query(q, { anonymous: true }))[0].profile, null)
  assert.equal((await h.call('GET', `${P}/profiles/production/ada`, { anonymous: true })).status, 404)
  await h.call('PATCH', `${V}/profiles/me`, { ...as(ada), body: { public: true } })
  assert.equal((await query(q, { anonymous: true }))[0].profile.slug, 'ada', 'the slug is kept')
})

test('MCP: tools are listed with the module, annotated; a token sees the public view and admin tokens edit the project part', async () => {
  const reader = await h.token(['content:read'])
  const list = (await rpc(reader, 'tools/list')).tools.filter((t: any) => /_profiles?$/.test(t.name))
  assert.deepEqual(list.map((t: any) => t.name).sort(), ['get_profile', 'list_profiles'], 'TES-528: update_profile needs content:write')
  const writer = await h.token(['content:read', 'content:write'])
  const all = (await rpc(writer, 'tools/list')).tools.filter((t: any) => /_profiles?$/.test(t.name))
  assert.deepEqual(all.map((t: any) => t.name).sort(), ['get_profile', 'list_profiles', 'update_profile'])
  for (const t of all) {
    assert.ok(t.title && t.description.length > 40, t.name)
    assert.equal(t.annotations.readOnlyHint, t.name !== 'update_profile', t.name)
    assert.equal(t.annotations.destructiveHint, false, t.name)
  }
  const seen = await tool(reader, 'list_profiles')
  assert.deepEqual([seen.isError, seen.out.profiles.map((p: any) => p.slug), Object.keys(seen.out.profiles[0].fields).sort()], [false, ['ada'], ['expertise', 'tagline']])
  assert.ok(!JSON.stringify(seen.out).includes('+44 1'))
  const one = await tool(reader, 'get_profile', { user: 'ada', content: true })
  assert.deepEqual([one.out.profile.name, one.out.content.linked[0]._id, one.out.content.total], ['Ada L.', 'author-ada', 3])
  // Denials: a token is not a person; a read token changes nothing; an admin token cannot touch the account part.
  const me = await tool(reader, 'get_profile', {})
  assert.deepEqual([me.isError, me.out.error.code], [true, 'not_found'])
  const denied = await tool(reader, 'update_profile', { user: 'ada', public: false })
  assert.deepEqual([denied.isError, denied.out.error.code], [true, 'forbidden'])
  const admin = await h.token(['admin'])
  const basic = await tool(admin, 'update_profile', { user: 'ada', bio: 'By an agent' })
  assert.deepEqual([basic.isError, basic.out.error.code], [true, 'forbidden'])
  const dry = await tool(admin, 'update_profile', { user: 'ada', fields: { desk: '7A' }, dryRun: true })
  assert.deepEqual([dry.isError, dry.out.dryRun, dry.out.changed], [false, true, ['fields.desk']])
  const bad = await tool(admin, 'update_profile', { user: 'ada', fields: { nope: 1 } })
  assert.deepEqual([bad.isError, bad.out.error.code, bad.out.error.details[0].code], [true, 'validation_failed', 'unknown_field'])
  assert.ok(bad.out.error.hint)
  const ok = await tool(admin, 'update_profile', { user: 'ada', fields: { desk: '7A' } })
  assert.deepEqual([ok.isError, ok.out.profile.fields.desk], [false, '7A'])
})

test('MCP as a person: a personal agent credential reads and changes its own profile, and nobody else\'s account part', async () => {
  // TES-528: an agent changes its person's profile only with content:write, which Bob (a viewer) does not have.
  const made = await h.call('POST', '/v1/auth/agent-tokens', { ...as(bob), body: { label: 'bob agent', projects: [h.pid], permissions: ['content:read', 'content:write'] } })
  assert.equal(made.status, 201, made.text)
  const secret = made.json.secret as string
  const call = async (name: string, args: unknown) => {
    const r = (await h.call('POST', `/mcp?toolsets=all&project=${h.pid}`, { token: secret, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })).json
    return { isError: !r.result || !!r.result.isError, out: r.result ? (r.result.structuredContent ?? JSON.parse(r.result.content[0].text)) : r.error }
  }
  assert.equal((await call('update_profile', { title: 'Reader' })).isError, true, 'a viewer\'s agent cannot write')
  assert.equal((await h.call('PATCH', `${V}/members/${bob.user.id}`, { body: { role: 'contributor' } })).status, 200)
  const me = await call('get_profile', {})
  assert.deepEqual([me.isError, me.out.profile._id, me.out.edit.can], [false, bob.user.id, { account: true, project: true }])
  const up = await call('update_profile', { title: 'Reader', visibility: { title: 'members' }, fields: { desk: '2B' } })
  assert.deepEqual([up.isError, up.out.profile.title, up.out.profile.fields.desk, up.out.changed.sort()], [false, 'Reader', '2B', ['fields.desk', 'title', 'visibility.title']])
  // It acts as Bob: a colleague's fields for the team are visible, the private ones are not, and nothing of theirs changes.
  const ada1 = await call('get_profile', { user: 'ada' })
  assert.deepEqual([ada1.out.profile.fields.desk, ada1.out.profile.fields.phone, ada1.out.edit], ['7A', undefined, undefined])
  const denied = await call('update_profile', { user: 'ada', bio: 'Not mine' })
  assert.deepEqual([denied.isError, denied.out.error.code], [true, 'forbidden'])
  const denied2 = await call('update_profile', { user: 'ada', fields: { desk: '1A' } })
  assert.deepEqual([denied2.isError, denied2.out.error.code], [true, 'forbidden'])
  assert.equal((await h.call('PATCH', `${V}/members/${bob.user.id}`, { body: { role: 'viewer' } })).status, 200)
})

test('SDK: client.profiles reads the website routes; the Next.js helpers cache them under the profile tags', async () => {
  const { createClient } = await import('../sdk/index.js')
  const { createFetchHelpers } = await import('../sdk/next/fetch.js')
  const seen: { url: string; init: RequestInit & { next?: { tags?: string[]; revalidate?: number } } }[] = []
  const client = createClient({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production', apiVersion: '1', useCdn: true,
    fetch: async (url: string, init?: RequestInit) => { seen.push({ url, init: init ?? {} }); return h.http.request(url, init) } })
  const list = await client.profiles.list()
  assert.deepEqual(list.map((p: any) => p.slug), ['ada'])
  const one = (await client.profiles.get('ada'))!
  assert.deepEqual([one._type, one.name, (one.fields as any).expertise], ['separe.profile', 'Ada L.', ['engines', 'mathematics']])
  assert.equal(await client.profiles.get('nobody'), null, 'no public profile: null, not an error')
  assert.equal(await client.profiles.content('nobody'), null)
  const archive = (await client.profiles.content(one._id, { type: ['post'], pageSize: 1 }))!
  assert.deepEqual([archive.profile.slug, archive.linked[0]._id, archive.total, archive.documents.length], ['ada', 'author-ada', 2, 1])
  assert.match(seen.at(-1)!.url, /\/p\/[a-z0-9]+\/v1\/profiles\/production\/usr_[^/]+\/content\?type=post&pageSize=1$/)
  // Another error is still an error.
  // TES-743: a private dataset read without a token answers like a missing one; the SDK keeps it an error.
  await assert.rejects(() => createClient({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'internal', fetch: async (url: string, init?: RequestInit) => h.http.request(url, init) }).profiles.get('ada'), /Dataset "internal" not found/)

  const helpers = createFetchHelpers({ client, draftMode: async () => ({ isEnabled: false, enable() {}, disable() {} }) })
  seen.length = 0
  assert.equal((await helpers.getProfile('ada'))!.slug, 'ada')
  assert.deepEqual(seen[0].init.next, { tags: [`separe:${h.pid}`, `separe:${h.pid}:profiles`, `separe:${h.pid}:untyped`], revalidate: 60 })
  assert.equal((await helpers.getProfiles({ revalidate: 300 })).length, 1)
  assert.equal(seen[1].init.next!.revalidate, 300)
  assert.equal((await helpers.getProfileContent('ada', { type: 'post', revalidate: 0 }))!.total, 2)
  assert.equal(seen[2].init.cache, 'no-store')
})

test('typegen: the profile type, SepareProfile with its public fields, and -> on a user field in query types', async () => {
  const { generateTypes } = await import('../src/schema/typegen.ts')
  const { generateQueryTypes } = await import('../src/query/typegen.ts')
  const types = generateTypes(SCHEMA as never, ['en'])
  assert.match(types, /export interface MemberProfile \{/)
  assert.match(types, /export interface SepareProfile \{ _type: "separe\.profile"; .* fields: Partial<Pick<MemberProfile, "expertise" \| "tagline">>; /)
  // Without a profile type every account still has the basic profile: `user` fields alone bring SepareProfile, with no custom fields.
  const plain = { types: SCHEMA.types.filter((t) => !('profile' in t)) }
  assert.match(generateTypes(plain as never, ['en']), /export interface SepareProfile \{ _type: "separe\.profile"; .* fields: \{\}; /)
  const plainOut = generateQueryTypes(plain as never, ['en'], [{ name: 'AUTHOR', query: '*[_type == "author"][0]{ "p": profile->, "name": profile->name, "x": profile->fields.expertise }' }])
  assert.deepEqual(plainOut.queries.filter((q) => q.error), [])
  assert.match(plainOut.typescript, /p: SepareProfile \| null/)
  assert.match(plainOut.typescript, /name: string \| null/)
  assert.match(plainOut.typescript, /x: null/)
  assert.ok(!generateTypes({ types: [SCHEMA.types[2]] } as never, ['en']).includes('SepareProfile'), 'not without a profile type or a user field')
  const out = generateQueryTypes(SCHEMA as never, ['en'], [
    { name: 'AUTHOR', query: '*[_type == "author"][0]{ name, "p": profile->, "slug": profile->slug, "x": profile->fields.expertise, "hidden": profile->fields.phone }' },
    { name: 'NOTE', query: '*[_type == "note"][0].owners[]->name' },
  ])
  assert.deepEqual(out.queries.filter((q) => q.error), [])
  assert.match(out.typescript, /p: SepareProfile \| null/)
  assert.match(out.typescript, /slug: string \| null/)
  assert.match(out.typescript, /x: Array<string> \| null/)
  assert.match(out.typescript, /hidden: null/)
  assert.match(out.typescript, /export type NoteResult = Array<string \| null> \| null/)
})

test('switches: an organization that turns the module off has no profiles in its projects', async () => {
  const oid = h.app.identity.orgs.ofProject(h.pid)!
  const set = await h.call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { profiles: false } } })
  assert.equal(set.status, 200, set.text)
  const off = await h.call('GET', `${V}/profiles`)
  assert.deepEqual([off.status, off.json.error.code], [404, 'module_disabled'])
  assert.deepEqual(await query('*[_id == "author-ada"][0]{ "p": profile->slug }', { anonymous: true }), { p: null })
  const back = await h.call('PATCH', `/v1/organizations/${oid}/modules`, { body: { modules: { profiles: null } } })
  assert.equal(back.status, 200, back.text)
  assert.equal((await h.call('GET', `${V}/profiles`)).status, 200)
  assert.deepEqual(await query('*[_id == "author-ada"][0]{ "p": profile->slug }', { anonymous: true }), { p: 'ada' })
})

test('see as another user: a project admin who sees as a member does not become the owner of that profile', async () => {
  await h.call('PATCH', '/v1/profiles/me', { ...as(bob), body: { pronouns: 'he/him', visibility: { pronouns: 'private' } } })
  await h.call('PATCH', `${V}/profiles/me`, { ...as(bob), body: { fields: { phone: '+44 2' } } })
  const start = await h.call('POST', '/v1/see-as', { ...as(adminM), body: { userId: bob.user.id, projectId: h.pid, allowChanges: true } })
  assert.equal(start.status, 201, start.text)
  try {
    const seen = await h.call('GET', `${V}/profiles/${bob.user.id}`, as(adminM))
    assert.equal(seen.status, 200, seen.text)
    assert.deepEqual([seen.json.profile.pronouns, seen.json.profile.fields.phone, seen.json.edit], [undefined, undefined, undefined], 'Bob\'s view of a colleague, not Bob\'s own')
    const account = await h.call('PATCH', `${V}/profiles/${bob.user.id}`, { ...as(adminM), body: { bio: 'Written as Bob' } })
    assert.deepEqual([account.status, account.json.error.code], [403, 'forbidden'])
    const own = await h.call('GET', '/v1/profiles/me', as(adminM))
    assert.ok(own.status === 404 || (own.status === 200 && own.json.profile.pronouns === undefined && !own.json.edit), own.text)
    assert.ok([403, 404].includes((await h.call('PATCH', '/v1/profiles/me', { ...as(adminM), body: { bio: 'Written as Bob' } })).status))
  } finally {
    await h.call('DELETE', '/v1/see-as', as(adminM))
  }
  assert.equal((await h.call('GET', '/v1/profiles/me', as(bob))).json.profile.bio, undefined)
})

test('the activity log names who changed which fields, never the values', async () => {
  const log = await h.call('GET', '/v1/instance/activity?pageSize=200')
  assert.equal(log.status, 200, log.text)
  const events = (log.json.events ?? log.json.events ?? log.json.items).filter((e: any) => e.action.startsWith('profile.'))
  const actions = new Set(events.map((e: any) => e.action))
  for (const a of ['profile.updated', 'profile.avatar_updated', 'profile.avatar_removed', 'profile.published', 'profile.unpublished']) assert.ok(actions.has(a), a)
  const text = JSON.stringify(events)
  for (const secret of ['+44 1', 'she/her', 'Writes about engines', 'Numbers first']) assert.ok(!text.includes(secret), secret)
  const mine = events.find((e: any) => e.action === 'profile.updated' && e.details?.fields?.includes('fields.desk') && e.projectId === h.pid && e.target.id === ada.user.id)
  assert.ok(mine, 'the project part is recorded with its project')
  assert.equal(mine.category, 'access')
  assert.match(mine.summary, /profile/)
  assert.equal(mine.target.id, ada.user.id)
})

test('switches: a project turns it off for itself; removing a member or deleting the account ends the public profile', async () => {
  const off = await h.call('PATCH', `${V}/modules`, { body: { modules: { profiles: false } } })
  assert.equal(off.status, 200, off.text)
  const r = await h.call('GET', `${P}/profiles/production/ada`, { anonymous: true })
  assert.deepEqual([r.status, r.json.error.code], [404, 'module_disabled'])
  assert.equal((await h.call('GET', `${V}/profiles`)).status, 404)
  assert.deepEqual(await query('*[_id == "author-ada"][0]{ "p": profile->slug }', { anonymous: true }), { p: null })
  assert.equal((await h.call('GET', '/v1/profiles/me', as(ada))).status, 200, 'the account part follows the instance switch')
  assert.deepEqual((await h.call('GET', '/v1/profiles/me', as(ada))).json.projects, [], 'a project without the module is not listed')
  await h.call('PATCH', `${V}/modules`, { body: { modules: { profiles: true } } })
  assert.deepEqual(await query('*[_id == "author-ada"][0]{ "p": profile->slug }', { anonymous: true }), { p: 'ada' })

  const avatar = (await h.call('GET', '/v1/profiles/me', as(ada))).json.profile.avatar.url
  const gone = await h.call('DELETE', `${V}/members/${ada.user.id}`)
  assert.equal(gone.status, 200, gone.text)
  assert.deepEqual(await query('*[_id == "author-ada"][0]{ "p": profile->slug }', { anonymous: true }), { p: null })
  assert.equal((await h.call('GET', `${P}/profiles/production/ada`, { anonymous: true })).status, 404)
  assert.equal((await h.call('DELETE', `/v1/instance/users/${ada.user.id}`)).status, 200)
  assert.equal((await h.http.request(avatar)).status, 404, 'the avatar file goes with the account')
  assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM user_profiles WHERE user_id = ?').get(ada.user.id)!.n, 0)
  assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM project_profiles WHERE user_id = ?').get(ada.user.id)!.n, 0)
  assert.ok(ownerId)
})

test('schema: one object type may be the profile type; audience only on its fields', () => {
  const messages = (types: unknown[]) => checkSchema({ types }).map((i) => `${i.path}: ${i.message}`)
  assert.deepEqual(messages(SCHEMA.types), [])
  const two = messages([{ name: 'a', type: 'object', profile: true, fields: [] }, { name: 'b', type: 'object', profile: true, fields: [] }])
  assert.equal(two.length, 1)
  assert.match(two[0], /^types\[1\]\.profile: A schema has one profile type; "a"/)
  assert.match(messages([{ name: 'person', type: 'document', profile: true, fields: [] }])[0], /Only an object type can be the profile type/)
  assert.match(messages([{ name: 'a', type: 'object', profile: 'yes', fields: [] }])[0], /profile must be true/)
  assert.match(messages([{ name: 'a', type: 'object', profile: true, fields: [{ name: 'x', type: 'string', audience: 'everyone' }] }])[0], /audience must be one of: public, members, private/)
  assert.match(messages([{ name: 'post', type: 'document', fields: [{ name: 'x', type: 'string', audience: 'public' }] }])[0], /audience only applies to the fields of the profile type/)
  assert.deepEqual(messages([{ name: 'a', type: 'object', profile: false, fields: [] }]), [])
})
