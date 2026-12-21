// TES-914: a stored document of a type the schema does not know (a type deleted from the schema, or a snapshot restored
// with an older schema) is private: anonymous readers and tokens without a grant never see it; members still do.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { privacyOf, isPrivateDoc, unknownType } from '../src/content/visibility.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const page = { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] }
const entry = { name: 'entry', type: 'document', fields: [{ name: 'text', type: 'string' }] }

const deployed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [page, entry] } } })
assert.equal(deployed.status, 200, deployed.text)
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'home', _type: 'page', title: 'Home' } },
  { create: { _id: 'secret', _type: 'entry', text: 'internal answer' } },
] } })).status, 200)
// The schema loses the type while its documents stay (a deploy that drops it, or a restore with an older schema).
const narrowed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [page] }, allowDestructive: true, force: true } })
assert.equal(narrowed.status, 200, narrowed.text)

test('the rule: a type the schema does not know is private; assets, system and built-in types are not unknown', () => {
  const p = privacyOf(new SchemaIndex({ types: [page] } as never))
  assert.equal(unknownType(p, 'entry'), true)
  assert.equal(unknownType(p, 'page'), false)
  assert.equal(unknownType(p, 'separe.imageAsset'), false)
  assert.equal(unknownType(p, 'separe.anything'), false)
  assert.equal(isPrivateDoc({ _type: 'entry' }, p), true)
  assert.equal(isPrivateDoc({ _type: 'page' }, p), false)
})

test('anonymous readers and a read token without a grant do not see documents of an unknown type', async () => {
  const q = '{"entries": count(*[_type == "entry"]), "pages": count(*[_type == "page"]), "byId": *[_id == "secret"][0].text}'
  const anon = await h.call('POST', `${P}/data/query/production`, { anonymous: true, body: { query: q } })
  assert.equal(anon.status, 200, anon.text)
  assert.deepEqual(anon.json.result, { entries: 0, pages: 1, byId: null })
  assert.equal((await h.call('GET', `${P}/data/doc/production/secret`, { anonymous: true })).json.documents?.length ?? 0, 0)
  const reader = await h.token(['content:read'], { types: { read: ['page'] } })
  const scoped = await h.call('POST', `${P}/data/query/production`, { token: reader, body: { query: q, perspective: 'raw' } })
  assert.equal(scoped.json.result.entries, 0, scoped.text)
  assert.doesNotMatch(scoped.text, /internal answer/)
})

test('a member who reads private content still sees them, so an admin can clean them up', async () => {
  const r = await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id == "secret"][0].text', perspective: 'raw' } })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.result, 'internal answer')
})
