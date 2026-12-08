// TES-319: Sanity's remaining image parameters (min-w/max-w/min-h/max-h, every fit, bg, flip, sharp, blur, sat, invert,
// pad, or, q, fm, auto=format, dpr, rect): parsing and validation, pixels on a small fixture, bounds, cache keys, the SDK
// builder and GROQ separe::imageUrl.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { parseTransform, transformImage, flexCropBox, parseBackground, type TransformParams } from '../src/media/media.ts'
import { createImageUrlBuilder } from '../sdk/image.js'
import { runQuery, viewFromDocs, QueryError, type Doc } from '../src/query/index.ts'
import { securityHarness } from './security-helpers.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-params-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const cacheDir = join(dir, 'cache')

// Fixture: 40×20, left half red, right half blue (opaque); and a 20×20 red square on a transparent 40×40 canvas.
const src = join(dir, 'halves.png')
writeFileSync(src, await sharp({ create: { width: 40, height: 20, channels: 3, background: '#ff0000' } })
  .composite([{ input: await sharp({ create: { width: 20, height: 20, channels: 3, background: '#0000ff' } }).png().toBuffer(), left: 20, top: 0 }]).png().toBuffer())
const alphaSrc = join(dir, 'alpha.png')
writeFileSync(alphaSrc, await sharp({ create: { width: 40, height: 40, channels: 4, background: { r: 0, g: 0, b: 0, alpha: 0 } } })
  .composite([{ input: await sharp({ create: { width: 20, height: 20, channels: 4, background: { r: 255, g: 0, b: 0, alpha: 1 } } }).png().toBuffer(), left: 10, top: 10 }]).png().toBuffer())

const parse = (qs: string, accept = '') => parseTransform(new URLSearchParams(qs), accept)
const base: TransformParams = { fit: 'clip', fm: 'png', q: 75, dpr: 1 }
/** Render and return { width, height, px(x, y) → [r, g, b, a] }. */
async function render(p: Partial<TransformParams>, source = src) {
  const out = await transformImage(source, 'png', { ...base, ...p }, cacheDir)
  const { data, info } = await sharp(out.path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  const px = (x: number, y: number) => { const i = (y * info.width + x) * 4; return [data[i], data[i + 1], data[i + 2], data[i + 3]] }
  return { width: info.width, height: info.height, px, path: out.path, out }
}
const isRed = (c: number[]) => c[0] > 200 && c[1] < 60 && c[2] < 60
const isBlue = (c: number[]) => c[2] > 200 && c[0] < 60 && c[1] < 60

test('parseTransform: every parameter, canonical, and only where it applies', () => {
  assert.equal(parse('exp=1&sig=x'), null, 'signature parameters alone are not a transform')
  const p = parse('w=100&h=50&fit=crop&min-w=80&max-w=200&min-h=20&max-h=90&bg=f00&flip=hv&or=90&sharp=30&sat=-100&invert=true&pad=4&q=60&fm=pjpg&dpr=1.5&rect=0,0,10,10')!
  assert.deepEqual({ ...p }, { w: 100, h: 50, fit: 'crop', fm: 'pjpg', q: 60, rect: [0, 0, 10, 10], blur: undefined, dpr: 1.5, minW: 80, maxW: 200, minH: 20, maxH: 90, bg: 'ffff0000', flip: 'hv', or: 90, sharp: 30, sat: -100, invert: true, pad: 4 })
  // Limits only with fit=crop and both sizes, and only when they loosen the box (otherwise they would split the cache).
  assert.equal(parse('w=100&h=50&min-w=80')!.minW, undefined)
  assert.equal(parse('w=100&fit=crop&max-w=200')!.maxW, undefined)
  assert.equal(parse('w=100&h=50&fit=crop&min-w=150')!.minW, undefined)
  // No-ops are left out: or=0, sat=0, sharp=0, pad=0, invert=false.
  const noop = parse('w=10&or=0&sat=0&sharp=0&pad=0&invert=false')!
  for (const k of ['or', 'sat', 'sharp', 'pad', 'invert'] as const) assert.equal(noop[k], undefined, k)
  assert.equal(parse('w=10&flip=vh')!.flip, 'hv')
  assert.equal(parse('w=10&invert')!.invert, true)
  // bg: RGB, ARGB, RRGGBB, AARRGGBB (alpha first, Sanity's order), with or without #.
  assert.equal(parseBackground('f00'), 'ffff0000')
  assert.equal(parseBackground('8f00'), '88ff0000')
  assert.equal(parseBackground('#00FF00'), 'ff00ff00')
  assert.equal(parseBackground('80112233'), '80112233')
  // fm wins over auto=format; auto=format negotiates AVIF, then WebP.
  assert.equal(parse('auto=format&fm=png', 'image/avif,image/webp')!.fm, 'png')
  assert.equal(parse('auto=format', 'image/avif,image/webp')!.fm, 'avif')
  assert.equal(parse('auto=format', 'image/webp')!.fm, 'webp')
  assert.equal(parse('auto=format', 'image/png')!.fm, undefined)
  assert.equal(parse('fm=jpeg')!.fm, 'jpg')
})

test('parseTransform: bounds are clamped (Sanity caps), malformed values are 400 invalid_image_param with a hint', () => {
  const p = parse('w=9000&h=0&q=500&blur=99999&dpr=9&pad=50000&sharp=500&sat=-500')!
  assert.deepEqual([p.w, p.h, p.q, p.blur, p.dpr, p.pad, p.sharp, p.sat], [5000, 1, 100, 2000, 5, 10000, 100, -100])
  assert.equal(parse('dpr=0.01')!.dpr, 0.1)
  const bad = ['w=abc', 'h=', 'fit=cover', 'fm=gif', 'auto=compress', 'bg=red', 'bg=12345', 'flip=x', 'or=45', 'or=abc', 'invert=maybe', 'rect=1,2,3', 'rect=0,0,0,10', 'rect=a,b,c,d', 'q=high', 'blur=x', 'dpr=x', 'pad=-x', 'min-w=x', 'sat=gray', 'sharp=x']
  for (const qs of bad) {
    assert.throws(() => parse(qs), (e: any) => e.status === 400 && e.code === 'invalid_image_param' && /fit \(clip, crop, fill, fillmax, max, min, scale\)/.test(e.hint) && !!e.details?.param, qs)
  }
})

test('fit: Sanity semantics (clip, crop, fill and scale enlarge; max, fillmax and min do not)', async () => {
  const clip = await render({ w: 100, fit: 'clip' })
  assert.deepEqual([clip.width, clip.height], [100, 50], 'clip scales small images up, as on Sanity')
  const max = await render({ w: 100, fit: 'max' })
  assert.deepEqual([max.width, max.height], [40, 20], 'max never enlarges')
  const scale = await render({ w: 10, h: 30, fit: 'scale' })
  assert.deepEqual([scale.width, scale.height], [10, 30], 'scale ignores the aspect ratio')
  const crop = await render({ w: 80, h: 80, fit: 'crop' })
  assert.deepEqual([crop.width, crop.height], [80, 80], 'crop fills the box, enlarging')
  // min: the requested aspect ratio, cropped, never larger than the source.
  const minBig = await render({ w: 100, h: 100, fit: 'min' })
  assert.deepEqual([minBig.width, minBig.height], [20, 20])
  const minSmall = await render({ w: 10, h: 10, fit: 'min' })
  assert.deepEqual([minSmall.width, minSmall.height], [10, 10])
  // fill: the whole image inside w×h, the rest bg (enlarging).
  const fill = await render({ w: 80, h: 80, fit: 'fill', bg: 'ff00ff00' })
  assert.deepEqual([fill.width, fill.height], [80, 80])
  assert.deepEqual(fill.px(40, 2).slice(0, 3), [0, 255, 0], 'padding is bg')
  assert.ok(isRed(fill.px(5, 40)) && isBlue(fill.px(75, 40)), 'the image is scaled to the full width')
  // fillmax: like fill but the image is never enlarged.
  const fillmax = await render({ w: 100, h: 100, fit: 'fillmax', bg: 'ffffffff' })
  assert.deepEqual([fillmax.width, fillmax.height], [100, 100])
  assert.deepEqual(fillmax.px(5, 50).slice(0, 3), [255, 255, 255])
  assert.ok(isRed(fillmax.px(35, 50)) && isBlue(fillmax.px(65, 50)), 'the 40×20 image sits unscaled in the middle')
  assert.deepEqual(fillmax.px(50, 35).slice(0, 3), [255, 255, 255], 'above the image is padding')
  // Without bg, fill pads PNG with transparency.
  const clear = await render({ w: 80, h: 80, fit: 'fill' })
  assert.equal(clear.px(40, 2)[3], 0)
})

test('min-w, max-w, min-h, max-h with fit=crop keep more of the image', async () => {
  assert.deepEqual(flexCropBox(40, 20, 10, 10, {}), { w: 10, h: 10 })
  assert.deepEqual(flexCropBox(40, 20, 10, 10, { maxW: 20 }), { w: 20, h: 10 }, 'wider, up to max-w')
  assert.deepEqual(flexCropBox(40, 20, 20, 20, { minH: 10 }), { w: 20, h: 10 }, 'shorter, down to min-h')
  assert.deepEqual(flexCropBox(40, 20, 10, 10, { maxW: 15 }), { w: 15, h: 10 }, 'limited by max-w')
  assert.deepEqual(flexCropBox(20, 40, 10, 10, { maxH: 30 }), { w: 10, h: 20 }, 'taller, up to max-h')
  assert.deepEqual(flexCropBox(20, 40, 20, 20, { minW: 5 }), { w: 10, h: 20 }, 'narrower, down to min-w')
  const r = await render({ w: 10, h: 10, fit: 'crop', maxW: 20 })
  assert.deepEqual([r.width, r.height], [20, 10])
  assert.ok(isRed(r.px(2, 5)) && isBlue(r.px(17, 5)), 'nothing was cut away')
})

test('flip, or, invert, sat, sharp, blur, pad and bg change the right pixels', async () => {
  const flipH = await render({ w: 40, flip: 'h' })
  assert.ok(isBlue(flipH.px(2, 10)) && isRed(flipH.px(37, 10)))
  const tb = join(dir, 'top-bottom.png')
  writeFileSync(tb, await sharp({ create: { width: 20, height: 40, channels: 3, background: '#ff0000' } })
    .composite([{ input: await sharp({ create: { width: 20, height: 20, channels: 3, background: '#0000ff' } }).png().toBuffer(), left: 0, top: 20 }]).png().toBuffer())
  const flipV = await render({ w: 20, flip: 'v' }, tb)
  assert.ok(isBlue(flipV.px(10, 2)) && isRed(flipV.px(10, 37)))
  const flipHV = await render({ w: 40, flip: 'hv' })
  assert.ok(isBlue(flipHV.px(2, 10)))
  // or=90 rotates clockwise: the left (red) half ends up on top; w and h are the size before rotation.
  const or90 = await render({ w: 40, or: 90 })
  assert.deepEqual([or90.width, or90.height], [20, 40])
  assert.ok(isRed(or90.px(10, 5)) && isBlue(or90.px(10, 35)))
  const or180 = await render({ w: 40, or: 180 })
  assert.ok(isBlue(or180.px(2, 10)))
  const inv = await render({ w: 40, invert: true })
  assert.deepEqual(inv.px(5, 5).slice(0, 3), [0, 255, 255])
  const grey = await render({ w: 40, sat: -100 })
  const [r, g, b] = grey.px(5, 5)
  assert.ok(Math.abs(r - g) < 3 && Math.abs(g - b) < 3, `${r},${g},${b}`)
  const half = await render({ w: 40, sat: -50 })
  assert.ok(half.px(5, 5)[1] > 20 && half.px(5, 5)[0] > 150, 'partial desaturation')
  const plain = await render({ w: 40 })
  const blurred = await render({ w: 40, blur: 20 })
  assert.notDeepEqual(blurred.px(19, 10), plain.px(19, 10), 'the edge is blurred')
  assert.ok(isRed(blurred.px(0, 10)) === false || blurred.px(19, 10)[2] > 40)
  const soft = join(dir, 'soft.png')
  writeFileSync(soft, await sharp(src).blur(3).png().toBuffer())
  const sharpened = await render({ w: 40, sharp: 80 }, soft)
  const unsharpened = await render({ w: 40 }, soft)
  assert.notDeepEqual(sharpened.px(18, 10), unsharpened.px(18, 10), 'sharp changes edge pixels')
  // pad: without a size the canvas grows; with w×h the total stays and the image shrinks inside.
  const padded = await render({ pad: 5, bg: 'ff00ff00' })
  assert.deepEqual([padded.width, padded.height], [50, 30])
  assert.deepEqual(padded.px(1, 1).slice(0, 3), [0, 255, 0])
  assert.ok(isRed(padded.px(6, 15)))
  const inside = await render({ w: 40, h: 20, fit: 'fill', pad: 5 })
  assert.deepEqual([inside.width, inside.height], [40, 20])
  assert.equal(inside.px(1, 1)[3], 0, 'transparent padding without bg (PNG)')
  // bg fills transparent pixels; JPEG output without bg is white there.
  const filled = await render({ w: 40, bg: 'ff0000ff' }, alphaSrc)
  assert.deepEqual(filled.px(2, 2), [0, 0, 255, 255])
  assert.ok(isRed(filled.px(20, 20)))
  const jpg = await render({ w: 40, fm: 'jpg' }, alphaSrc)
  assert.ok(jpg.px(2, 2).slice(0, 3).every((v) => v > 240))
  // A translucent bg only colours padding; transparent pixels of the image stay transparent.
  const translucent = await render({ w: 40, pad: 2, bg: '800000ff' }, alphaSrc)
  assert.ok(translucent.px(0, 0)[3] > 100 && translucent.px(0, 0)[3] < 160)
  assert.equal(translucent.px(5, 5)[3], 0)
})

test('rect, dpr, q and fm', async () => {
  const right = await render({ rect: [20, 0, 20, 20] })
  assert.deepEqual([right.width, right.height], [20, 20])
  assert.ok(isBlue(right.px(1, 1)) && isBlue(right.px(18, 18)))
  const dpr = await render({ w: 10, dpr: 2 })
  assert.deepEqual([dpr.width, dpr.height], [20, 10])
  const frac = await render({ w: 10, dpr: 1.5 })
  assert.equal(frac.width, 15)
  const photo = join(dir, 'noise.png')
  const noise = Buffer.alloc(64 * 64 * 3); for (let i = 0; i < noise.length; i++) noise[i] = (i * 7919) % 251
  writeFileSync(photo, await sharp(noise, { raw: { width: 64, height: 64, channels: 3 } }).png().toBuffer())
  const lo = await transformImage(photo, 'png', { ...base, w: 64, fm: 'jpg', q: 10 }, cacheDir)
  const hi = await transformImage(photo, 'png', { ...base, w: 64, fm: 'jpg', q: 95 }, cacheDir)
  assert.equal(lo.contentType, 'image/jpeg')
  assert.ok((await sharp(lo.path).toBuffer()).length < (await sharp(hi.path).toBuffer()).length)
  const pj = await transformImage(photo, 'png', { ...base, w: 64, fm: 'pjpg' }, cacheDir)
  assert.equal(pj.contentType, 'image/jpeg')
  assert.match(pj.path, /\.jpg$/)
  assert.equal((await sharp(pj.path).metadata()).isProgressive, true)
  for (const fm of ['webp', 'avif', 'png'] as const) {
    const o = await transformImage(src, 'png', { ...base, w: 10, fm }, cacheDir)
    assert.equal(o.contentType, `image/${fm}`)
    assert.equal((await sharp(o.path).metadata()).format, fm === 'avif' ? 'heif' : fm)
  }
})

test('bounds: enlarging fits, dpr and pad never exceed 8192 px a side or 25 megapixels', async () => {
  for (const p of [{ w: 5000, h: 5000, dpr: 5, fit: 'crop' }, { w: 5000, dpr: 5, fit: 'clip' }, { pad: 10000, dpr: 5 }, { w: 5000, h: 5000, dpr: 5, fit: 'fill', pad: 10000 }] as Partial<TransformParams>[]) {
    const r = await render(p)
    assert.ok(r.width <= 8192 && r.height <= 8192 && r.width * r.height <= 25e6, `${JSON.stringify(p)} → ${r.width}x${r.height}`)
  }
})

test('cache keys: every parameter is part of the variant; identical requests share it', async () => {
  const variants: Partial<TransformParams>[] = [{}, { flip: 'h' }, { flip: 'v' }, { or: 90 }, { or: 270 }, { invert: true }, { sat: -100 }, { sat: 50 }, { sharp: 10 },
    { pad: 2 }, { bg: 'ffff0000' }, { bg: 'ff00ff00' }, { fit: 'fillmax', h: 20 }, { fit: 'crop', h: 10, maxW: 40 }, { fit: 'crop', h: 10, minH: 5 }, { dpr: 1.5 }, { fm: 'pjpg' }]
  const paths = new Set<string>()
  for (const v of variants) paths.add((await transformImage(src, 'png', { ...base, w: 20, ...v }, cacheDir)).path)
  assert.equal(paths.size, variants.length)
  assert.equal((await transformImage(src, 'png', { ...base, w: 20, flip: 'h' }, cacheDir)).path, (await transformImage(src, 'png', { ...base, w: 20, flip: 'h' }, cacheDir)).path)
  // Parameters that do not apply are dropped by the parser, so they share the plain variant's key.
  assert.deepEqual(parse('w=20&min-w=5'), parse('w=20'))
  assert.deepEqual(parse('w=20&or=0&sat=0'), parse('w=20'))
})

test('SDK builder: @sanity/image-url method names map to Sanity parameters', () => {
  const b = createImageUrlBuilder({ baseUrl: 'https://cdn.test', projectId: 'p', dataset: 'd' })
  const url = b.image('image-abc-100x50-png').width(40).height(20).fit('crop').minWidth(30).maxWidth(80).minHeight(10).maxHeight(40)
    .bg('#ff0000').flipHorizontal().flipVertical().sharpen(20).saturation(-100).invert(true).pad(4).orientation(90).dpr(2).quality(60).format('pjpg').blur(5).url()
  const q = new URL(url).searchParams
  assert.deepEqual(Object.fromEntries(q), { w: '40', h: '20', fm: 'pjpg', blur: '5', q: '60', fit: 'crop', dpr: '2', 'min-w': '30', 'max-w': '80', 'min-h': '10', 'max-h': '40', bg: 'ff0000', flip: 'hv', sharp: '20', sat: '-100', invert: 'true', pad: '4', or: '90' })
  assert.match(b.image('image-abc-100x50-png').fit('fillmax').url(), /fit=fillmax/)
  assert.throws(() => b.image('image-abc-100x50-png').orientation(45 as never), /Invalid orientation/)
  assert.throws(() => b.image('image-abc-100x50-png').fit('cover' as never), /Invalid fit/)
  // Every URL the builder makes parses on the server.
  assert.ok(parseTransform(new URL(url).searchParams, ''))
})

test('GROQ separe::imageUrl takes the new options; bad values are query errors', () => {
  const view = viewFromDocs([{ _id: 'image-abc-100x50-png', _type: 'separe.imageAsset', url: 'https://cms.test/images/p1/production/abc-100x50.png' }] as Doc[])
  const q = (opts: string) => runQuery(`separe::imageUrl("image-abc-100x50-png", ${opts})`, view, {})
  assert.equal(q('{ "w": 40, "flip": "hv", "or": 270, "sat": -100, "invert": true, "pad": 3, "bg": "f00", "sharp": 9, "fit": "crop", "h": 20, "max-w": 60 }'),
    'https://cms.test/images/p1/production/abc-100x50.png?w=40&h=20&fit=crop&max-w=60&bg=f00&flip=hv&sharp=9&sat=-100&invert=true&pad=3&or=270')
  for (const [opts, msg] of [['{ "bg": "red" }', /"bg"/], ['{ "flip": "x" }', /"flip"/], ['{ "or": 45 }', /"or"/], ['{ "sat": 200 }', /"sat"/], ['{ "invert": "yes" }', /"invert"/], ['{ "pad": -1 }', /"pad"/], ['{ "fit": "cover" }', /"fit"/], ['{ "min-w": -5 }', /"min-w"/]] as const) {
    assert.throws(() => q(opts), (e: unknown) => e instanceof QueryError && msg.test((e as Error).message), opts)
  }
})

test('HTTP: a malformed parameter is a 400 with code and hint; valid ones are served', async () => {
  const h = await securityHarness()
  try {
    const up = await h.call('POST', `/p/${h.pid}/v1/assets/images/production`, { raw: new Uint8Array(await sharp(src).png().toBuffer()) })
    const url = up.json.document.url
    const bad = await h.http.request(`${url}?flip=sideways`)
    assert.equal(bad.status, 400)
    const body = await bad.json() as any
    assert.equal(body.error.code, 'invalid_image_param')
    assert.equal(body.error.details.param, 'flip')
    assert.ok(body.error.hint)
    const ok = await h.http.request(`${url}?w=20&flip=h&or=90&fm=png`)
    assert.equal(ok.status, 200)
    const m = await sharp(Buffer.from(await ok.arrayBuffer())).metadata()
    assert.deepEqual([m.width, m.height], [10, 20])
  } finally { h.cleanup() }
})
