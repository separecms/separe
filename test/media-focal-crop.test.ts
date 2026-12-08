// TES-020: focal-point aware cropping on the image CDN (Sanity's crop=focalpoint&fp-x&fp-y, crop=center/entropy/edges).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { parseTransform, focalRegion, transformImage, type TransformParams } from '../src/media/media.ts'
import { SepareError } from '../src/lib/errors.ts'
import { createImageUrlBuilder, hotspotFocal } from '../sdk/image.js'
import { runQuery, viewFromDocs, QueryError, type Doc } from '../src/query/index.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-focal-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))

const parse = (qs: string) => parseTransform(new URLSearchParams(qs), '')
const code = (c: string) => (e: unknown) => e instanceof SepareError && e.code === c && typeof e.hint === 'string' && e.status === 400

test('parseTransform: crop modes and focal point, canonical and only where they apply', () => {
  const p = parse('w=100&h=100&fit=crop&crop=focalpoint&fp-x=0.25&fp-y=0.75')!
  assert.equal(p.crop, 'focalpoint')
  assert.deepEqual(p.fp, [0.25, 0.75])
  // A missing coordinate is the centre (Sanity); the centre itself is the default crop (same variant as no crop).
  assert.deepEqual(parse('w=100&h=100&fit=crop&crop=focalpoint&fp-x=0.1')!.fp, [0.1, 0.5])
  const centre = parse('w=100&h=100&fit=crop&crop=focalpoint')!
  assert.equal(centre.crop, undefined)
  assert.equal(centre.fp, undefined)
  assert.equal(parse('w=100&h=100&fit=crop&crop=center')!.crop, undefined)
  // fp-x/fp-y alone imply crop=focalpoint (@sanity/image-url's focalPoint() emits no crop).
  assert.equal(parse('w=100&h=100&fit=crop&fp-x=0.9&fp-y=0.2')!.crop, 'focalpoint')
  // Edges: one per axis, any order, canonical vertical first.
  assert.equal(parse('w=10&h=10&fit=crop&crop=left,top')!.crop, 'top,left')
  assert.equal(parse('w=10&h=10&fit=crop&crop=entropy')!.crop, 'entropy')
  assert.equal(parse('w=10&h=10&fit=crop&crop=focalpoint&fp-x=0.2&crop=ignored')!.crop, 'focalpoint', 'first value wins, like every parameter')
  // Ignored (and kept out of the variant) unless fit=crop with both w and h; other modes ignore fp.
  for (const qs of ['w=100&crop=focalpoint&fp-x=0.2', 'w=100&h=100&fit=clip&crop=top', 'w=100&fit=crop&crop=focalpoint&fp-x=0.2']) {
    const x = parse(qs)!
    assert.equal(x.crop, undefined, qs)
    assert.equal(x.fp, undefined, qs)
  }
  assert.equal(parse('w=10&h=10&fit=crop&crop=entropy&fp-x=0.2')!.fp, undefined)
  // crop or fp alone make it a transform request (so bad values are reported, not served as the original).
  assert.ok(parse('crop=top'))
  assert.ok(parse('fp-x=0.5'))
})

test('parseTransform: invalid crop modes and focal points are 400s with a stable code and a hint', () => {
  for (const qs of ['fp-x=2', 'fp-x=-0.1', 'fp-y=abc', 'fp-y=', 'fp-x=NaN', 'fp-x=Infinity']) {
    assert.throws(() => parse(`w=10&h=10&fit=crop&crop=focalpoint&${qs}`), code('invalid_focal_point'), qs)
  }
  for (const qs of ['crop=faces', 'crop=', 'crop=top,bottom', 'crop=left,right', 'crop=focalpoint,top', 'crop=center,entropy']) {
    assert.throws(() => parse(`w=10&h=10&fit=crop&${qs}`), code('invalid_crop_mode'), qs)
  }
  // Validated even where they would be ignored.
  assert.throws(() => parse('w=10&fp-x=5'), code('invalid_focal_point'))
})

test('focalRegion: the output-aspect window around the focal point, clamped to the image', () => {
  assert.deepEqual(focalRegion(1000, 500, 100, 100, [0.5, 0.5]), { left: 250, top: 0, width: 500, height: 500 })
  assert.deepEqual(focalRegion(1000, 500, 100, 100, [0, 0.5]), { left: 0, top: 0, width: 500, height: 500 })
  assert.deepEqual(focalRegion(1000, 500, 100, 100, [1, 0.5]), { left: 500, top: 0, width: 500, height: 500 })
  assert.deepEqual(focalRegion(1000, 500, 100, 100, [0.3, 0.9]), { left: 50, top: 0, width: 500, height: 500 })
  assert.deepEqual(focalRegion(400, 800, 200, 100, [0.5, 0.1]), { left: 0, top: 0, width: 400, height: 200 })
  assert.deepEqual(focalRegion(400, 800, 200, 100, [0.5, 0.6]), { left: 0, top: 380, width: 400, height: 200 })
  assert.deepEqual(focalRegion(400, 800, 200, 100, [0.5, 1]), { left: 0, top: 600, width: 400, height: 200 })
})

/** 400×200: red left quarter, white middle, blue right quarter. */
const bands = async () => {
  const red = await sharp({ create: { width: 100, height: 200, channels: 3, background: '#ff0000' } }).png().toBuffer()
  const blue = await sharp({ create: { width: 100, height: 200, channels: 3, background: '#0000ff' } }).png().toBuffer()
  return sharp({ create: { width: 400, height: 200, channels: 3, background: '#ffffff' } })
    .composite([{ input: red, left: 0, top: 0 }, { input: blue, left: 300, top: 0 }]).png().toBuffer()
}
const meanRgb = async (path: string) => {
  const { channels } = await sharp(path).stats()
  return channels.slice(0, 3).map((c) => Math.round(c.mean))
}

test('transformImage: focal point, edges and centre crop the right pixels, each in its own cache entry', async () => {
  const src = join(dir, 'bands.png')
  writeFileSync(src, await bands())
  const cacheDir = join(dir, 'cache')
  const p = (extra: Partial<TransformParams>): TransformParams => ({ w: 50, h: 50, fit: 'crop', fm: 'png', q: 75, dpr: 1, ...extra })
  const left = await transformImage(src, 'png', p({ crop: 'focalpoint', fp: [0.1, 0.5] }), cacheDir)
  const right = await transformImage(src, 'png', p({ crop: 'focalpoint', fp: [0.9, 0.5] }), cacheDir)
  const centre = await transformImage(src, 'png', p({}), cacheDir)
  const edgeLeft = await transformImage(src, 'png', p({ crop: 'left' }), cacheDir)
  const edgeRight = await transformImage(src, 'png', p({ crop: 'right' }), cacheDir)
  const entropy = await transformImage(src, 'png', p({ crop: 'entropy' }), cacheDir)
  // The window is 200×200: fp-x=0.1 clamps to the left half (red + white), 0.9 to the right half (white + blue).
  const [lr, , lb] = await meanRgb(left.path)
  const [rr, , rb] = await meanRgb(right.path)
  assert.ok(lr > 240 && lb < 140, `left focal point keeps red: ${lr},${lb}`)
  assert.ok(rb > 240 && rr < 140, `right focal point keeps blue: ${rr},${rb}`)
  assert.deepEqual(await meanRgb(edgeLeft.path), await meanRgb(left.path))
  assert.deepEqual(await meanRgb(edgeRight.path), await meanRgb(right.path))
  const [cr, cg, cb] = await meanRgb(centre.path)
  assert.ok(cr > 240 && cg > 240 && cb > 240, 'centre is the white middle')
  assert.ok((await sharp(entropy.path).metadata()).width === 50)
  const keys = new Set([left, right, centre, edgeLeft, edgeRight, entropy].map((x) => x.etag))
  assert.equal(keys.size, 6, 'no two crops share a cache key')
  // The same params hit the same entry; the focal point is combined with rect into one extract.
  assert.equal((await transformImage(src, 'png', p({ crop: 'focalpoint', fp: [0.1, 0.5] }), cacheDir)).path, left.path)
  const inRect = await transformImage(src, 'png', p({ rect: [200, 0, 200, 200], crop: 'focalpoint', fp: [1, 0.5] }), cacheDir)
  const [ir, , ib] = await meanRgb(inRect.path)
  assert.ok(ib > 240 && ir < 140, 'fp is relative to the rect')
  // Keys of variants without a crop mode are unchanged by TES-020 (existing disk caches stay valid).
  assert.equal(centre.etag.length, 64)
})

test('SDK: crop() and focalPoint() like @sanity/image-url; crop("focalpoint") alone centres on the hotspot', () => {
  const b = createImageUrlBuilder({ baseUrl: 'https://cms.test', projectId: 'p1', dataset: 'production' })
  const id = 'image-abc-1000x500-jpg'
  const field = { asset: { _ref: id }, hotspot: { x: 0.8, y: 0.3, width: 0.1, height: 0.1 }, crop: { top: 0, bottom: 0, left: 0.2, right: 0 } }
  // Default: the hotspot rectangle (unchanged).
  assert.equal(b.image(field).size(100, 100).fit('crop').url(), 'https://cms.test/images/p1/production/abc-1000x500.jpg?rect=500,0,500,500&w=100&h=100&fit=crop')
  // An explicit focal point replaces the rectangle (Sanity's builder skips its fit when focalPoint or crop is set).
  assert.equal(b.image(field).size(100, 100).fit('crop').focalPoint(0.25, 0.4).crop('focalpoint').url(),
    'https://cms.test/images/p1/production/abc-1000x500.jpg?fp-x=0.25&fp-y=0.4&w=100&h=100&fit=crop&crop=focalpoint')
  assert.equal(b.image(id).width(300).height(200).fit('crop').crop('top,left').url(), 'https://cms.test/images/p1/production/abc-1000x500.jpg?w=300&h=200&fit=crop&crop=top%2Cleft')
  assert.equal(b.image(id).size(300, 200).fit('crop').crop('entropy').url(), 'https://cms.test/images/p1/production/abc-1000x500.jpg?w=300&h=200&fit=crop&crop=entropy')
  // crop('focalpoint') without focalPoint(): the crop area as rect and the hotspot centre inside it.
  assert.equal(b.image(field).size(100, 100).fit('crop').crop('focalpoint').url(),
    'https://cms.test/images/p1/production/abc-1000x500.jpg?rect=200,0,800,500&fp-x=0.75&fp-y=0.3&w=100&h=100&fit=crop&crop=focalpoint')
  // The asset's default hotspot applies when the asset is dereferenced (TES-230).
  const asset = { _id: id, url: 'https://cms.test/images/p1/production/abc-1000x500.jpg', hotspot: { x: 0.1, y: 0.9, width: 0.2, height: 0.2 } }
  assert.equal(b.image({ asset }).size(100, 100).fit('crop').crop('focalpoint').url(),
    'https://cms.test/images/p1/production/abc-1000x500.jpg?fp-x=0.1&fp-y=0.9&w=100&h=100&fit=crop&crop=focalpoint')
  // No hotspot: exactly Sanity's URL (the server centres).
  assert.equal(b.image(id).size(100, 100).fit('crop').crop('focalpoint').url(), 'https://cms.test/images/p1/production/abc-1000x500.jpg?w=100&h=100&fit=crop&crop=focalpoint')
  assert.deepEqual(hotspotFocal({ asset: { width: 1000, height: 500 }, crop: { top: 0, bottom: 0, left: 0, right: 0 }, hotspot: { x: 0.5, y: 0.5, width: 1, height: 1 } }).focal, null)
  assert.throws(() => b.image(id).crop('faces' as never), /Invalid crop mode/)
  assert.throws(() => b.image(id).focalPoint(1.5, 0), /0 to 1/)
})

test('GROQ separe::imageUrl: crop and fp-x/fp-y options match the SDK; bad values are query errors', () => {
  const view = viewFromDocs([
    { _id: 'image-abc-1000x500-jpg', _type: 'separe.imageAsset', url: 'https://cms.test/images/p1/production/abc-1000x500.jpg', hotspot: { x: 0.1, y: 0.9, width: 0.2, height: 0.2 } },
    { _id: 'p', _type: 'post', image: { asset: { _ref: 'image-abc-1000x500-jpg' } } },
  ] as Doc[])
  const q = (query: string) => runQuery(query, view, {})
  assert.equal(q('*[_id == "p"][0]{ "u": separe::imageUrl(image, { "w": 100, "h": 100, "fit": "crop", "crop": "focalpoint" }) }.u'),
    'https://cms.test/images/p1/production/abc-1000x500.jpg?fp-x=0.1&fp-y=0.9&w=100&h=100&fit=crop&crop=focalpoint', 'the asset default hotspot, made explicit in the URL')
  assert.equal(q('*[_id == "p"][0]{ "u": separe::imageUrl(image, { "w": 100, "h": 100, "fit": "crop", "crop": "focalpoint", "fp-x": 0.6, "fp-y": 0.2 }) }.u'),
    'https://cms.test/images/p1/production/abc-1000x500.jpg?fp-x=0.6&fp-y=0.2&w=100&h=100&fit=crop&crop=focalpoint')
  for (const [opts, msg] of [['{ "crop": "faces" }', /"crop" must be one of/], ['{ "fp-x": 2, "fp-y": 0 }', /from 0 to 1/], ['{ "fp-x": 0.5 }', /go together/]] as const) {
    assert.throws(() => q(`*[_id == "p"][0]{ "u": separe::imageUrl(image, ${opts}) }`), (e: unknown) => e instanceof QueryError && msg.test((e as Error).message), opts)
  }
})

test('HTTP: focal crops are served and cached per focal point; invalid values are 400 with code and hint', async () => {
  const app = new App(loadConfig({ dataDir: join(dir, 'app'), publicUrl: 'http://cms.test' }))
  app.setupToken = 'setup-focal'
  const http = createHttpApp(app)
  const setup = await http.request('http://cms.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: 'setup-focal', email: 'owner@test.dev', password: 'password1234', projectName: 'Focal' }) })
  const s = await setup.json() as { project: { id: string }; csrfToken: string }
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]
  const pid = s.project.id
  const tok = await (await http.request(`http://cms.test/v1/projects/${pid}/tokens`, { method: 'POST',
    headers: { cookie, 'x-csrf-token': s.csrfToken, 'content-type': 'application/json' },
    body: JSON.stringify({ label: 'up', permissions: ['content:read', 'assets:write'] }) })).json() as { secret: string }
  const up = await http.request(`http://cms.test/p/${pid}/v1/assets/images/production?filename=bands.png`, { method: 'POST',
    headers: { authorization: `Bearer ${tok.secret}`, 'content-type': 'image/png' }, body: new Uint8Array(await bands()) })
  assert.equal(up.status, 201)
  const path = new URL(((await up.json()) as { document: { url: string } }).document.url).pathname
  const get = (qs: string) => http.request(`http://cms.test${path}?${qs}`)

  const a = await get('w=50&h=50&fit=crop&crop=focalpoint&fp-x=0&fp-y=0.5&fm=png')
  const b = await get('w=50&h=50&fit=crop&crop=focalpoint&fp-x=1&fp-y=0.5&fm=png')
  const c = await get('w=50&h=50&fit=crop&fp-x=1&fp-y=0.5&fm=png') // fp alone implies focalpoint
  assert.equal(a.status, 200)
  assert.equal(b.status, 200)
  assert.notEqual(a.headers.get('etag'), b.headers.get('etag'), 'different focal points never share a cached variant')
  assert.equal(b.headers.get('etag'), c.headers.get('etag'))
  const px = async (r: Response) => { const { channels } = await sharp(Buffer.from(await r.arrayBuffer())).stats(); return channels.slice(0, 3).map((x) => Math.round(x.mean)) }
  assert.ok((await px(a))[0] > 240 && (await px(b))[2] > 240)
  // Anonymous, and the same rules as everywhere else on the CDN (no auth needed for public images).
  for (const [qs, want] of [['w=50&h=50&fit=crop&crop=focalpoint&fp-x=1.5&fp-y=0.5', 'invalid_focal_point'], ['w=50&h=50&fit=crop&crop=faces', 'invalid_crop_mode']] as const) {
    const r = await get(qs)
    assert.equal(r.status, 400, qs)
    const body = await r.json() as { error: { code: string; hint?: string } }
    assert.equal(body.error.code, want)
    assert.ok(body.error.hint && /fp-x|crop/.test(body.error.hint))
  }
})
