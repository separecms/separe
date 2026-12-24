// TES-756: the Studio reads the types and the first queries out of the schema text the server prints; every query it
// offers runs.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addToQuery, definitions, queryFields, starterQuery } from '../admin/src/lib/graphql.ts'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1/data/graphql/production`
const post = (path: string, body: unknown) => h.call('POST', path, { body })
assert.equal((await h.call('PATCH', '/v1/instance/modules', { body: { modules: { graphql: true } } })).status, 200)
const deployed = await post(`/v1/projects/${h.pid}/schema/deploy`, { schema: { types: [
  { name: 'post', type: 'document', title: 'Post', description: 'First line.\n\ntype Fake {\n  x: String\n}\n\nLast line.', fields: [
    { name: 'title', type: 'string', title: 'Title', description: 'One.\n\nTwo "quoted": yes' }, { name: 'slug', type: 'slug' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] },
    { name: 'body', type: 'array', of: [{ type: 'block' }] }, { name: 'sections', type: 'array', of: [{ type: 'object', name: 'quote', fields: [{ name: 'text', type: 'string' }] }, { type: 'image' }] }] },
  { name: 'siteSettings', type: 'document', singleton: true, fields: [{ name: 'logo', type: 'image' }] },
] } })
assert.equal(deployed.status, 200, deployed.text)
const { sdl } = (await h.call('GET', `${P}/schema?format=json`)).json as { sdl: string }

test('the types of the schema text, with text in descriptions left alone', async () => {
  const { buildSchema } = await import('graphql')
  const schema = buildSchema(sdl)
  const builtIn = new Set(['String', 'Int', 'Float', 'Boolean', 'ID'])
  const real = Object.keys(schema.getTypeMap()).filter((n) => !n.startsWith('__') && !builtIn.has(n)).sort()
  const defs = definitions(sdl)
  assert.deepEqual(defs.filter((d) => d.kind !== 'schema').map((d) => d.name).sort(), real)
  assert.match(defs.find((d) => d.name === 'Post')!.text, /^"""[\s\S]*Last line\.[\s\S]*type Post implements SepareDocument \{[\s\S]*\}$/)
})

test('every query it offers runs, and the first one is a list of posts', async () => {
  const fields = queryFields(definitions(sdl))
  assert.deepEqual(fields.map((f) => f.name).sort(), ['allPost', 'post', 'postBySlug', 'postCount', 'siteSettings'])
  for (const f of fields) {
    const r = await post(P, { query: f.query })
    assert.equal(r.status, 200, `${f.query}\n${r.text}`)
    assert.ok(f.description, f.name)
  }
  assert.equal(starterQuery(fields), '{\n  allPost(limit: 10) {\n    _id\n    title\n    slug\n  }\n}')
  assert.equal(starterQuery([]), '')
})

test('a picked query replaces an untouched one, and joins the first operation of an edited one', async () => {
  const fields = queryFields(definitions(sdl))
  const pick = (n: string) => fields.find((f) => f.name === n)!.query
  assert.equal(addToQuery('', pick('postCount'), fields), pick('postCount'))
  assert.equal(addToQuery(pick('allPost'), pick('postCount'), fields), pick('postCount'))
  for (const edited of [
    'query Two($l: Int = 1) { allPost(limit: $l, where: { title: { eq: "}" } }) { ...F } }\nfragment F on Post { title }',
    'fragment F on Post { title } # } \n{\n  allPost {\n    ...F\n  }\n}',
  ]) {
    const r = await post(P, { query: addToQuery(edited, pick('postCount'), fields) })
    assert.equal(r.status, 200, `${addToQuery(edited, pick('postCount'), fields)}\n${r.text}`)
    assert.deepEqual(r.json.data, { allPost: [], postCount: 0 })
  }
})
