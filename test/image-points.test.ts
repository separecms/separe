// TES-573: image points (shoppable hotspots): options.points on an image field, the meta-validation of the option, the
// value checks of the points, normalization, typegen, the JSON Schema, agent hints and the digest, references in points
// (backlinks, delete protection) and GROQ dereferencing.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setup } from './fields-helpers.ts'
import { checkSchema } from '../src/schema/meta.ts'
import { generateTypes } from '../src/schema/typegen.ts'
import { schemaJsonSchema } from '../src/schema/jsonschema.ts'
import { getFieldType } from '../src/schema/fields/index.ts'
import { describeField } from '../src/schema/digest.ts'
import { imagePointsOptions, imagePointLabel, pointCoord } from '../src/schema/fields/shared/points.ts'
import { collectRefs } from '../src/content/service.ts'
import type { SchemaDefinition } from '../src/schema/types.ts'

const schema = (points: unknown = { to: [{ type: 'product' }], max: 3 }): SchemaDefinition => ({ types: [
  { name: 'lookbook', type: 'document', fields: [
    { name: 'title', type: 'string' },
    { name: 'photo', type: 'image', options: { hotspot: true, points } as never, fields: [{ name: 'alt', type: 'string' }] },
    { name: 'plain', type: 'image' },
  ] },
  { name: 'product', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
] })

const REF = 'image-abc-1000x500-jpg'
const img = (points: unknown) => ({ _type: 'image', asset: { _type: 'reference', _ref: REF }, points })

test('options: true or { to, links, max, weak }; malformed settings are schema issues with paths', () => {
  assert.deepEqual(checkSchema(schema()), [])
  assert.deepEqual(checkSchema(schema(true)), [])
  assert.deepEqual(checkSchema(schema({ links: false, to: [{ type: 'page' }], weak: true })), [])
  const issues = (p: unknown) => checkSchema(schema(p)).map((i) => i.path)
  assert.ok(issues('yes').includes('types[0].fields[1].options.points'))
  assert.ok(issues({ to: [{ type: 'nope' }] }).includes('types[0].fields[1].options.points.to[0].type'))
  assert.ok(issues({ max: 0 }).includes('types[0].fields[1].options.points.max'))
  assert.ok(issues({ links: 'no' }).includes('types[0].fields[1].options.points.links'))
  assert.ok(issues({ links: false }).includes('types[0].fields[1].options.points.links'), 'links: false needs to')
  assert.ok(issues({ colour: 'red' }).includes('types[0].fields[1].options.points.colour'))
  assert.deepEqual(imagePointsOptions({ options: { points: true } }), { to: [], links: true, weak: false })
  assert.equal(imagePointsOptions({ options: {} }), null)
  assert.equal(imagePointsOptions({ options: { points: false } }), null)
})

test('values: valid points are kept and normalized (_type, refs from ids, rounded coordinates)', () => {
  const { write, content, ctx } = setup(schema())
  content.actions(ctx, [{ actionType: 'create', type: 'product', id: 'shirt', attributes: { title: 'Linen shirt' } }, { actionType: 'publish', id: 'shirt' } as never])
  const r = write('lookbook', { title: 'Summer', photo: img([
    { x: 0.123456, y: 0.5, ref: 'shirt', label: 'Linen shirt' },
    { _key: 'k2', x: 0, y: 1, ref: { _ref: 'drafts.shirt' }, label: { en: 'Again' } },
  ]) })
  const pts = r.doc.photo.points
  assert.equal(pts.length, 2)
  assert.deepEqual(pts[0], { _key: pts[0]._key, _type: 'imagePoint', x: 0.1235, y: 0.5, ref: { _type: 'reference', _ref: 'shirt' }, label: 'Linen shirt' })
  assert.ok(pts[0]._key, 'a _key each')
  assert.deepEqual(pts[1].ref, { _type: 'reference', _ref: 'shirt' })
  const own = [...r.codes, ...r.warn].filter((c) => c.includes('points'))
  assert.deepEqual(own, [])
})

test('values: bad coordinates, both targets, no target, a wrong type, too many points, links off: errors with codes and hints', () => {
  const { write, content, ctx } = setup(schema())
  content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'about', attributes: { title: 'About' } }, { actionType: 'publish', id: 'about' } as never])
  const r = write('lookbook', { photo: img([
    { x: 1.2, y: -0.1, href: 'https://shop.test/a', label: 'A' },
    { x: 0.5, y: 0.5, ref: 'about', href: '/x' },
    { x: 0.5, y: 0.5 },
    { x: 0.5, y: 0.5, href: 'javascript:alert(1)', label: 3, extra: true },
  ]) })
  for (const want of ['photo.points:too_many_image_points', 'photo.points[0].x:invalid_image_point', 'photo.points[0].y:invalid_image_point',
    'photo.points[1]:invalid_image_point', 'photo.points[1].ref:reference_type', 'photo.points[2]:invalid_image_point',
    'photo.points[3].href:invalid_image_point', 'photo.points[3].label:invalid_image_point']) assert.ok(r.codes.includes(want), `${want} in ${r.codes.join()}`)
  assert.ok(r.warn.includes('photo.points[3].extra:unknown_field'))
  assert.equal(r.codes.includes('photo.points[0].href:invalid_image_point'), false, 'links are allowed by default')
  assert.match(r.errors.find((e) => e.code === 'invalid_image_point')!.hint ?? '', /fractions of the original image/)
  assert.match(r.errors.find((e) => e.code === 'too_many_image_points')!.hint ?? '', /options\.points\.max/)

  const off = setup(schema({ to: [{ type: 'product' }], links: false })).write('lookbook', { photo: img([{ x: 0.5, y: 0.5, href: 'https://shop.test/a' }]) })
  const e = off.errors.find((x) => x.path === 'photo.points[0].href')!
  assert.equal(e.code, 'invalid_image_point')
  assert.match(e.hint ?? '', /product/)
})

test('values: without the option, points are an unknown key (a warning, kept); any document type with points: true', () => {
  const { write } = setup(schema(true))
  const r = write('lookbook', { plain: img([{ x: 0.5, y: 0.5, label: 'x' }]) })
  assert.ok(r.warn.includes('plain.points:unknown_field'), r.warn.join())
  assert.equal(r.doc.plain.points.length, 1)
  const { write: w2, content, ctx } = setup(schema(true))
  content.actions(ctx, [{ actionType: 'create', type: 'page', id: 'about', attributes: { title: 'About' } }])
  const ok = w2('lookbook', { photo: img([{ x: 0.5, y: 0.5, ref: 'about' }]) })
  assert.deepEqual([...ok.codes].filter((c) => c.includes('points')), [])
})

test('references in points are references (collected like any other); weak when the option says so', () => {
  const { write, content, ctx } = setup(schema())
  content.actions(ctx, [{ actionType: 'create', type: 'product', id: 'shirt', attributes: { title: 'Linen shirt' } }, { actionType: 'publish', id: 'shirt' } as never])
  const r = write('lookbook', { title: 'Summer', photo: img([{ x: 0.4, y: 0.3, ref: 'shirt', label: 'Linen shirt' }]) })
  assert.deepEqual(collectRefs(r.doc).map((x) => x.id).filter((id) => id === 'shirt'), ['shirt'])
  // Delete protection and backlinks: test/image-points-ai.test.ts (a published lookbook needs an uploaded image).
  const weak = setup(schema({ to: [{ type: 'product' }], weak: true }))
  weak.content.actions(weak.ctx, [{ actionType: 'create', type: 'product', id: 'shirt', attributes: { title: 'Linen shirt' } }])
  const w = weak.write('lookbook', { photo: img([{ x: 0.4, y: 0.3, ref: 'shirt' }]) })
  assert.equal(w.doc.photo.points[0].ref._weak, true)
})

test('typegen, JSON Schema, agent hint and digest describe the points', () => {
  const ts = generateTypes(schema(), ['en'])
  assert.match(ts, /export interface SepareImagePoint<T extends string = string>/)
  assert.match(ts, /photo\?: SepareImage & \{[^}]*alt\?: string[^}]*\} & \{ points\?: SepareImagePoint<"product">\[\] \}/s)
  const js = JSON.stringify(schemaJsonSchema(schema(), { locales: ['en'] }))
  assert.match(js, /"points":\{"type":"array"/)
  const f = schema().types[0].fields[1]
  const hint = getFieldType('image')!.agentHint(f)
  assert.match(hint, /"points"\?:\[\{"x":0\.42,"y":0\.61,"ref":\{"_type":"reference","_ref":"<id of a product>"\} or "href"/)
  assert.match(hint, /at most 3/)
  assert.match(describeField(f), /\+points→product\|url≤3/)
  assert.equal(pointCoord(1.5), 1)
  assert.equal(imagePointLabel({ label: { en: 'Hi', sk: 'Ahoj' } }, 'sk'), 'Ahoj')
  assert.equal(imagePointLabel({ label: { en: 'Hi' } }, 'sk'), 'Hi')
})

test('SDK imagePoints: positions through the crop and the hotspot window, labels in a language, hrefs', async () => {
  const { imagePoints } = await import('../sdk/image.js')
  const base = { _type: 'image', asset: { _type: 'reference', _ref: 'image-abc-1000x500-jpg' } }
  const pts = [
    { _key: 'a', x: 0.5, y: 0.5, ref: { _ref: 'shirt', href: '/products/linen-shirt' }, label: { en: 'Shirt', sk: 'Košeľa' } },
    { _key: 'b', x: 0.05, y: 0.2, href: 'https://shop.test/hat', label: 'Hat' },
    { _key: 'c', x: 0.9, y: 0.9, ref: { _ref: 'bag' } },
  ]
  // No crop: the points stay where they are.
  const plain = imagePoints({ ...base, points: pts }, { lang: 'sk' })
  assert.deepEqual(plain.map((p) => [p.left, p.top, p.visible, p.label, p.href]), [[0.5, 0.5, true, 'Košeľa', '/products/linen-shirt'], [0.05, 0.2, true, 'Hat', 'https://shop.test/hat'], [0.9, 0.9, true, '', null]])
  assert.deepEqual(plain[0].style, { left: '50%', top: '50%' })
  // A crop of 10 % on the left: x is measured from the crop's edge; a point inside the cut is not visible.
  const cropped = imagePoints({ ...base, crop: { top: 0, bottom: 0, left: 0.1, right: 0 }, points: pts })
  assert.equal(cropped[0].left, 0.4444)
  assert.equal(cropped[1].visible, false)
  // A square window (500 × 500) centred on a hotspot at the right: the left half is cut away.
  const square = imagePoints({ ...base, hotspot: { x: 0.75, y: 0.5, width: 0.1, height: 0.1 }, points: pts }, { width: 500, height: 500, resolveHref: (p) => `/p/${p.ref?._ref}` })
  assert.equal(square[0].left, 0)
  assert.equal(square[2].left, 0.8)
  assert.equal(square[1].visible, false)
  assert.equal(square[2].href, '/p/bag')
  assert.deepEqual(imagePoints({ ...base }), [])
  assert.deepEqual(imagePoints(null), [])
})
