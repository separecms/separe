// TES-341: the ⌘K palette searches documents on the server (POST /data/query, perspective "drafts") with the caller's
// access. The query names every type the Studio knows, private ones included; the server must still leave out private
// documents (form submissions) for callers who may not read them, and types outside a custom role's read scope.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'contact', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'name', type: 'string' }, { name: 'email', type: 'string' }, { name: 'message', type: 'text' }] },
  { name: 'note', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
] } } })
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'p1', _type: 'page', title: 'Jana launch notes', slug: { _type: 'slug', current: 'jana-launch' } } },
  { create: { _id: 'drafts.p2', _type: 'page', title: 'Jana draft page' } },
  { create: { _id: 'c1', _type: 'contact', name: 'Jana Novak', email: 'jana@example.com', message: 'Please call me' } },
  { create: { _id: 'n1', _type: 'note', title: 'Jana internal note' } },
] } })).status, 200)

// The query the Studio builds (admin/src/lib/palette.ts paletteQuery): every known type, each word a prefix.
const title = 'select(_type == "page" => (title), _type == "contact" => (name), _type == "note" => (title), _id)'
const palette = {
  query: `*[_type in $types && [${title}, slug.current, _id] match $q] | order(_updatedAt desc)[0...50]{_id, _type, _updatedAt, "title": ${title}, "slug": coalesce(slug.current)}`,
  params: { types: ['page', 'contact', 'note'], lang: 'en', q: 'jana*' },
  perspective: 'drafts',
}
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const search = (auth: Auth) => h.call('POST', `${P}/data/query/production`, { ...auth, body: palette })
const typesOf = (r: { json: any }) => [...new Set((r.json.result as { _type: string }[]).map((d) => d._type))].sort()

async function roleMember(email: string, read: string[]) {
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: `Readers ${email}`, permissions: ['content:read', 'content:private-fields', 'content:write'], types: { read, write: ['page'] } } })
  assert.equal(role.status, 201, role.text)
  return h.member(email, role.json.role.id)
}

test('palette search: admins and members with content:read find private submissions too', async () => {
  const owner = await search({})
  assert.equal(owner.status, 200, owner.text)
  assert.deepEqual(typesOf(owner), ['contact', 'note', 'page'])
  assert.ok(owner.json.result.some((d: any) => d.title === 'Jana draft page'), 'drafts are searched (perspective "drafts")')
  // TES-865: a viewer finds the private note, not the form's submissions (they need content:private-fields).
  const viewer = await h.member('palette-viewer@sec.test', 'viewer')
  assert.deepEqual(typesOf(await search({ cookie: viewer.cookie, csrf: viewer.csrf })), ['note', 'page'])
})

test('palette search: a custom role without the private types in its read scope gets no private documents (denial)', async () => {
  const m = await roleMember('palette-scoped@sec.test', ['page'])
  const r = await search({ cookie: m.cookie, csrf: m.csrf })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(typesOf(r), ['page'])
  assert.doesNotMatch(r.text, /Novak|jana@example|internal note/)
  // A role whose read scope lists the form type finds its submissions (and still not the other private type).
  const reader = await roleMember('palette-inbox@sec.test', ['page', 'contact'])
  const ok = await search({ cookie: reader.cookie, csrf: reader.csrf })
  assert.deepEqual(typesOf(ok), ['contact', 'page'])
  assert.match(ok.text, /Jana Novak/)
})

test('palette search: tokens read private types only when granted; anonymous and write-only callers are refused', async () => {
  const plain = await h.token(['content:read'])
  const r = await search({ token: plain })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(typesOf(r), ['page'])
  assert.doesNotMatch(r.text, /Novak|internal note/)
  const granted = await h.token(['content:read', 'content:private-fields'], { types: { read: ['*', 'contact'] } })
  assert.deepEqual(typesOf(await search({ token: granted })), ['contact', 'page'])
  const anon = await search({ anonymous: true })
  assert.equal(anon.status, 401)
  assert.doesNotMatch(anon.text, /Novak/)
  const writeOnly = await h.token(['content:create'], { types: { read: ['*'], write: ['contact'] } })
  const w = await search({ token: writeOnly })
  assert.ok([401, 403].includes(w.status), `write-only token: ${w.status}`)
  assert.doesNotMatch(w.text, /Novak/)
})
