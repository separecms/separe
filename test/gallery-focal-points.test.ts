// TES-685: a focal point (hotspot) and crop for each image of a gallery, an option of the `gallery` field like the
// image field's: the schema option, value checks, the field-type catalogue and agent hint, the schema diff, typegen and
// JSON Schema, and delivery (the SDK's image builder and serializers, separe::imageUrl, feeds) with a gallery image.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { diffSchemas } from '../src/schema/diff.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { getFieldType, describeFieldTypeDef } from '../src/schema/fields/index.ts'
import { runQuery, viewFromDocs, type Doc } from '../src/query/index.ts'
import { imageOf } from '../src/feeds/build.ts'
import { createImageUrlBuilder } from '../sdk/image.js'
import { galleryToHTML, galleryToMarkdown } from '../sdk/portable-text-blocks.js'
import type { SchemaDefinition } from '../src/schema/types.ts'

const schema = (hotspot?: boolean): SchemaDefinition => ({ types: [{
  name: 'story', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'photos', type: 'gallery', ...(hotspot === undefined ? {} : { options: { hotspot } }) },
    { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'gallery', ...(hotspot === undefined ? {} : { options: { hotspot } }) }] },
  ],
}] })

const REF = 'image-abc-1000x500-jpg'
const item = (key: string, extra: Record<string, unknown> = {}) => ({ _type: 'image', _key: key, asset: { _type: 'reference', _ref: REF }, ...extra })
const HOTSPOT = { x: 0.8, y: 0.3, width: 0.3, height: 0.3 }
const CROP = { top: 0, bottom: 0.2, left: 0.1, right: 0 }

test('schema: options.hotspot on a gallery field and a gallery block is a boolean; off by default', () => {
  assert.deepEqual(checkSchema(schema(true)), [])
  assert.deepEqual(checkSchema(schema()), [])
  const bad = checkSchema({ types: [{ name: 'x', type: 'document', fields: [
    { name: 'g', type: 'gallery', options: { hotspot: 'yes' } },
    { name: 'b', type: 'array', of: [{ type: 'block' }, { type: 'gallery', options: { hotspot: 1 } }] },
  ] }] } as never)
  assert.ok(bad.some((i) => i.path === 'types[0].fields[0].options.hotspot'), JSON.stringify(bad))
  assert.ok(bad.some((i) => i.path.startsWith('types[0].fields[1].of[1]') && i.path.endsWith('options.hotspot')), JSON.stringify(bad))
  // The field-type catalogue (get_schema { format: "field-types" }): the switch has no default (off), and the value shape names hotspot and crop.
  const d = describeFieldTypeDef(getFieldType('gallery')!)
  const opt = (d.optionsSchema as { properties: Record<string, { type: string; default?: unknown }> }).properties.hotspot
  assert.equal(opt.type, 'boolean')
  assert.equal(opt.default, undefined, 'off unless the gallery turns it on')
  assert.match(d.description, /hotspot\?, crop\?/)
  assert.match(d.description, /options\.hotspot: true/)
})

test('values: a gallery image keeps a valid hotspot and crop, on a field and in a Portable Text gallery', () => {
  const { write } = setup(schema(true))
  const r = write('story', { title: 'S', photos: { images: [item('a', { hotspot: HOTSPOT, crop: CROP }), item('b', { hotspot: { x: 0, y: 1 } })] },
    body: [{ _type: 'gallery', _key: 'g1', images: [item('c', { hotspot: HOTSPOT })] }] })
  assert.deepEqual(r.doc.photos.images[0].hotspot, HOTSPOT)
  assert.deepEqual(r.doc.photos.images[0].crop, CROP)
  assert.deepEqual(r.doc.body[0].images[0].hotspot, HOTSPOT)
  const focal = [...r.codes, ...r.warn].filter((c) => c.includes('hotspot') || c.includes('crop') || c.includes('focal'))
  assert.deepEqual(focal, [], 'no issues for valid focal points (width and height may be left out)')
})

test('values: out-of-range or malformed focal points and crops are errors with a code and a hint', () => {
  const { write } = setup(schema(true))
  const r = write('story', { title: 'S', photos: { images: [
    item('a', { hotspot: { x: 1.2, y: -0.1, width: 0, height: 0.5 } }),
    item('b', { crop: { top: 0.6, bottom: 0.5, left: 0, right: 0 } }),
    item('c', { hotspot: 'middle', crop: { left: 'x' } }),
  ] }, body: [{ _type: 'gallery', _key: 'g1', images: [item('d', { hotspot: { x: 2, y: 0.5 } })] }] })
  for (const want of [
    'photos.images[0].hotspot.x:invalid_hotspot_crop', 'photos.images[0].hotspot.y:invalid_hotspot_crop', 'photos.images[0].hotspot.width:invalid_hotspot_crop',
    'photos.images[1].crop:invalid_hotspot_crop', 'photos.images[2].hotspot:invalid_hotspot_crop', 'photos.images[2].crop.left:invalid_hotspot_crop',
    'body[0].images[0].hotspot.x:invalid_hotspot_crop',
  ]) assert.ok(r.codes.includes(want), `${want} in ${r.codes.join()}`)
  assert.equal(r.codes.some((c) => c === 'photos.images[0].hotspot.height:invalid_hotspot_crop'), false)
  const issue = r.errors.find((e) => e.code === 'invalid_hotspot_crop')!
  assert.match(issue.hint ?? '', /fractions of the image from 0 to 1/)
})

test('values: with the option off (the default) focal points are kept and checked the same way; nothing else changes', () => {
  for (const s of [schema(), schema(false)]) {
    const { write } = setup(s)
    const ok = write('story', { title: 'S', photos: [item('a', { hotspot: HOTSPOT, crop: CROP }), item('b')] })
    assert.deepEqual(ok.doc.photos.images[0].hotspot, HOTSPOT, 'kept when the option is off')
    assert.equal(ok.doc.photos.images[1].hotspot, undefined)
    assert.equal([...ok.codes, ...ok.warn].some((c) => /hotspot|crop|focal/.test(c)), false, [...ok.codes, ...ok.warn].join())
    assert.ok(write('story', { title: 'S', photos: [item('a', { hotspot: { x: 3, y: 0 } })] }).codes.includes('photos.images[0].hotspot.x:invalid_hotspot_crop'))
  }
})

test('agents: the gallery\'s value hint names hotspot and crop and the patch path when the option is on', () => {
  const t = getFieldType('gallery')!
  const on = t.agentHint({ name: 'photos', type: 'gallery', options: { hotspot: true } })
  assert.match(on, /"hotspot":\{"x","y","width","height"\}/)
  assert.match(on, /"crop":\{"top","bottom","left","right"\}/)
  assert.match(on, /edit_document set \{"<field>\.images\[_key==\\"<key>\\"\]\.hotspot"/)
  assert.doesNotMatch(t.agentHint({ name: 'photos', type: 'gallery' }), /hotspot/, 'unchanged without the option')
})

test('schema diff: turning focal points on or off is a non-breaking setting change', () => {
  for (const [a, b] of [[schema(), schema(true)], [schema(true), schema()], [schema(true), schema(false)]] as const) {
    const changes = diffSchemas(a, b)
    assert.ok(changes.length > 0, 'the change is deployed, not "No changes"')
    assert.ok(changes.every((c) => !c.breaking), JSON.stringify(changes))
    assert.ok(changes.some((c) => c.kind === 'field_settings_changed' && c.path === 'story.photos'), JSON.stringify(changes))
  }
})

test('typegen and JSON Schema: gallery images carry hotspot and crop (the image shapes)', () => {
  const ts = generateTypes(schema(true), ['en'])
  assert.match(ts, /export interface SepareGallery<TImage = \{\}> \{ _type\?: "gallery"; images\?: Array<SepareImage & /)
  assert.match(ts, /export interface SepareImage \{[^}]*crop\?: ImageCrop; hotspot\?: ImageHotspot/)
  const js = schemaJsonSchema(schema(true), { locales: ['en'] }) as any
  assert.deepEqual(js.$defs['separe.gallery'].properties.images.items.allOf[0], { $ref: '#/$defs/separe.image' })
  assert.deepEqual(Object.keys(js.$defs['separe.image'].properties.hotspot.properties), ['x', 'y', 'width', 'height'])
  assert.deepEqual(Object.keys(js.$defs['separe.image'].properties.crop.properties), ['top', 'bottom', 'left', 'right'])
})

// ---------------------------------------------------------------------------------------------- delivery

const BASE = 'https://cms.test/images/p1/production/abc-1000x500.jpg'
const b = createImageUrlBuilder({ apiHost: 'https://cms.test', projectId: 'p1', dataset: 'production' })

test('separe/image: a gallery image is an image source; its hotspot and crop decide the cut', () => {
  const g = item('a', { caption: 'Hall', hotspot: HOTSPOT, crop: CROP })
  const image = { _type: 'image', asset: g.asset, hotspot: HOTSPOT, crop: CROP }
  const url = b.image(g).width(100).height(100).fit('crop').url()
  assert.equal(url, b.image(image).width(100).height(100).fit('crop').url(), 'the same URL as the image value')
  // The crop leaves 900 × 400 from (100, 0); a square around x = 0.8 is pushed to the right edge of the crop.
  assert.equal(url, `${BASE}?rect=600,0,400,400&w=100&h=100&fit=crop`)
  // Without its own, the dereferenced asset's default applies (TES-230), as for any image.
  const inherited = b.image({ _key: 'b', asset: { _id: REF, url: BASE, hotspot: { x: 0.1, y: 0.5, width: 0.2, height: 0.2 } } }).width(100).height(100).fit('crop').url()
  assert.equal(inherited, `${BASE}?rect=0,0,500,500&w=100&h=100&fit=crop`)
})

test('separe/portable-text-blocks: gallery HTML and Markdown use each image\'s crop', () => {
  const gallery = { _type: 'gallery', images: [item('a', { alt: 'Hall', crop: CROP }), item('b', { alt: 'Whole' })] }
  const html = galleryToHTML(gallery, { image: { apiHost: 'https://cms.test', projectId: 'p1', dataset: 'production' }, width: 600 })
  assert.match(html, /src="https:\/\/cms\.test\/images\/p1\/production\/abc-1000x500\.jpg\?rect=100,0,900,400&amp;w=600&amp;fit=max&amp;auto=format"/)
  assert.match(html, /abc-1000x500\.jpg\?w=600&amp;fit=max&amp;auto=format" alt="Whole"/)
  const md = galleryToMarkdown(gallery, { image: { apiHost: 'https://cms.test', projectId: 'p1', dataset: 'production' } })
  assert.match(md, /!\[Hall\]\(https:\/\/cms\.test\/images\/p1\/production\/abc-1000x500\.jpg\?rect=100,0,900,400&w=1200&fit=max&auto=format\)/)
})

const VIEW_DOCS = [
  { _id: REF, _type: 'separe.imageAsset', url: BASE, mimeType: 'image/jpeg', size: 1234, metadata: { dimensions: { width: 1000, height: 500 } }, hotspot: { x: 0.1, y: 0.5, width: 0.2, height: 0.2 } },
  { _id: 's', _type: 'story', photos: { _type: 'gallery', images: [item('a', { hotspot: HOTSPOT, crop: CROP }), item('b')] } },
] as Doc[]

test('GROQ: a gallery projection returns hotspot and crop, and separe::imageUrl takes gallery images', () => {
  const view = viewFromDocs(VIEW_DOCS)
  const r = runQuery('*[_id == "s"][0].photos.images[]{ _key, hotspot, crop, "thumb": separe::imageUrl(@, { "w": 100, "h": 100, "fit": "crop" }) }', view, {}) as any[]
  assert.deepEqual(r[0].hotspot, HOTSPOT)
  assert.deepEqual(r[0].crop, CROP)
  assert.equal(r[0].thumb, `${BASE}?rect=600,0,400,400&w=100&h=100&fit=crop`, 'its own focal point and crop')
  assert.equal(r[1].thumb, `${BASE}?rect=0,0,500,500&w=100&h=100&fit=crop`, 'the media library\'s default')
})

test('feeds: a gallery image with a crop is delivered cropped, also when it needs no resizing', () => {
  const view = viewFromDocs(VIEW_DOCS)
  const cropped = imageOf(item('a', { crop: CROP }), view, 'https://cms.test', 1200)!
  assert.deepEqual(cropped, { url: `${BASE}?rect=100,0,900,400`, alt: undefined, width: 900, height: 400 })
  const scaled = imageOf(item('a', { crop: CROP }), view, 'https://cms.test', 450)!
  assert.deepEqual(scaled, { url: `${BASE}?rect=100,0,900,400&w=450`, alt: undefined, width: 450, height: 200 })
  // No crop (the library has a focal point only): the original file, as before.
  const whole = imageOf(item('b'), view, 'https://cms.test', 1200)!
  assert.deepEqual(whole, { url: BASE, alt: undefined, type: 'image/jpeg', length: 1234, width: 1000, height: 500 })
})

test('values: an image field checks its own hotspot and crop with the same rules (also inside a list and rich text)', () => {
  const { write } = setup({ types: [{ name: 'story', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'cover', type: 'image', options: { hotspot: true } },
    { name: 'shots', type: 'array', of: [{ type: 'image' }] },
  ] }] } as never)
  const image = (extra: Record<string, unknown> = {}) => ({ _type: 'image', asset: { _type: 'reference', _ref: REF }, ...extra })
  const ok = write('story', { title: 'S', cover: image({ hotspot: HOTSPOT, crop: CROP }), shots: [{ ...image({ hotspot: { x: 0, y: 1 } }), _key: 'a' }] })
  assert.equal([...ok.codes, ...ok.warn].some((c) => c.includes('invalid_hotspot_crop')), false, [...ok.codes, ...ok.warn].join())
  assert.deepEqual(ok.doc.cover.hotspot, HOTSPOT)
  const bad = write('story', { title: 'S', cover: image({ hotspot: { x: 1.5, y: 0.5 }, crop: { top: 0.6, bottom: 0.6 } }), shots: [{ ...image({ hotspot: 'centre' }), _key: 'a' }] })
  for (const want of ['cover.hotspot.x:invalid_hotspot_crop', 'cover.crop:invalid_hotspot_crop', 'shots[0].hotspot:invalid_hotspot_crop']) assert.ok(bad.codes.includes(want), `${want} in ${bad.codes.join()}`)
})
