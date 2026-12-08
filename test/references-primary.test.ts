// 0.44 (TES-423, TES-424): arrays of references and their primary item.
//  - TES-423: an array of references lists each document once (duplicate_reference, unless unique: false; unique: true
//    compares object items without _key), and an item without _ref is empty_item with a human message (a single
//    reference without _ref is empty, so `required` applies instead of a shape error).
//  - TES-424: options.primary adds a built-in sibling reference field (categories → primaryCategory). Meta-validation,
//    the expanded schema, write normalization (missing → first item, empty list → cleared), validation
//    (primary_not_in_list), the digest and MCP description, typegen, the {category} permalink token and the SEO plugin
//    (article:section, articleSection, breadcrumbs). HTTP writes include the denial path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { defaultPrimaryField, primaryFields, singular } from '../src/schema/primary.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { buildRouteIndex, routingConfigs, type I18nSettings, type TypeLike } from '../src/i18n/permalinks.ts'
import { checkI18n } from '../src/i18n/settings.ts'
import { applySync, syncPairs, syncedFields } from '../src/i18n/sync.ts'
import { SchemaIndex } from '../src/schema/builtins.ts'
import type { TypeDef } from '../src/schema/types.ts'

const lib = (f: string) => import(`../plugins/seo/studio/lib/${f}` as string)
const { resolvePage, breadcrumbs, primaryField } = await lib('meta.js')

const cats = (extra: Record<string, unknown> = {}) => ({ name: 'categories', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }], ...extra })
const post = (fields: unknown[]): TypeDef => ({ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, ...fields] } as TypeDef)
const category: TypeDef = { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] } as TypeDef
const issues = (...types: unknown[]) => checkSchema({ types: [category, ...types] as TypeDef[] }).map((i) => `${i.path}: ${i.message}`)

// ------------------------------------------------------------------------------------------------ schema

test('primary: names and meta-validation', () => {
  assert.deepEqual(['categories', 'tags', 'brands', 'news', 'boxes', 'relatedArticles', 'status'].map(singular), ['category', 'tag', 'brand', 'news', 'box', 'relatedArticle', 'status'])
  assert.equal(defaultPrimaryField('categories'), 'primaryCategory')
  assert.deepEqual(issues(post([cats({ options: { primary: true } })])), [])
  assert.deepEqual(issues(post([cats({ options: { primary: { title: 'Main category', field: 'mainCategory' } } })])), [])
  assert.deepEqual(issues(post([cats({ options: { primary: false } })])), [])
  const bad = issues(post([cats({ options: { primary: { title: '', field: '1x', star: true } } })]))
  assert.deepEqual(bad.map((b) => b.split(':')[0]).sort(), ['types[1].fields[2].options.primary.field', 'types[1].fields[2].options.primary.star', 'types[1].fields[2].options.primary.title'])
  assert.match(issues(post([cats({ options: { primary: 'yes' } })]))[0], /primary must be true or \{ "title"\?/)
  assert.match(issues(post([{ name: 'tags', type: 'array', of: [{ type: 'string' }], options: { primary: true } }]))[0], /arrays whose items are all references/)
  assert.match(issues(post([cats({ localized: true, options: { primary: true } })])).join('\n'), /cannot be used on a localized array/)
  assert.match(issues({ name: 'teaser', type: 'object', fields: [cats({ options: { primary: true } })] }).join('\n'), /top-level arrays of document types/)
  const nested = issues(post([{ name: 'meta', type: 'object', fields: [cats({ options: { primary: true } })] }]))
  assert.ok(nested.some((x) => /^types\[1\]\.fields\[2\]\.fields\[0\]\.options\.primary: primary applies to top-level arrays/.test(x)), nested.join('\n'))
  const clash = issues(post([cats({ options: { primary: true } }), { name: 'primaryCategory', type: 'string' }]))
  assert.equal(clash.length, 1)
  assert.match(clash[0], /^types\[1\]\.fields\[3\]\.name: options\.primary of "categories" adds a built-in reference field named "primaryCategory"/)
  const twice = issues(post([cats({ options: { primary: { field: 'main' } } }), { ...cats(), name: 'tags', options: { primary: { field: 'main' } } }]))
  assert.match(twice.join('\n'), /"categories" already adds a primary field named "main"/)
})

test('primary: the expanded schema adds the hidden sibling reference after the array; expanding twice changes nothing', () => {
  const x = expandSchema({ types: [category, post([cats({ options: { primary: true } }), { name: 'body', type: 'text' }])] }).types[1]
  assert.deepEqual(x.fields.map((f) => f.name), ['title', 'slug', 'categories', 'primaryCategory', 'body'])
  assert.deepEqual(x.fields[2].options, { primary: { field: 'primaryCategory', title: 'Primary category' } })
  const f = x.fields[3]
  assert.deepEqual([f.type, f.title, f.hidden, f.to], ['reference', 'Primary category', true, [{ type: 'category' }]])
  assert.deepEqual(primaryFields(x), [{ array: 'categories', field: 'primaryCategory', title: 'Primary category' }])
  assert.deepEqual(expandSchema({ types: [x] }).types[0], x)
  const custom = expandSchema({ types: [post([cats({ options: { primary: { title: 'Main category', field: 'mainCategory' } } })])] }).types[0]
  assert.deepEqual(custom.fields.find((y) => y.name === 'mainCategory')?.title, 'Main category')
  // A taxonomy target makes the sibling a term reference (ids, slugs and codes are accepted on write).
  const topic = { name: 'topic', type: 'document', taxonomy: { hierarchical: true } } as TypeDef
  const tax = expandSchema({ types: [topic, post([{ name: 'topics', type: 'array', of: [{ type: 'reference', to: [{ type: 'topic' }] }], options: { primary: true } }])] }).types[1]
  assert.equal(tax.fields.find((y) => y.name === 'primaryTopic')?.taxonomy, 'topic')
})

test('primary: typegen types the built-in field as an optional reference', () => {
  const out = generateTypes({ types: [category, post([cats({ options: { primary: true } })])] }, ['en'])
  assert.match(out, /primaryCategory\?: Reference<"category">/)
})

test('translation sync: the primary item follows its array, and unlinking the array unlinks it too', () => {
  const schema = new SchemaIndex({ types: [category, { ...post([cats({ options: { primary: true } })]), i18n: 'document', translationSync: true } as TypeDef] }, 0, {})
  const t = schema.get('post')!
  assert.deepEqual(syncedFields(t, schema), ['categories'], 'no own link for primaryCategory')
  assert.deepEqual(syncPairs(t), { categories: 'primaryCategory' })
  const source = { _id: 'p', _type: 'post', categories: [ref('news'), ref('guides')], primaryCategory: { _type: 'reference', _ref: 'guides' } }
  const linked = { _id: 'p--sk', _type: 'post', _translationOf: 'p', categories: [ref('news')], primaryCategory: { _type: 'reference', _ref: 'news' } }
  assert.equal(applySync(linked, source, syncedFields(t, schema), syncPairs(t)), true)
  assert.deepEqual([linked.categories.length, linked.primaryCategory._ref], [2, 'guides'])
  const own = { ...linked, categories: [ref('news')], primaryCategory: { _type: 'reference', _ref: 'news' }, _syncUnlinked: ['categories'] }
  assert.equal(applySync(own, source, syncedFields(t, schema), syncPairs(t)), false, 'an unlinked list keeps its own primary')
})

// ------------------------------------------------------------------------------------------------ permalinks

const I18N = (permalinks: I18nSettings['permalinks']): { i18n: I18nSettings } => ({ i18n: {
  languages: [{ id: 'en', tag: 'en', title: 'English', nativeName: 'English', enabled: true }], defaultLanguage: 'en',
  routing: { strategy: 'prefix-except-default', trailingSlash: 'never' }, permalinks,
} as I18nSettings })
const expanded = (fields: unknown[], extra: TypeDef[] = []) => expandSchema({ types: [category, ...extra, post(fields)] }).types as TypeLike[]
const slug = (s: string) => ({ _type: 'slug', current: s })
const ref = (id: string) => ({ _type: 'reference', _ref: id, _key: id })

test('permalinks: {category} is the primary item\'s slug (the first item before one is stored), with parents first', () => {
  const types = expanded([cats({ options: { primary: true } })], [{ name: 'section', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'parent', type: 'reference', to: [{ type: 'section' }] }] } as TypeDef])
  const docs = [
    { _id: 'news', _type: 'category', slug: slug('news') },
    { _id: 'guides', _type: 'category', slug: slug('guides') },
    { _id: 'a', _type: 'post', slug: slug('hello'), categories: [ref('news'), ref('guides')], primaryCategory: { _type: 'reference', _ref: 'guides' } },
    { _id: 'b', _type: 'post', slug: slug('first'), categories: [ref('news')] },
    { _id: 'c', _type: 'post', slug: slug('none') },
    { _id: 'd', _type: 'post', slug: slug('ghost'), categories: [ref('missing')] },
  ]
  const idx = buildRouteIndex({ configs: routingConfigs(I18N({ post: { pattern: '/{category}/{slug}' } })), types, docs })
  const path = (id: string) => idx.rows.find((r) => r.docId === id)?.path
  assert.equal(path('a'), '/guides/hello')
  assert.equal(path('b'), '/news/first')
  assert.equal(path('c'), undefined)
  assert.deepEqual(idx.problems.filter((p) => p.id === 'c' || p.id === 'd').map((p) => [p.id, p.code, p.field]), [['c', 'category_missing', 'categories'], ['d', 'category_missing', 'categories']])
  assert.match(idx.problems.find((p) => p.id === 'd')!.message, /"missing" of "d" is not published/)
  // Hierarchical: the parents' slugs come first.
  const nestedTypes = expanded([{ name: 'sections', type: 'array', of: [{ type: 'reference', to: [{ type: 'section' }] }], options: { primary: true } }],
    [{ name: 'section', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'parent', type: 'reference', to: [{ type: 'section' }] }] } as TypeDef])
  const nested = buildRouteIndex({ configs: routingConfigs(I18N({ post: { pattern: '/{category}/{slug}' } })), types: nestedTypes, docs: [
    { _id: 'tech', _type: 'section', slug: slug('technology') },
    { _id: 'web', _type: 'section', slug: slug('web'), parent: { _type: 'reference', _ref: 'tech' } },
    { _id: 'p', _type: 'post', slug: slug('hello'), sections: [ref('web')] },
  ] })
  assert.equal(nested.rows.find((r) => r.docId === 'p')?.path, '/technology/web/hello')
})

test('permalinks: settings accept {category} only with a primary array; categoryField names one', () => {
  const types = expanded([cats({ options: { primary: true } })])
  const ok = checkI18n(I18N({ post: { pattern: '/{category}/{slug}' } }).i18n, { types })
  assert.deepEqual(ok, [])
  const plain = checkI18n(I18N({ post: { pattern: '/{category}/{slug}' } }).i18n, { types: expanded([cats()]) })
  assert.match(plain.map((i) => i.message).join('\n'), /\{category\} needs an array of references with options: \{ primary: true \}/)
  const wrong = checkI18n(I18N({ post: { pattern: '/{category}/{slug}', categoryField: 'tags' } }).i18n, { types })
  assert.deepEqual(wrong.map((i) => i.path), ['i18n.permalinks.post.categoryField'])
})

// ------------------------------------------------------------------------------------------------ SEO plugin

test('SEO: the primary category is article:section and the breadcrumb trail; without a URL the path trail stays', () => {
  const t = expanded([cats({ options: { primary: true } })]).find((x) => x.name === 'post')
  assert.equal(primaryField(t), 'primaryCategory')
  assert.equal(primaryField({ type: 'document', fields: [cats()] }), null)
  const doc = { _id: 'a', _type: 'post', title: 'Hello', seo: { jsonLd: [{ _type: 'seoJsonLd', preset: 'BreadcrumbList' }] } }
  const base = { kind: 'document', type: 'post', doc, settings: {}, locale: 'en', canonical: 'https://site.test/blog/hello', url: 'https://site.test/blog/hello', site: { siteName: 'Site', types: { post: { ogType: 'article' } } } }
  const m = resolvePage({ ...base, section: { id: 'guides', title: 'Guides', url: 'https://site.test/guides' } })
  assert.equal(m.openGraph.type, 'article')
  assert.equal(m.openGraph.section, 'Guides')
  const crumbs = m.jsonLd.find((n: { '@type': string }) => n['@type'] === 'BreadcrumbList')
  assert.deepEqual(crumbs.itemListElement.map((c: { name: string; item?: string }) => [c.name, c.item]), [['Site', 'https://site.test/'], ['Guides', 'https://site.test/guides'], ['Hello', 'https://site.test/blog/hello']])
  const noUrl = breadcrumbs('https://site.test/blog/hello', { home: 'Site', name: 'Hello', section: { title: 'Guides' } })
  assert.deepEqual(noUrl.itemListElement.map((c: { name: string }) => c.name), ['Site', 'blog', 'Hello'], 'a category without a URL keeps the path trail')
  assert.equal(resolvePage(base).openGraph.section, undefined)
})

// ------------------------------------------------------------------------------------------------ HTTP: writes, validation, MCP

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const SCHEMA = { types: [
  category,
  post([cats({ options: { primary: true }, validation: { max: 3 } }), { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'post' }] }], validation: { unique: false } },
    { name: 'author', type: 'reference', to: [{ type: 'category' }], validation: { required: true } },
    { name: 'links', type: 'array', of: [{ type: 'object', name: 'link', fields: [{ name: 'href', type: 'url' }] }], validation: { unique: true } }]),
] }
const mutate = (mutations: unknown[], token?: string) => h.call('POST', `${P}/data/mutate/production`, { token, body: { mutations } })
const get = async (id: string) => (await h.call('GET', `${P}/data/doc/production/${id}`)).json.documents[0]
async function validation(id: string) {
  const r = await h.call('POST', `${P}/data/validate/production`, { body: { ids: [id], forPublish: false } })
  assert.equal(r.status, 200, r.text)
  const v = r.json.results[0]
  return [...v.errors, ...v.warnings] as { path: string; code: string; message: string; hint?: string; level: string }[]
}

test('HTTP: deploy, the built-in field in the resolved schema, and the denial path for writes', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  const s = (await h.call('GET', `/v1/projects/${h.pid}/schema`)).json
  assert.deepEqual(s.schema.types[1].fields[2].options, { primary: true }, 'stored as written')
  assert.ok(s.resolved.types.find((t: TypeDef) => t.name === 'post').fields.some((f: { name: string }) => f.name === 'primaryCategory'))
  assert.equal((await mutate([{ create: { _id: 'news', _type: 'category', title: 'News', slug: slug('news') } }, { create: { _id: 'guides', _type: 'category', title: 'Guides', slug: slug('guides') } }])).status, 200)
  assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: ['news', 'guides'].map((id) => ({ actionType: 'sanity.action.document.publish', publishedId: id })) } })).status, 200)
  const reader = await h.token(['content:read'])
  const denied = await mutate([{ create: { _id: 'drafts.x', _type: 'post', title: 'X', categories: ['news'] } }], reader)
  assert.equal(denied.status, 403, 'a read token cannot write a primary category')
})

test('HTTP: a write without a primary gets the first item; an empty list clears it; reordering keeps it', async () => {
  assert.equal((await mutate([{ create: { _id: 'drafts.p1', _type: 'post', title: 'One', author: 'news', categories: ['news', 'guides'] } }])).status, 200)
  let d = await get('drafts.p1')
  assert.deepEqual(d.primaryCategory, { _type: 'reference', _ref: 'news' })
  assert.equal((await mutate([{ patch: { id: 'drafts.p1', set: { primaryCategory: 'guides' } } }])).status, 200, 'a plain id is accepted')
  assert.equal((await get('drafts.p1')).primaryCategory._ref, 'guides')
  const keys = (await get('drafts.p1')).categories.map((c: { _key: string }) => c._key)
  assert.equal((await mutate([{ patch: { id: 'drafts.p1', set: { categories: [...(await get('drafts.p1')).categories].reverse() } } }])).status, 200)
  d = await get('drafts.p1')
  assert.deepEqual([d.primaryCategory._ref, d.categories.map((c: { _key: string }) => c._key)], ['guides', [...keys].reverse()])
  assert.deepEqual(await validation('drafts.p1'), [])
  assert.equal((await mutate([{ patch: { id: 'drafts.p1', unset: ['categories'] } }])).status, 200)
  assert.equal((await get('drafts.p1')).primaryCategory, undefined, 'no list, no primary')
})

test('HTTP: a primary that is not one of the items is primary_not_in_list, with the items in the hint', async () => {
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.p2', _type: 'post', title: 'Two', author: 'news', categories: ['news'], primaryCategory: 'guides' } }])).status, 200)
  const v = await validation('drafts.p2')
  assert.deepEqual(v.map((i) => [i.path, i.code, i.level]), [['primaryCategory', 'primary_not_in_list', 'error']])
  assert.match(v[0].message, /"guides" is not one of the items of categories/)
  assert.match(v[0].hint!, /Set primaryCategory to one of "news", or add "guides" to categories/)
})

test('HTTP: duplicates in reference arrays, unique: false and unique: true on objects', async () => {
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.p3', _type: 'post', title: 'Three', author: 'news', categories: ['news', 'guides', 'news'],
    related: ['p1', 'p1'], links: [{ _type: 'link', href: 'https://a.test' }, { _type: 'link', href: 'https://a.test' }, { _type: 'link', href: 'https://b.test' }] } }])).status, 200)
  const d = await get('drafts.p3')
  const v = await validation('drafts.p3')
  const dup = v.find((i) => i.code === 'duplicate_reference')!
  assert.equal(dup.path, 'categories[2]', 'reported at the repeat')
  assert.match(dup.message, /"news" is already item 1 of this list/)
  assert.match(dup.hint!, /"unique": false/)
  assert.equal((dup as { keyedPath?: string }).keyedPath, `categories[_key=="${d.categories[2]._key}"]`)
  assert.ok(!v.some((i) => i.path.startsWith('related')), 'unique: false allows repeats')
  assert.deepEqual(v.filter((i) => i.code === 'unique').map((i) => [i.path, i.message]), [['links[1]', 'Same as item 1 of this list']])
})

test('HTTP: an item without _ref is empty_item with a human message; an empty single reference is required, not a shape error', async () => {
  assert.equal((await mutate([{ createOrReplace: { _id: 'drafts.p4', _type: 'post', title: 'Four', author: { _type: 'reference' }, categories: [{ _type: 'reference', _key: 'k1' }, 'news'] } }])).status, 200)
  const v = await validation('drafts.p4')
  const empty = v.find((i) => i.path === 'categories[0]')!
  assert.deepEqual([empty.code, empty.message], ['empty_item', 'Pick a document or remove this row'])
  assert.match(empty.hint!, /set "_ref" to the id of a category/)
  assert.ok(!v.some((i) => i.message.includes('Expected {"_type":"reference"')), `no raw shape message: ${JSON.stringify(v)}`)
  assert.deepEqual(v.filter((i) => i.path === 'author').map((i) => i.code), ['required'])
  assert.equal((await get('drafts.p4')).primaryCategory._ref, 'news', 'the primary skips the empty item')
})

test('MCP: get_schema describes the primary field and reference arrays; upsert_type explains the option', async () => {
  const admin = await h.token(['admin'])
  let id = 0
  const mcp = async (method: string, params: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token: admin, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const digest = (await mcp('tools/call', { name: 'get_schema', arguments: {} })).result.content[0].text // 0.121 (SIZE-1)
  assert.match(digest, /Primary items: post\.primaryCategory \(of categories\)/)
  assert.match(digest, /primaryCategory: ref→category|primaryCategory:ref→category/)
  assert.match(digest, /an array of references lists each document once/)
  // TES-517: the type definition manual is get_schema { format: "guide" }; upsert_type's description points at it.
  const list = await mcp('tools/list', {})
  assert.match(list.result.tools.find((t: { name: string }) => t.name === 'upsert_type').inputSchema.properties.definition.description, /format: "guide"/)
  assert.match((await mcp('tools/call', { name: 'get_schema', arguments: { format: 'guide' } })).result.content[0].text, /options: \{primary: true\}/)
})
