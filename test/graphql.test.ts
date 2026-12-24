// TES-756: the GraphQL API of a content model: names, fields, references, unions, languages, filters, order, limits,
// caching and the error format. Who may read what is in graphql-access.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { setInstanceModules } from '../src/modules.ts'
import { GRAPHQL_LIMITS } from '../src/graphql/limits.ts'
import { graphqlModel, graphqlNames } from '../src/graphql/model.ts'
import { groupOf } from '../src/analytics/collector.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
setInstanceModules(h.app, { graphql: true })
const P = `/p/${h.pid}/v1/data/graphql/production`
const ok = (r: { status: number; text: string; json: any }) => { assert.ok(r.status < 300, r.text); return r.json }

ok(await h.call('PATCH', `/v1/projects/${h.pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }, { id: 'cs', title: 'Czech' }], defaultLanguage: 'en', fallbacks: { cs: ['sk'] } } } }))
ok(await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', title: 'Post', fields: [
    { name: 'title', type: 'string', title: 'Title', description: 'The headline.' }, { name: 'slug', type: 'slug' }, { name: 'publishedAt', type: 'datetime' }, { name: 'rating', type: 'number' }, { name: 'featured', type: 'boolean' },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] },
    { name: 'author', type: 'reference', to: [{ type: 'person' }], inverse: { name: 'posts' } },
    { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'post' }, { type: 'guide' }] }] },
    { name: 'body', type: 'array', of: [{ type: 'block', options: { links: { internal: { to: [{ type: 'guide' }] } } } }] },
    { name: 'seo', type: 'object', fields: [{ name: 'description', type: 'string', localized: true }, { name: 'noIndex', type: 'boolean' }] },
    { name: 'mainImage', type: 'image', fields: [{ name: 'caption', type: 'string' }] },
    { name: 'link', type: 'link' }, { name: 'place', type: 'geopoint' },
    { name: 'sections', type: 'array', options: { visibility: true }, of: [
      { type: 'hero' }, { type: 'object', name: 'quote', fields: [{ name: 'text', type: 'string' }, { name: 'by', type: 'reference', to: [{ type: 'person' }] }] }, { type: 'image' }, { type: 'callout' },
    ] },
    { name: 'words', type: 'formula', options: { expression: 'rating * 2', returns: 'number' } },
  ] },
  { name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'bio', type: 'text', localized: true }] },
  { name: 'guide', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'siteSettings', type: 'document', singleton: true, fields: [{ name: 'title', type: 'string', localized: true }] },
  { name: 'hero', type: 'object', fields: [{ name: 'heading', type: 'string', localized: true }, { name: 'nested', type: 'array', of: [{ type: 'hero' }] }] },
] } } }))
const publish = async (docs: Record<string, unknown>[]) => { for (let i = 0; i < docs.length; i += 100) ok(await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: docs.slice(i, i + 100).map((d) => ({ createOrReplace: d })) } })) }
await publish([
  { _id: 'ann', _type: 'person', name: 'Ann', bio: { en: 'Writes', sk: 'Píše' } },
  { _id: 'bob', _type: 'person', name: 'Bob' },
  { _id: 'g-en', _type: 'guide', _lang: 'en', title: 'Start', slug: 'start' },
  { _id: 'g-sk', _type: 'guide', _lang: 'sk', _translationOf: 'g-en', title: 'Začiatok', slug: 'zaciatok' },
  { _id: 'siteSettings', _type: 'siteSettings', title: { en: 'Site', sk: 'Stránka' } },
  { _id: 'a', _type: 'post', title: 'Alpha', slug: 'alpha', publishedAt: '2026-01-01T00:00:00.000Z', rating: 1, featured: true, tags: ['x', 'y'], author: { _ref: 'ann' }, related: [{ _ref: 'g-en' }, { _ref: 'b' }],
    seo: { description: { en: 'About alpha', sk: 'O alfe' }, noIndex: false }, link: { kind: 'external', href: 'https://e.test/' }, place: { lat: 48.1, lng: 17.1 },
    body: [{ _type: 'block', _key: 'k', children: [{ _type: 'span', _key: 's', text: 'Hello' }], markDefs: [] }],
    sections: [{ _type: 'hero', heading: { en: 'Hi', sk: 'Ahoj' }, nested: [{ _type: 'hero', heading: { en: 'Inner' } }] }, { _type: 'quote', text: 'Q', by: { _ref: 'bob' } }, { _type: 'callout', text: 'Note' }, { _type: 'quote', text: 'Gone', _hidden: true }] },
  { _id: 'b', _type: 'post', title: 'Beta', slug: 'beta', publishedAt: '2026-02-01T00:00:00.000Z', rating: 2, featured: false, tags: ['y'], author: { _ref: 'bob' } },
  { _id: 'c', _type: 'post', title: 'Gamma', slug: 'gamma', rating: 3 },
])

const anon = { anonymous: true }
const gql = async (query: string, variables?: object, opts: CallOpts = {}, extra: object = {}) => {
  const r = await h.call('POST', P, { ...opts, body: { query, variables, ...extra } })
  return { status: r.status, data: r.json?.data, error: r.json?.errors?.[0], errors: r.json?.errors, text: r.text, headers: r.headers }
}
const data = async (query: string, variables?: object, opts?: CallOpts) => { const r = await gql(query, variables, opts); assert.equal(r.status, 200, r.text); assert.equal(r.errors, undefined); return r.data }

test('documents by id, by slug, as a list and as a count; scalars, objects, links, places and computed fields', async () => {
  assert.deepEqual(await data(`query One($id: ID!) { post(id: $id) { __typename _id _type title slug publishedAt rating featured tags words seo { description noIndex } link { href kind } place { lat lng } author { name } } }`, { id: 'a' }), { post: {
    __typename: 'Post', _id: 'a', _type: 'post', title: 'Alpha', slug: 'alpha', publishedAt: '2026-01-01T00:00:00.000Z', rating: 1, featured: true, tags: ['x', 'y'], words: 2,
    seo: { description: 'About alpha', noIndex: false }, link: { href: 'https://e.test/', kind: 'external' }, place: { lat: 48.1, lng: 17.1 }, author: { name: 'Ann' } } })
  assert.deepEqual(await data('{ postBySlug(slug: "beta") { _id mainImage { url alt caption } author { bio } } post(id: "nope") { _id } postCount siteSettings { title } }'),
    { postBySlug: { _id: 'b', mainImage: null, author: { bio: null } }, post: null, postCount: 3, siteSettings: { title: 'Site' } })
  const [block] = (await data('{ post(id: "a") { body } }')).post.body
  assert.equal(block.children[0].text, 'Hello')
})

test('aliases, fragments, @include and @skip', async () => {
  const q = `query P($long: Boolean!) { first: post(id: "a") { ...Card headline: title } second: post(id: "b") { ...Card ... @include(if: $long) { rating } featured @skip(if: $long) } }
    fragment Card on SepareDocument { _id ... on Post { title author { ...Who } } } fragment Who on Person { name }`
  assert.deepEqual(await data(q, { long: false }), { first: { _id: 'a', title: 'Alpha', author: { name: 'Ann' }, headline: 'Alpha' }, second: { _id: 'b', title: 'Beta', author: { name: 'Bob' }, featured: false } })
  assert.deepEqual((await data(q, { long: true })).second, { _id: 'b', title: 'Beta', author: { name: 'Bob' }, rating: 2 })
  // The same field selected twice is one field with both selections.
  assert.deepEqual(await data('{ post(id: "a") { author { name } author { _id } } }'), { post: { author: { name: 'Ann', _id: 'ann' } } })
})

test('unions: page sections without the hidden ones, references to several types, recursive types', async () => {
  const d = await data(`{ post(id: "a") { related { __typename ... on Post { title } ... on Guide { title _lang } } sections { __typename ... on Hero { _key heading nested { heading nested { heading } } } ... on Post_Sections_Quote { text by { name } } ... on SepareBlock { _type data } } } }`)
  assert.deepEqual(d.post.related, [{ __typename: 'Guide', title: 'Start', _lang: 'en' }, { __typename: 'Post', title: 'Beta' }])
  assert.deepEqual(d.post.sections.map((s: { __typename: string }) => s.__typename), ['Hero', 'Post_Sections_Quote', 'SepareBlock'])
  assert.deepEqual(d.post.sections[0].nested, [{ heading: 'Inner', nested: null }])
  assert.ok(d.post.sections[0]._key)
  assert.deepEqual(d.post.sections[1].by, { name: 'Bob' })
  assert.equal(d.post.sections[2].data.text, 'Note')
})

test('locale: localized fields, fallbacks and translated documents, also behind references', async () => {
  const q = 'query L($l: String) { post(id: "a", locale: $l) { seo { description } author { bio } sections { ... on Hero { heading } } related { ... on Guide { title } } } siteSettings(locale: $l) { title } guide(id: "g-en", locale: $l) { title _lang _translations { _lang } } allGuide(locale: $l) { title } }'
  const sk = await data(q, { l: 'sk' })
  assert.deepEqual([sk.post.seo.description, sk.post.author.bio, sk.post.sections[0].heading, sk.post.related[0].title], ['O alfe', 'Píše', 'Ahoj', 'Začiatok'])
  assert.deepEqual([sk.siteSettings.title, sk.guide.title, sk.guide._translations.map((x: { _lang: string }) => x._lang), sk.allGuide.map((x: { title: string }) => x.title)], ['Stránka', 'Začiatok', ['en', 'sk'], ['Začiatok']])
  const cs = await data(q, { l: 'cs' })
  assert.deepEqual([cs.post.seo.description, cs.post.related[0].title, cs.guide.title], ['O alfe', 'Začiatok', 'Začiatok'], 'cs falls back to sk')
  const none = await data(q)
  assert.deepEqual([none.post.seo.description, none.guide.title, none.allGuide.length], ['About alpha', 'Start', 2])
})

test('where, orderBy, limit and offset', async () => {
  const titles = async (args: string, vars?: object, head = '') => (await data(`${head}{ allPost(${args}) { title } }`, vars)).allPost.map((p: { title: string }) => p.title)
  assert.deepEqual(await titles('orderBy: [title_ASC]'), ['Alpha', 'Beta', 'Gamma'])
  assert.deepEqual(await titles('orderBy: [featured_DESC, title_DESC], limit: 2'), await titles('orderBy: [featured_DESC, title_DESC], limit: 2'))
  assert.deepEqual(await titles('orderBy: title_ASC, limit: 1, offset: 1'), ['Beta'])
  const o = 'orderBy: title_ASC, where:'
  assert.deepEqual(await titles(`${o} { rating: { gte: 2, lt: 3 } }`), ['Beta'])
  assert.deepEqual(await titles(`${o} { title: { in: ["Alpha", "Gamma"] }, rating: { ne: 1 } }`), ['Gamma'])
  assert.deepEqual(await titles(`${o} { title: { match: "al*" } }`), ['Alpha'])
  assert.deepEqual(await titles(`${o} { publishedAt: { eq: null } }`), ['Gamma'])
  assert.deepEqual(await titles(`${o} { publishedAt: { gt: "2026-01-15" } }`), ['Beta'])
  assert.deepEqual(await titles(`${o} { author: { eq: "ann" } }`), ['Alpha'])
  assert.deepEqual(await titles(`${o} { related: { has: "b" } }`), ['Alpha'])
  assert.deepEqual(await titles(`${o} { tags: { has: "y" }, featured: { eq: false } }`), ['Beta'])
  assert.deepEqual(await titles(`${o} { words: { eq: 6 } }`), ['Gamma'])
  assert.deepEqual(await titles(`${o} { slug: { eq: "alpha" } }`), ['Alpha'])
  assert.deepEqual(await titles('where: $w, orderBy: $o, limit: $n', { w: { rating: { gt: 1 } }, o: ['rating_DESC'], n: 5 }, 'query($w: Post_where, $o: [Post_orderBy!], $n: Int)'), ['Gamma', 'Beta'])
  assert.equal((await data('{ postCount(where: { featured: { eq: true } }) }')).postCount, 1)
  // A value is a parameter of the query, never a part of it.
  assert.deepEqual(await titles(`${o} { title: { eq: "x\\" || true || \\"" } }`), [])
  for (const [args, argument] of [['limit: 101', 'limit'], ['limit: 0', 'limit'], ['limit: null', 'limit'], ['offset: -1', 'offset'], [`where: { title: { in: ${JSON.stringify(Array(101).fill('x'))} } }`, 'title'], ['where: { rating: { gt: null } }', 'rating']]) {
    const r = await gql(`{ allPost(${args}) { title } }`)
    assert.deepEqual([r.status, r.error.extensions.code, r.error.extensions.details.argument], [400, 'graphql_invalid_argument', argument], r.text)
    assert.ok(r.error.extensions.hint)
  }
})

test('inverse relations and reference lists take limit and offset', async () => {
  assert.deepEqual(await data('{ person(id: "ann") { posts { title } } allPerson(orderBy: name_ASC) { posts(limit: 1) { _id } } }'), { person: { posts: [{ title: 'Alpha' }] }, allPerson: [{ posts: [{ _id: 'a' }] }, { posts: [{ _id: 'b' }] }] })
  assert.deepEqual((await data('{ post(id: "a") { related(limit: 1, offset: 1) { ... on Post { title } } } }')).post.related, [{ title: 'Beta' }])
})

test('GET with variables, ETag and 304, shared caching for anonymous reads only', async () => {
  const url = `${P}?query=${encodeURIComponent('query($id: ID!) { post(id: $id) { title } }')}&variables=${encodeURIComponent('{"id":"a"}')}`
  const r = await h.call('GET', url, anon)
  assert.deepEqual(r.json, { data: { post: { title: 'Alpha' } } })
  assert.match(r.headers.get('cache-control') ?? '', /public/)
  assert.equal((await h.call('GET', url, { ...anon, headers: { 'if-none-match': r.headers.get('etag')! } })).status, 304)
  assert.match((await h.call('GET', url)).headers.get('cache-control') ?? '', /private/)
  assert.equal((await gql('{ postCount }', undefined, anon)).headers.get('cache-control')?.includes('public'), false, 'a POST is not shared')
  assert.equal((await h.call('GET', `${P}?query=%7BpostCount%7D&variables=nope`)).status, 400)
  // A repeated operation comes from the query cache; a write is seen at once.
  assert.match((await gql('{ allPost { title rating } }')).headers.get('server-timing') ?? '', /MISS/)
  assert.match((await gql('{ allPost { title rating } }')).headers.get('server-timing') ?? '', /HIT/)
  await publish([{ _id: 'c', _type: 'post', title: 'Gamma 2', slug: 'gamma', rating: 3 }])
  assert.ok((await gql('{ allPost { title rating } }')).data.allPost.some((p: { title: string }) => p.title === 'Gamma 2'))
  await publish([{ _id: 'c', _type: 'post', title: 'Gamma', slug: 'gamma', rating: 3 }])
})

test('errors: syntax, unknown fields, variables, mutations, several operations, wrong bodies', async () => {
  const code = async (query: unknown, extra: object = {}) => { const r = await h.call('POST', P, { body: { query, ...extra } }); assert.equal(r.status, 400, r.text); assert.ok(r.json.errors[0].message); assert.ok(r.json.errors[0].extensions.hint, r.text); return r.json.errors[0].extensions.code }
  assert.equal(await code('{ allPost { '), 'graphql_syntax_error')
  assert.equal(await code('{ allPost { nope } }'), 'graphql_invalid_query')
  assert.equal(await code('{ allPost }'), 'graphql_invalid_query')
  assert.equal(await code('{ ...A } fragment A on Query { ...B } fragment B on Query { ...A }'), 'graphql_invalid_query')
  assert.equal(await code('query($id: ID!) { post(id: $id) { title } }'), 'graphql_invalid_variables')
  assert.equal(await code('{ postCount }', { variables: [1] }), 'graphql_invalid_variables')
  assert.equal(await code('mutation { createPost { _id } }'), 'graphql_read_only')
  assert.equal(await code('subscription { post { _id } }'), 'graphql_read_only')
  assert.equal(await code('query A { postCount } query B { postCount }'), 'graphql_invalid_query')
  assert.equal(await code(undefined), 'bad_request')
  assert.equal(await code('{ postCount }', { perspective: 'nope!' }), 'bad_request')
  assert.deepEqual((await gql('query A { postCount } query B { personCount }', undefined, {}, { operationName: 'B' })).data, { personCount: 2 })
  const r = await gql('{ allPost { nope } }')
  assert.deepEqual(r.error.locations, [{ line: 1, column: 13 }])
  assert.equal((await h.call('POST', P, { body: [{ query: '{ postCount }' }] })).status, 400)
})

test('limits: size, depth, fields, aliases, fragments used many times, introspection and cost, before anything runs', async () => {
  const limit = async (query: string, name: string, opts: CallOpts = anon) => {
    const t0 = performance.now()
    const r = await gql(query, undefined, opts)
    assert.equal(r.status, 400, r.text.slice(0, 300))
    assert.deepEqual([r.error.extensions.code, r.error.extensions.details.limit], ['graphql_too_complex', name], r.text.slice(0, 300))
    assert.ok(r.error.extensions.hint)
    assert.ok(performance.now() - t0 < 250, `${name}: refused at once`)
  }
  await limit(`{ postCount ${' '.repeat(GRAPHQL_LIMITS.document)} }`, 'document')
  const nest = (n: number): string => (n ? `author { posts { ${nest(n - 1)} } }` : '_id')
  await limit(`{ allPost { ${nest(7)} } }`, 'depth')
  await limit(`{ allPost { ${Array.from({ length: GRAPHQL_LIMITS.fields + 1 }, () => 'title').join(' ')} } }`, 'fields')
  await limit(`{ ${Array.from({ length: GRAPHQL_LIMITS.aliases + 1 }, (_, i) => `a${i}: postCount`).join(' ')} }`, 'aliases')
  // Each fragment uses the next one twice: 2^20 fields from a small text.
  await limit(`{ allPost { ...F0 } } ${Array.from({ length: 20 }, (_, i) => `fragment F${i} on Post { ...F${i + 1} ...F${i + 1} }`).join(' ')} fragment F20 on Post { title }`, 'fields')
  // Fragments that no operation uses are validated too, so they count.
  const same = Array.from({ length: GRAPHQL_LIMITS.fields + 1 }, () => 'author { _id }').join(' ')
  await limit(`{ allPost { title } } fragment Z on Post { ${same} }`, 'fields')
  await limit(`{ allPost { title } } fragment Y on Post { ...Z } fragment Z on Post { ${same} }`, 'fields')
  await limit(`{ allPost { ...Z } } fragment Z on Post { ${same} } fragment Z on Post { title }`, 'fields')
  await limit(`{ allPost { title } } fragment Z on Post { ${nest(7)} }`, 'depth')
  await limit(`{ allPost(limit: 100) { related(limit: 100) { ... on Post { related(limit: 100) { ... on Post { title } } } } } }`, 'cost')
  await limit(`{ allPerson(limit: 100) { posts(limit: 100) { author { posts(limit: 100) { title } } } } }`, 'cost')
  await limit('{ a: __schema { queryType { name } } b: __schema { queryType { name } } }', 'introspection', {})
  // At the depth limit the query still compiles and runs.
  assert.equal((await gql(`{ allPost(limit: 1) { ${nest(5).replaceAll('posts', 'posts(limit: 2)')} } }`)).status, 200)
})

test('the standard introspection query of GraphQL tools works', async () => {
  const { getIntrospectionQuery, buildClientSchema, buildSchema } = await import('graphql')
  const r = await gql(getIntrospectionQuery())
  assert.equal(r.status, 200, r.text.slice(0, 500))
  assert.ok(buildClientSchema(r.data).getType('Post'))
  const sdl = await h.call('GET', `${P}/schema`)
  assert.ok(buildSchema(sdl.text).getType('Post_Sections'))
  assert.match(sdl.text, /"""The headline"""\s+title: String/)
  assert.deepEqual((await h.call('GET', `${P}/schema?format=json`)).json.warnings, [])
})

test('names that collide are left out and reported', () => {
  const index = new SchemaIndex({ types: [
    { name: 'blogPost', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'foo_bar', type: 'object', fields: [{ name: 'x', type: 'string' }] }, { name: 'fooBar', type: 'object', fields: [{ name: 'x', type: 'string' }] }] },
    { name: 'blog_post', type: 'document', fields: [{ name: 'title', type: 'string' }] },
    { name: 'note', type: 'document', fields: [{ name: 'foo_bar', type: 'object', fields: [{ name: 'x', type: 'string' }] }, { name: 'fooBar', type: 'object', fields: [{ name: 'x', type: 'string' }] }] },
    { name: 'noteCount', type: 'document', fields: [{ name: 'n', type: 'number' }] },
    { name: 'query', type: 'object', fields: [{ name: 'x', type: 'string' }] },
  ] } as never, 1)
  const names = graphqlNames(index)
  const m = graphqlModel(index, names)
  assert.ok(!m.objects.has('BlogPost'), 'neither of two types with one name')
  assert.deepEqual(m.warnings.map((w) => `${w.type}${w.field ? `.${w.field}` : ''} ${w.code}`).sort(), ['blogPost name_collision', 'blog_post name_collision', 'note name_collision', 'note.fooBar unsupported_field', 'query name_collision'])
  assert.equal(m.roots.get('noteCount')?.kind, 'one', 'the getter of a type wins over the count of another')
  assert.ok(m.objects.get('Note')!.fields.has('foo_bar'))
})

test('a document written before the schema changed reads as null where its value has another shape, and never fails the list', async () => {
  const schema = h.app.schemas.get(h.pid).def as unknown as { types: { name: string; fields: { name: string; type: string }[] }[] }
  const types = schema.types.map((t) => (t.name !== 'post' ? t : { ...t, fields: t.fields.filter((f) => f.name !== 'words').map((f) => (({
    title: { name: 'title', type: 'object', fields: [{ name: 'x', type: 'string' }] }, rating: { name: 'rating', type: 'string' }, tags: { name: 'tags', type: 'boolean' },
    featured: { name: 'featured', type: 'number' }, seo: { name: 'seo', type: 'array', of: [{ type: 'string' }] }, link: { name: 'link', type: 'array', of: [{ type: 'hero' }] },
  } as Record<string, object>)[f.name] ?? f)) }))
  ok(await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types }, force: true } }))
  const d = await data('{ post(id: "a") { slug title { x } rating tags featured seo link { heading } author { name } } allPost { title { x } } }')
  assert.deepEqual(d.post, { slug: 'alpha', title: null, rating: '1', tags: null, featured: null, seo: null, link: null, author: { name: 'Ann' } })
  assert.equal(d.allPost.length, 3)
})

test('analytics counts the requests as queries', () => assert.equal(groupOf('/p/:pid/:ver/data/graphql/:dataset'), 'query'))
