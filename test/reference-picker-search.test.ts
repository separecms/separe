// The form's reference pickers (reference and link fields, admin/src/fields/ReferenceInput.tsx) list the 200 most
// recently updated documents of their types; as the person types they also ask the search engine
// (admin/src/lib/search.ts referenceSearch), so a document older than those 200 is found by its title. The full e2e
// run of 0.107.0 found "About" missing from a link field's picker once the suite had made 205 newer documents.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { mergeReferenceOptions, referenceSearch } from '../admin/src/lib/search.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`

await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'contact', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'name', type: 'string' }] },
] } } })
const mutate = async (mutations: unknown[]) => assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations } })).status, 200)
await mutate([
  { create: { _id: 'about', _type: 'page', title: 'About us', slug: { _type: 'slug', current: 'about' } } },
  { create: { _id: 'drafts.about-draft', _type: 'page', title: 'About the team' } }, // no slug: the field's filter leaves it out
])
await mutate(Array.from({ length: 205 }, (_, i) => ({ create: { _id: `filler-${i}`, _type: 'page', title: `Filler ${i}`, slug: { _type: 'slug', current: `filler-${i}` } } })))

const types = [{ name: 'page' }, { name: 'contact', form: { enabled: true } }]
const projection = '{_id, _originalId, _type, _updatedAt, "title": title}'
const filter = 'defined(slug.current)'

test('reference picker: a document older than the 200 newest is found by the search, the field filter applies', async () => {
  // Without text: the picker's list, the 200 newest; "About us" is not among them.
  const list = await h.call('POST', `${P}/data/query/production`, { body: { query: `*[_type in $types && (${filter})]${projection} | order(_updatedAt desc)[0...200]`, params: { types: ['page'] }, perspective: 'drafts' } })
  assert.equal(list.status, 200, list.text)
  assert.equal(list.json.result.length, 200)
  assert.ok(!list.json.result.some((d: any) => d._id === 'about'), 'the list holds only the newest documents')

  // With text: the request the picker sends finds it; form submissions are never asked for; the filter is the field's.
  const req = referenceSearch({ q: ' About ', types, filter, params: { lang: 'en' }, projection })
  assert.deepEqual(req && { q: req.q, types: req.types, perspective: req.perspective, filter: req.filter }, { q: 'About', types: ['page'], perspective: 'drafts', filter: `(${filter})` })
  const found = await h.call('POST', `${P}/search/production`, { body: req })
  assert.equal(found.status, 200, found.text)
  const docs = found.json.hits.map((x: any) => x.document)
  assert.deepEqual(docs.map((d: any) => [d._id, d.title]), [['about', 'About us']], 'the slug-less draft fails the field filter')

  // The options: the list, then the matches it does not hold (once each).
  const merged = mergeReferenceOptions(list.json.result, [...docs, list.json.result[0], { _id: 'drafts.about' }])
  assert.equal(merged.length, 201)
  assert.equal(merged.at(-1)._id, 'about')
})

test('reference picker: no text, or only form types, asks nothing', () => {
  assert.equal(referenceSearch({ q: '  ', types, projection }), null)
  assert.equal(referenceSearch({ q: 'Jana', types: [types[1]], projection }), null)
})
