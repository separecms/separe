// 0.43 (TES-413): the featured image of a document type. Covers meta-validation of the option (true, a field name, the
// object form), the expanded schema (the built-in field, required/title on a named field, the normalized `{ field }`),
// schema diff kinds, the digest flag and MCP description, the SDK's defineType, the HTTP schema deploy and document
// validation with the denial path, and the SEO plugin: the share image order (seo.ogImage → featured → name heuristics),
// its source label and the analysis naming where the share image comes from.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { expandSchema } from '../src/schema/fields/index.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { featuredImageField, featuredImageOption } from '../src/schema/featured.ts'
import { defineType } from '../sdk/schema.js'
import type { SchemaDefinition, TypeDef } from '../src/schema/types.ts'

const lib = (f: string) => import(`../plugins/seo/studio/lib/${f}` as string)
const { resolvePage, imageRefs, featuredImageField: seoFeatured } = await lib('meta.js')
const { analyze, shareImageSource } = await lib('analyze.js')
const { extract } = await lib('extract.js')
const { sourceLabel } = await lib('site.js')

const image = (name: string, extra: Record<string, unknown> = {}) => ({ name, type: 'image', options: { hotspot: true }, ...extra })
const doc = (t: Partial<TypeDef> & { name: string }): TypeDef => ({ type: 'document', fields: [{ name: 'title', type: 'string' }], ...t } as TypeDef)
const issues = (t: unknown) => checkSchema({ types: [t] }).map((i) => `${i.path}: ${i.message}`)

// ------------------------------------------------------------------------------------------------ meta-validation

test('meta: true, a field name and the object form pass', () => {
  assert.deepEqual(issues(doc({ name: 'page', featuredImage: true })), [])
  assert.deepEqual(issues(doc({ name: 'post', featuredImage: 'mainImage', fields: [{ name: 'title', type: 'string' }, image('mainImage')] })), [])
  assert.deepEqual(issues(doc({ name: 'post', featuredImage: { field: 'mainImage', required: true, title: 'Cover' }, fields: [image('mainImage')] })), [])
  assert.deepEqual(issues(doc({ name: 'page', featuredImage: { required: true, title: 'Hero image' } })), [])
  assert.deepEqual(issues(doc({ name: 'page', featuredImage: false })), [])
  // A tree type and a taxonomy can have one too (their built-in fields stay).
  assert.deepEqual(issues(doc({ name: 'kb', tree: { maxDepth: 3 }, featuredImage: true })), [])
})

test('meta: missing, non-image and localized fields, bad shapes, object types and the built-in name are refused', () => {
  const fields = [{ name: 'title', type: 'string' }, image('mainImage'), image('loc', { localized: true })]
  const missing = issues(doc({ name: 'a', featuredImage: 'cover', fields }))
  assert.equal(missing.length, 1)
  assert.match(missing[0], /^types\[0\]\.featuredImage: featuredImage names "cover", which is not a top-level field of this type\. Image fields of this type: mainImage$/)
  assert.match(issues(doc({ name: 'a', featuredImage: 'title', fields }))[0], /must name an image field; "title" is a string field/)
  assert.match(issues(doc({ name: 'a', featuredImage: { field: 'loc' }, fields }))[0], /^types\[0\]\.featuredImage\.field: featuredImage cannot be a localized field/)
  assert.match(issues(doc({ name: 'a', featuredImage: 'x' }))[0], /Use featuredImage: true for a built-in image field/)
  assert.match(issues(doc({ name: 'a', featuredImage: 3 as never }))[0], /featuredImage must be true, the name of a top-level image field/)
  assert.match(issues(doc({ name: 'a', featuredImage: '' }))[0], /featuredImage must be true/)
  const keys = issues(doc({ name: 'a', featuredImage: { field: 7, required: 'yes', title: '', hotspot: true } as never }))
  assert.deepEqual(keys.map((k) => k.split(':')[0]).sort(), ['types[0].featuredImage.field', 'types[0].featuredImage.hotspot', 'types[0].featuredImage.required', 'types[0].featuredImage.title'])
  assert.match(issues({ name: 'o', type: 'object', featuredImage: true, fields: [{ name: 'x', type: 'string' }] })[0], /featuredImage applies to document types only/)
  // featuredImage: true adds a field named featuredImage: an own field with that name is a conflict.
  const clash = issues(doc({ name: 'a', featuredImage: true, fields: [image('featuredImage')] }))
  assert.equal(clash.length, 1)
  assert.match(clash[0], /^types\[0\]\.fields\[0\]\.name: featuredImage: true adds a built-in image field named "featuredImage".*featuredImage: "featuredImage"$/)
})

// ------------------------------------------------------------------------------------------------ expansion, diff

test('expand: the built-in field (hotspot, alt) and the option normalized to { field }', () => {
  const x = expandSchema({ types: [doc({ name: 'page', tree: {}, featuredImage: { required: true, title: 'Hero image' } })] }).types[0]
  assert.deepEqual(x.featuredImage, { field: 'featuredImage' })
  const f = x.fields.find((y) => y.name === 'featuredImage')!
  assert.equal(f.type, 'image')
  assert.equal(f.title, 'Hero image')
  assert.deepEqual(f.options, { hotspot: true })
  assert.deepEqual(f.fields?.map((y) => y.name), ['alt'])
  assert.deepEqual(f.validation, { required: true })
  assert.ok(x.fields.some((y) => y.name === 'parent'), 'the tree keeps its parent')
  assert.equal(featuredImageField(x), 'featuredImage')
  // Expanding an expanded type again changes nothing (diff and typegen may expand twice).
  const once = expandSchema({ types: [doc({ name: 'note', featuredImage: true })] }).types[0]
  assert.deepEqual(expandSchema({ types: [once] }).types[0], once)
  // A named field keeps its own definition; required and title are added to it (once).
  const post = expandSchema({ types: [doc({ name: 'post', featuredImage: { field: 'mainImage', required: true, title: 'Cover' }, fields: [image('mainImage', { validation: { required: true } })] })] }).types[0]
  assert.deepEqual(post.featuredImage, { field: 'mainImage' })
  assert.equal(post.fields.length, 1)
  assert.equal(post.fields[0].title, 'Cover')
  assert.deepEqual(post.fields[0].validation, { required: true }, 'already required: no second rule')
  assert.equal(featuredImageField(doc({ name: 'p', featuredImage: 'nope' })), null, 'a field that is not there is no featured image')
  assert.deepEqual(featuredImageOption(doc({ name: 'p', featuredImage: 'mainImage' })), { field: 'mainImage', builtIn: false, required: false })
})

test('diff: enabling, disabling and changing the featured image; the built-in field is field_added / field_removed', () => {
  const base: SchemaDefinition = { types: [doc({ name: 'page', fields: [{ name: 'title', type: 'string' }, image('cover')] })] }
  const on: SchemaDefinition = { types: [{ ...base.types[0], featuredImage: true }] }
  const named: SchemaDefinition = { types: [{ ...base.types[0], featuredImage: 'cover' }] }
  const kinds = (a: SchemaDefinition, b: SchemaDefinition) => diffSchemas(a, b).map((c) => `${c.kind}${c.breaking ? '!' : ''} ${c.path}`)
  assert.deepEqual(kinds(base, on), ['featured_image_enabled page', 'field_added page.featuredImage'])
  assert.deepEqual(kinds(on, base), ['featured_image_disabled page', 'field_removed page.featuredImage'])
  assert.deepEqual(kinds(on, named), ['featured_image_changed page', 'field_removed page.featuredImage'])
  assert.deepEqual(kinds(base, named), ['featured_image_enabled page'])
  // required on the featured image is a required rule like any other (breaking when documents lack it).
  assert.ok(kinds(named, { types: [{ ...base.types[0], featuredImage: { field: 'cover', required: true } }] }).includes('field_required_added! page.cover'))
})

test('SDK: defineType accepts the option and rejects wrong shapes', () => {
  assert.equal(defineType({ name: 'page', type: 'document', featuredImage: true }).featuredImage, true)
  assert.equal(defineType({ name: 'post', type: 'document', featuredImage: 'mainImage', fields: [] }).featuredImage, 'mainImage')
  assert.throws(() => defineType({ name: 'x', type: 'object', featuredImage: true } as never), /"featuredImage" needs a document type/)
  assert.throws(() => defineType({ name: 'x', type: 'document', featuredImage: 3 } as never), /"featuredImage" must be true, an image field name/)
})

// ------------------------------------------------------------------------------------------------ HTTP, MCP

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
let rpc = 0
async function mcp(token: string, method: string, params: unknown) {
  return (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++rpc, method, params } })).json
}

test('HTTP: deploy, the resolved schema, document validation (required) and the denial path', async () => {
  const types = [
    { name: 'page', type: 'document', featuredImage: { required: true }, fields: [{ name: 'title', type: 'string' }] },
    { name: 'post', type: 'document', featuredImage: 'mainImage', fields: [{ name: 'title', type: 'string' }, image('mainImage')] },
  ]
  const reader = await h.token(['content:read'])
  const denied = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { token: reader, body: { schema: { types } } })
  assert.equal(denied.status, 403, 'a read token cannot deploy a schema')
  const bad = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ ...types[1], featuredImage: 'cover' }] } } })
  assert.equal(bad.status, 422)
  assert.equal(bad.json.error.code, 'invalid_schema')
  assert.equal(bad.json.error.details[0].path, 'types[0].featuredImage')
  const r = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types } } })
  assert.equal(r.status, 200, r.text)
  const s = (await h.call('GET', `/v1/projects/${h.pid}/schema`)).json
  assert.equal(s.schema.types[0].featuredImage.required, true, 'stored as written')
  const page = s.resolved.types.find((t: TypeDef) => t.name === 'page')
  assert.deepEqual(page.featuredImage, { field: 'featuredImage' })
  assert.equal(page.fields.find((f: { name: string }) => f.name === 'featuredImage').type, 'image')

  // Required: publishing a page without it fails at featuredImage; with an uploaded image it publishes.
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'drafts.about', _type: 'page', title: 'About' } }] } })).status, 200)
  const fail = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'about' }] } })
  assert.equal(fail.status, 422, fail.text)
  assert.ok(JSON.stringify(fail.json).includes('featuredImage'), fail.text)
  const png = await sharp({ create: { width: 1200, height: 630, channels: 3, background: '#2b3fd8' } }).png().toBuffer()
  const up = await h.call('POST', `${P}/assets/images/production?filename=about.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
  assert.equal(up.status, 201, up.text)
  const value = { _type: 'image', asset: { _type: 'reference', _ref: up.json.document._id }, alt: 'Cobalt' }
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ patch: { id: 'drafts.about', set: { featuredImage: value } } }] } })).status, 200)
  const ok = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.publish', publishedId: 'about' }] } })
  assert.equal(ok.status, 200, ok.text)
  const got = (await h.call('POST', `${P}/data/query/production`, { body: { query: '*[_id == "about"][0].featuredImage.alt', perspective: 'published' } })).json.result
  assert.equal(got, 'Cobalt', 'GROQ reads the field as usual')
})

test('MCP: get_schema shows the flag and the rule; upsert_type describes and accepts the option (live schema)', async () => {
  const admin = await h.token(['admin'])
  // 0.121 (SIZE-1): the full digest is get_schema (the instructions carry the short model).
  const digest = (await mcp(admin, 'tools/call', { name: 'get_schema', arguments: {} })).result.content[0].text
  assert.match(digest, /page.*\[featured image: featuredImage\]/)
  assert.match(digest, /post.*\[featured image: mainImage\]/)
  assert.match(digest, /\[featured image: f\] is the document's presentation image/)
  const list = await mcp(admin, 'tools/list', {})
  assert.match(list.result.tools.find((t: { name: string }) => t.name === 'upsert_type').inputSchema.properties.definition.description, /format: "guide"/)
  assert.match((await mcp(admin, 'tools/call', { name: 'get_schema', arguments: { format: 'guide' } })).result.content[0].text, /featuredImage: true adds a built-in image field/)
  assert.equal((await h.call('PUT', `/v1/projects/${h.pid}/schema/owner`, { body: { owner: 'live' } })).status, 200)
  const call = await mcp(admin, 'tools/call', { name: 'upsert_type', arguments: { definition: { name: 'event', type: 'document', featuredImage: { title: 'Poster' }, fields: [{ name: 'title', type: 'string' }] } } })
  assert.ok(!call.result.isError, call.result.content[0].text)
  assert.match(call.result.content[0].text, /type_added/)
  const got = await mcp(admin, 'tools/call', { name: 'get_schema', arguments: { type: 'event' } })
  assert.deepEqual(JSON.parse(got.result.content[0].text).featuredImage, { field: 'featuredImage' })
  const off = await mcp(admin, 'tools/call', { name: 'upsert_type', arguments: { definition: { name: 'event', type: 'document', fields: [{ name: 'title', type: 'string' }] } } })
  assert.match(off.result.content[0].text, /featured_image_disabled/)
  const writer = await h.token(['content:read', 'content:write'])
  const denied = await mcp(writer, 'tools/call', { name: 'upsert_type', arguments: { definition: { name: 'event2', type: 'document', featuredImage: true, fields: [] } } })
  assert.ok(denied.error || denied.result.isError, 'a content writer cannot change the schema')
})

// ------------------------------------------------------------------------------------------------ SEO

const asset = (n: string) => `image-${n.repeat(40).slice(0, 40)}-1200x630-jpg`
const img = (n: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: asset(n) } })
const assets = { [asset('a')]: { url: 'https://cdn.test/a.jpg', width: 1200, height: 630 }, [asset('b')]: { url: 'https://cdn.test/b.jpg', width: 1200, height: 630 }, [asset('c')]: { url: 'https://cdn.test/c.jpg', width: 1200, height: 630 } }

test('SEO: the share image is seo.ogImage, then the featured image, then a main image by name', () => {
  const base = { kind: 'document', settings: {}, locale: 'en', assets }
  const all = { _id: 'p', _type: 'page', title: 'About', heroImage: img('a'), cover: img('b'), seo: { ogImage: img('c') } }
  const pick = (d: object, featuredImage?: string) => { const m = resolvePage({ ...base, doc: d, featuredImage }); return [m.openGraph.images[0]?.url, m.sources.ogImage] }
  assert.deepEqual(pick(all, 'cover'), ['https://cdn.test/c.jpg', { level: 'document', field: 'seo.ogImage' }])
  const noSeo = { ...all, seo: {} }
  assert.deepEqual(pick(noSeo, 'cover'), ['https://cdn.test/b.jpg', { level: 'document', field: 'cover', featured: true }], 'the featured image wins over the heuristics')
  assert.deepEqual(pick(noSeo), ['https://cdn.test/b.jpg', { level: 'document', field: 'cover' }], 'without it, the name heuristics (cover before heroImage)')
  assert.deepEqual(pick({ ...noSeo, cover: undefined }, 'cover'), ['https://cdn.test/a.jpg', { level: 'document', field: 'heroImage' }], 'an empty featured image falls through')
  assert.equal(resolvePage({ ...base, doc: noSeo, featuredImage: 'cover' }).twitter.images[0], 'https://cdn.test/b.jpg')
  assert.equal(sourceLabel({ level: 'document', field: 'featuredImage', featured: true }), 'This page › Featured image')
  assert.equal(sourceLabel({ level: 'document', field: 'mainImage', featured: true }), 'This page › Featured image (Main image)')
  // imageRefs loads the featured image even under a name the heuristics do not know.
  assert.deepEqual(imageRefs({ _id: 'x', _type: 'page', poster: img('a') }, 'seo', 'poster'), [asset('a')])
  assert.deepEqual(imageRefs({ _id: 'x', _type: 'page', poster: img('a') }, 'seo'), [])
  assert.equal(seoFeatured({ type: 'document', featuredImage: { field: 'featuredImage' }, fields: [image('featuredImage')] }), 'featuredImage')
  assert.equal(seoFeatured({ type: 'document', featuredImage: 'cover', fields: [{ name: 'cover', type: 'string' }] }), null)
})

test('SEO: the analysis names where the share image comes from; no suggestion to copy a featured image', () => {
  const check = (d: object, ctx: object = {}) => analyze(d, { options: {}, ...ctx }).checks.find((c: { id: string }) => c.id === 'social-image')
  const page = { _id: 'p', _type: 'page', title: 'About', poster: img('a'), mainImage: img('b'), body: [{ _type: 'block', children: [{ _type: 'span', text: 'Text.' }] }] }
  assert.deepEqual([check(page, { featuredImage: 'poster' }).status, check(page, { featuredImage: 'poster' }).source], ['good', 'featured'])
  assert.match(check(page, { featuredImage: 'poster' }).message, /The featured image \(poster\) is the share image/)
  assert.equal(check({ ...page, poster: undefined }, { featuredImage: 'poster' }).source, 'main')
  assert.equal(check({ ...page, seo: { ogImage: img('c') } }, { featuredImage: 'poster' }).source, 'seo')
  const none = check({ _id: 'p', _type: 'page', title: 'About' }, { featuredImage: 'poster' })
  assert.deepEqual([none.status, none.path], ['improve', 'poster'], 'the fix points at the featured image')
  assert.match(none.fix, /Set the featured image/)
  const suggestions = (d: object, featuredImage?: string) => analyze(d, { options: {}, featuredImage }).suggestions.filter((s: { path: string }) => s.path.endsWith('.ogImage'))
  const withFeatured = { _id: 'p', _type: 'page', title: 'About', featuredImage: img('a') }
  assert.equal(suggestions(withFeatured, 'featuredImage').length, 0)
  assert.equal(suggestions(withFeatured).length, 1, 'without the type option the name heuristics still suggest it')
  const x = extract(page, { seoField: 'seo' })
  assert.equal(shareImageSource(x, x.images, {}).source, 'main')
})
