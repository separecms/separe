// Cache tags must cover every document a cached result depends on (docs review B, 0.10): a type filter only inside a
// projection, a `->` dereference or an untyped subquery makes the result depend on other documents too.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cacheTagsFor, typeHints, MAX_TYPE_TAGS } from '../src/query/index.ts'
import { isTypedQuery, inferTypes } from '../sdk/next/index.js'
import { createFetchHelpers } from '../sdk/next/fetch.js'
import { webhookTags } from '../sdk/webhooks.js'
import { surrogateKeys } from '../src/cache/http.ts'

const cases: [string, boolean][] = [
  ['*[_type == "post"]{ title }', true],
  ['*[_type in ["post", "page"]][0...10]', true],
  ['*[_type == "post"]{ "n": count(*[_type == "comment" && post._ref == ^._id]) }', true],
  ['*[_type == "post"]{ "x": price * 2 }', true],
  ['*[_type == "post" && title match "*->"]', true],
  ['*[_id == "home"][0]{ sections[_type == "hero"]{ heading } }', false],
  ['*[_type == "post"]{ "author": author->name }', false],
  ['*[_type == "post"]{ "all": count(*) }', false],
  ['*[slug.current == $slug][0]', false],
  ['{ "a": 1 }', false],
  // TES-607: a `_type` test counts only as a top-level `&&` conjunct (or in every branch of an `||`).
  ['*[_type == "post" || featured == true]', false],
  ['*[!(_type == "post")]', false],
  ['*[!(_type == "post") && defined(slug)]', false],
  ['*[_type != "post"]', false],
  ['*[post_type == "post"]', false],
  ['*[_type == "post" && (featured || pinned)]', true],
  ['*[(_type == "post" && featured) || _type == "page"]', true],
  ['*[(_type == "post" && featured) || slug.current == "x"]', false],
  ['*[("post" == _type)]', true],
  ['*[@._type in ["post", "page"] && !(_id in path("drafts.**"))]', true],
  ['*[_type == "post" // || everything\n]', true],
  // A parameter without params cannot be resolved: untyped.
  ['*[_type == $type && slug.current == $slug][0]{title}', false],
  ['*[_type in $types]', false],
]

test('typeHints and isTypedQuery agree on when a result depends only on the named types', () => {
  for (const [q, typed] of cases) {
    assert.equal(typeHints(q).typed, typed, q)
    assert.equal(isTypedQuery(q), typed, `sdk: ${q}`)
  }
})

test('a page whose only type filter is inside a projection is tagged untyped and by id', () => {
  const tags = cacheTagsFor('p1', '*[_id == "home"][0]{ _id, sections[_type == "hero"]{ heading } }', { _id: 'home', sections: [] })
  assert.ok(tags.includes('separe:p1:untyped'))
  assert.ok(!tags.includes('separe:p1:type:hero')) // an array item type, not a document type
  assert.ok(tags.includes('separe:p1:doc:home'))
  assert.ok(surrogateKeys('p1', 'production', tags).includes('separe:p1:untyped'))
})

test('only types that restrict a subquery are tags: a filter on array items in a projection is none', () => {
  const tags = cacheTagsFor('p1', '*[_id == "home"][0].sections[_type == "homeFaq"]', [{ _key: 'a', _type: 'homeFaq' }])
  assert.deepEqual(tags, ['separe:p1:untyped'])
  assert.deepEqual(typeHints('*[_type == "post"]{ sections[_type == "hero"] }'), { types: ['post'], typed: true })
  assert.deepEqual(inferTypes('*[_type == "post"]{ sections[_type == "hero"] }'), ['post'])
  assert.deepEqual(typeHints('*[_type == "post"]{ "a": author->name }'), { types: ['post'], typed: false })
  assert.deepEqual(inferTypes('*[_type == "post"]{ "a": author->name, "n": count(*) }'), ['post'])
})

test('a typed query is not tagged untyped', () => {
  const tags = cacheTagsFor('p1', '*[_type == "post"]{ _id, title }', [{ _id: 'a' }])
  assert.deepEqual(tags.sort(), ['separe:p1:doc:a', 'separe:p1:type:post'])
  assert.deepEqual(surrogateKeys('p1', 'production', tags), ['separe:p1', 'separe:p1:ds:production', 'separe:p1:doc:a', 'separe:p1:type:post'])
})

// TES-607 (review F1-1, F2-4): `_type == $type` used to count as typed without naming a type, so the result carried no
// tag a publish revalidates.
const withParams: [string, Record<string, unknown>, boolean, string[]][] = [
  ['*[_type == $type && slug.current == $slug][0]{title}', { type: 'post', slug: 'x' }, true, ['post']],
  ['*[_type == $type]{title}', { type: 'post' }, true, ['post']],
  ['*[_type in $types]', { types: ['post', 'page'] }, true, ['post', 'page']],
  ['*[$type == _type]', { type: 'post' }, true, ['post']],
  ['*[_type in ["post", $extra]]', { extra: 'page' }, true, ['post', 'page']],
  ['*[_type == "post"]{ "more": *[_type == $t][0...3] }', { t: 'news' }, true, ['post', 'news']],
  // Missing, or of the wrong shape: untyped.
  ['*[_type == $type]{title}', { slug: 'x' }, false, []],
  ['*[_type == $type]{title}', { type: ['post'] }, false, []],
  ['*[_type in $types]', { types: 'post' }, false, []],
  ['*[_type in $types]', { types: ['post', 1] }, false, []],
  ['*[_type == $type || featured]', { type: 'post' }, false, []], // untyped: a type tag would add nothing
]

test('parameterised type filters take their types from params, and are untyped when they cannot', () => {
  for (const [q, params, typed, types] of withParams) {
    const hints = typeHints(q, params)
    assert.equal(hints.typed, typed, q)
    assert.deepEqual(hints.types.sort(), [...types].sort(), q)
    assert.equal(isTypedQuery(q, params), typed, `sdk: ${q}`)
    assert.deepEqual(inferTypes(q, params).sort(), [...types].sort(), `sdk: ${q}`)
  }
})

test('the exact queries of the review get tags a publish revalidates', () => {
  const page = cacheTagsFor('p', '*[_type == $type && slug.current == $slug][0]{title}', { title: 'x' }, { type: 'post', slug: 'x' })
  assert.deepEqual(page, ['separe:p:type:post'])
  assert.deepEqual(cacheTagsFor('p', '*[_type == $type]', null), ['separe:p:untyped'])
  assert.deepEqual(cacheTagsFor('p', '*[_type == "post" || featured == true]', null), ['separe:p:untyped'])
  assert.deepEqual(cacheTagsFor('p', '*[!(_type == "post")]', null), ['separe:p:untyped'])
  // The CDN keys follow: an untyped result carries the untyped key.
  assert.ok(surrogateKeys('p', 'production', cacheTagsFor('p', '*[_type == "post" || featured == true]', null)).includes('separe:p:untyped'))
})

test('separeFetch tags parameterised queries with the types from params (TES-607)', async () => {
  let seen: { next?: { tags: string[] } } = {}
  const client = { config: () => ({ projectId: 'p1' }), fetch: async (_q: string, _p: unknown, o: typeof seen) => { seen = o; return [] } }
  const { separeFetch } = createFetchHelpers({ client: client as never, draftMode: async () => ({ isEnabled: false, enable() {}, disable() {} }) })
  const run = async (query: string, params?: Record<string, unknown>) => { await separeFetch({ query, params }); return seen.next!.tags }
  assert.deepEqual(await run('*[_type == $type]{title}', { type: 'post' }), ['separe:p1', 'separe:p1:type:post'])
  assert.deepEqual(await run('*[_type in $types]', { types: ['post', 'page'] }), ['separe:p1', 'separe:p1:type:post', 'separe:p1:type:page'])
  assert.deepEqual(await run('*[_type == "post" && slug.current == $slug][0]', { slug: 'x' }), ['separe:p1', 'separe:p1:type:post'])
  assert.deepEqual(await run('*[_type == $type]{title}'), ['separe:p1', 'separe:p1:untyped'])
  assert.deepEqual(await run('*[_type == "post" || featured == true]'), ['separe:p1', 'separe:p1:untyped'])
  // What a post publish revalidates (the webhook handler) now reaches the cached entry.
  const purged = webhookTags({ _id: 'a', _type: 'post' }, 'separe:p1')
  assert.ok((await run('*[_type == $type]{title}', { type: 'post' })).some((t) => purged.includes(t)))
})

test('more type tags than a CDN header or Next.js keeps: tagged untyped instead (TES-607)', () => {
  const many = Array.from({ length: 70 }, (_, i) => `type${i}`)
  const hints = typeHints('*[_type in $types]', { types: many })
  assert.deepEqual(hints, { types: [], typed: false })
  assert.equal(isTypedQuery('*[_type in $types]', { types: many }), false)
  assert.deepEqual(inferTypes('*[_type in $types]', { types: many }), [])
  const tags = cacheTagsFor('p', '*[_type in $types]{_id}', [{ _id: 'a' }], { types: many })
  assert.ok(surrogateKeys('p', 'production', tags).includes('separe:p:untyped'))
  // The limit itself still gets type tags.
  const max = many.slice(0, MAX_TYPE_TAGS)
  assert.equal(typeHints('*[_type in $types]', { types: max }).typed, true)
  assert.equal(isTypedQuery('*[_type in $types]', { types: max }), true)
  assert.ok(surrogateKeys('p', 'production', cacheTagsFor('p', '*[_type in $types]', [], { types: max })).length <= 66)
})
