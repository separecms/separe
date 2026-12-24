// TES-756: the GraphQL API shows a caller only what the query API would: the types and fields it may read, in queries,
// in introspection, in the SDL and in error messages. Datasets, private types and fields, private documents,
// perspectives and write-only tokens are refused the same way.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness, type CallOpts } from './security-helpers.ts'
import { setInstanceModules } from '../src/modules.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1/data/graphql/production`
const Q = `/p/${h.pid}/v1/data/query/production`

const deployed = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'internalNote', type: 'string', visibility: 'private' },
    { name: 'author', type: 'reference', to: [{ type: 'person' }], inverse: { name: 'posts' } },
    { name: 'handledBy', type: 'reference', weak: true, to: [{ type: 'secretCase' }] },
    { name: 'related', type: 'array', of: [{ type: 'reference', weak: true, to: [{ type: 'post' }, { type: 'secretCase' }] }] },
    { name: 'mixed', type: 'array', of: [{ type: 'object', name: 'note', fields: [{ name: 'text', type: 'string' }] }, { type: 'reference', weak: true, to: [{ type: 'secretCase' }] }] },
  ] },
  { name: 'person', type: 'document', fields: [{ name: 'name', type: 'string' }, { name: 'salary', type: 'number', visibility: 'private' }] },
  { name: 'secretCase', type: 'document', visibility: 'private', fields: [{ name: 'codename', type: 'string' }, { name: 'about', type: 'reference', to: [{ type: 'post' }], inverse: { name: 'cases' } }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] } } })
assert.equal(deployed.status, 200, deployed.text)
const create = [
  { _id: 'ann', _type: 'person', name: 'Ann', salary: 5000 },
  { _id: 'case1', _type: 'secretCase', codename: 'BLUEBIRD' },
  { _id: 'p1', _type: 'post', title: 'One', slug: 'one', internalNote: 'hush', author: { _ref: 'ann' }, handledBy: { _ref: 'case1' }, related: [{ _ref: 'p2' }, { _ref: 'case1' }], mixed: [{ _type: 'note', text: 'hi' }, { _type: 'reference', _ref: 'case1' }] },
  { _id: 'p2', _type: 'post', title: 'Hidden', slug: 'hidden', _visibility: 'private' },
  { _id: 'l1', _type: 'lead', email: 'x@y.test' },
]
const made = await h.call('POST', `/p/${h.pid}/v1/data/actions/production`, { body: { actions: create.flatMap((d) => [
  { actionType: 'sanity.action.document.create', publishedId: d._id, attributes: { ...d, _id: `drafts.${d._id}` } }, { actionType: 'sanity.action.document.publish', publishedId: d._id }]) } })
assert.equal(made.status, 200, made.text)
await h.call('POST', `/p/${h.pid}/v1/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.p3', _type: 'post', title: 'Draft only', slug: 'draft' } }] } })
await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'closed', visibility: 'private' } })

const settings = (s: object) => h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: s } })
const gql = async (query: string, opts: CallOpts = {}, extra: object = {}, path = P) => {
  const r = await h.call('POST', path, { ...opts, body: { query, ...extra } })
  return { status: r.status, data: r.json?.data, errors: r.json?.errors as { message: string; extensions: { code: string; hint?: string } }[] | undefined, code: r.json?.errors?.[0]?.extensions?.code, text: r.text, headers: r.headers }
}
const anon = { anonymous: true }
const NAMES = '{ __schema { types { name fields { name } inputFields { name } enumValues { name } } } }'
/** Names an anonymous caller may never meet. */
const SECRET = /secretCase|SecretCase|codename|internalNote|salary|handledBy|"cases"|"lead"|"Lead"|"email"|BLUEBIRD/

test('while the module is off, the routes answer 404 module_disabled in the GraphQL error format', async () => {
  const r = await gql('{ __typename }')
  assert.equal(r.status, 404)
  assert.equal(r.code, 'module_disabled')
  assert.equal((await h.call('GET', `${P}/schema`)).json.error.code, 'module_disabled')
  setInstanceModules(h.app, { graphql: true })
  assert.equal((await gql('{ __typename }')).status, 200)
})

test('without a token: public documents and fields, and nothing else', async () => {
  const r = await gql('{ allPost { _id title author { name posts { _id } } related { title } mixed { text } } }', anon)
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.data.allPost, [{ _id: 'p1', title: 'One', author: { name: 'Ann', posts: [{ _id: 'p1' }] }, related: [], mixed: [{ text: 'hi' }] }])
  assert.equal((await gql('{ postCount }', anon)).data.postCount, 1)
  assert.equal((await gql('{ post(id: "p2") { title } }', anon)).data.post, null, 'a private document')
  assert.equal((await gql('{ postBySlug(slug: "draft") { title } }', anon)).data.postBySlug, null, 'a draft')
  // The query API gives the same documents.
  const groq = await h.call('POST', Q, { ...anon, body: { query: '*[_type == "post"]._id' } })
  assert.deepEqual(groq.json.result, ['p1'])
})

test('a private type or field is unknown, and no message names or suggests one', async () => {
  for (const query of ['{ allSecretCase { codename } }', '{ secretCas { _id } }', '{ allPost { internalNote } }', '{ allPost { internalNot } }', '{ allPost(where: { internalNote: { eq: "hush" } }) { _id } }',
    '{ allPost(orderBy: [internalNote_ASC]) { _id } }', '{ allPost { related { ... on SecretCase { codename } } } }', '{ allPerson { salary } }', '{ allPost { cases { _id } } }', '{ allPost { handledBy { _id } } }', '{ allLead { email } }', '{ allPost { titel } }']) {
    const r = await gql(query, anon)
    assert.equal(r.status, 400, query)
    assert.equal(r.code, 'graphql_invalid_query', query)
    assert.ok(!r.errors!.some((e) => /did you mean/i.test(e.message)), `${query}: ${r.errors![0].message}`)
    // What the caller typed may come back, nothing more.
    for (const m of r.text.match(new RegExp(SECRET.source, 'g')) ?? []) assert.ok(query.includes(m.replace(/"/g, '')), `${query} → ${m}`)
  }
})

test('introspection and the SDL need a public schema or a token, and never name what the caller may not read', async () => {
  assert.equal((await gql(NAMES, anon)).code, 'graphql_introspection_disabled')
  assert.equal((await gql(NAMES, anon)).status, 401)
  assert.equal((await gql('{ allPost { _id } __type(name: "Post") { name } }', anon)).code, 'graphql_introspection_disabled')
  assert.equal((await h.call('GET', `${P}/schema`, anon)).status, 401)
  assert.equal((await gql('{ allPost { __typename } }', anon)).data.allPost[0].__typename, 'Post', '__typename is not introspection')
  await settings({ exposeSchema: true })
  try {
    const r = await gql(NAMES, anon)
    assert.equal(r.status, 200, r.text)
    assert.match(r.text, /"Post"/)
    assert.doesNotMatch(r.text, SECRET)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    const sdl = await h.call('GET', `${P}/schema`, anon)
    assert.match(sdl.text, /type Post implements SepareDocument/)
    assert.doesNotMatch(sdl.text, SECRET)
    const json = await h.call('GET', `${P}/schema?format=json`, anon)
    assert.doesNotMatch(json.text, SECRET, 'warnings too')
    // With a public schema a typo is explained, with visible names only.
    assert.match((await gql('{ allPost { titel } }', anon)).errors![0].message, /"title"/)
    assert.doesNotMatch((await gql('{ allPost { internalNot } }', anon)).text, /internalNote/)
    assert.doesNotMatch((await gql('{ allSecretCas { _id } }', anon)).text, /allSecretCase/)
    assert.equal((await gql('{ __type(name: "SecretCase") { name } }', anon)).data.__type, null)
  } finally { await settings({ exposeSchema: false }) }
})

test('a read token reads public types; private types need a grant and private fields their permission', async () => {
  const read = { token: await h.token(['content:read']) }
  const sdl = (await h.call('GET', `${P}/schema`, read)).text
  assert.match(sdl, /type Post /)
  assert.doesNotMatch(sdl, SECRET)
  assert.equal((await gql('{ allPost { internalNote } }', read)).status, 400)

  const grant = { token: await h.token(['content:read'], { types: { read: ['*', 'secretCase', 'post'] } }) }
  const g = await gql('{ allSecretCase { codename } post(id: "p1") { handledBy { codename } related { __typename ... on Post { title } ... on SecretCase { codename } } mixed { __typename ... on Post_Mixed_Reference { document { codename } } } } }', grant)
  assert.equal(g.status, 200, g.text)
  assert.deepEqual(g.data, { allSecretCase: [{ codename: 'BLUEBIRD' }], post: { handledBy: { codename: 'BLUEBIRD' }, related: [{ __typename: 'Post', title: 'Hidden' }, { __typename: 'SecretCase', codename: 'BLUEBIRD' }],
    mixed: [{ __typename: 'Post_Mixed_Note' }, { __typename: 'Post_Mixed_Reference', document: { codename: 'BLUEBIRD' } }] } })
  assert.equal((await gql('{ allPost { internalNote } }', grant)).status, 400, 'the grant is for types, not private fields')
  assert.equal((await gql('{ allLead { email } }', { token: await h.token(['content:read'], { types: { read: ['*', 'lead'] } }) })).status, 400, 'submissions need content:private-fields')

  const priv = { token: await h.token(['content:read', 'content:private-fields']) }
  assert.deepEqual((await gql('{ post(id: "p1") { internalNote } allPerson { salary } }', priv)).data, { post: { internalNote: 'hush' }, allPerson: [{ salary: 5000 }] })
  const owner = await gql('{ allLead { email } postCount allPost(where: { internalNote: { eq: "hush" } }) { _id } }')
  assert.deepEqual(owner.data, { allLead: [{ email: 'x@y.test' }], postCount: 2, allPost: [{ _id: 'p1' }] })
})

test('a token with a list of types does not see the others', async () => {
  const only = { token: await h.token(['content:read'], { types: { read: ['person'] } }) }
  const sdl = (await h.call('GET', `${P}/schema`, only)).text
  assert.match(sdl, /type Person /)
  assert.doesNotMatch(sdl, /Post|posts/)
  const r = await gql('{ allPost { _id } }', only)
  assert.equal(r.status, 400)
  assert.deepEqual((await gql('{ allPerson { name } }', only)).data, { allPerson: [{ name: 'Ann' }] })
})

test('visibility "public" reads the anonymous view with any token, also from the address', async () => {
  for (const [path, extra] of [[P, { visibility: 'public' }], [`${P}?visibility=public`, {}]] as const) {
    const r = await gql('{ allPost { _id } }', {}, extra, path)
    assert.deepEqual(r.data, { allPost: [{ _id: 'p1' }] })
    assert.match(r.headers.get('cache-control') ?? '', /private/)
    assert.equal((await gql('{ allSecretCase { codename } }', {}, extra, path)).status, 400)
  }
  assert.equal((await gql('{ allPost { _id } }', {}, { visibility: 'public', perspective: 'drafts' })).status, 400)
})

test('drafts, private datasets and write-only tokens are refused like in the query API, for introspection too', async () => {
  const forms = { token: await h.token(['dictionary:register']) }
  const other = { token: await h.token(['content:read'], { datasets: ['closed'] }) }
  const closed = P.replace('production', 'closed')
  const cases: [CallOpts, object, string][] = [
    [anon, { perspective: 'drafts' }, P], [anon, { perspective: 'raw' }, P], [forms, { perspective: 'drafts' }, P], [anon, {}, closed], [forms, {}, closed], [other, { perspective: 'drafts' }, P],
  ]
  await settings({ exposeSchema: true })
  try {
    for (const [who, extra, path] of cases) {
      const q = await h.call('POST', path.replace('/graphql/', '/query/'), { ...who, body: { query: '*[_type == "post"]', ...extra } })
      for (const doc of ['{ allPost { _id } }', '{ __schema { types { name } } }', '{ __typename }']) {
        const r = await gql(doc, who, extra, path)
        assert.ok(q.status >= 400, JSON.stringify(extra))
        assert.deepEqual([r.status, r.code], [q.status, q.json.error.code], `${doc} ${JSON.stringify(extra)}`)
        assert.doesNotMatch(r.text, /"Post"/)
      }
      const perspective = (extra as { perspective?: string }).perspective
      assert.equal((await h.call('GET', `${path}/schema${perspective ? `?perspective=${perspective}` : ''}`, who)).status, q.status)
    }
  } finally { await settings({ exposeSchema: false }) }
  // A write-only token reads the public view of a public dataset, as it does with GROQ.
  assert.deepEqual((await gql('{ allPost { _id } }', forms)).data, { allPost: [{ _id: 'p1' }] })
  assert.equal((await gql(NAMES, forms)).code, 'graphql_introspection_disabled')
  assert.deepEqual((await gql('{ allPost(orderBy: [title_ASC]) { _id title } }', {}, { perspective: 'drafts' })).data.allPost.map((d: { title: string }) => d.title), ['Draft only', 'Hidden', 'One'])
})

test('the wider schema of one caller is never served to another', async () => {
  const query = '{ allPost(where: { slug: { eq: "one" } }) { title } }'
  for (const who of [{}, anon, {}, anon]) assert.deepEqual((await gql(query, who)).data.allPost, [{ title: 'One' }])
  await gql('{ allSecretCase { codename } }') // checked for the owner's schema …
  assert.equal((await gql('{ allSecretCase { codename } }', anon)).status, 400) // … not for anyone else
})

test('a caller without access to a project learns no more than about an unknown one', async () => {
  const missing = await gql('{ allPost { _id } }', anon, {}, '/p/nope1234/v1/data/graphql/production')
  assert.equal(missing.status, 404)
  assert.ok(missing.errors?.[0].extensions.code)
})
