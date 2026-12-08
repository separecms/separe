// TES-547: the image editor. The operations on pixels (rotate, flip, crop, scale down), the geometry that carries the
// default focal point and crop through them, saving through replace (the version chain, the scope, the agent policy),
// the dry run with its preview, and the denials (read-only, another dataset, private files, SVG, earlier versions).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { resolveAccess } from '../src/auth/permissions.ts'
import type { Ctx } from '../src/content/service.ts'
import { parseCall } from '../src/mcp/api.ts'
import { SepareError } from '../src/lib/errors.ts'
import { applyEdit, parseEdit, resultSize, transformCrop, transformHotspot, type ImageEdit } from '../src/media/edit.ts'

const h = await securityHarness()
const { app, call, pid } = h
test.after(() => h.cleanup())
const P = `/p/${pid}/v1`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } } }))
ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'private' } }), 201)
const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const reader = await h.token(['content:read'])
const noPublish = await h.token(['content:read', 'content:write', 'assets:write'])
const stagingOnly = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'], { datasets: ['staging'] })
const held = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'], { policy: { requireApproval: ['content.publish'] } })

const live = () => app.store.load(app.dataset(app.project(pid), 'production'))
/** Left half red, right half blue (w × h). */
const halves = async (w = 40, hgt = 20) => new Uint8Array(await sharp({ create: { width: w, height: hgt, channels: 3, background: '#f00' } })
  .composite([{ input: await sharp({ create: { width: w / 2, height: hgt, channels: 3, background: '#00f' } }).png().toBuffer(), left: w / 2, top: 0 }]).png().toBuffer())
const upload = async (bytes: Uint8Array, filename: string, type = 'image/png') => ok(await call('POST', `${P}/assets/images/production?filename=${filename}`, { token: writer, raw: bytes as BodyInit, headers: { 'content-type': type } }), 201).document._id as string
const edit = (id: string, body: Record<string, unknown>, token = writer) => call('POST', `${P}/assets/production/${id}/edit`, { token, body })
const tool = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const res = r.json.result
  return { isError: !!res.isError, data: JSON.parse(res.content[0].text) }
}
/** The colour of one pixel as "r,g,b". */
const pixel = async (bytes: Uint8Array, x: number, y: number) => {
  const { data, info } = await sharp(bytes).raw().toBuffer({ resolveWithObject: true })
  const i = (y * info.width + x) * info.channels
  return [data[i], data[i + 1], data[i + 2]].map((v) => (v > 127 ? 255 : 0)).join(',')
}
const RED = '255,0,0', BLUE = '0,0,255'
const E = (o: Partial<ImageEdit>): ImageEdit => ({ rotate: 0, flipHorizontal: false, flipVertical: false, crop: null, maxWidth: null, maxHeight: null, ...o })
const owner = app.admin.listUsers().find((u) => u.isInstanceAdmin)!
const ownerCtx = (): Ctx => ({ project: app.project(pid), ds: app.dataset(app.project(pid), 'production'), access: resolveAccess({ kind: 'user', user: owner }, pid, () => 'owner') })

test('operations on pixels: rotate, flip, crop and scale down in the order rotate → flip → crop → scale', async () => {
  const src = await halves(40, 20)
  const size = { width: 40, height: 20 }
  // Rotating 90° clockwise turns the left (red) half into the top half.
  const rot = await applyEdit(src, 'png', E({ rotate: 90 }))
  assert.deepEqual([rot.width, rot.height], [20, 40])
  assert.deepEqual([await pixel(rot.bytes, 10, 5), await pixel(rot.bytes, 10, 35)], [RED, BLUE])
  const ccw = await applyEdit(src, 'png', E({ rotate: 270 }))
  assert.deepEqual([await pixel(ccw.bytes, 10, 5), await pixel(ccw.bytes, 10, 35)], [BLUE, RED])
  // Flips apply after the rotation: rotate 90 then flip vertically puts red at the bottom.
  const rf = await applyEdit(src, 'png', E({ rotate: 90, flipVertical: true }))
  assert.deepEqual([await pixel(rf.bytes, 10, 5), await pixel(rf.bytes, 10, 35)], [BLUE, RED])
  const flop = await applyEdit(src, 'png', E({ flipHorizontal: true }))
  assert.deepEqual([await pixel(flop.bytes, 5, 10), await pixel(flop.bytes, 35, 10)], [BLUE, RED])
  // The crop is in pixels of the rotated image: the bottom 20 px of the rotated image are blue.
  const crop = await applyEdit(src, 'png', parseEdit({ rotate: 90, crop: { left: 0, top: 20, width: 20, height: 20 } }, size))
  assert.deepEqual([crop.width, crop.height, await pixel(crop.bytes, 10, 10)], [20, 20, BLUE])
  // Scale down keeps the shape; it never enlarges.
  const small = await applyEdit(src, 'png', parseEdit({ maxWidth: 10 }, size))
  assert.deepEqual([small.width, small.height], [10, 5])
  assert.deepEqual(resultSize(parseEdit({ maxWidth: 4000, rotate: 90 }, size), size), { width: 20, height: 40 })
  assert.throws(() => parseEdit({ maxWidth: 4000 }, size), (e: any) => e.code === 'nothing_to_edit' && /never enlarges/.test(e.hint))
  assert.throws(() => parseEdit({}, size), (e: any) => e.code === 'nothing_to_edit')
  // JPEG, WebP, AVIF and GIF are written back in their own format.
  for (const [fmt, ext] of [['jpeg', 'jpg'], ['webp', 'webp'], ['avif', 'avif'], ['gif', 'gif']] as const) {
    const out = await applyEdit(src, ext, E({ rotate: 180 }))
    assert.equal((await sharp(out.bytes).metadata()).format, fmt === 'avif' ? 'heif' : fmt, ext)
  }
})

test('one pipeline: every EXIF orientation, rotation, flip, crop and scale matches the step-by-step pixels', async () => {
  // A 7 × 4 grey ramp: every pixel has its own value, so any misplaced pixel shows.
  const W = 7, H = 4
  const base = await sharp(Buffer.from(Array.from({ length: W * H }, (_, i) => i * 9)), { raw: { width: W, height: H, channels: 1 } }).png().toBuffer()
  const pixels = async (b: Uint8Array | Buffer) => { const { data, info } = await sharp(b).raw().toBuffer({ resolveWithObject: true }); return `${info.width}x${info.height}:${[...data].filter((_, i) => i % info.channels === 0).join(',')}` }
  let n = 0
  for (const orientation of [1, 2, 3, 4, 5, 6, 7, 8]) {
    const src = new Uint8Array(orientation === 1 ? base : await sharp(base).withMetadata({ orientation }).png().toBuffer())
    const upright = await sharp(src).autoOrient().raw().toBuffer({ resolveWithObject: true })
    const size = { width: upright.info.width, height: upright.info.height }
    for (const rotate of [0, 90, 180, 270] as const) for (const fh of [false, true]) for (const fv of [false, true]) for (const cropped of [false, true]) for (const scaled of [false, true]) {
      // The reference: one step at a time on raw pixels.
      const r1 = await sharp(upright.data, { raw: upright.info }).rotate(rotate).raw().toBuffer({ resolveWithObject: true })
      let f = sharp(r1.data, { raw: r1.info }); if (fh) f = f.flop(); if (fv) f = f.flip()
      const r2 = await f.raw().toBuffer({ resolveWithObject: true })
      const crop = cropped ? { left: 1, top: 1, width: r2.info.width - 2, height: r2.info.height - 1 } : null
      let ref = sharp(r2.data, { raw: r2.info }); if (crop) ref = ref.extract(crop); if (scaled) ref = ref.resize({ width: 3, height: 3, fit: 'inside', withoutEnlargement: true })
      const e = E({ rotate, flipHorizontal: fh, flipVertical: fv, crop, ...(scaled ? { maxWidth: 3, maxHeight: 3 } : {}) })
      const out = await applyEdit(src, 'png', e)
      assert.equal(await pixels(out.bytes), await pixels(await ref.png().toBuffer()), JSON.stringify({ orientation, rotate, fh, fv, cropped, scaled }))
      assert.deepEqual(resultSize(e, size), { width: out.width, height: out.height })
      n++
    }
  }
  assert.equal(n, 512)
})

test('PNG: 16-bit images stay 16-bit and palette images stay palette images', async () => {
  const deep = new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 3, background: '#123456' } }).toColourspace('rgb16').png().toBuffer())
  for (const e of [E({ rotate: 90 }), E({ rotate: 90, flipHorizontal: true }), E({ crop: { left: 0, top: 0, width: 20, height: 20 } })]) {
    assert.equal((await sharp((await applyEdit(deep, 'png', e)).bytes).metadata()).depth, 'ushort', JSON.stringify(e))
  }
  const pal = new Uint8Array(await sharp(await halves(800, 800)).png({ palette: true }).toBuffer())
  const out = await applyEdit(pal, 'png', E({ rotate: 90 }))
  assert.equal((await sharp(out.bytes).metadata()).isPalette, true)
  assert.ok(out.bytes.byteLength < pal.byteLength * 2, `a palette PNG does not grow into a truecolour one (${pal.byteLength} → ${out.bytes.byteLength})`)
  assert.deepEqual([await pixel(out.bytes, 400, 100), await pixel(out.bytes, 400, 700)], [RED, BLUE])
})

test('parseEdit: validation and crops at an aspect ratio centred on the focal point', () => {
  const size = { width: 400, height: 200 }
  const bad = (input: Record<string, unknown>, field: RegExp) => assert.throws(() => parseEdit(input, size), (e: any) => e.code === 'invalid_edit' && field.test(e.message), JSON.stringify(input))
  bad({ rotate: 45 }, /rotate/)
  bad({ flipHorizontal: 'yes' }, /flipHorizontal/)
  bad({ crop: { left: 0, top: 0, width: 401, height: 10 } }, /outside the image/)
  bad({ crop: { left: 0, top: 0, width: 0, height: 10 } }, /crop\.width/)
  bad({ crop: { aspectRatio: 'wide' } }, /aspectRatio/)
  bad({ crop: { aspectRatio: '1:1', width: 10 } }, /either aspectRatio/)
  bad({ maxWidth: -1 }, /maxWidth/)
  bad({ rotate: 90, maxWidth: 2 ** 31 }, /maxWidth/)
  bad({ rotate: 90, maxHeight: 20001 }, /maxHeight/)
  bad({ rotate: 1e21 }, /rotate/)
  bad({ sharpen: true }, /Unknown edit operations/)
  // After rotate 90 the image is 200 × 400; a crop is checked against that.
  assert.deepEqual(parseEdit({ rotate: 90, crop: { left: 0, top: 200, width: 200, height: 200 } }, size).crop, { left: 0, top: 200, width: 200, height: 200 })
  assert.equal(parseEdit({ rotate: -90 }, size).rotate, 270)
  // 1:1 on a 400 × 200 image: 200 × 200, centred on the focal point and kept inside the image.
  assert.deepEqual(parseEdit({ crop: { aspectRatio: '1:1' } }, size).crop, { left: 100, top: 0, width: 200, height: 200 })
  assert.deepEqual(parseEdit({ crop: { aspectRatio: '1:1' } }, size, { x: 0.9, y: 0.5, width: 0.1, height: 0.1 }).crop, { left: 200, top: 0, width: 200, height: 200 })
  assert.deepEqual(parseEdit({ crop: { aspectRatio: '1:1' } }, size, { x: 0.3, y: 0.5, width: 0.1, height: 0.1 }).crop, { left: 20, top: 0, width: 200, height: 200 })
  // The whole image at its own shape is no edit.
  assert.throws(() => parseEdit({ crop: { aspectRatio: '2:1' } }, size), (e: any) => e.code === 'nothing_to_edit')
})

test('geometry: the focal point and the default crop follow rotate, flip and crop, or are reset outside the crop', () => {
  const size = { width: 400, height: 200 }
  const hs = { x: 0.25, y: 0.5, width: 0.2, height: 0.4 }
  // Rotate 90° clockwise: (x, y) → (1 − y, x); width and height swap.
  assert.deepEqual(transformHotspot(hs, E({ rotate: 90 }), size).value, { x: 0.5, y: 0.25, width: 0.4, height: 0.2 })
  assert.deepEqual(transformHotspot(hs, E({ rotate: 180 }), size).value, { x: 0.75, y: 0.5, width: 0.2, height: 0.4 })
  assert.deepEqual(transformHotspot(hs, E({ rotate: 270 }), size).value, { x: 0.5, y: 0.75, width: 0.4, height: 0.2 })
  assert.deepEqual(transformHotspot(hs, E({ flipHorizontal: true }), size).value, { x: 0.75, y: 0.5, width: 0.2, height: 0.4 })
  // Crop the left half (200 × 200): the focal point moves to the middle, and its area doubles in width.
  const left = transformHotspot(hs, E({ crop: { left: 0, top: 0, width: 200, height: 200 } }), size)
  assert.deepEqual(left.value, { x: 0.5, y: 0.5, width: 0.4, height: 0.4 })
  assert.equal(left.note?.action, 'moved')
  // Crop the right half: the focal point is outside, so it is reset with a note.
  const right = transformHotspot(hs, E({ crop: { left: 200, top: 0, width: 200, height: 200 } }), size)
  assert.equal(right.value, null)
  assert.equal(right.note?.action, 'reset')
  assert.deepEqual(transformHotspot(null, E({ rotate: 90 }), size), { value: null })
  // Scaling alone keeps the fractions.
  assert.deepEqual(transformHotspot(hs, E({ maxWidth: 100 }), size), { value: hs })

  const crop = { top: 0.1, bottom: 0, left: 0.2, right: 0 }
  // Rotate 90°: what was cut at the left is cut at the top, what was cut at the top is cut at the right.
  assert.deepEqual(transformCrop(crop, E({ rotate: 90 }), size).value, { top: 0.2, bottom: 0, left: 0, right: 0.1 })
  assert.deepEqual(transformCrop(crop, E({ flipHorizontal: true }), size).value, { top: 0.1, bottom: 0, left: 0, right: 0.2 })
  // A crop inside the default crop removes all it did: the default crop goes.
  const inside = transformCrop(crop, E({ crop: { left: 200, top: 100, width: 100, height: 100 } }), size)
  assert.equal(inside.value, null)
  assert.equal(inside.note?.action, 'reset')
  // A crop that overlaps keeps the part of the default crop inside it.
  assert.deepEqual(transformCrop(crop, E({ crop: { left: 0, top: 0, width: 200, height: 200 } }), size).value, { top: 0.1, bottom: 0, left: 0.4, right: 0 })
})

let post = '', current = ''
test('save through replace: a new version that keeps the metadata, with the focal point turned; the dry run writes nothing', async () => {
  const id = await upload(await halves(40, 20), 'halves.png')
  ok(await call('PATCH', `${P}/assets/production/${id}`, { token: writer, body: { altText: 'Red and blue', tags: ['flag'], creditLine: 'Photo: Test', hotspot: { x: 0.25, y: 0.5, width: 0.2, height: 0.4 } } }))
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'p1', _type: 'post', title: 'P1', cover: { _type: 'image', asset: { _type: 'reference', _ref: id } } } }] } }))
  post = 'p1'
  const before = live().size
  const dry = ok(await edit(id, { rotate: 90, dryRun: true, preview: true }))
  assert.equal(dry.dryRun, true)
  assert.deepEqual([dry.width, dry.height, dry.dimensions.width, dry.dimensions.height], [20, 40, 20, 40])
  assert.deepEqual(dry.documents.map((d: any) => d.id), ['p1'])
  assert.equal(dry.aspectRatioChanged, true)
  assert.deepEqual(dry.hotspot, { x: 0.5, y: 0.25, width: 0.4, height: 0.2 })
  assert.match(dry.preview, /^data:image\/webp;base64,/)
  assert.equal(live().size, before, 'a dry run writes nothing')

  const r = ok(await edit(id, { rotate: 90 }), 201)
  assert.notEqual(r.newId, id)
  const fresh = live().get(r.newId) as any
  assert.deepEqual([fresh.metadata.dimensions.width, fresh.metadata.dimensions.height], [20, 40])
  assert.deepEqual([fresh.altText, fresh.tags, fresh.creditLine], ['Red and blue', ['flag'], 'Photo: Test'])
  assert.deepEqual(fresh.hotspot, { x: 0.5, y: 0.25, width: 0.4, height: 0.2 })
  assert.equal(fresh.replaces, id)
  assert.equal((live().get(id) as any).replacedBy, r.newId, 'the old file stays as an earlier version')
  assert.equal((live().get('p1') as any).cover.asset._ref, r.newId)
  const detail = ok(await call('GET', `${P}/assets/production/${r.newId}?history=0`, { token: writer }))
  assert.deepEqual(detail.versions.map((v: any) => v._id), [r.newId, id])
  // The file on disk is the rotated image (red on top).
  const stored = new Uint8Array(readFileSync(app.blobs.path(app.blobKey(pid, fresh.path))))
  assert.deepEqual([await pixel(stored, 10, 5), await pixel(stored, 10, 35)], [RED, BLUE])
  current = r.newId
})

test('save: a crop that leaves out the focal point resets it with a note; scope "drafts" only changes drafts', async () => {
  // The focal point is now at the top centre (0.5, 0.25); keep only the bottom half.
  const r = ok(await edit(current, { crop: { left: 0, top: 20, width: 20, height: 20 }, scope: 'drafts' }), 201)
  assert.deepEqual(r.notes.map((n: any) => `${n.field}:${n.action}`), ['hotspot:reset'])
  const fresh = live().get(r.newId) as any
  assert.equal(fresh.hotspot, undefined, 'no focal point was inherited')
  assert.equal(fresh.altText, 'Red and blue')
  assert.equal((live().get(`drafts.${post}`) as any).cover.asset._ref, r.newId)
  assert.equal((live().get(post) as any).cover.asset._ref, current, 'the published document keeps the file until it is published')
  // An earlier version is not edited: the file in use is.
  const old = await edit(current, { rotate: 90 })
  assert.equal(old.status, 409, old.text)
  assert.equal(old.json.error.code, 'not_current_version')
  current = r.newId
})

test('MCP replace_asset from.edit: dry run, confirm, and "Ask before publishing" holds scope "all" but not "drafts" or a dry run', async () => {
  // The current file is plain blue now: a flip changes no pixel.
  assert.equal((await tool(writer, 'replace_asset', { id: current, source: { edit: { flipHorizontal: true } }, dryRun: true })).data.error.code, 'nothing_to_edit')
  const m = await upload(await halves(60, 30), 'mcp.png')
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'p3', _type: 'post', title: 'P3', cover: { _type: 'image', asset: { _type: 'reference', _ref: m } } } }] } }))
  const dry = await tool(writer, 'replace_asset', { id: m, source: { edit: { flipHorizontal: true } }, dryRun: true })
  assert.equal(dry.isError, false, JSON.stringify(dry.data))
  assert.deepEqual([dry.data.dryRun, dry.data.width, dry.data.height, dry.data.documents.length], [true, 60, 30, 1])
  const unconfirmed = await tool(writer, 'replace_asset', { id: m, source: { edit: { flipHorizontal: true } } })
  assert.equal(unconfirmed.isError, true)
  const h1 = await tool(held, 'replace_asset', { id: m, source: { edit: { rotate: 90 } }, confirm: true })
  assert.equal(h1.data.status, 'approval_required', JSON.stringify(h1.data))
  assert.equal((live().get('p3') as any).cover.asset._ref, m, 'nothing changed while it waits')
  assert.equal((await tool(held, 'replace_asset', { id: m, source: { edit: { rotate: 90 } }, dryRun: true })).data.dryRun, true)
  const drafts = await tool(held, 'replace_asset', { id: m, source: { edit: { rotate: 90 } }, scope: 'drafts', confirm: true })
  assert.equal(drafts.isError, false, JSON.stringify(drafts.data))
  assert.deepEqual(drafts.data.asset.dimensions, { width: 30, height: 60, aspectRatio: 0.5 })
  assert.equal((live().get('drafts.p3') as any).cover.asset._ref, drafts.data.newId)
  // call_api judges the same route the same way.
  const path = `${P}/assets/production/${current}/edit`
  assert.deepEqual(parseCall({ method: 'POST', path, body: { rotate: 90 } }).also, ['content.publish'])
  assert.equal(parseCall({ method: 'POST', path, body: { rotate: 90, scope: 'drafts' } }).also, undefined)
  assert.equal(parseCall({ method: 'POST', path, body: { rotate: 90, dryRun: true } }).also, undefined)
  assert.deepEqual(parseCall({ method: 'POST', path: `${P}/assets/production/${current}/replace` }).also, ['content.publish'])
  assert.equal(parseCall({ method: 'POST', path: `${P}/assets/production/${current}/replace`, query: { scope: 'drafts' } }).also, undefined)
})

test('denials: read-only, another dataset, no publish permission for scope "all", private files, SVG and animations', async () => {
  const r1 = await edit(current, { rotate: 90 }, reader)
  assert.equal(r1.status, 403, r1.text)
  assert.equal((await tool(reader, 'replace_asset', { id: current, source: { edit: { rotate: 90 } }, dryRun: true })).isError, true)
  const r2 = await edit(current, { rotate: 90 }, stagingOnly)
  assert.equal(r2.status, 403, r2.text)
  assert.equal((await tool(stagingOnly, 'replace_asset', { id: current, source: { edit: { rotate: 90 } }, dataset: 'production', dryRun: true })).isError, true)
  // Published documents use the file: scope "all" needs content:publish, "drafts" does not.
  const pub = live().get(post) as any
  const usedLive = await upload(await halves(80, 40), 'live.png')
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { ...pub, _id: 'p2', cover: { _type: 'image', asset: { _type: 'reference', _ref: usedLive } } } }] } }))
  const r3 = await edit(usedLive, { rotate: 90 }, noPublish)
  assert.equal(r3.status, 403, r3.text)
  ok(await edit(usedLive, { rotate: 90, scope: 'drafts' }, noPublish), 201)
  // Private files (form uploads) are not in the media library.
  const priv = await app.uploadAsset(ownerCtx(), await halves(20, 10), { kind: 'image', filename: 'secret.png', private: true })
  const r4 = await edit(String(priv.document._id), { rotate: 90 })
  assert.equal(r4.status, 404, r4.text)
  // SVG and animated images cannot be edited.
  const svg = await upload(new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'), 'a.svg', 'image/svg+xml')
  const r5 = await edit(svg, { rotate: 90 })
  assert.equal(r5.status, 422, r5.text)
  assert.deepEqual([r5.json.error.code, r5.json.error.details.reason], ['image_not_editable', 'svg'])
  const frame = (c: string) => sharp({ create: { width: 8, height: 8, channels: 3, background: c } }).raw().toBuffer()
  const gif = new Uint8Array(await sharp(Buffer.concat([await frame('#f00'), await frame('#0f0')]), { raw: { width: 8, height: 16, channels: 3, pageHeight: 8 } as any }).gif().toBuffer())
  const anim = await upload(gif, 'anim.gif', 'image/gif')
  const r6 = await edit(anim, { rotate: 90 })
  assert.equal(r6.status, 422, r6.text)
  assert.equal(r6.json.error.details.reason, 'animated')
  // A file that is not an image, and a malformed edit.
  const file = ok(await call('POST', `${P}/assets/files/production?filename=a.txt`, { token: writer, raw: 'hello' as BodyInit, headers: { 'content-type': 'text/plain' } }), 201).document._id
  assert.equal((await edit(file, { rotate: 90 })).json.error.code, 'not_an_image')
  assert.equal((await edit(current, { rotate: 33 })).json.error.code, 'invalid_edit')
  assert.equal((await edit(current, { rotate: 90, scope: 'live' })).status, 400)
})

test('TES-546: an edit stays in the file\'s folder, and its earlier versions stay with it', async () => {
  const f = ok(await call('POST', `${P}/assets/production/folders`, { token: writer, body: { name: 'Edited' } }), 201).folder as { id: string }
  const up = ok(await call('POST', `${P}/assets/images/production?filename=folder.png&folder=${f.id}`, { token: writer, raw: await halves(48, 24) as BodyInit, headers: { 'content-type': 'image/png' } }), 201).document
  assert.equal(up.folder, f.id)
  const one = ok(await edit(up._id, { rotate: 90 }), 201)
  const two = ok(await edit(one.newId, { flipVertical: true }), 201)
  for (const id of [two.newId, one.newId, up._id]) assert.equal((live().get(id) as any).folder, f.id, id)
  const inFolder = ok(await call('GET', `${P}/assets/production?folder=${f.id}`, { token: writer })).assets.map((a: any) => a._id)
  assert.deepEqual(inFolder, [two.newId], 'the library lists the file in use, in its folder')
})

test('a scope "all" edit the caller may not publish: the dry run says so, and the refusal leaves no file behind', async () => {
  const id = await upload(await halves(90, 30), 'guarded.png')
  ok(await call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 'p9', _type: 'post', title: 'P9', cover: { _type: 'image', asset: { _type: 'reference', _ref: id } } } }] } }))
  const dry = ok(await edit(id, { rotate: 90, dryRun: true }, noPublish))
  assert.deepEqual([dry.allowed, dry.required, dry.needs], [false, 'content:publish', ['content:publish']])
  assert.match(dry.hint, /scope "drafts"/)
  assert.equal(ok(await edit(id, { rotate: 90, scope: 'drafts', dryRun: true }, noPublish)).allowed, true)
  const images = () => [...live().values()].filter((d) => d._type === 'separe.imageAsset').length
  const before = images()
  const r = await edit(id, { rotate: 90 }, noPublish)
  assert.equal(r.status, 403, r.text)
  assert.equal(r.json.error.details.required, 'content:publish')
  assert.equal(images(), before, 'no orphan file')
  // A failure after the upload (the documents cannot be changed) removes the uploaded file again.
  const realMutate = app.content.mutate
  app.content.mutate = (() => { throw new SepareError(422, 'validation_failed', 'invalid') }) as never
  try {
    const failed = await edit(id, { rotate: 180 })
    assert.equal(failed.status, 422, failed.text)
    assert.match(failed.json.error.hint, /removed again/)
  } finally { app.content.mutate = realMutate }
  assert.equal(images(), before, 'the uploaded file was removed again')
  assert.equal((live().get(id) as any).replacedBy, undefined)
})

test('the upload resize rule is part of the edit: the reported size is the saved size, and the file is encoded once', async () => {
  const settings = app.admin.project(pid)!.settings as any
  const media = (upload: object) => app.admin.updateProject(pid, { settings: { ...settings, media: { ...(settings.media ?? {}), upload } } })
  media({ resize: false })
  const id = await upload(await halves(1200, 600), 'large.png')
  media({ resize: true, maxDimension: 512 })
  try {
    const dry = ok(await edit(id, { rotate: 90, dryRun: true }))
    assert.deepEqual([dry.width, dry.height, dry.dimensions.width, dry.dimensions.height], [256, 512, 256, 512])
    const r = ok(await edit(id, { rotate: 90 }), 201)
    const fresh = live().get(r.newId) as any
    assert.deepEqual([fresh.metadata.dimensions.width, fresh.metadata.dimensions.height], [256, 512])
    assert.equal(fresh.metadata.optimized, undefined, 'the upload pipeline did not resize (and re-encode) it again')
    assert.equal(fresh.size, dry.size, 'the dry run reports the saved file')
  } finally { app.admin.updateProject(pid, { settings }) }
})
