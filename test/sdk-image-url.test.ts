// TES-296: GROQ-lite separe::imageUrl() returns the URL the SDK image builder makes for the same image (crop and
// hotspot applied on the server), so clients in other languages need no crop/hotspot math.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { createImageUrlBuilder } from '../sdk/image.js'
import { runQuery, viewFromDocs, QueryError, type Doc } from '../src/query/index.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'

const HOST = 'https://cms.example.com'
const PID = 'p1', DS = 'production'

/** Deterministic PRNG (mulberry32), so a failing case can be reproduced. */
function rng(seed: number) {
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

test('parity with the SDK builder over 600 random images, crops, hotspots and options', () => {
  const r = rng(296)
  const pick = <T>(xs: T[]) => xs[Math.floor(r() * xs.length)]
  const frac = (max: number) => Math.round(r() * max * 1000) / 1000
  const docs: Doc[] = []
  const cases: { field: Record<string, unknown>; opts: Record<string, unknown>; asset: Record<string, unknown> }[] = []
  for (let i = 0; i < 600; i++) {
    const w = 1 + Math.floor(r() * 5000), h = 1 + Math.floor(r() * 5000)
    const ext = pick(['jpg', 'png', 'webp', 'gif'])
    const sha = (i.toString(16) + 'a'.repeat(40)).slice(0, 40)
    const _id = `image-${sha}-${w}x${h}-${ext}`
    const crop = () => ({ top: frac(0.3), bottom: frac(0.3), left: frac(0.3), right: frac(0.3) })
    const hotspot = () => ({ x: frac(1), y: frac(1), width: 0.05 + frac(0.95), height: 0.05 + frac(0.95) })
    const asset: Record<string, unknown> = { _id, _type: 'separe.imageAsset', url: `${HOST}/images/${PID}/${DS}/${sha}-${w}x${h}.${ext}` }
    if (r() < 0.3) { asset.crop = crop(); asset.hotspot = hotspot() } // TES-230 asset defaults
    docs.push(asset as Doc)
    const field: Record<string, unknown> = { _type: 'image', asset: { _ref: _id } }
    const mode = r()
    if (mode < 0.35) { field.crop = crop(); field.hotspot = hotspot() } else if (mode < 0.5) field.hotspot = hotspot()
    else if (mode < 0.6) field.crop = crop()
    const opts: Record<string, unknown> = {}
    if (r() < 0.8) opts.w = 1 + Math.floor(r() * 2400)
    if (r() < 0.6) opts.h = 1 + Math.floor(r() * 2400)
    if (r() < 0.4) opts.fit = pick(['clip', 'crop', 'fill', 'max', 'min', 'scale'])
    if (r() < 0.4) opts.fm = pick(['jpg', 'png', 'webp', 'avif'])
    if (r() < 0.3) opts.q = 1 + Math.floor(r() * 100)
    if (r() < 0.2) opts.auto = 'format'
    if (r() < 0.2) opts.dpr = pick([1, 1.5, 2, 3])
    if (r() < 0.1) opts.blur = 1 + Math.floor(r() * 50)
    docs.push({ _id: `post-${i}`, _type: 'post', image: field } as Doc)
    cases.push({ field, opts, asset })
  }
  const view = viewFromDocs(docs)
  const builder = createImageUrlBuilder({ apiHost: HOST, projectId: PID, dataset: DS })
  let withRect = 0
  cases.forEach(({ field, opts, asset }, i) => {
    let b = builder.image({ ...field, asset } as any) // what a JS client builds from `image{..., asset->}`
    if (opts.w) b = b.width(opts.w as number)
    if (opts.h) b = b.height(opts.h as number)
    if (opts.fit) b = b.fit(opts.fit as any)
    if (opts.fm) b = b.format(opts.fm as any)
    if (opts.q) b = b.quality(opts.q as number)
    if (opts.auto) b = b.auto('format')
    if (opts.dpr) b = b.dpr(opts.dpr as number)
    if (opts.blur) b = b.blur(opts.blur as number)
    const want = b.url()
    if (want.includes('rect=')) withRect++
    const got = runQuery(`*[_id == $id][0]{ "url": separe::imageUrl(image, $opts) }.url`, view, { id: `post-${i}`, opts })
    assert.equal(got, want, `case ${i}: ${JSON.stringify({ field, opts, asset })}`)
    // The dereferenced field and the asset document give the same URL as the reference.
    if (i % 25 === 0) {
      assert.equal(runQuery(`*[_id == $id][0]{ "url": separe::imageUrl(image{..., asset->}, $opts) }.url`, view, { id: `post-${i}`, opts }), want)
    }
  })
  assert.ok(withRect > 200, `crop/hotspot cases exercised (${withRect})`)
})

test('inline options, asset ids, null for non-images, errors for bad options', () => {
  const view = viewFromDocs([
    { _id: 'image-abc-800x600-jpg', _type: 'separe.imageAsset', url: 'https://cms.test/images/p1/production/abc-800x600.jpg' },
    { _id: 'p', _type: 'post', image: { asset: { _ref: 'image-abc-800x600-jpg' }, hotspot: { x: 0.25, y: 0.5, width: 0.1, height: 0.1 } }, missing: { asset: { _ref: 'image-nope-1x1-png' } } },
  ] as Doc[])
  const q = (query: string, params = {}) => runQuery(query, view, params)
  // The asset url is absolute, as the SDK builder with the CMS host as baseUrl makes it.
  assert.equal(q('*[_id == "p"][0]{ "u": separe::imageUrl(image, { "w": 400, "h": 400, "fm": "webp" }) }.u'),
    createImageUrlBuilder({ baseUrl: 'https://cms.test', projectId: 'p1', dataset: 'production' }).image({ asset: { _ref: 'image-abc-800x600-jpg' }, hotspot: { x: 0.25, y: 0.5, width: 0.1, height: 0.1 } } as any).size(400, 400).format('webp').url())
  assert.equal(q('*[_id == "p"][0]{ "u": separe::imageUrl(image, { "w": 400, "h": 400 }) }.u'), 'https://cms.test/images/p1/production/abc-800x600.jpg?rect=0,0,600,600&w=400&h=400')
  assert.equal(q('*[_id == "p"][0]{ "u": separe::imageUrl(image) }.u'), 'https://cms.test/images/p1/production/abc-800x600.jpg')
  assert.equal(q('separe::imageUrl("image-abc-800x600-jpg", { "w": 100 })'), 'https://cms.test/images/p1/production/abc-800x600.jpg?w=100')
  assert.equal(q('*[_id == "p"][0]{ "u": separe::imageUrl(missing) }.u'), null, 'unknown asset')
  assert.equal(q('separe::imageUrl(null)'), null)
  assert.equal(q('separe::imageUrl("hello")'), null)
  assert.equal(q('separe::imageUrl({ "title": "x" })'), null)
  for (const [opts, msg] of [['{ "width": 1 }', /no option "width"/], ['{ "fit": "cover" }', /"fit" must be one of/], ['{ "fm": "gif" }', /"fm" must be one of/],
    ['{ "w": -1 }', /positive number/], ['{ "w": "800" }', /positive number/], ['{ "auto": "compress" }', /"auto" can only be "format"/], ['"x"', /must be an object/]] as const) {
    assert.throws(() => q(`*[_id == "p"][0]{ "u": separe::imageUrl(image, ${opts}) }`), (e: unknown) => e instanceof QueryError && msg.test((e as Error).message), opts)
  }
})

test('HTTP: anonymous query over an uploaded image matches the SDK builder configured for the server', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-image-url-'))
  try {
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
    app.setupToken = 'setup-img'
    const http = createHttpApp(app)
    const setup = await http.request('http://cms.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ setupToken: 'setup-img', email: 'owner@test.dev', password: 'password1234', projectName: 'Img' }) })
    const s = await setup.json() as { project: { id: string }; csrfToken: string }
    const cookie = setup.headers.get('set-cookie')!.split(';')[0]
    const pid = s.project.id
    const tok = await (await http.request(`http://cms.test/v1/projects/${pid}/tokens`, { method: 'POST',
      headers: { cookie, 'x-csrf-token': s.csrfToken, 'content-type': 'application/json' },
      body: JSON.stringify({ label: 'up', permissions: ['content:read', 'assets:write'] }) })).json() as { secret: string }
    const png = await sharp({ create: { width: 640, height: 480, channels: 3, background: '#3366aa' } }).png().toBuffer()
    const up = await http.request(`http://cms.test/p/${pid}/v1/assets/images/production?filename=a.png`, { method: 'POST',
      headers: { authorization: `Bearer ${tok.secret}`, 'content-type': 'image/png' }, body: new Uint8Array(png) })
    assert.equal(up.status, 201)
    const asset = (await up.json() as { document: { _id: string } }).document
    const field = { asset: { _ref: asset._id }, crop: { top: 0.1, bottom: 0, left: 0.2, right: 0 }, hotspot: { x: 0.7, y: 0.6, width: 0.2, height: 0.2 } }
    const query = 'separe::imageUrl($image, { "w": 300, "h": 300, "fit": "crop", "fm": "webp", "q": 70 })'
    const url = `http://cms.test/p/${pid}/v2026-11-01/data/query/production?query=${encodeURIComponent(query)}&$image=${encodeURIComponent(JSON.stringify(field))}`
    const res = await http.request(url)
    assert.equal(res.status, 200)
    const got = (await res.json() as { result: string }).result
    const want = createImageUrlBuilder({ apiHost: 'http://cms.test', projectId: pid, dataset: 'production' }).image(field as any).size(300, 300).fit('crop').format('webp').quality(70).url()
    assert.equal(got, want)
    assert.match(got, /\?rect=\d+,\d+,\d+,\d+&w=300&h=300&fm=webp&q=70&fit=crop$/)
    // The URL works: the image CDN serves it.
    const img = await http.request(got)
    assert.equal(img.status, 200)
    assert.equal(img.headers.get('content-type'), 'image/webp')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})
