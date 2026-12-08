// Animated images (GIF, animated WebP) are served as uploaded at every image URL, whatever the transform parameters
// (a transform keeps one frame); only an explicit fm=jpg, pjpg or png makes a still of the first frame (a poster).
// Still images transform as before, the upload records frames and duration, and private datasets stay gated.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const get = (path: string, headers: Record<string, string> = {}) => h.http.request(`http://cms.test${path}`, { headers })
const pathOf = (url: string) => new URL(url).pathname
const WEBP = 'image/avif,image/webp,image/apng,*/*'

/** An animated GIF: one flat colour per frame. */
async function animatedGif(colours: string[], width = 120, height = 80, delay = 100): Promise<Buffer> {
  const frames = await Promise.all(colours.map((c) => sharp({ create: { width, height, channels: 3, background: c } }).png().toBuffer()))
  return sharp(frames, { join: { animated: true } }).gif({ delay: colours.map(() => delay), loop: 0 }).toBuffer()
}
const same = async (r: Response, file: Buffer) => Buffer.compare(Buffer.from(await r.arrayBuffer()), file) === 0

const gif = await animatedGif(['#ff0000', '#00ff00', '#0000ff'])
const up = await h.call('POST', `${P}/assets/images/production?filename=pan.gif`, { raw: new Uint8Array(gif) })
assert.equal(up.status, 201, up.text)
const asset = up.json.document
const path = pathOf(asset.url)

test('upload: frames and the duration of one run are in the metadata', () => {
  assert.equal(asset.metadata.frames, 3)
  assert.equal(asset.metadata.animationDuration, 0.3)
})

test('an animated GIF is served as uploaded whatever the transform parameters (the animation is kept)', async () => {
  for (const q of ['w=200&auto=format', 'w=40&h=40&fit=crop', 'fm=webp&q=80', 'fm=avif', 'w=1200&auto=format&dpr=2', 'blur=20', 'rect=0,0,60,40&w=30', '', 'original=1']) {
    const r = await get(`${path}${q ? `?${q}` : ''}`, { accept: WEBP })
    assert.equal(r.status, 200, q)
    assert.equal(r.headers.get('content-type'), 'image/gif', q)
    assert.ok(await same(r, gif), `${q}: the stored bytes`)
    assert.equal(r.headers.get('vary'), null, `${q}: the response does not depend on Accept`)
    assert.match(r.headers.get('cache-control') ?? '', /public, max-age=31536000, immutable/)
    assert.ok(r.headers.get('cache-tag'), q)
  }
  // The asset's URLs say so: no presets for an animation, the plain URL is what websites get.
  const detail = await h.call('GET', `${P}/assets/production/${asset._id}`)
  assert.equal(detail.status, 200, detail.text)
  assert.equal(detail.json.urls.optimized, asset.url)
  assert.equal(detail.json.urls.presets, undefined)
  assert.match(detail.json.urls.animated, /served as uploaded/)
  // Malformed parameters are still refused.
  assert.equal((await get(`${path}?w=abc`)).status, 400)
})

test('an explicit fm=jpg, pjpg or png gives a still of the first frame (a poster)', async () => {
  for (const [q, type] of [['w=60&fm=jpg', 'image/jpeg'], ['w=60&fm=pjpg', 'image/jpeg'], ['w=60&fm=png', 'image/png']] as const) {
    const r = await get(`${path}?${q}`, { accept: WEBP })
    assert.equal(r.status, 200, q)
    assert.equal(r.headers.get('content-type'), type, q)
    const body = Buffer.from(await r.arrayBuffer())
    const m = await sharp(body).metadata()
    assert.deepEqual([m.pages ?? 1, m.width, m.height], [1, 60, 40], `${q}: one frame, not a strip`)
    const { data } = await sharp(body).raw().toBuffer({ resolveWithObject: true })
    assert.ok(data[0] > 200 && data[1] < 60, `${q}: the first (red) frame`)
  }
})

test('a still image still transforms', async () => {
  const png = await sharp({ create: { width: 120, height: 80, channels: 3, background: '#336699' } }).png().toBuffer()
  const still = await h.call('POST', `${P}/assets/images/production?filename=still.png`, { raw: new Uint8Array(png) })
  assert.equal(still.status, 201, still.text)
  assert.equal(still.json.document.metadata.frames, undefined)
  const r = await get(`${pathOf(still.json.document.url)}?w=60&auto=format`, { accept: WEBP })
  assert.equal(r.headers.get('content-type'), 'image/webp', 'TES-707: WebP first, the AVIF follows in the background')
  assert.equal(r.headers.get('vary'), 'Accept')
  assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).width, 60)
})

test('private datasets: an animation still needs a signed URL, with or without parameters', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
  // Other bytes than the public GIF: an asset that a public dataset also holds is public.
  const other = await animatedGif(['#ffff00', '#00ffff'])
  const r = await h.call('POST', `${P}/assets/images/secret?filename=pan.gif`, { raw: new Uint8Array(other) })
  assert.equal(r.status, 201, r.text)
  const signed = new URL(r.json.document.url)
  assert.equal((await get(`${signed.pathname}?w=200&auto=format`, { accept: WEBP })).status, 403)
  assert.equal((await get(signed.pathname, { accept: WEBP })).status, 403)
  const ok = await get(`${signed.pathname}${signed.search}&w=200&auto=format`, { accept: WEBP })
  assert.equal(ok.status, 200)
  assert.match(ok.headers.get('cache-control') ?? '', /private/)
  assert.equal(ok.headers.get('cache-tag'), null)
  assert.ok(await same(ok, other))
})
