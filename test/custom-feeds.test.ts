// 0.100 (TES-656): custom feeds. One document type in XML, JSON or CSV with elements or columns mapped to field paths:
// the path syntax checked against the schema; each format with its escaping (XML names and namespaces, JSON nesting,
// CSV quoting and the formula guard); defined in the schema (options.customFeeds, on by default, fields set in code)
// and in the settings; options.feed: false and private types refused on the API and MCP; admins only; the memo, ETag,
// Last-Modified and 304; per site and language; the website path; the dry-run preview; WebSub; the SDK.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { setInstanceModules } from '../src/modules.ts'
import { checkPath, parsePath, pathSuggestions } from '../src/feeds/custom-paths.ts'
import { definitionIssues, resolveDefinition } from '../src/feeds/custom-config.ts'
import { renderCustomCsv, renderCustomJson, renderCustomXml, csvCell } from '../src/feeds/custom-render.ts'
import { normalizeFeedSettings } from '../src/feeds/config.ts'
import { customFeeds } from '../src/feeds/custom.ts'
import { websub } from '../src/feeds/websub.ts'
import { typeTag } from '../src/cache/tags.ts'
import type { TypeDef } from '../src/schema/types.ts'

// ---------------------------------------------------------------- pure

const TYPES: TypeDef[] = [
  { name: 'category', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }] },
  { name: 'vault', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }] },
  { name: 'money', type: 'object', fields: [{ name: 'amount', type: 'number' }, { name: 'currency', type: 'string' }] },
  { name: 'product', type: 'document', fields: [
    { name: 'title', type: 'string', localized: true }, { name: 'sku', type: 'string' }, { name: 'price', type: 'money' },
    { name: 'gallery', type: 'array', of: [{ type: 'image', fields: [{ name: 'caption', type: 'string' }] }] },
    { name: 'category', type: 'reference', to: [{ type: 'category' }] }, { name: 'related', type: 'array', of: [{ type: 'reference', to: [{ type: 'category' }] }] },
    { name: 'tags', type: 'array', of: [{ type: 'string' }] }, { name: 'body', type: 'array', of: [{ type: 'block' }] },
    { name: 'mainImage', type: 'image' }, { name: 'location', type: 'geopoint' }, { name: 'stock', type: 'number' }, { name: 'secret', type: 'reference', to: [{ type: 'vault' }], weak: true },
  ] },
] as TypeDef[]
const typeOf = (n: string) => TYPES.find((t) => t.name === n)
const product = typeOf('product')!

test('paths: the syntax, checked against the schema; messages name what is valid', () => {
  for (const [p, kind, multi] of [['title', 'value', false], ['price.amount', 'number', false], ['gallery[]', 'image', true], ['gallery[].caption', 'value', true], ['gallery[].alt', 'value', true],
    ['category', 'reference', false], ['category->slug.current', 'value', false], ['related[]->title', 'value', true], ['related[]->_url', 'builtin', true], ['tags[]', 'value', true],
    ['body', 'blocks', false], ['mainImage', 'image', false], ['mainImage.alt', 'value', false], ['location.lat', 'number', false], ['_url', 'builtin', false], ['_published', 'builtin', false]] as const) {
    const c = checkPath(p, product, typeOf)
    assert.equal(c.ok, true, `${p}: ${(c as any).message}`)
    assert.equal((c as any).kind, kind, p)
    assert.equal((c as any).multi, multi, p)
  }
  const bad = (p: string, re: RegExp) => { const c = checkPath(p, product, typeOf); assert.equal(c.ok, false, p); assert.match((c as any).message, re, p) }
  bad('titel', /"titel" is not a field of product\. Fields: title, sku, price.*built-ins: _id/)
  bad('price.cost', /"cost" is not a field of price\. Fields: amount, currency/)
  bad('tags', /"tags" is a list: write tags\[\]/)
  bad('title[]', /not a list/)
  bad('body[]', /Portable Text/)
  bad('sku->name', /not a reference/)
  bad('category.title', /It is a reference: write category->title/)
  bad('secret->title', /private type/)
  bad('_nope', /not a built-in/)
  bad('category->_published', /not a built-in of a referenced document/)
  bad('a..b', /not a field path/)
  bad('', /empty/)
  assert.deepEqual((parsePath('related[]->slug.current') as any).steps.map((s: any) => [s.name, s.array, s.deref]), [['related', true, false], ['slug', false, true], ['current', false, false]])
  const suggestions = pathSuggestions(product, typeOf).map((x) => x.path)
  for (const p of ['title', 'price.amount', 'gallery[]', 'gallery[].caption', 'category', 'category->title', 'related[]', 'tags[]', '_url']) assert.ok(suggestions.includes(p), p)
  assert.ok(!suggestions.some((p) => p.startsWith('secret->')), 'no paths into private types')
})

test('definitions: unique names, XML names and namespaces, JSON keys that collide', () => {
  const issues = (d: any) => definitionIssues(resolveDefinition(d), product, typeOf, 'custom.x').map((x) => `${x.field}: ${x.message}`)
  assert.deepEqual(issues({ fields: [{ name: 'id', path: '_id' }, { name: 'price', path: 'price.amount' }, { name: 'price/@currency', path: 'price.currency' }, { name: 'g:image', path: 'mainImage' }], xml: { namespaces: { g: 'http://base.google.com/ns/1.0' } }, formats: ['xml'] }), [])
  assert.match(issues({ fields: [{ name: 'a', path: '_id' }, { name: 'a', path: 'sku' }] }).join('\n'), /fields\[1\]\.name: "a" is used twice/)
  assert.match(issues({ fields: [{ name: 'Product name', path: 'sku' }] }).join('\n'), /not an XML name/)
  assert.deepEqual(issues({ fields: [{ name: 'Product name', path: 'sku' }], formats: ['csv', 'json'] }), [], 'spaces are fine in CSV headers and JSON keys')
  assert.match(issues({ fields: [{ name: 'g:id', path: '_id' }] }).join('\n'), /prefix "g", which xml.namespaces does not declare/)
  assert.match(issues({ fields: [{ name: 'price', path: 'price.amount' }, { name: 'price/@currency', path: 'price.currency' }], formats: ['json'] }).join('\n'), /both a value and an object/)
  assert.match(issues({ fields: [{ name: 'price', path: 'price.amount' }, { name: 'price/amount', path: 'price.currency' }], formats: ['xml'] }).join('\n'), /holds a value, so it cannot also hold/)
  assert.match(issues({ fields: [{ name: 'x', path: 'sku', html: true }] }).join('\n'), /html: true applies to Portable Text/)
  assert.match(issues({ fields: [{ name: 'x', path: 'sku' }], xml: { root: '1bad' } }).join('\n'), /root element "1bad" is not an XML name/)
})

const rows = [
  [['p<1>&"'], ['Tom & Jerry <b>\u0001'], [10.5], ['EUR'], ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'], []],
  [['p2'], ['=HYPERLINK("http://evil")'], [-3], [], [], [{ a: 1 }]],
] as any
const fields = [{ name: 'id', multi: false }, { name: 'title', multi: false }, { name: 'price', multi: false }, { name: 'price/@currency', multi: false }, { name: 'images/image', multi: true }, { name: 'extra', multi: false }]

test('XML: root, item, namespaces and attributes; nesting, repeated elements, escaping, empty values left out', () => {
  const xml = renderCustomXml({ xml: { root: 'catalog', item: 'product', namespaces: { g: 'http://g.test/ns' }, attributes: { version: '1 & 2' } }, fields: [] } as any, fields, rows)
  assert.match(xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<catalog xmlns:g="http:\/\/g.test\/ns" version="1 &amp; 2">\n/)
  assert.match(xml, /<id>p&lt;1&gt;&amp;"<\/id>/)
  assert.match(xml, /<title>Tom &amp; Jerry &lt;b&gt;<\/title>/, 'escaped, control characters removed')
  assert.match(xml, /<price currency="EUR">10.5<\/price>/, 'an attribute on an element that holds a value')
  assert.match(xml, /<images>\n {6}<image>https:\/\/cdn.test\/a.jpg<\/image>\n {6}<image>https:\/\/cdn.test\/b.jpg<\/image>\n {4}<\/images>/)
  const second = xml.split('<product>')[2]
  assert.match(second, /<price>-3<\/price>/)
  assert.doesNotMatch(second, /<images|currency=/, 'empty values leave their element out')
  assert.match(second, /<extra>\{"a":1\}<\/extra>/, 'an object is its JSON')
  assert.match(xml, /<\/catalog>\n$/)
})

test('JSON: an array of objects, nested by the names; lists are arrays, empty is null', () => {
  const json = JSON.parse(renderCustomJson(fields.filter((f) => f.name !== 'price/@currency').concat({ name: 'money/@currency', multi: false }), rows.map((r: any) => [r[0], r[1], r[2], r[4], r[5], r[3]])))
  assert.deepEqual(json[0], { id: 'p<1>&"', title: 'Tom & Jerry <b>', price: 10.5, images: { image: ['https://cdn.test/a.jpg', 'https://cdn.test/b.jpg'] }, extra: null, money: { currency: 'EUR' } })
  assert.deepEqual(json[1].images.image, [])
  assert.deepEqual(json[1].extra, { a: 1 })
  assert.equal(renderCustomJson(fields, []), '[]\n')
})

test('CSV: RFC 4180 (header, CRLF, quotes), lists joined, formulas guarded, numbers as they are, delimiter and BOM', () => {
  const csv = renderCustomCsv({ csv: { delimiter: ',', listSeparator: '|', bom: false } }, fields, rows)
  const lines = csv.split('\r\n')
  assert.equal(lines[0], 'id,title,price,price/currency,images/image,extra')
  assert.equal(lines[1], '"p<1>&""",Tom & Jerry <b>,10.5,EUR,https://cdn.test/a.jpg|https://cdn.test/b.jpg,')
  assert.equal(lines[2], `p2,"'=HYPERLINK(""http://evil"")",-3,,,"{""a"":1}"`, 'a formula gets an apostrophe; a negative number does not')
  assert.equal(csv.endsWith('\r\n'), true)
  for (const s of ['+1', '-x', '@SUM(A1)', '\tx', '\rx']) assert.ok(csvCell(s, ',').replace(/^"/, '').startsWith("'"), JSON.stringify(s))
  assert.equal(csvCell('a\nb', ','), '"a\nb"')
  assert.equal(csvCell('a;b', ';'), '"a;b"')
  assert.equal(csvCell('a;b', ','), 'a;b')
  const semi = renderCustomCsv({ csv: { delimiter: ';', listSeparator: ', ', bom: true } }, fields, rows)
  assert.ok(semi.startsWith('﻿id;title;'))
  assert.match(semi, /;https:\/\/cdn.test\/a.jpg, https:\/\/cdn.test\/b.jpg;/)
})

test('settings: the stored shape of custom feeds (400 invalid_feed_settings)', () => {
  assert.deepEqual(normalizeFeedSettings({ custom: { products: { type: 'product', formats: ['csv', 'xml'], fields: [{ name: 'id', path: '_id', html: null }], xml: { root: null } } } }),
    { custom: { products: { type: 'product', formats: ['xml', 'csv'], fields: [{ name: 'id', path: '_id' }] } } })
  assert.deepEqual(normalizeFeedSettings({ sites: [{ site: 'main', custom: { products: { enabled: false } } }] }), { sites: [{ site: 'main', custom: { products: { enabled: false } } }] })
  for (const bad of [{ custom: { 'Bad Name': { type: 'x' } } }, { custom: { x: { colour: 1 } } }, { custom: { x: { limit: 10_001 } } }, { custom: { x: { formats: ['rss'] } } }, { custom: { x: { fields: [{ name: 'a' }] } } },
    { custom: { x: { fields: [{ name: 'a', path: 'b', value: 'c' }] } } }, { custom: { x: { csv: { delimiter: '|' } } } }, { custom: { x: { xml: { prefix: 'g' } } } }, { custom: [] }, { sites: [{ site: 'main', custom: { x: { type: 'y' } } }] }]) {
    assert.throws(() => normalizeFeedSettings(bad), (e: any) => e.code === 'invalid_feed_settings' && !!e.hint && !!e.details?.field, JSON.stringify(bad))
  }
})

// ---------------------------------------------------------------- server

delete process.env.SEPARE_CONFIG
const dir = mkdtempSync(join(tmpdir(), 'separe-custom-feeds-'))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
app.setupToken = 'setup-1'
await app.plugins.loadFromEnv()
const http = createHttpApp(app)
test.after(async () => { await app.plugins.dispose(); rmSync(dir, { recursive: true, force: true }) })

let cookie = ''
let csrf = ''
let pid = ''
let editorToken = ''
let readToken = ''
type Res = { status: number; json: any; text: string; headers: Headers }
async function call(method: string, path: string, opts: { body?: unknown; raw?: Uint8Array; token?: string | null; headers?: Record<string, string> } = {}): Promise<Res> {
  const headers: Record<string, string> = { ...(opts.headers ?? {}) }
  if (opts.token) headers.authorization = `Bearer ${opts.token}`
  else if (opts.token !== null) Object.assign(headers, { cookie, 'x-csrf-token': csrf })
  if (opts.body !== undefined) headers['content-type'] = 'application/json'
  const res = await http.request(`http://cms.test${path}`, { method, headers, body: (opts.raw as BodyInit | undefined) ?? (opts.body !== undefined ? JSON.stringify(opts.body) : undefined) })
  const set = res.headers.get('set-cookie')
  if (set?.startsWith('separe_session=')) cookie = set.split(';')[0]
  const text = await res.text()
  let json: any = text
  try { json = JSON.parse(text) } catch { /* text */ }
  return { status: res.status, json, text, headers: res.headers }
}
const F = (ds = 'production') => `/p/${pid}/v1/feeds/${ds}`
const anon = (path: string, headers?: Record<string, string>) => call('GET', path, { token: null, headers })
const act = (actions: unknown[], ds = 'production') => call('POST', `/p/${pid}/v1/data/actions/${ds}`, { body: { actions } })
const publish = (id: string, attributes: Record<string, unknown>) => [
  { actionType: 'sanity.action.document.create', publishedId: id, attributes },
  { actionType: 'sanity.action.document.publish', publishedId: id },
]
const settings = (body: unknown, token?: string) => call('PATCH', `/v1/projects/${pid}/feeds`, { body, ...(token ? { token } : {}) })

const POSTS_EXPORT = { name: 'posts-export', title: 'Posts export', formats: ['json', 'csv'], fields: [{ name: 'id', path: '_id' }, { name: 'title', path: 'title' }, { name: 'url', path: '_url' }, { name: 'published', path: '_published' }, { name: 'body', path: 'body', html: true }] }
const SCHEMA = { types: [
  ...TYPES.filter((t) => t.name !== 'product'),
  { ...product, fields: [...product.fields, { name: 'slug', type: 'slug' }] },
  { name: 'post', type: 'document', options: { customFeeds: [POSTS_EXPORT] }, fields: [{ name: 'title', type: 'string' }, { name: 'slug', type: 'slug' }, { name: 'publishedAt', type: 'datetime' },
    { name: 'body', type: 'array', of: [{ type: 'block' }] }] },
  { name: 'memo', type: 'document', options: { feed: false }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'page', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }] },
] }
const PRODUCTS = {
  type: 'product', title: 'Product catalogue', formats: ['xml', 'json', 'csv'], xml: { root: 'catalog', item: 'product', namespaces: { g: 'http://base.google.com/ns/1.0' } },
  fields: [
    { name: '@id', path: '_id' }, { name: 'title', path: 'title' }, { name: 'g:price', path: 'price.amount' }, { name: 'g:currency', path: 'price.currency' },
    { name: 'category', path: 'category' }, { name: 'images/image', path: 'gallery[]' }, { name: 'tags/tag', path: 'tags[]' }, { name: 'brand', value: 'Acme' },
    { name: 'secretTitle', path: 'secret->title' }, { name: 'link', path: '_url' },
  ],
}

test('setup: English and German (prefix) on main.test, categories, 12 products, posts and the module on', async () => {
  const s = await call('POST', '/v1/auth/setup', { body: { setupToken: 'setup-1', email: 'o@test.dev', password: 'password1234', projectName: 'Custom feeds' } })
  csrf = s.json.csrfToken
  pid = s.json.project.id
  // Paths into private types are refused by the schema too, so the product's `secret` stays out of this feed.
  const bad = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: SCHEMA.types.map((t) => (t.name === 'post' ? { ...t, options: { customFeeds: [{ ...POSTS_EXPORT, fields: [{ name: 'x', path: 'titel' }] }] } } : t)) } } })
  assert.equal(bad.status, 422, bad.text)
  assert.match(bad.text, /options\.customFeeds\[0\]\.fields\[0\]\.path/)
  assert.match(bad.json.error.details[0].message, /"titel" is not a field of post/)
  const dup = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: SCHEMA.types.map((t) => (t.name === 'memo' ? { ...t, options: { feed: false, customFeeds: [{ name: 'posts-export', fields: [{ name: 'x', path: 'title' }] }] } } : t)) } } })
  assert.equal(dup.status, 422)
  assert.match(dup.text, /defined twice/)
  const priv = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [...SCHEMA.types, { name: 'ledger', type: 'document', visibility: 'private', options: { customFeeds: [{ name: 'ledger', fields: [{ name: 'x', path: 'title' }] }] }, fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(priv.status, 422, priv.text)
  assert.match(priv.text, /private type/)
  const deploy = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })
  assert.equal(deploy.status, 200, deploy.text)
  const i18n = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: {
    languages: [{ id: 'en', tag: 'en-US', title: 'English', nativeName: 'English', enabled: true }, { id: 'de', tag: 'de-DE', title: 'German', nativeName: 'Deutsch', enabled: true }],
    defaultLanguage: 'en', routing: { strategy: 'prefix-except-default', trailingSlash: 'never' },
    permalinks: { post: { pattern: '/blog/{slug}' }, product: { pattern: '/shop/{slug}' } },
  } } })
  assert.equal(i18n.status, 200, i18n.text)
  assert.equal((await call('PUT', `/v1/projects/${pid}/sites`, { body: { sites: [{ id: 'main', name: 'Main', url: 'https://main.test' }] } })).status, 200)
  const png = await sharp({ create: { width: 40, height: 20, channels: 3, background: '#3366ff' } }).png().toBuffer()
  const up = await call('POST', `/p/${pid}/v1/assets/images/production?filename=blue.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  const assetId = up.json.document._id
  const img = (alt?: string) => ({ _type: 'image', _key: `k${Math.random().toString(36).slice(2, 8)}`, asset: { _type: 'reference', _ref: assetId }, ...(alt ? { caption: alt } : {}) })
  const docs = [
    ...publish('cat-tools', { _type: 'category', title: 'Tools & <More>', slug: { current: 'tools' } }),
    ...Array.from({ length: 12 }, (_, i) => publish(`prod${i}`, {
      _type: 'product', title: i === 3 ? { en: '=HYPERLINK("http://evil")' } : { en: `Product ${i}`, de: `Produkt ${i}` }, sku: `SKU-${i}`, slug: { current: `product-${i}` },
      price: { _type: 'money', amount: 10 + i, currency: 'EUR' }, category: { _type: 'reference', _ref: 'cat-tools' }, tags: ['a', 'b'],
      gallery: i === 0 ? [img('One'), img()] : [],
    })).flat(),
    ...publish('post1', { _type: 'post', title: 'Hello, "world"', slug: { current: 'hello' }, publishedAt: '2026-10-01T00:00:00Z',
      body: [{ _type: 'block', _key: 'b', style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's', text: 'Hi <there>', marks: [] }] }] }),
    ...publish('page-en', { _type: 'page', title: 'Page EN', _lang: 'en' }),
    ...publish('page-de', { _type: 'page', title: 'Seite DE', _lang: 'de', _translationOf: 'page-en' }),
  ]
  const r = await act(docs)
  assert.equal(r.status, 200, r.text)
  editorToken = app.admin.createToken({ projectId: pid, label: 'editor', permissions: ['content:read', 'content:write'] }).secret
  readToken = app.admin.createToken({ projectId: pid, label: 'reader', permissions: ['content:read'] }).secret
  assert.equal((await anon(`${F()}/custom/posts-export.json?site=main`)).json.error.code, 'module_disabled')
  setInstanceModules(app, { feeds: true })
})

test('the schema\'s custom feed is on by default: its formats only; settings override its values, never its fields', async () => {
  const j = await anon(`${F()}/custom/posts-export.json?site=main`)
  assert.equal(j.status, 200, j.text)
  assert.equal(j.headers.get('content-type'), 'application/json; charset=utf-8')
  assert.deepEqual(j.json, [{ id: 'post1', title: 'Hello, "world"', url: 'https://main.test/blog/hello', published: '2026-10-01T00:00:00.000Z', body: '<p>Hi &lt;there&gt;</p>' }])
  const csv = await anon(`${F()}/custom/posts-export.csv?site=main`)
  assert.equal(csv.headers.get('content-type'), 'text/csv; charset=utf-8')
  assert.equal(csv.text, 'id,title,url,published,body\r\npost1,"Hello, ""world""",https://main.test/blog/hello,2026-10-01T00:00:00.000Z,<p>Hi &lt;there&gt;</p>\r\n')
  const xml = await anon(`${F()}/custom/posts-export.xml?site=main`)
  assert.equal(xml.status, 404, 'xml is not one of its formats')
  assert.match(xml.json.error.hint, /json, csv/)
  const view = (await call('GET', `/v1/projects/${pid}/feeds`)).json.customFeeds
  const pe = view.feeds.find((f: any) => f.name === 'posts-export')
  assert.equal(pe.source, 'schema')
  assert.equal(pe.enabled, true)
  assert.equal(pe.sites[0].feeds.find((f: any) => f.lang === 'de').urls.csv.url, 'https://main.test/de/feeds/posts-export.csv')
  assert.ok(view.types.find((t: any) => t.type === 'product').paths.some((p: any) => p.path === 'price.amount'))
  assert.equal(view.types.find((t: any) => t.type === 'memo').unavailable, 'locked')
  const inCode = await settings({ custom: { 'posts-export': { fields: [{ name: 'x', path: '_id' }] } } })
  assert.equal(inCode.status, 400)
  assert.equal(inCode.json.error.code, 'invalid_feed_settings')
  assert.match(inCode.json.error.message, /set in code/)
  assert.equal((await settings({ custom: { 'posts-export': { formats: ['xml'] } } })).status, 200, 'the formats may change: its names are XML names')
  assert.match((await anon(`${F()}/custom/posts-export.xml?site=main`)).text, /<items>\n {2}<item>\n {4}<id>post1<\/id>/)
  assert.equal((await settings({ custom: { 'posts-export': { title: 'All posts', limit: 5000 } } })).status, 200)
  assert.equal((await call('GET', `/v1/projects/${pid}/feeds`)).json.customFeeds.feeds.find((f: any) => f.name === 'posts-export').title, 'All posts')
  assert.equal((await settings({ custom: { 'posts-export': { enabled: false } } })).status, 200)
  assert.equal((await anon(`${F()}/custom/posts-export.json?site=main`)).json.error.code, 'feed_not_found')
  assert.equal((await settings({ custom: { 'posts-export': null } })).status, 200)
  assert.equal((await anon(`${F()}/custom/posts-export.json?site=main`)).status, 200)
})

test('settings: a new feed is checked against the schema; locked and private types refused; admins only; a dry run previews', async () => {
  const unknown = await settings({ custom: { products: { ...PRODUCTS, fields: [{ name: 'x', path: 'price.cost' }] } } })
  assert.equal(unknown.status, 400)
  assert.equal(unknown.json.error.code, 'invalid_feed_settings')
  assert.equal(unknown.json.error.details.field, 'custom.products.fields[0].path')
  assert.match(unknown.json.error.message, /"cost" is not a field of price\. Fields: amount, currency/)
  assert.match(unknown.json.error.hint, /Paths of product: .*price\.amount/)
  assert.match((await settings({ custom: { products: { type: 'nope', fields: [{ name: 'x', path: '_id' }] } } })).json.error.hint, /Types: .*product/)
  assert.equal((await settings({ custom: { products: { fields: [{ name: 'x', path: '_id' }] } } })).json.error.details.field, 'custom.products.type')
  const locked = await settings({ custom: { memos: { type: 'memo', fields: [{ name: 'x', path: '_id' }] } } })
  assert.equal(locked.status, 409)
  assert.equal(locked.json.error.code, 'feed_locked')
  assert.ok(locked.json.error.hint)
  const priv = await settings({ custom: { vault: { type: 'vault', fields: [{ name: 'x', path: '_id' }] } } })
  assert.equal(priv.status, 409)
  assert.equal(priv.json.error.code, 'feed_private_type')
  const withSecret = await settings({ custom: { products: PRODUCTS } })
  assert.equal(withSecret.status, 400, 'a path into a private type')
  assert.match(withSecret.json.error.message, /private type/)
  const def = { ...PRODUCTS, fields: PRODUCTS.fields.filter((f) => f.name !== 'secretTitle') }
  assert.equal((await settings({ custom: { products: def } }, editorToken)).status, 403, 'admins only')
  assert.equal((await call('GET', `/v1/projects/${pid}/feeds`, { token: null })).status, 401)
  const dry = await settings({ custom: { products: def }, dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  const pv = dry.json.customPreview[0]
  assert.equal(pv.name, 'products')
  assert.equal(pv.total, 12)
  assert.equal(pv.shown, 5)
  assert.equal(pv.items.length, 5)
  assert.match(pv.bodies.xml, /<catalog xmlns:g="http:\/\/base.google.com\/ns\/1.0">/)
  assert.match(pv.bodies.csv, /^id,title,g:price,g:currency,/)
  assert.equal((await anon(`${F()}/custom/products.xml?site=main`)).status, 404, 'a dry run saves nothing')
  const saved = await settings({ custom: { products: def } })
  assert.equal(saved.status, 200, saved.text)
  const v = saved.json.customFeeds.feeds.find((f: any) => f.name === 'products')
  assert.equal(v.source, 'settings')
  assert.deepEqual(v.problems, [])
  assert.equal(v.limit, 1000)
})

test('the three formats: references, images, lists, fixed values, localized fields per language, the formula guard', async () => {
  const xml = await anon(`${F()}/custom/products.xml?site=main`)
  assert.equal(xml.status, 200, xml.text)
  assert.equal(xml.headers.get('content-type'), 'application/xml; charset=utf-8')
  const all = [...xml.text.matchAll(/<product id="([^"]+)">[\s\S]*?<\/product>/g)]
  assert.equal(all.length, 12)
  const p0 = all.find((m) => m[1] === 'prod0')![0]
  assert.match(p0, /<title>Product 0<\/title>/)
  assert.match(p0, /<g:price>10<\/g:price>\n\s*<g:currency>EUR<\/g:currency>/)
  assert.match(p0, /<category>Tools &amp; &lt;More&gt;<\/category>/, 'a reference gives the title, escaped')
  assert.match(p0, /<images>\s*<image>http:\/\/cms.test\/[^<]+<\/image>\s*<image>http:\/\/cms.test\/[^<]+<\/image>\s*<\/images>/, 'absolute image URLs, repeated')
  assert.match(p0, /<tags>\s*<tag>a<\/tag>\s*<tag>b<\/tag>\s*<\/tags>/)
  assert.match(p0, /<brand>Acme<\/brand>/)
  assert.match(p0, /<link>https:\/\/main.test\/shop\/product-0<\/link>/)
  assert.doesNotMatch(all.find((m) => m[1] === 'prod1')![0], /<images/, 'no images: no element')
  const de = await anon(`${F()}/custom/products.json?site=main&lang=de`)
  const d0 = de.json.find((x: any) => x.id === 'prod0')
  assert.equal(d0.title, 'Produkt 0', 'a localized field in the feed\'s language')
  assert.equal(d0.link, 'https://main.test/de/shop/product-0')
  assert.equal(de.json.find((x: any) => x.id === 'prod3').title, null, 'no German value: null')
  assert.equal(d0['g:price'], 10)
  assert.deepEqual(d0.images.image.length, 2)
  const csv = await anon(`${F()}/custom/products.csv?site=main`)
  assert.equal(csv.headers.get('content-disposition'), 'inline; filename="products.csv"')
  const row3 = csv.text.split('\r\n').find((l) => l.startsWith('prod3,'))!
  assert.match(row3, /^prod3,"'=HYPERLINK\(""http:\/\/evil""\)",13,EUR,Tools & <More>,,a\|b,Acme,https:\/\/main.test\/shop\/product-3$/)
  // A document per language: each language's own documents.
  assert.equal((await settings({ custom: { pages: { type: 'page', formats: ['json'], fields: [{ name: 'title', path: 'title' }, { name: 'lang', path: '_lang' }] } } })).status, 200)
  assert.deepEqual((await anon(`${F()}/custom/pages.json?site=main`)).json, [{ title: 'Page EN', lang: 'en' }])
  assert.deepEqual((await anon(`${F()}/custom/pages.json?site=main&lang=de`)).json, [{ title: 'Seite DE', lang: 'de' }])
})

test('cached: ETag, Last-Modified, 304 and Cache-Tag; one render per change; a publish makes a new one', async () => {
  const path = `${F()}/custom/products.csv?site=main`
  const r = await anon(path)
  const etag = r.headers.get('etag')!
  const lm = r.headers.get('last-modified')!
  assert.ok(etag && lm)
  assert.equal(r.headers.get('cache-control')?.startsWith('public'), true)
  assert.ok((r.headers.get('cache-tag') ?? '').split(',').includes(`separe:${pid}:feeds`))
  assert.ok((r.headers.get('cache-tag') ?? '').split(',').includes(typeTag(pid, 'product')))
  assert.match(r.headers.get('link') ?? '', /<https:\/\/main.test\/feeds\/products.csv>; rel="self"/)
  assert.equal((await anon(path, { 'if-none-match': etag })).status, 304)
  assert.equal((await anon(path, { 'if-modified-since': lm })).status, 304)
  const before = customFeeds(app).memo.stats()
  assert.equal((await anon(path)).text, r.text)
  assert.equal(customFeeds(app).memo.stats().misses, before.misses, 'served from the memo')
  assert.equal((await act(publish('prod12', { _type: 'product', title: { en: 'Product 12' }, sku: 'SKU-12', slug: { current: 'product-12' } }))).status, 200)
  const after = await anon(path, { 'if-none-match': etag })
  assert.equal(after.status, 200)
  assert.match(after.text, /^prod12,Product 12,/m)
  assert.notEqual(after.headers.get('etag'), etag)
})

test('the website path, per-site switches, served from Separe, the listing, a private dataset', async () => {
  const at = await anon(`${F()}/at/feeds/products.csv?site=main`)
  assert.equal(at.status, 200, at.text)
  assert.equal(at.headers.get('content-type'), 'text/csv; charset=utf-8')
  const atDe = await anon(`${F()}/feed?path=${encodeURIComponent('/de/feeds/products.json')}&site=main`)
  assert.equal(atDe.json.find((x: any) => x.id === 'prod0').title, 'Produkt 0')
  assert.equal((await anon(`${F()}/at/feeds/nothing.csv?site=main`)).json.error.code, 'feed_not_found')
  assert.equal((await anon(`${F()}/custom/nothing.csv?site=main`)).json.error.code, 'feed_not_found')
  assert.equal((await anon(`${F()}/custom/products.pdf?site=main`)).status, 404)
  const listing = await anon(`${F()}?site=main&lang=en`)
  assert.deepEqual(listing.json.custom.map((f: any) => f.key).sort(), ['custom:pages:en', 'custom:posts-export:en', 'custom:products:en'])
  assert.equal(listing.json.custom.find((f: any) => f.name === 'products').urls.csv.type, 'text/csv')
  assert.equal((await anon(`${F()}?site=main&path=/shop/product-1`)).json.custom, undefined, 'autodiscovery never lists custom feeds')
  // Per site: off for main.
  assert.equal((await settings({ sites: [{ site: 'main', custom: { products: { enabled: false } } }] })).status, 200)
  assert.equal((await anon(`${F()}/custom/products.csv?site=main`)).status, 404)
  assert.equal((await settings({ sites: [{ site: 'main', custom: { nothing: { enabled: true } } }] })).json.error.code, 'invalid_feed_settings')
  assert.equal((await settings({ sites: [{ site: 'main', servedFrom: 'separe' }] })).status, 200)
  const self = await anon(`${F()}/custom/products.xml?site=main`)
  assert.match(self.headers.get('link') ?? '', new RegExp(`<http://cms.test/p/${pid}/v1/feeds/production/custom/products.xml\\?site=main&lang=en>; rel="self"`))
  assert.equal((await settings({ sites: null })).status, 200)
  // A private dataset needs a token with content:read.
  assert.equal((await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'internal', visibility: 'private' } })).status < 300, true)
  assert.equal((await act(publish('i1', { _type: 'product', title: { en: 'Internal' }, sku: 'I', slug: { current: 'internal' } }), 'internal')).status, 200)
  assert.equal((await anon(`${F('internal')}/custom/products.csv?site=main`)).status, 404) // TES-743: like a missing dataset
  const priv = await call('GET', `${F('internal')}/custom/products.csv?site=main`, { token: readToken })
  assert.equal(priv.status, 200, priv.text)
  assert.match(priv.text, /Internal/)
  assert.equal(priv.headers.get('cache-control'), 'private, no-store')
})

test('the schema locks the type later: the feed goes off, and its own change is refused (409 feed_locked)', async () => {
  const locked = { types: SCHEMA.types.map((t) => (t.name === 'product' ? { ...t, options: { feed: false } } : t)) }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: locked } })).status, 200)
  assert.equal((await anon(`${F()}/custom/products.csv?site=main`)).status, 404)
  const v = (await call('GET', `/v1/projects/${pid}/feeds`)).json.customFeeds.feeds.find((f: any) => f.name === 'products')
  assert.equal(v.unavailable, 'locked')
  assert.match(v.reason, /options.feed: false/)
  assert.equal((await settings({ custom: { products: { title: 'Again' } } })).json.error.code, 'feed_locked')
  assert.equal((await settings({ terms: true })).status, 200, 'other changes still save')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
  // A removed field: the settings' feed keeps working with that value empty, and says so.
  const fewer = { types: SCHEMA.types.map((t) => (t.name === 'product' ? { ...t, fields: t.fields!.filter((f: any) => f.name !== 'tags') } : t)) }
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: fewer } })).status, 200)
  const p = (await call('GET', `/v1/projects/${pid}/feeds`)).json.customFeeds.feeds.find((f: any) => f.name === 'products')
  assert.match(p.problems[0].message, /"tags" is not a field of product/)
  assert.equal((await anon(`${F()}/custom/products.json?site=main`)).json[0].tags.tag, null, 'the removed field is empty')
  assert.equal((await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: SCHEMA } })).status, 200)
})

test('WebSub: a publish pings the custom feeds of the type too', async () => {
  const sent: string[] = []
  const pinger = websub(app)
  pinger.send = async (_hub, topic) => { sent.push(topic); return { status: 202 } }
  assert.equal((await settings({ hub: 'https://93.184.215.14/hub' })).status, 200)
  assert.equal((await act(publish('prod13', { _type: 'product', title: { en: 'Product 13' }, sku: 'SKU-13', slug: { current: 'product-13' } }))).status, 200)
  await new Promise((res) => setImmediate(res))
  await new Promise((res) => setTimeout(res, 20))
  await pinger.drain()
  for (const t of ['https://main.test/feeds/products.xml', 'https://main.test/feeds/products.json', 'https://main.test/feeds/products.csv', 'https://main.test/de/feeds/products.csv']) assert.ok(sent.includes(t), t)
  assert.ok(!sent.some((t) => t.includes('posts-export')), 'only the feeds of the changed type')
  assert.equal((await settings({ hub: null })).status, 200)
})

test('MCP: update_settings section "feeds" with custom (dry-run preview, refusals with hints)', async () => {
  const adminToken = app.admin.createToken({ projectId: pid, label: 'mcp-admin', permissions: ['admin'] }).secret
  const rpc = async (method: string, params?: unknown) => (await call('POST', '/mcp?toolsets=all', { token: adminToken, body: { jsonrpc: '2.0', id: 1, method, ...(params ? { params } : {}) } })).json.result
  const tool = async (name: string, args: unknown = {}) => {
    const r = await rpc('tools/call', { name, arguments: args })
    return { isError: !!r.isError, out: r.structuredContent ?? JSON.parse(r.content[0].text) }
  }
  assert.match(JSON.stringify((await tool('get_settings', { section: 'feeds', about: true })).out), /custom/)
  const read = await tool('get_settings', { section: 'feeds' })
  assert.ok(read.out.customFeeds.feeds.some((f: any) => f.name === 'products'))
  const dry = await tool('update_settings', { section: 'feeds', value: { custom: { cats: { type: 'category', fields: [{ name: 'name', path: 'title' }, { name: 'slug', path: 'slug.current' }] } } }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.out))
  assert.deepEqual(dry.out.customPreview?.[0]?.items ?? dry.out.preview?.customPreview?.[0]?.items, [{ name: 'Tools & <More>', slug: 'tools' }])
  const locked = await tool('update_settings', { section: 'feeds', value: { custom: { memos: { type: 'memo', fields: [{ name: 'x', path: '_id' }] } } } })
  assert.equal(locked.isError, true)
  assert.equal(locked.out.error.code, 'feed_locked')
  const bad = await tool('update_settings', { section: 'feeds', value: { custom: { cats: { type: 'category', fields: [{ name: 'x', path: 'nme' }] } } } })
  assert.equal(bad.out.error.code, 'invalid_feed_settings')
  assert.match(bad.out.error.hint, /Paths of category/)
})

test('SDK: feeds.fetch and feeds.custom; the Next helper answers a website path', async () => {
  const { createClient } = await import('../sdk/index.js')
  const { createRouteHelpers } = await import('../sdk/next/index.js')
  const fetch = (async (url: string, init?: RequestInit) => http.request(String(url), { method: init?.method, headers: init?.headers as Record<string, string> })) as typeof globalThis.fetch
  const client = createClient({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production', fetch } as any)
  const rows = await client.feeds.custom<{ id: string; title: string | null }>('products', { site: 'main', lang: 'de' })
  assert.equal(rows.find((x) => x.id === 'prod0')?.title, 'Produkt 0')
  const r = await client.feeds.fetch({ site: 'main', custom: 'products', format: 'csv' })
  assert.equal(r.contentType, 'text/csv; charset=utf-8')
  assert.equal((await client.feeds.fetch({ site: 'main', custom: 'products', format: 'csv', ifNoneMatch: r.etag! })).status, 304)
  assert.ok((await client.feeds.list({ site: 'main' })).custom?.some((f) => f.name === 'products'))
  const h = createRouteHelpers({ client } as any)
  const res = await h.separeFeed({ path: '/feeds/products.xml', site: 'main' })
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'application/xml; charset=utf-8')
  assert.equal((await h.separeFeed({ path: '/feeds/nothing.xml', site: 'main' })).status, 404)
})
