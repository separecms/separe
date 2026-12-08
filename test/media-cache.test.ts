// TES-146: LRU eviction of the image transform cache (SEPARE_IMAGE_CACHE_MB). Under load: identical requests share
// one transform, the queue is bounded, and a public image URL whose size is not ready in time answers with a fallback
// image (never a 503, which a browser shows as a broken image).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readdirSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { createHttpApp } from '../src/server/http.ts'
import { transformImage, transformCache, setTransformLimits, withTransformSlot, transformPoolStats, parseTransform, type TransformParams } from '../src/media/media.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-media-cache-'))
test.after(() => rmSync(dir, { recursive: true, force: true }))

const noise = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer()
const params = (w: number): TransformParams => ({ w, fit: 'max', fm: 'png', q: 75, dpr: 1 })
const cacheFiles = (cacheDir: string) => existsSync(cacheDir) ? readdirSync(cacheDir, { recursive: true }).map(String).filter((f) => /\.(png|avif|webp)$/.test(f)) : []
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
/** Hold the only transform slot (a busy pool) until the returned function is called. */
function holdPool(limits: Parameters<typeof setTransformLimits>[0]): () => Promise<void> {
  const prev = setTransformLimits({ concurrency: 1, burst: 1, ...limits }) // TES-707: no burst slots either
  let release!: () => void
  const held = withTransformSlot(() => new Promise<void>((r) => { release = r }))
  return async () => { release(); await held; setTransformLimits(prev) }
}
/** Wait until no transform runs or waits. */
async function idle() { for (let i = 0; i < 500 && transformPoolStats().waiting + transformPoolStats().active > 0; i++) await sleep(10) }

/** A server with one project and an uploaded 400×300 noise PNG; returns its image path and helpers. */
async function server(name: string, opts: { imageCacheMb?: number } = {}) {
  const app = new App(loadConfig({ dataDir: join(dir, name), publicUrl: 'http://cms.test', ...opts }))
  app.setupToken = `setup-${name}`
  const http = createHttpApp(app)
  const setup = await http.request('http://cms.test/v1/auth/setup', { method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ setupToken: `setup-${name}`, email: 'owner@test.dev', password: 'password1234', projectName: 'Media' }) })
  const s = await setup.json() as { project: { id: string }; csrfToken: string }
  const cookie = setup.headers.get('set-cookie')!.split(';')[0]
  const pid = s.project.id
  const session = { cookie, 'x-csrf-token': s.csrfToken, 'content-type': 'application/json' }
  const tok = await (await http.request(`http://cms.test/v1/projects/${pid}/tokens`, { method: 'POST', headers: session,
    body: JSON.stringify({ label: 'up', permissions: ['content:read', 'content:write', 'assets:write'] }) })).json() as { secret: string }
  const up = await http.request(`http://cms.test/p/${pid}/v1/assets/images/production?filename=noise.png`, { method: 'POST',
    headers: { authorization: `Bearer ${tok.secret}`, 'content-type': 'image/png' }, body: new Uint8Array(await noise(400, 300)) })
  assert.equal(up.status, 201)
  const path = new URL(((await up.json()) as { document: { url: string } }).document.url).pathname
  const get = (q: string, headers: Record<string, string> = {}) => http.request(`http://cms.test${path}${q}`, { headers })
  return { app, http, pid, session, get }
}
const AVIF_ACCEPT = { accept: 'image/avif,image/webp,*/*' }

test('transform cache evicts least recently used files beyond the size cap', async () => {
  const src = join(dir, 'source.png')
  writeFileSync(src, await noise(600, 400))
  const probeDir = join(dir, 'probe')
  const probe = await transformImage(src, 'png', params(200), probeDir)
  const size = transformCache(probeDir).total
  assert.ok(size > 1000, 'noise output has a meaningful size')

  const cacheDir = join(dir, 'lru')
  const max = Math.floor(size * 2.5) // room for two outputs of about this size, not three
  const a = await transformImage(src, 'png', params(200), cacheDir, { maxCacheBytes: max })
  const b = await transformImage(src, 'png', params(199), cacheDir, { maxCacheBytes: max })
  assert.ok(existsSync(a.path) && existsSync(b.path))
  // A hit makes `a` the most recently used entry, so the next miss evicts `b`.
  assert.equal((await transformImage(src, 'png', params(200), cacheDir, { maxCacheBytes: max })).path, a.path)
  const c = await transformImage(src, 'png', params(198), cacheDir, { maxCacheBytes: max })
  assert.ok(existsSync(a.path), 'recently used entry kept')
  assert.ok(!existsSync(b.path), 'least recently used entry evicted')
  assert.ok(existsSync(c.path), 'new entry kept')
  assert.ok(transformCache(cacheDir).total <= max)
  assert.equal(probe.contentType, 'image/png')
  assert.equal(transformCache(cacheDir).entries.size, 2)
})

test('identical concurrent requests share one transform; the queue is bounded', async () => {
  const src = join(dir, 'shared.png')
  writeFileSync(src, await noise(300, 200))
  const cacheDir = join(dir, 'shared')
  const free = holdPool({ waitMs: 5_000, maxQueue: 2 })
  try {
    const same = Array.from({ length: 6 }, () => transformImage(src, 'png', params(50), cacheDir))
    assert.equal(transformPoolStats().waiting, 1, 'six identical requests queue one transform')
    const other = transformImage(src, 'png', params(40), cacheDir)
    assert.equal(transformPoolStats().waiting, 2)
    // The queue is full: a new size is refused at once and not queued, so endless sizes cannot pile up work.
    await assert.rejects(transformImage(src, 'png', params(30), cacheDir), (e: any) => e.status === 503 && e.code === 'overloaded' && e.details?.queued === false)
    assert.equal(transformPoolStats().waiting, 2)
    await free()
    const outs = await Promise.all(same)
    assert.equal(new Set(outs.map((o) => o.path)).size, 1)
    assert.equal((await other).contentType, 'image/png')
    assert.equal(cacheFiles(cacheDir).length, 2, 'one file per size, none for the refused one')
  } finally { await free() }
  await idle()
  assert.equal(transformPoolStats().active, 0)
})

test('a transform that is not ready in time keeps going and lands in the cache', async () => {
  const src = join(dir, 'late.png')
  writeFileSync(src, await noise(300, 200))
  const cacheDir = join(dir, 'late')
  const free = holdPool({ waitMs: 30 })
  try {
    await assert.rejects(transformImage(src, 'png', params(60), cacheDir), (e: any) => e.code === 'overloaded' && e.details?.queued === true && e.headers?.['retry-after'] === '5')
    assert.equal(transformPoolStats().waiting, 1, 'still queued')
  } finally { await free() }
  await idle()
  assert.equal(cacheFiles(cacheDir).length, 1, 'made for the next request')
})

test('without fit a small image is enlarged, as on Sanity (clip); fit=max never enlarges', async () => {
  assert.equal(parseTransform(new URLSearchParams('w=2000'), '')!.fit, 'clip')
  assert.equal(parseTransform(new URLSearchParams('w=2000&fit=max'), '')!.fit, 'max')
  const src = join(dir, 'small.png')
  writeFileSync(src, await noise(1000, 640))
  const cacheDir = join(dir, 'upscale')
  const size = async (q: string) => {
    const o = await transformImage(src, 'png', parseTransform(new URLSearchParams(q), '')!, cacheDir)
    const m = await sharp(o.path).metadata()
    return [m.width, m.height]
  }
  assert.deepEqual(await size('w=2000'), [2000, 1280])
  assert.deepEqual(await size('w=500&dpr=3'), [1500, 960])
  assert.deepEqual(await size('w=500'), [500, 320])
  assert.deepEqual(await size('w=2000&fit=max'), [1000, 640])
  assert.deepEqual(await size('w=2000&h=2000&fit=max'), [1000, 640])
  assert.deepEqual(await size('w=500&dpr=3&fit=max'), [1000, 640])
  // The output limits still hold: 8192 px a side and 25 megapixels.
  assert.deepEqual(await size('w=5000&dpr=5'), [6243, 3996])
})

test('HTTP: SEPARE_IMAGE_CACHE_MB caps the cache; a busy pool answers with a fallback image, never 503', async () => {
  const { app, http, pid, session, get } = await server('app', { imageCacheMb: 1 / 1024 }) // 1 KB: keeps only the newest file
  assert.equal((await get('?w=120&fm=png')).status, 200)
  assert.equal((await get('?w=110&fm=png')).status, 200)
  assert.equal(cacheFiles(app.cacheDir).length, 1, 'only the newest transform survives a 1 KB cap')

  const fallbacksBefore = transformPoolStats().fallbacks
  const free = holdPool({ waitMs: 30 })
  try {
    // A page's first visit: many new sizes at once. Every answer is an image a browser can show.
    const answers = await Promise.all([100, 90, 80, 70, 60, 50, 40, 30].map((w) => get(`?w=${w}&auto=format`, AVIF_ACCEPT)))
    for (const r of answers) {
      assert.equal(r.status, 200)
      assert.equal(r.headers.get('cache-control'), 'no-store', 'a fallback is never kept by a browser or CDN')
      assert.equal(r.headers.get('x-image-fallback'), 'original')
      assert.equal(r.headers.get('content-type'), 'image/png')
      assert.equal(r.headers.get('etag'), null)
      const m = await sharp(Buffer.from(await r.arrayBuffer())).metadata()
      assert.deepEqual([m.width, m.height], [400, 300], 'the stored file')
    }
    assert.equal(transformPoolStats().fallbacks - fallbacksBefore, 8)
    // Cached sizes never wait for a slot.
    const hit = await get('?w=110&fm=png')
    assert.equal(hit.status, 200)
    assert.equal(hit.headers.get('x-image-fallback'), null)
  } finally { await free() }
  // The sizes were still made: the next request gets the real variant, cached for good. (TES-707: the WebP made for
  // an AVIF request; with a 1 KB cache no AVIF is made in the background, see media-warm.test.ts.)
  await idle()
  const real = await get('?w=100&auto=format', { accept: 'image/webp,*/*' })
  assert.equal(real.status, 200)
  assert.equal(real.headers.get('content-type'), 'image/webp')
  assert.match(real.headers.get('cache-control')!, /immutable/)
  assert.equal(real.headers.get('x-image-fallback'), null)

  // The abuse limits still deny under load: a "presets only" project refuses free parameters to anonymous requests.
  const patch = await http.request(`http://cms.test/v1/projects/${pid}`, { method: 'PATCH', headers: session,
    body: JSON.stringify({ settings: { media: { transforms: { mode: 'presets' } } } }) })
  assert.equal(patch.status, 200)
  const free2 = holdPool({ waitMs: 30 })
  try {
    const denied = await get('?w=77')
    assert.equal(denied.status, 403)
    assert.equal(((await denied.json()) as { error: { code: string } }).error.code, 'image_presets_only')
  } finally { await free2() }
})

test('HTTP: a busy pool falls back to the cached optimized rendition when there is one', async () => {
  const { get } = await server('app2')
  assert.equal((await get('', AVIF_ACCEPT)).headers.get('content-type'), 'image/webp', 'TES-707: WebP first, the AVIF in the background')
  await idle()
  const plain = await get('', AVIF_ACCEPT)
  assert.equal(plain.headers.get('content-type'), 'image/avif', 'the rendition is cached')
  const free = holdPool({ waitMs: 30 })
  try {
    const r = await get('?w=200&auto=format', AVIF_ACCEPT)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('x-image-fallback'), 'rendition')
    assert.equal(r.headers.get('content-type'), 'image/avif')
    assert.equal(r.headers.get('cache-control'), 'no-store')
  } finally { await free() }
  await idle()
})
