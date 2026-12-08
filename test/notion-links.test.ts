// TES-482: the web between pages. Mentions and internal links in Portable Text (schema, normalizer, validation,
// Markdown both ways), two-way relations (`inverse`), relation page properties, backlinks (service, route, MCP) with the
// denial cases, inverse columns in views, and the website recipe (GROQ + the SDK's toHTML / toMarkdown).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { publicSchema } from '../src/content/visibility.ts'
import { expandSchema } from '../src/taxonomy/expand.ts'
import { markdownToBlocks, blocksToMarkdown } from '../src/content/markdown.ts'
import { toHTML, toMarkdown } from '../sdk/portable-text.js'
import { createClient } from '../sdk/index.js'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
type Auth = { token?: string; cookie?: string; csrf?: string; anonymous?: boolean }
const anon: Auth = { anonymous: true }
const mutate = (mutations: unknown[], auth: Auth = {}, q = '') => h.call('POST', `${P}/data/mutate/production${q}`, { ...auth, body: { mutations } })
const act = (actions: unknown[], auth: Auth = {}) => h.call('POST', `${P}/data/actions/production`, { ...auth, body: { actions } })
const publish = (...ids: string[]) => act(ids.map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id })))
const query = async (q: string, auth: Auth = {}, perspective = 'published', params: Record<string, unknown> = {}) => {
  const r = await h.call('POST', `${P}/data/query/production`, { ...auth, body: { query: q, perspective, params } })
  assert.equal(r.status, 200, r.text)
  return r.json.result
}
const backlinks = (id: string, auth: Auth = {}, q = '') => h.call('GET', `${P}/data/backlinks/production/${id}${q}`, auth)
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  if (!res) return { error: true, data: r.json.error }
  const text = res.content[0].text as string
  let data: any = text
  try { data = JSON.parse(text) } catch { /* get_schema answers text */ }
  return { error: res.isError as boolean, data }
}
const ref = (id: string, extra: Record<string, unknown> = {}) => ({ _type: 'reference', _ref: id, ...extra })
const span = (text: string, marks: string[] = []) => ({ _type: 'span', text, marks })

const BODY = (to: string[]) => ({ name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', to: to.map((type) => ({ type })) }], options: { links: { internal: { to: to.map((type) => ({ type })) } } } }] })
const TYPES: TypeDef[] = [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string' }] },
  { name: 'post', type: 'document', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' },
    { name: 'author', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'posts', title: 'Posts' } },
    BODY(['author', 'post', 'wiki', 'memo']),
  ] },
  { name: 'wiki', type: 'document', tree: {}, editor: { mode: 'document', icon: true, mentions: true }, fields: [
    { name: 'title', type: 'string', validation: { required: true } },
    { name: 'related', type: 'array', title: 'Related pages', of: [{ type: 'reference', to: [{ type: 'wiki' }] }], inverse: { name: 'relatedFrom', title: 'Related from' } },
    { name: 'body', type: 'array', of: [{ type: 'block' }] },
  ] },
  { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, BODY(['wiki', 'post']), { name: 'about', type: 'reference', to: [{ type: 'wiki' }], weak: true }] },
  { name: 'plain', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'text', type: 'array', of: [{ type: 'block', options: { links: { internal: { to: [{ type: 'wiki' }] }, external: false } } }] }, { name: 'old', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'settings', type: 'document', singleton: true, fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] as TypeDef[]
const SCHEMA: SchemaDefinition = { types: TYPES }
const paths = (def: unknown) => checkSchema(def).map((i) => `${i.path}: ${i.message}`)
const withType = (t: unknown): SchemaDefinition => ({ types: [...TYPES, t as TypeDef] })

// ------------------------------------------------------------------------------------------------ schema

test('schema: mention only inside a block, targets exist, options.links shape, the old marks and annotations settings', () => {
  assert.deepEqual(paths(SCHEMA), [])
  const bad = (field: unknown) => paths(withType({ name: 'x', type: 'document', fields: [{ name: 'title', type: 'string' }, field] }))
  assert.match(bad({ name: 'm', type: 'mention', to: [{ type: 'post' }] })[0], /fields\[1\]\.type: "mention" is only valid inside a Portable Text block/)
  assert.match(bad({ name: 'm', type: 'array', of: [{ type: 'mention', to: [{ type: 'post' }] }] }).join('\n'), /mention is an inline member of a block/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', to: [{ type: 'nope' }] }] }] })[0], /of\[0\]\.of\[0\]\.to\[0\]\.type: "nope" is not a document type/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', of: [{ type: 'mention' }] }] })[0], /Needs "to"/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', options: { links: { internal: { to: [{ type: 'nope' }] } } } }] })[0], /links\.internal\.to\[0\]\.type/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', options: { links: { external: false } } }] })[0], /no internal links/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', options: { links: { other: true } } }] })[0], /Unknown links key "other"/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', marks: ['strong'] }] })[0], /marks is not a block setting.*options\.links/)
  assert.match(bad({ name: 'b', type: 'array', of: [{ type: 'block', options: { annotations: ['link'] } }] })[0], /options\.annotations: annotations is not a block setting/)
  assert.match(bad({ name: 'i', type: 'inverse' })[0], /not declared by itself/)
})

test('schema: editor.mentions expands the body (every document type except form types and singletons, or the named ones)', () => {
  const ix = new SchemaIndex(SCHEMA, 1)
  const wiki = ix.get('wiki')!
  const block = wiki.fields.find((f) => f.name === 'body')!.of!.find((m) => m.type === 'block')!
  const to = ['author', 'post', 'wiki', 'memo', 'plain'].map((type) => ({ type }))
  assert.deepEqual(block.of, [{ type: 'mention', to, people: true }]) // TES-482 (N3): and people
  assert.deepEqual(block.options, { links: { internal: { to } } })
  assert.equal((wiki.editor as { mentions?: unknown }).mentions, true)
  // The stored schema keeps the shortcut.
  assert.deepEqual(ix.def.types.find((t) => t.name === 'wiki')!.fields.find((f) => f.name === 'body')!.of, [{ type: 'block' }])
  const named = new SchemaIndex(withType({ name: 'kb', type: 'document', editor: { mode: 'document', mentions: { to: [{ type: 'post' }] } }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] }), 1)
  assert.deepEqual(named.get('kb')!.fields.find((f) => f.name === 'body')!.of![0].of, [{ type: 'mention', to: [{ type: 'post' }], people: true }])
  const bad = (editor: unknown, body: unknown = { name: 'body', type: 'array', of: [{ type: 'block' }] }) => paths(withType({ name: 'kb', type: 'document', editor, fields: [{ name: 'title', type: 'string' }, body] })).join('\n')
  assert.match(bad({ mode: 'form', mentions: true }), /mentions needs mode: "document"/)
  assert.match(bad({ mode: 'document', mentions: 'yes' }), /mentions must be true, false or/)
  assert.match(bad({ mode: 'document', mentions: { to: [{ type: 'nope' }] } }), /mentions\.to\[0\]\.type: "nope" is not a document type/)
  assert.match(bad({ mode: 'document', mentions: true }, { name: 'intro', type: 'string' }), /mentions needs a body/)
  assert.match(bad({ mode: 'document', mentions: true }, { name: 'body', type: 'array', of: [{ type: 'block', of: [{ type: 'mention', to: [{ type: 'post' }] }] }] }), /already declares a mention member/)
})

test('schema: inverse adds a virtual field to each target; rules, clashes, diff kinds, typegen and the JSON Schema export', () => {
  const ix = new SchemaIndex(SCHEMA, 1)
  const posts = ix.get('author')!.fields.find((f) => f.name === 'posts')!
  assert.deepEqual({ type: posts.type, title: posts.title, readOnly: posts.readOnly, from: posts.from, groq: posts.groq },
    { type: 'inverse', title: 'Posts', readOnly: true, from: { type: 'post', path: 'author' }, groq: '*[_type == "post" && author._ref == ^._id]' })
  // A self-relation through an array; the Notion-style type shows it after its own properties.
  const wiki = ix.get('wiki')!
  const rel = wiki.fields.find((f) => f.name === 'relatedFrom')!
  assert.deepEqual(rel.from, { type: 'wiki', path: 'related', multiple: true })
  assert.equal(rel.groq, '*[_type == "wiki" && ^._id in related[]._ref]')
  assert.deepEqual((wiki.editor as { properties: string[] }).properties, ['related', 'relatedFrom'])
  assert.equal(wiki.fields[wiki.fields.length - 1].name, 'relatedFrom', 'after its own and built-in fields')
  // editor.properties may list an inverse field; an explicit list is kept as written.
  const explicit = withType({ name: 'kb', type: 'document', editor: { mode: 'document', properties: ['backs'] }, fields: [{ name: 'title', type: 'string' }, { name: 'up', type: 'reference', to: [{ type: 'kb' }], inverse: { name: 'backs' } }] })
  assert.deepEqual(paths(explicit), [])
  assert.deepEqual((new SchemaIndex(explicit, 1).get('kb')!.editor as { properties: string[] }).properties, ['backs'])

  const bad = (field: unknown, extra: unknown[] = []) => paths({ types: [...TYPES, { name: 'x', type: 'document', fields: [{ name: 'title', type: 'string' }, field] }, ...extra] as TypeDef[] }).join('\n')
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'posts' } }), /inverse\.name: "author" already shows a relation named "posts" \(from post\.author\)/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'name' } }), /"author" already has a field named "name"/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'wiki' }], inverse: { name: 'parent' } }), /"wiki" already has a field named "parent"/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'wiki' }], inverse: { name: 'icon' } }), /already has a field named "icon"/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'author' }], inverse: 'xs' }), /inverse must be \{ "name"/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'author' }], inverse: { name: '_xs' } }), /inverse name must match/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'author' }], localized: true, inverse: { name: 'xs' } }), /localized field cannot have an inverse/)
  assert.match(bad({ name: 'a', type: 'string', inverse: { name: 'xs' } }), /inverse needs a reference field or an array of references/)
  assert.match(bad({ name: 'a', type: 'reference', to: [{ type: 'lead' }], allowPrivateRef: true, inverse: { name: 'xs' } }), /"lead" is a form submission type/)
  assert.match(bad({ name: 'o', type: 'object', fields: [{ name: 'a', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'xs' } }] }), /fields\[0\]\.inverse: inverse applies to top-level reference fields/)
  assert.match(paths({ types: [...TYPES, { name: 'o', type: 'object', fields: [{ name: 'a', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'xs' } }] }] as TypeDef[] }).join('\n'), /inverse applies to reference fields of document types/)

  // Diff: never breaking, nothing is stored.
  const change = (inverse: unknown) => ({ types: TYPES.map((t) => (t.name === 'post' ? { ...t, fields: t.fields.map((f) => (f.name === 'author' ? { ...f, inverse } : f)) } : t)) }) as SchemaDefinition
  const kinds = (next: SchemaDefinition) => diffSchemas(SCHEMA, next).map((c) => `${c.kind} ${c.path} ${c.breaking}`)
  assert.deepEqual(kinds(change(undefined)), ['inverse_removed post.author false'])
  assert.deepEqual(kinds(change({ name: 'articles', title: 'Posts' })), ['inverse_renamed post.author false'])
  assert.deepEqual(diffSchemas(change(undefined), SCHEMA).map((c) => c.kind), ['inverse_added'])

  // Typegen: mentions and internal links in the block types, the inverse side in its own interface.
  const ts = generateTypes(SCHEMA, ['en'])
  assert.match(ts, /export interface SepareMention</)
  assert.match(ts, /export interface AuthorInverse \{\n {2}\/\*\* \*\[_type == "post" && author\._ref == \^\._id\] \*\/\n {2}posts: Post\[\]\n\}/)
  assert.doesNotMatch(ts.slice(ts.indexOf('export interface Author extends'), ts.indexOf('export interface AuthorInverse')), /posts/)
  // The JSON Schema of a document has no property for the computed field.
  const js = JSON.stringify(schemaJsonSchema(SCHEMA, { locales: ['en'] }))
  assert.doesNotMatch(js, /"relatedFrom"/)
})

// ------------------------------------------------------------------------------------------------ writes

test('setup: deploy the schema and seed pages', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(d.status, 200, d.text)
  const r = await mutate([
    { createOrReplace: { _id: 'ann', _type: 'author', name: 'Ann Author' } },
    { createOrReplace: { _id: 'alt-text', _type: 'wiki', title: 'Alt text', icon: '🖼️', body: [{ _type: 'block', _key: 'intro', children: [span('Describe the image.')] }, { _type: 'block', _key: 'rules', children: [span('Keep it short.')] }] } },
    { createOrReplace: { _id: 'style', _type: 'wiki', title: 'Style guide', related: [ref('alt-text')] } },
    { createOrReplace: { _id: 'hello', _type: 'post', title: 'Hello world', author: ref('ann') } },
  ])
  assert.equal(r.status, 200, r.text)
})

test('normalizer: drafts. ids, plain ids, doc: links and loose link shapes become the stored shapes; titles are never stored', async () => {
  const r = await mutate([{ createOrReplace: { _id: 'drafts.norm', _type: 'wiki', title: 'Normalized', body: [{ _type: 'block', markDefs: [
    { _key: 'l1', _type: 'link', href: 'doc:alt-text#rules' }, { _key: 'l2', _type: 'link', reference: 'drafts.style', title: 'Style guide' }, { _key: 'l3', _type: 'link', _ref: 'style' }, { _key: 'l4', _type: 'link', href: 'https://example.com' }],
    children: [span('See '), { _type: 'mention', _ref: 'drafts.alt-text', title: 'Alt text', block: '#rules' }, { _ref: 'ann' }, span('a', ['l1']), span('b', ['l2']), span('c', ['l3']), span('d', ['l4'])] }] } }], {}, '?returnDocuments=true')
  assert.equal(r.status, 200, r.text)
  const [doc] = await query('*[_id == "drafts.norm"]', {}, 'raw')
  const block = doc.body[0]
  const [m1, m2] = block.children.filter((c: any) => c._type === 'mention')
  assert.deepEqual({ ...m1, _key: 'k' }, { _type: 'mention', _key: 'k', _ref: 'alt-text', _weak: true, block: 'rules' })
  assert.deepEqual({ ...m2, _key: 'k' }, { _type: 'mention', _key: 'k', _ref: 'ann', _weak: true })
  assert.ok(typeof m1._key === 'string' && m1._key)
  assert.deepEqual(block.markDefs, [
    { _key: 'l1', _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'alt-text', _weak: true }, block: 'rules' },
    { _key: 'l2', _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'style', _weak: true } },
    { _key: 'l3', _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'style', _weak: true } },
    { _key: 'l4', _type: 'link', href: 'https://example.com' },
  ])
  // A value sent for a computed field is not stored.
  await mutate([{ patch: { id: 'drafts.norm', set: { relatedFrom: [ref('style')] } } }])
  assert.equal((await query('*[_id == "drafts.norm"][0]', {}, 'raw')).relatedFrom, undefined)
})

test('validation: reference_type, reference_missing (a warning), block_missing, and where mentions and links are not allowed', async () => {
  const check = async (doc: Record<string, unknown>) => {
    const r = await h.call('POST', `${P}/data/validate/production`, { body: { documents: [doc] } })
    assert.equal(r.status, 200, r.text)
    const v = r.json.results?.[0] ?? r.json[0] ?? r.json
    return [...(v.errors ?? []), ...(v.warnings ?? [])].map((i: any) => `${i.level} ${i.code} ${i.keyedPath}`)
  }
  const block = (children: unknown[], markDefs: unknown[] = []) => [{ _type: 'block', _key: 'b', style: 'normal', markDefs, children }]
  const m = (id: string, extra: Record<string, unknown> = {}) => ({ _type: 'mention', _key: 'm', _ref: id, _weak: true, ...extra })
  const link = (id: string, extra: Record<string, unknown> = {}) => ({ _type: 'link', _key: 'l', kind: 'internal', reference: ref(id, { _weak: true }), ...extra })
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'memo', title: 'x', body: block([m('alt-text', { block: 'rules' })]) }), [])
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'memo', title: 'x', body: block([m('ann')]) }), ['error reference_type body[_key=="b"].children[_key=="m"]'])
  assert.deepEqual(await check({ _id: 'v', _type: 'memo', title: 'x', body: block([m('gone')]) }), ['warning reference_missing body[_key=="b"].children[_key=="m"]'], 'weak: a warning also when publishing')
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'memo', title: 'x', body: block([m('alt-text', { block: 'nope' })]) }), ['warning block_missing body[_key=="b"].children[_key=="m"].block'])
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'memo', title: 'x', body: block([span('a', ['l'])], [link('ann')]) }), ['error reference_type body[_key=="b"].markDefs[_key=="l"].reference'])
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'memo', title: 'x', body: block([span('a', ['l'])], [link('alt-text', { block: 'nope' })]) }), ['warning block_missing body[_key=="b"].markDefs[_key=="l"].block'])
  // A field without the mention member or internal links; a field with URL links turned off.
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'plain', title: 'x', old: block([m('alt-text'), span('a', ['l'])], [link('alt-text')]) }),
    ['error unknown_member_type old[_key=="b"].children[_key=="m"]', 'warning link_kind_not_allowed old[_key=="b"].markDefs[_key=="l"]'], 'a link to a document in a field without options.links is kept, with a warning')
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'plain', title: 'x', text: block([span('a', ['l'])], [{ _type: 'link', _key: 'l', href: 'https://example.com' }]) }), ['error link_kind_not_allowed text[_key=="b"].markDefs[_key=="l"]'])
  assert.deepEqual(await check({ _id: 'drafts.v', _type: 'plain', title: 'x', text: block([span('a', ['l'])], [link('alt-text')]) }), [])
})

test('weak: a mention never blocks publishing, unpublishing or deleting its target', async () => {
  // Publish a page that mentions a draft-only page: the target need not be published.
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.target', _type: 'wiki', title: 'Target' } }, { createOrReplace: { _id: 'drafts.source', _type: 'wiki', title: 'Source', body: '@[Target](doc:target) and [a link](doc:target)' } }])).status, 200)
  // The publish check says the target is not published yet, as a warning (not "does not exist").
  const info = await h.call('GET', `${P}/data/info/production/source`)
  assert.equal(info.json.validation.valid, true)
  assert.deepEqual(info.json.validation.warnings.map((w: any) => [w.code, w.message]), [
    ['reference_missing', 'The linked document is not published yet (the link works once it is)'], ['reference_missing', 'The linked document is not published yet (the link works once it is)']])
  const p = await publish('source')
  assert.equal(p.status, 200, p.text)
  assert.equal((await publish('target')).status, 200)
  // Unpublish and delete the target while the published source mentions and links it.
  const un = await act([{ actionType: 'sanity.action.document.unpublish', publishedId: 'target' }])
  assert.equal(un.status, 200, un.text)
  const del = await mutate([{ delete: { id: 'drafts.target' } }])
  assert.equal(del.status, 200, del.text)
  // A strong reference still blocks.
  const strong = await mutate([{ delete: { id: 'ann' } }])
  assert.equal(strong.status, 409, strong.text)
  assert.equal(strong.json.error.code, 'reference_integrity')
})

// ------------------------------------------------------------------------------------------------ Markdown

test('Markdown round trip: @[Title](doc:id) and [text](doc:id#block)', () => {
  const md = 'Check @[Alt text](doc:alt-text) and @[x](doc:drafts.style#rules), then [the rules](doc:alt-text#rules) or [the web](https://example.com).'
  const [b] = markdownToBlocks(md) as any[]
  const mentions = b.children.filter((c: any) => c._type === 'mention')
  assert.deepEqual(mentions.map(({ _key, ...m }: any) => m), [{ _type: 'mention', _ref: 'alt-text', _weak: true }, { _type: 'mention', _ref: 'style', _weak: true, block: 'rules' }])
  assert.deepEqual(b.markDefs.map(({ _key, ...d }: any) => d), [
    { _type: 'link', kind: 'internal', reference: { _type: 'reference', _ref: 'alt-text', _weak: true }, block: 'rules' }, { _type: 'link', href: 'https://example.com' }])
  const titles: Record<string, string> = { 'alt-text': 'Alt [text]' }
  const back = blocksToMarkdown([b], (id) => titles[id] ?? null)
  assert.equal(back, 'Check @[Alt \\[text\\]](doc:alt-text) and @[style](doc:style#rules), then [the rules](doc:alt-text#rules) or [the web](https://example.com).')
  // What was written back reads the same again; an email address or a plain @ is text.
  const again = markdownToBlocks(back) as any[]
  assert.deepEqual(again[0].children.filter((c: any) => c._type === 'mention').map((c: any) => c._ref), ['alt-text', 'style'])
  const [plain] = markdownToBlocks('mail ann@example.com or @[not a doc](https://example.com)') as any[]
  assert.ok(plain.children.every((c: any) => c._type === 'span'))
  // Marks nest: a link inside bold, emphasis inside a link's text.
  const [nested] = markdownToBlocks('- **[Templates](doc:templates)**: briefs, and [the *short* rules](https://example.com/r).') as any[]
  const linkKey = nested.markDefs[0]._key
  assert.deepEqual(nested.children.map((c: any) => [c.text, c.marks.map((m: string) => (m === linkKey ? 'doc' : m === nested.markDefs[1]._key ? 'url' : m))]),
    [['Templates', ['strong', 'doc']], [': briefs, and ', []], ['the ', ['url']], ['short', ['url', 'em']], [' rules', ['url']], ['.', []]])
  assert.equal(nested.markDefs[0].reference._ref, 'templates')
  // Written back, every span keeps its link and its marks (the serializer writes one link per span).
  assert.equal(blocksToMarkdown([nested]), '- [**Templates**](doc:templates): briefs, and [the](https://example.com/r) [*short*](https://example.com/r) [rules](https://example.com/r).')
})

test('SDK: toHTML and toMarkdown render projected mentions and internal links', () => {
  const blocks = [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [{ _key: 'l', _type: 'link', kind: 'internal', reference: ref('a'), href: '/guide/alt-text', block: 'rules' }, { _key: 'n', _type: 'link', kind: 'internal', reference: ref('secret') }],
    children: [span('See '), { _type: 'mention', _key: 'm', _ref: 'ann', title: 'Ann <A>', href: '/authors/ann' }, { _type: 'mention', _key: 'p', _ref: 'x', title: 'No URL' }, { _type: 'mention', _key: 'q', _ref: 'secret', title: null }, span(' the rules', ['l']), span(' hidden', ['n'])] }]
  assert.equal(toHTML(blocks as never), '<p>See <a class="mention" href="/authors/ann">Ann &lt;A&gt;</a><span class="mention">No URL</span><a href="/guide/alt-text#rules"> the rules</a> hidden</p>')
  assert.equal(toMarkdown(blocks as never), 'See [Ann \\<A\\>](/authors/ann)No URL [the rules](/guide/alt-text) hidden')
  // A custom renderer still wins.
  assert.equal(toHTML(blocks as never, { components: { types: { mention: (m: any) => `@${m._ref}` } } }).slice(0, 15), '<p>See @ann@x@s')
})

test('SEO plugin: a mention counts as an internal link', async () => {
  const { extract } = await import(new URL('../plugins/seo/studio/lib/extract.js', import.meta.url).href)
  const x = extract({ _id: 'p', _type: 'post', body: [{ _type: 'block', _key: 'b', markDefs: [{ _key: 'l', _type: 'link', kind: 'internal', reference: ref('style') }],
    children: [span('See '), { _type: 'mention', _key: 'm', _ref: 'alt-text', _weak: true }, span(' and the guide', ['l'])] }] })
  assert.deepEqual(x.links.map((l: any) => [l.ref, l.href, !!l.mention]), [['alt-text', '', true], ['style', '', false]])
})

// ------------------------------------------------------------------------------------------------ backlinks

test('backlinks: every via kind, snippets, both perspectives and paging', async () => {
  const long = `${'word '.repeat(40)}before @[Alt text](doc:alt-text) after ${'tail '.repeat(40)}`
  const w = await mutate([
    { createOrReplace: { _id: 'style', _type: 'wiki', title: 'Style guide', parent: ref('alt-text'), related: [ref('alt-text')],
      body: `${long}\n\nRead [the short rules](doc:alt-text#rules) first.` } },
    { createOrReplace: { _id: 'drafts.memo-1', _type: 'memo', title: 'Memo', about: ref('alt-text'), body: 'A memo about @[Alt text](doc:alt-text).' } },
    { createOrReplace: { _id: 'hello', _type: 'post', title: 'Hello world', author: ref('ann'), body: 'By @[Ann](doc:ann), see @[Alt text](doc:alt-text).' } },
  ])
  assert.equal(w.status, 200, w.text)

  const r = await backlinks('alt-text')
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.id, 'alt-text')
  assert.deepEqual(r.json.backlinks.map((b: any) => b.id).sort(), ['hello', 'memo-1', 'norm', 'style'])
  assert.equal(r.json.total, 4)
  assert.equal(r.json.next, null)
  const by = (id: string) => r.json.backlinks.find((b: any) => b.id === id)
  const s = by('style')
  assert.deepEqual({ type: s.type, title: s.title, status: s.status, icon: s.icon }, { type: 'wiki', title: 'Style guide', status: 'published', icon: null })
  assert.deepEqual(s.via.map((v: any) => v.kind).sort(), ['field', 'link', 'mention'], 'the tree parent is left out')
  const mention = s.via.find((v: any) => v.kind === 'mention')
  assert.equal(mention.field, 'body')
  assert.match(mention.snippet, /^… .*before @Alt text after.* …$/)
  assert.ok(mention.snippet.length <= 164, String(mention.snippet.length))
  assert.match(mention.path, /^body\[_key=="[^"]+"\]\.children\[_key=="[^"]+"\]$/)
  const link = s.via.find((v: any) => v.kind === 'link')
  assert.deepEqual({ snippet: link.snippet, targetBlock: link.targetBlock }, { snippet: 'Read the short rules first.', targetBlock: 'rules' })
  assert.deepEqual(s.via.find((v: any) => v.kind === 'field'), { kind: 'field', field: 'related', title: 'Related pages' })
  assert.deepEqual(by('memo-1').via.map((v: any) => `${v.kind}:${v.field}`).sort(), ['field:about', 'mention:body'])
  assert.equal(by('memo-1').status, 'draft')
  // The path of a mention works in a patch.
  const un = await mutate([{ patch: { id: 'drafts.memo-1', unset: [by('memo-1').via.find((v: any) => v.kind === 'mention').path] } }])
  assert.equal(un.status, 200, un.text)
  assert.deepEqual((await backlinks('alt-text')).json.backlinks.find((b: any) => b.id === 'memo-1').via.map((v: any) => v.kind), ['field'])

  // includeTree lists child pages; types narrows; published leaves drafts out.
  const tree = await backlinks('alt-text', {}, '?includeTree=true&types=wiki')
  assert.deepEqual(tree.json.backlinks.map((b: any) => b.id).sort(), ['norm', 'style'])
  assert.ok(tree.json.backlinks.find((b: any) => b.id === 'style').via.some((v: any) => v.kind === 'parent'))
  const pub = await backlinks('alt-text', {}, '?perspective=published')
  assert.deepEqual(pub.json.backlinks.map((b: any) => b.id).sort(), ['hello', 'style'])
  // A draft that no longer points here hides the published link in the drafts perspective only.
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.hello', _type: 'post', title: 'Hello world', author: ref('ann'), body: 'Rewritten.' } }])).status, 200)
  assert.ok(!(await backlinks('alt-text')).json.backlinks.some((b: any) => b.id === 'hello'))
  assert.ok((await backlinks('alt-text', {}, '?perspective=published')).json.backlinks.some((b: any) => b.id === 'hello'))
  assert.equal((await mutate([{ delete: { id: 'drafts.hello' } }])).status, 200)

  // Paging with an opaque cursor.
  const p1 = await backlinks('alt-text', {}, '?limit=3')
  assert.equal(p1.json.backlinks.length, 3)
  assert.equal(p1.json.total, 4)
  const p2 = await backlinks('alt-text', {}, `?limit=3&cursor=${p1.json.next}`)
  assert.equal(p2.json.backlinks.length, 1)
  assert.equal(p2.json.next, null)
  assert.equal(new Set([...p1.json.backlinks, ...p2.json.backlinks].map((b: any) => b.id)).size, 4)
  for (const q of ['?cursor=nope', '?limit=0', '?limit=x', '?perspective=raw']) {
    const bad = await backlinks('alt-text', {}, q)
    assert.equal(bad.status, 400, q)
    assert.equal(bad.json.error.code, 'bad_request')
    assert.ok(bad.json.error.hint, q)
  }
  assert.equal((await backlinks('missing')).status, 404)
  // /data/info keeps the id list.
  assert.deepEqual((await h.call('GET', `${P}/data/info/production/alt-text`)).json.referencedBy.map((x: string) => x.replace(/^drafts\./, '')).sort(), ['hello', 'memo-1', 'norm', 'style'])
})

test('backlinks denials: private types, private documents, read scopes, unreadable targets, anonymous callers', async () => {
  // A published memo (private type) and a private post both mention the page.
  const sm = await mutate([{ patch: { id: 'drafts.memo-1', set: { body: 'A SECRET MEMO about @[Alt text](doc:alt-text).' } } }])
  assert.equal(sm.status, 200, sm.text)
  const pm = await publish('memo-1')
  assert.equal(pm.status, 200, pm.text)
  const hp = await mutate([{ createOrReplace: { _id: 'hidden', _type: 'post', title: 'HIDDEN POST', _visibility: 'private', author: ref('ann'), body: 'Private note on @[Alt text](doc:alt-text) and @[Memo](doc:memo-1).' } }])
  assert.equal(hp.status, 200, hp.text)

  // Anonymous: the public view of the public dataset, the same answer as *[references($id)].
  const pub = await backlinks('alt-text', anon)
  assert.equal(pub.status, 200, pub.text)
  assert.deepEqual(pub.json.backlinks.map((b: any) => b.id).sort(), ['hello', 'style'])
  assert.deepEqual((await query('*[references("alt-text")]._id', anon)).sort(), ['hello', 'style'])
  assert.doesNotMatch(pub.text, /SECRET|HIDDEN|memo-1/)
  assert.ok(pub.json.backlinks.every((b: any) => b.status === 'published'))
  assert.equal((await backlinks('alt-text', anon, '?perspective=drafts')).status, 401)
  // A private target is not there for an anonymous caller, and neither is a draft-only one (no existence oracle).
  assert.equal((await backlinks('memo-1', anon)).status, 404)
  assert.equal((await backlinks('hidden', anon)).status, 404)
  assert.equal((await backlinks('norm', anon)).status, 404)
  assert.deepEqual((await backlinks('memo-1', anon)).json.error.code, 'not_found')

  // A read token without the grant: no private type, no private document; its snippets never carry their titles.
  const site = await h.token(['content:read'])
  const s = await backlinks('alt-text', { token: site })
  assert.deepEqual(s.json.backlinks.map((b: any) => b.id).sort(), ['hello', 'norm', 'style'])
  assert.doesNotMatch(s.text, /SECRET|HIDDEN/)
  assert.equal((await backlinks('memo-1', { token: site })).status, 404)
  assert.equal((await backlinks('hidden', { token: site })).status, 404)
  // With the grant for posts: the private post shows; its mention of the memo is written without the memo's title.
  const posts = await h.token(['content:read'], { types: { read: ['*', 'post'] } })
  const g = await backlinks('alt-text', { token: posts })
  assert.deepEqual(g.json.backlinks.map((b: any) => b.id).sort(), ['hello', 'hidden', 'norm', 'style'])
  assert.match(g.json.backlinks.find((b: any) => b.id === 'hidden').via[0].snippet, /^Private note on @Alt text and @…\.$/)
  assert.doesNotMatch(g.text, /SECRET|Memo/)
  // An admin sees all of them.
  const all = await backlinks('alt-text')
  assert.deepEqual(all.json.backlinks.map((b: any) => b.id).sort(), ['hello', 'hidden', 'memo-1', 'norm', 'style'])
  assert.match(all.json.backlinks.find((b: any) => b.id === 'hidden').via[0].snippet, /@Memo/)

  // A scoped role (types.read) sees only sources inside its scope, and no target outside it.
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Wiki only', permissions: ['content:read'], types: { read: ['wiki'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('wiki@links.test', role.json.role.id)
  const scoped = await backlinks('alt-text', { cookie: m.cookie, csrf: m.csrf })
  assert.deepEqual(scoped.json.backlinks.map((b: any) => b.id).sort(), ['norm', 'style'])
  assert.equal((await backlinks('hello', { cookie: m.cookie, csrf: m.csrf })).status, 404)
  // A write-only token reads nothing.
  const forms = await h.token(['content:create'], { types: { read: ['*'], write: ['lead'] } })
  assert.equal((await backlinks('alt-text', { token: forms })).status, 403)

  // MCP: the same answers; mention titles in read_page follow the caller.
  const viaMcp = await mcp(site, 'get_backlinks', { id: 'alt-text' })
  assert.deepEqual(viaMcp.data.backlinks.map((b: any) => b.id).sort(), ['hello', 'norm', 'style'])
  assert.ok((await mcp(site, 'get_backlinks', { id: 'memo-1' })).error)
  // A credential without content:read (a write-only token) cannot call the tool at all.
  const denied = await mcp(forms, 'get_backlinks', { id: 'alt-text' })
  assert.ok(denied.error, JSON.stringify(denied.data))
  assert.doesNotMatch(JSON.stringify(denied.data), /Style guide|backlinks":\[/)
  const page = await mcp(posts, 'get_document', { format: 'text',  id: 'hidden' })
  assert.match(page.data.text, /@\[Alt text\]\(doc:alt-text\) and @\[memo-1\]\(doc:memo-1\)/)
  assert.doesNotMatch(JSON.stringify(page.data), /SECRET|"Memo"/)
})

test('SDK: client.getBacklinks reads the route with the client\'s token, or the public view without one', async () => {
  const fetch = ((url: string, init: RequestInit) => h.http.request(url, init)) as typeof globalThis.fetch
  const config = { projectId: h.pid, dataset: 'production', apiHost: 'http://cms.test', useCdn: false, fetch }
  const anonymous = createClient(config)
  const pub = await anonymous.getBacklinks('alt-text')
  assert.deepEqual(pub.backlinks.map((b) => b.id).sort(), ['hello', 'style'])
  const admin = createClient({ ...config, token: await h.token(['admin']) })
  const all = await admin.getBacklinks('alt-text', { types: ['wiki'], limit: 1 })
  assert.equal(all.total, 2)
  assert.equal(all.backlinks.length, 1)
  const rest = await admin.getBacklinks('alt-text', { types: ['wiki'], limit: 1, cursor: all.next! })
  assert.equal(rest.next, null)
  assert.notEqual(rest.backlinks[0].id, all.backlinks[0].id)
  assert.ok((await admin.getBacklinks('style', { includeTree: true, perspective: 'published' })).backlinks.every((b) => b.status === 'published'))
  await assert.rejects(() => anonymous.getBacklinks('memo-1'), /not found|404/i)
})

// ------------------------------------------------------------------------------------------------ MCP

test('MCP: get_backlinks is listed with the page tools and annotated; read_page reports backlinks and inverse relations; edit_document takes the Markdown syntax', async () => {
  const admin = await h.token(['admin'])
  const list = await h.call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} } })
  const tool = (list.json.result.tools as any[]).find((t) => t.name === 'get_backlinks')
  assert.ok(tool, 'in the core list of a project with page trees')
  assert.equal(tool.title, 'Pages that link here')
  assert.deepEqual({ r: tool.annotations.readOnlyHint, i: tool.annotations.idempotentHint, d: tool.annotations.destructiveHint }, { r: true, i: true, d: false })
  assert.match(tool.description, /before renaming, unpublishing or deleting/)

  // The "done when" path of an agent: mention with Markdown, then get_backlinks, then read_page.
  const edit = await mcp(admin, 'edit_document', { id: 'norm', set: { body: 'Before you publish, check @[Alt text](doc:alt-text) and [the style guide](doc:style).' } })
  assert.equal(edit.error, false, JSON.stringify(edit.data))
  const links = await mcp(admin, 'get_backlinks', { id: 'alt-text', types: ['wiki'] })
  const norm = links.data.backlinks.find((b: any) => b.id === 'norm')
  assert.equal(norm.via[0].snippet, 'Before you publish, check @Alt text and the style guide.')
  assert.match(norm.studioUrl, /\/admin\/p\/[^/]+\/production\/content\/wiki\/norm$/)
  const page = await mcp(admin, 'get_document', { format: 'text',  id: 'alt-text' })
  assert.equal(page.data.backlinks.total, 5)
  assert.ok(page.data.backlinks.top.some((b: any) => b.id === 'norm' && b.title === 'Normalized' && b.kind === 'mention'))
  assert.deepEqual(page.data.properties.find((p: any) => p.name === 'relatedFrom'), { name: 'relatedFrom', title: 'Related from', kind: 'inverse', value: [{ _id: 'style', title: 'Style guide' }], text: 'Style guide' })
  assert.match(page.data.text, /Related from: Style guide/)
  const read = await mcp(admin, 'get_document', { format: 'text',  id: 'norm' })
  assert.match(read.data.text, /check @\[Alt text\]\(doc:alt-text\) and \[the style guide\]\(doc:style\)\./)
  // A form-mode type reports its inverse relation too.
  const ann = await mcp(admin, 'get_document', { format: 'text',  id: 'ann' })
  assert.deepEqual(ann.data.properties.map((p: any) => [p.name, p.kind, p.text]), [['posts', 'inverse', 'Hello world, HIDDEN POST']])
  // get_document writes the same Markdown; the digest names the targets and the computed side.
  const doc = await mcp(admin, 'get_document', { id: 'norm', format: 'text' })
  assert.match(doc.data.text, /@\[Alt text\]\(doc:alt-text\)/)
  const schema = await mcp(admin, 'get_schema', {})
  const digest = typeof schema.data === 'string' ? schema.data : JSON.stringify(schema.data)
  assert.match(digest, /mentions → author, post, wiki, memo/)
  assert.match(digest, /posts:←post\.author \(inverse, computed\)/)
})

// ------------------------------------------------------------------------------------------------ views

test('views: inverse columns list the other side; filters defined, !defined and in; sort by count', async () => {
  const rows = async (config: Record<string, unknown>, auth: Auth = {}) => {
    const r = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.wiki.table/rows`, { ...auth, body: { view: { type: 'wiki', kind: 'table', name: 'x', ...config } } })
    assert.equal(r.status, 200, r.text)
    return r.json
  }
  const all = await rows({ columns: ['relatedFrom'], sort: [{ field: 'relatedFrom', dir: 'desc' }] })
  assert.equal(all.rows[0]._id, 'alt-text', 'most relations first')
  assert.deepEqual(all.rows[0].values.relatedFrom, [{ _id: 'style', title: 'Style guide' }])
  assert.deepEqual(all.rows.find((r: any) => r._id === 'style').values.relatedFrom, [])
  assert.deepEqual((await rows({ filter: [{ field: 'relatedFrom', op: 'defined' }] })).rows.map((r: any) => r._id), ['alt-text'])
  assert.ok(!(await rows({ filter: [{ field: 'relatedFrom', op: '!defined' }] })).rows.some((r: any) => r._id === 'alt-text'))
  assert.deepEqual((await rows({ filter: [{ field: 'relatedFrom', op: 'in', value: 'style' }] })).rows.map((r: any) => r._id), ['alt-text'])
  assert.deepEqual((await rows({ filter: [{ field: 'relatedFrom', op: 'in', value: 'norm' }] })).rows, [])
  // The default columns of the type include the relation.
  assert.ok((await rows({})).view.columns.length === 0 && 'relatedFrom' in (await rows({})).rows[0].values)
  // TES-650: pages have no properties of their own, so extra:<name> is no view field.
  const extra = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.wiki.table/rows`, { body: { view: { type: 'wiki', kind: 'table', name: 'x', filter: [{ field: 'extra:See also', op: 'defined' }] } } })
  assert.equal(extra.status, 422, extra.text)
  // Not sortable or filterable in ways that make no sense.
  const bad = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/views/default.wiki.table/rows`, { body: { view: { type: 'wiki', kind: 'table', name: 'x', filter: [{ field: 'relatedFrom', op: '==', value: 'style' }] } } })
  assert.equal(bad.status, 422, bad.text)
})

// ------------------------------------------------------------------------------------------------ websites

test('websites: the GROQ recipe resolves titles and URLs; private targets resolve to null for anonymous readers', async () => {
  const recipe = `*[_id == $id][0]{ "body": body[]{..., markDefs[]{..., _type == "link" && defined(reference) => { "title": reference->title }}, children[]{..., _type == "mention" => { "title": @->title, "name": @->name }} } }`
  const hidden = await query(recipe, await (async () => ({ token: await h.token(['content:read'], { types: { read: ['*', 'post'] } }) }))(), 'published', { id: 'hidden' })
  const mentions = hidden.body[0].children.filter((c: any) => c._type === 'mention')
  assert.deepEqual(mentions.map((m: any) => m.title), ['Alt text', null], 'the memo is a private type this token may not read')
  const style = await query(recipe, anon, 'published', { id: 'style' })
  assert.equal(style.body[1].markDefs[0].title, 'Alt text')
  assert.equal(toHTML(style.body.map((b: any) => ({ ...b, markDefs: b.markDefs.map((d: any) => ({ ...d, href: '/alt-text' })), children: b.children.map((c: any) => (c._type === 'mention' ? { ...c, href: '/alt-text' } : c)) }))).includes('<a class="mention" href="/alt-text">Alt text</a>'), true)
  // The inverse side with the expression from the schema, and one sub-query for every mentioned document.
  const posts = await query('*[_id == "ann"][0]{ "posts": *[_type == "post" && author._ref == ^._id]{title} }', anon)
  assert.deepEqual(posts.posts, [{ title: 'Hello world' }], 'the private post is not there for an anonymous reader')
  assert.deepEqual(await query('*[_id == "hello"][0]{ "m": *[_id in ^.body[].children[]._ref]{_id} | order(_id) }.m[]._id', anon), ['alt-text', 'ann'])
})

// ------------------------------------------------------------------------------------------------ the public schema

test('the public schema never names a private type: mention and link targets, and relations shown from a private type', async () => {
  const def = { types: [
    { name: 'author', type: 'document', editor: { mode: 'document', title: 'name', properties: ['secretNotes', 'posts'] }, fields: [{ name: 'name', type: 'string' }] },
    { name: 'secretNote', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'about', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'secretNotes' } }] },
    { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'author', type: 'reference', to: [{ type: 'author' }], inverse: { name: 'posts' } }, BODY(['author', 'secretNote']),
      { name: 'aside', type: 'array', of: [{ type: 'block', options: { links: { internal: { to: [{ type: 'secretNote' }] } } } }] }] },
    { name: 'page', type: 'document', editor: { mode: 'document', mentions: true }, fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  ] } as SchemaDefinition
  assert.deepEqual(paths(def), [])
  // The schema as stored, and one that was expanded before (its computed fields are part of the definition).
  for (const full of [new SchemaIndex(def, 1), new SchemaIndex(expandSchema(def), 1)]) {
    assert.match(JSON.stringify(full.expanded), /"secretNotes"/)
    const p = publicSchema(full)
    assert.doesNotMatch(JSON.stringify([p.def, p.expanded]), /secretNote/, 'no name, target, groq expression or property of the private type')
  }
  const pub = publicSchema(new SchemaIndex(def, 1))
  const author = pub.get('author')!
  assert.deepEqual(author.fields.filter((f) => f.type === 'inverse').map((f) => [f.name, f.from?.type]), [['posts', 'post']], 'the relation from a public type stays')
  assert.deepEqual((author.editor as { properties: string[] }).properties, ['posts'])
  const post = pub.get('post')!
  const block = (name: string) => post.fields.find((f) => f.name === name)!.of![0]
  assert.deepEqual(block('body').of, [{ type: 'mention', to: [{ type: 'author' }] }])
  assert.deepEqual(block('body').options, { links: { internal: { to: [{ type: 'author' }] } } })
  assert.deepEqual(block('aside').options, { links: {} }, 'a field that links only private types shows no document links')

  // Over HTTP: the deployed schema of this file mentions and links the private type "memo".
  const on = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { exposeSchema: true } } })
  assert.equal(on.status, 200, on.text)
  for (const path of ['schema.json', 'llms.txt']) {
    const r = await h.call('GET', `${P}/${path}`, anon)
    assert.equal(r.status, 200, r.text)
    assert.match(r.text, /wiki/)
    assert.doesNotMatch(r.text, /\bmemo\b/, path)
    assert.match((await h.call("GET", `${P}/${path}`)).text, /\bmemo\b/, 'a member reads the whole schema')
  }
})
