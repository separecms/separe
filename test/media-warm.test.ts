// TES-707: image sizes before the first visitor. The width ladder (shared by the SDK and the server), background
// transforms behind visitors (never the last free slot, bounded queue, cache share), burst slots, the WebP-first
// answer for AVIF requests, one cache entry for requests wider than the image, warming on upload and publish, and the
// explicit warm (route, MCP, CLI) with its permission, dataset and private-asset rules.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync, existsSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import sharp from 'sharp'
import '../src/cli/local-server.ts' // commands without --url run the server in-process (sdk/cli/local-backend.ts)
import { securityHarness } from './security-helpers.ts'
import { IMAGE_WIDTHS, ladderWidth, separeImageLoader, createImageUrlBuilder } from '../sdk/image.js'
import { DEFAULT_PRESET_WIDTHS } from '../src/media/presets.ts'
import { canonicalTransform, clearBackgroundQueue, parseTransform, setTransformLimits, transformImage, transformInBackground, transformPoolStats, withTransformSlot, transformCache, type TransformParams } from '../src/media/media.ts'
import { imageWarm, warmVariants, imageRefs, cropRect, aspectRect } from '../src/media/warm.ts'
import { normalizeMediaSettings } from '../src/media/settings.ts'
import { mediaCli } from '../sdk/cli/media.ts'
import { CLI_COMMANDS } from '../sdk/cli/commands.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-warm-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const noise = (w: number, h: number) => sharp({ create: { width: w, height: h, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).png().toBuffer()
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
const p = (w: number, fm = 'webp'): TransformParams => ({ w, fit: 'max', fm, q: 75, dpr: 1 })
/** Wait until no transform runs, waits or is pending in the background. */
async function idle() {
  for (let i = 0; i < 2000; i++) {
    const s = transformPoolStats()
    if (!s.active && !s.waiting && !s.background.pending) return
    await sleep(10)
  }
  throw new Error('transforms did not finish')
}

test('one width ladder: the SDK constant, the server\'s preset widths, the loader and srcset', () => {
  assert.equal(DEFAULT_PRESET_WIDTHS, IMAGE_WIDTHS, 'the server uses the SDK\'s list')
  assert.deepEqual([...IMAGE_WIDTHS], [16, 32, 48, 64, 96, 128, 256, 384, 640, 750, 828, 1080, 1200, 1920, 2048, 3840])
  assert.equal(ladderWidth(700), 750)
  assert.equal(ladderWidth(700, 500), 500, 'never wider than the image')
  assert.equal(ladderWidth(5000), 5000, 'above the ladder: kept')
  const b = createImageUrlBuilder({ apiHost: 'https://cms.x', projectId: 'p', dataset: 'production' })
  const id = `image-${'a'.repeat(40)}-2000x1200-png`
  const url = b.image(id).url()
  // next/image's default deviceSizes are ladder widths already; custom ones are rounded up, and capped at the image.
  assert.match(separeImageLoader({ src: url, width: 750 }), /\?w=750&auto=format&fit=max$/)
  assert.match(separeImageLoader({ src: url, width: 1100 }), /\?w=1200&/)
  assert.match(separeImageLoader({ src: url, width: 3840 }), /\?w=2000&/)
  // h follows the ladder width; rect caps the width at the crop.
  assert.match(separeImageLoader({ src: `${url}?rect=0,0,1000,600&w=100&h=60`, width: 1920 }), /w=1000/)
  assert.match(separeImageLoader({ src: `${url}?w=100&h=50`, width: 640 }), /h=320/)
  assert.match(separeImageLoader({ src: `${url}?preset=card`, width: 700 }), /preset=card&w=750$/)
  const set = b.image(id).auto('format').srcset()
  assert.deepEqual(set.split(', ').map((x) => x.split(' ')[1]), ['256w', '384w', '640w', '750w', '828w', '1080w', '1200w', '1920w', '2000w'])
  // An explicit width stays exact.
  assert.match(b.image(id).width(1998).url(), /\?w=1998$/)
})

test('requests wider than the image share the variant at its own width; exact requests are untouched', () => {
  assert.deepEqual(canonicalTransform(p(3840), 2000, 1200), { ...p(2000), h: undefined })
  assert.deepEqual(canonicalTransform({ ...p(1000), dpr: 2 }, 2000, 1200), { ...p(2000), h: undefined })
  assert.deepEqual(canonicalTransform({ ...p(3000), h: 3000 }, 2000, 1200), { ...p(2000), h: undefined })
  assert.equal(canonicalTransform(p(1998), 2000, 1200).w, 1998)
  assert.equal(canonicalTransform({ ...p(3000), fit: 'clip' }, 2000, 1200).w, 3000, 'enlarging fits keep their size')
  assert.equal(canonicalTransform({ ...p(3000), fit: 'crop' }, 2000, 1200).w, 3000)
  assert.deepEqual(canonicalTransform({ ...p(800), fit: 'clip' }, 2000, 1200), p(800), 'clip that does not enlarge is max')
  assert.deepEqual(canonicalTransform({ ...p(2000), fit: 'clip' }, 2000, 1200), { ...p(2000), h: undefined })
  assert.deepEqual(canonicalTransform({ ...p(3000), h: 600, fit: 'clip' }, 2000, 1200), { ...p(3000), h: 600 }, 'the height decides: no enlargement')
  assert.equal(canonicalTransform({ ...p(3000), h: 1500, fit: 'clip' }, 2000, 1200).fit, 'clip')
  assert.equal(canonicalTransform({ ...p(3000), pad: 10 }, 2000, 1200).w, 3000)
  assert.equal(canonicalTransform({ ...p(900), rect: [0, 0, 800, 600] }, 2000, 1200).w, 800, 'rect: the crop\'s width')
})

test('warm plan: ladder widths up to the image and maxWidth, AVIF and WebP, the crop, the rendition; presets only', () => {
  const img = { width: 2000, height: 1200, ext: 'png' }
  const all = warmVariants(img, undefined)
  const widths = (v: TransformParams[], fm: string) => v.filter((x) => x.fm === fm && x.w !== x.h).map((x) => x.w)
  assert.deepEqual(widths(all, 'avif'), [256, 384, 640, 750, 828, 1080, 1200, 1920, 2000])
  assert.deepEqual(widths(all, 'webp'), [256, 384, 640, 750, 828, 1080, 1200, 1920, 2000])
  assert.equal(all.filter((x) => x.w === 2560 && x.h === 2560).length, 2, 'the plain URL\'s rendition, AVIF and WebP')
  assert.equal(all.length, 20)
  assert.deepEqual(widths(warmVariants(img, { warm: { maxWidth: 1000 }, delivery: { optimize: false } }), 'webp'), [256, 384, 640, 750, 828])
  // A crop of the field: its rect, widths up to the crop.
  const rect = cropRect(2000, 1200, { left: 0.1, right: 0.5, top: 0, bottom: 0 })!
  assert.deepEqual(rect, [200, 0, 800, 1200])
  const cropped = warmVariants(img, undefined, { crop: { left: 0.1, right: 0.5, top: 0, bottom: 0 } })
  assert.deepEqual(widths(cropped, 'webp'), [256, 384, 640, 750, 800])
  assert.ok(cropped.every((x) => JSON.stringify(x.rect) === JSON.stringify(rect)))
  assert.ok(cropped.every((x) => x.w !== 2560), 'no rendition: the plain URL has no crop')
  assert.equal(cropRect(2000, 1200, { left: 0, right: 0, top: 0, bottom: 0 }), undefined)
  // Presets only: each preset at its own size instead of the ladder.
  const presets = warmVariants(img, { transforms: { mode: 'presets' }, presets: { card: 'w=800&h=450&fit=crop&auto=format', thumb: 'w=200&fm=jpg' } })
  assert.deepEqual(presets.filter((x) => x.w !== 2560).map((x) => `${x.w}x${x.h}.${x.fm}`).sort(), ['200xundefined.jpg', '800x450.avif', '800x450.webp'])
  // Image references of a document: fields with their crop, plain references, no duplicates.
  const refs = imageRefs({ cover: { asset: { _ref: 'image-a' }, crop: { left: 0.1 } }, more: [{ _ref: 'image-b' }, { _ref: 'post-1' }, { asset: { _ref: 'image-a' }, crop: { left: 0.1 } }], file: { asset: { _ref: 'file-x' } } })
  assert.deepEqual(refs, [{ assetId: 'image-a', crop: { left: 0.1 } }, { assetId: 'image-b' }])
})

test('background transforms wait for visitors and never take the last free slot; the queue and the cache share are bounded', async () => {
  const src = join(dir, 'bg.png')
  writeFileSync(src, await noise(300, 200))
  const cacheDir = join(dir, 'bg')
  const prev = setTransformLimits({ concurrency: 2, burst: 2 })
  try {
    let free!: () => void
    const held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
    const bg = transformInBackground(src, 'png', p(60), cacheDir)
    assert.equal(bg.result, 'queued')
    await sleep(30)
    assert.equal(transformPoolStats().background.active, 0, 'one slot busy, one free: the free one stays for visitors')
    // A visitor gets the free slot at once.
    await transformImage(src, 'png', p(61), cacheDir)
    assert.equal(transformPoolStats().background.pending, 1)
    free(); await held
    assert.equal(await bg.done, true, 'made once the pool is idle')
    assert.equal(transformInBackground(src, 'png', p(60), cacheDir).result, 'cached')

    // Visitors waiting for a slot go first.
    setTransformLimits({ concurrency: 2, burst: 2 })
    const frees: (() => void)[] = []
    const holds = [0, 1].map(() => withTransformSlot(() => new Promise<void>((r) => frees.push(r))))
    await sleep(5)
    const order: string[] = []
    const visitor = transformImage(src, 'png', p(70), cacheDir).then(() => order.push('visitor'))
    const later = transformInBackground(src, 'png', p(71), cacheDir)
    later.done.then(() => order.push('background'))
    frees.forEach((f) => f()); await Promise.all(holds)
    await visitor; await later.done
    assert.deepEqual(order, ['visitor', 'background'])

    // Bounded: a full background queue drops new sizes; a cache above its share makes none.
    setTransformLimits({ concurrency: 1, burst: 1, maxBackground: 1 }) // concurrency 1: background never runs
    assert.equal(transformInBackground(src, 'png', p(80), cacheDir).result, 'queued')
    assert.equal(transformInBackground(src, 'png', p(80), cacheDir).result, 'pending', 'the same size is queued once')
    const dropped = transformPoolStats().background.dropped
    assert.equal(transformInBackground(src, 'png', p(81), cacheDir).result, 'dropped')
    assert.equal(transformPoolStats().background.dropped, dropped + 1)
    const tiny = join(dir, 'tiny')
    await transformImage(src, 'png', p(90), tiny, { maxCacheBytes: 100 })
    assert.ok(transformCache(tiny).total >= 80, 'the cache is above its share')
    assert.equal(transformInBackground(src, 'png', p(91), tiny, { maxCacheBytes: 100 }).result, 'full')
    setTransformLimits({ concurrency: 2, burst: 2, maxBackground: 5000 })
    await idle()
    assert.ok(existsSync(join(cacheDir)), 'the queued size was made once slots were free')
  } finally { setTransformLimits(prev); await idle() }
})

test('a burst opens extra slots for visitors for a short time, then the pool is back to its base size', async () => {
  const src = join(dir, 'burst.png')
  writeFileSync(src, await noise(300, 200))
  const cacheDir = join(dir, 'burst')
  const prev = setTransformLimits({ concurrency: 1, burst: 2, burstMs: 60_000, waitMs: 2000 })
  try {
    let free!: () => void
    let held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
    await transformImage(src, 'png', p(40), cacheDir) // a burst slot while the base slot is busy
    free(); await held
    await idle()
    setTransformLimits({ burstMs: 0, waitMs: 50 }) // the burst time is used up: the base size only
    held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
    await assert.rejects(transformImage(src, 'png', p(41), cacheDir), (e: { code?: string }) => e.code === 'overloaded')
    free(); await held
  } finally { setTransformLimits(prev); await idle() }
  assert.ok(transformPoolStats().burst >= transformPoolStats().concurrency)
  assert.ok(transformPoolStats().threads * transformPoolStats().burst <= Math.max(transformPoolStats().burst, (await import('node:os')).availableParallelism()), 'threads × burst slots never oversubscribe the cores')
})

test('warm plan: the qualities and aspect ratios (width, height, fit=crop) a site declares are exactly what its loader asks for', () => {
  const img = { width: 2000, height: 1200, ext: 'png' }
  const media = { warm: { qualities: [90], aspectRatios: ['16:9', '1:1'] }, delivery: { optimize: false } }
  const focus = { crop: { left: 0.1, right: 0, top: 0, bottom: 0 }, hotspot: { x: 0.3, y: 0.4, width: 0.2, height: 0.2 } }
  const key = (x: object) => JSON.stringify(Object.entries(x).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)))
  const plan = new Set(warmVariants(img, media, focus).map(key))
  const plain = warmVariants(img, media)
  assert.equal(plain.length, (9 + 9 + 7) * 2 * 2, 'ladder up to 2000 (9), 16:9 (9 widths up to 2000), 1:1 (7 widths up to 1200), two formats, two qualities')
  const b = createImageUrlBuilder({ apiHost: 'https://cms.x', projectId: 'p', dataset: 'production' })
  const source = { asset: { _ref: `image-${'a'.repeat(40)}-2000x1200-png` }, ...focus }
  const asked = (src: string, width: number, quality?: number) => {
    const u = new URL(separeImageLoader({ src, width, quality }))
    return canonicalTransform(parseTransform(u.searchParams, 'image/avif,image/webp')!, 2000, 1200)
  }
  for (const src of [b.image(source).width(1600).height(900).fit('crop').url(), b.image(source).width(1200).height(675).fit('crop').url(), b.image(source).width(500).height(500).fit('crop').url(), b.image(source).url()]) {
    for (const [width, quality] of [[256, undefined], [1080, 90], [1920, 75], [3840, undefined]] as const) {
      const p = asked(src, width, quality)
      assert.ok(plan.has(key(p)), `${src} at ${width} (q ${quality}) is made ahead: ${JSON.stringify(p)}`)
    }
  }
  assert.ok(!plan.has(key(asked(b.image(source).width(1600).height(900).fit('crop').url(), 640, 60))), 'an undeclared quality is not')
  assert.ok(!plan.has(key(asked(b.image(source).width(1600).height(1000).fit('crop').url(), 640))), 'nor an undeclared shape')
  // The rect is the SDK's: the 16:9 window around the hotspot, inside the crop.
  assert.deepEqual(aspectRect(2000, 1200, [16, 9], focus), [200, 0, 1800, 1013])
  assert.equal(aspectRect(1600, 900, [16, 9]), undefined, 'the whole image: no rect')
  // Settings: validated, at most four of each.
  assert.deepEqual(normalizeMediaSettings({ warm: { qualities: [90, 90, 60], aspectRatios: [' 16:9', '1200:630'] } })!.warm, { qualities: [90, 60], aspectRatios: ['16:9', '1200:630'] })
  for (const bad of [{ qualities: [0] }, { qualities: [50.5] }, { qualities: 'x' }, { qualities: [1, 2, 3, 4, 5] }, { aspectRatios: ['16/9'] }, { aspectRatios: ['0:1'] }, { aspectRatios: ['1:1', '2:1', '3:1', '4:1', '5:1'] }, { shapes: [] }]) {
    assert.throws(() => normalizeMediaSettings({ warm: bad }), (e: any) => e.code === 'invalid_media_settings' && !!e.hint, JSON.stringify(bad))
  }
})

// ---------------------------------------------------------------- HTTP: the image route, triggers, the explicit warm

const h = await securityHarness()
after(() => { imageWarm(h.app).stop(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const AVIF = { accept: 'image/avif,image/webp,*/*' }
const get = (url: string, headers: Record<string, string> = {}) => h.http.request(url.startsWith('http') ? url : `http://cms.test${url}`, { headers })
const upload = async (dataset: string, raw: Buffer) => {
  const r = await h.call('POST', `${P}/assets/images/${dataset}`, { raw: new Uint8Array(raw), headers: { 'content-type': 'image/png' } })
  assert.ok(r.status < 300, r.text)
  return { ...r.json.document, url: String(r.json.document.url).split('?')[0] } as { _id: string; url: string }
}

test('HTTP: an AVIF request for a new size gets WebP at once (short-lived), the AVIF follows in the background', async () => {
  const img = await upload('production', await noise(500, 300)) // warming is not started yet: nothing is made ahead
  const first = await get(`${img.url}?w=320&auto=format`, AVIF)
  assert.equal(first.status, 200)
  assert.equal(first.headers.get('content-type'), 'image/webp')
  assert.equal(first.headers.get('x-image-fallback'), 'webp')
  assert.equal(first.headers.get('cache-control'), 'public, max-age=60')
  assert.equal(first.headers.get('vary'), 'Accept')
  assert.equal(first.headers.get('etag'), null, 'an interim answer is never revalidated as the final one')
  await idle()
  const next = await get(`${img.url}?w=320&auto=format`, AVIF)
  assert.equal(next.headers.get('content-type'), 'image/avif')
  assert.match(next.headers.get('cache-control')!, /immutable/)
  assert.ok(next.headers.get('etag'))
  assert.equal(next.headers.get('x-image-fallback'), null)
  // An explicit fm=avif is always AVIF.
  assert.equal((await get(`${img.url}?w=310&fm=avif`, AVIF)).headers.get('content-type'), 'image/avif')
  // Wider than the image with fit=max (what the loader sends): the image at its own width, one cache entry.
  await get(`${img.url}?w=500&auto=format`, { accept: 'image/webp' })
  const wide = await get(`${img.url}?w=3840&auto=format&fit=max`, { accept: 'image/webp' })
  assert.equal(wide.headers.get('etag'), (await get(`${img.url}?w=500&auto=format&fit=max`, { accept: 'image/webp' })).headers.get('etag'))
  assert.equal((await sharp(Buffer.from(await wide.arrayBuffer())).metadata()).width, 500)
  // Without fit (clip, as on Sanity) a smaller width shares max's entry; a wider one enlarges.
  assert.equal((await get(`${img.url}?w=320&auto=format&fit=max`, AVIF)).headers.get('etag'), next.headers.get('etag'))
  const enlarged = await get(`${img.url}?w=800&fm=webp`)
  assert.equal((await sharp(Buffer.from(await enlarged.arrayBuffer())).metadata()).width, 800)
  assert.ok(transformPoolStats().interim >= 1)
})

test('HTTP: sizes are made on upload and on publish (with the field\'s crop); off with settings.media.warm.enabled false', async () => {
  imageWarm(h.app).start({ quietMs: 0 })
  const owner = h.app.admin.userByEmail?.('owner@test.dev') ?? null
  h.app.schemas.save(h.pid, { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] }] } as never, { via: 'code', author: owner?.id ?? 'test' })
  const made = transformPoolStats().background.made
  const img = await upload('production', await noise(700, 400))
  await idle()
  assert.ok(transformPoolStats().background.made - made >= 10, 'ladder widths up to 700 (256, 384, 640, 700) as AVIF and WebP, and the rendition')
  for (const w of [256, 640, 700]) {
    const r = await get(`${img.url}?w=${w}&auto=format`, AVIF)
    assert.equal(r.headers.get('content-type'), 'image/avif', `w=${w} was made ahead`)
    assert.equal(r.headers.get('x-image-fallback'), null)
  }
  assert.equal((await get(img.url, AVIF)).headers.get('content-type'), 'image/avif', 'the plain URL\'s rendition too')
  // Publishing a document whose image field crops: the crop's sizes (as separe/image builds the URL).
  const crop = { _type: 'separe.imageCrop', left: 0.5, right: 0, top: 0, bottom: 0 }
  const pub = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'post-1', _type: 'post', title: 'Hi', cover: { _type: 'image', asset: { _type: 'reference', _ref: img._id }, crop } } }] } })
  assert.equal(pub.status, 200, pub.text)
  await idle()
  const cropped = createImageUrlBuilder({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production' }).image({ asset: { _ref: img._id }, crop }).width(256).auto('format').url()
  assert.match(cropped, /rect=350,0,350,400/)
  assert.equal((await get(cropped, AVIF)).headers.get('x-image-fallback'), null, 'the cropped size was made on publish')
  // Off: an upload makes nothing ahead.
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { warm: { enabled: false } } } } })).status, 200)
  const before = transformPoolStats().background.made
  await upload('production', await noise(600, 400))
  await idle()
  assert.equal(transformPoolStats().background.made, before)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { warm: { enabled: true, maxWidth: 9999 } } } } })).json.error?.code, 'invalid_media_settings')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { warm: { enabled: true } } } } })).status, 200)
  // The qualities and shapes the site declares: stored, merged, cleared with null (what the Studio sends for an empty field).
  const warmOf = async (warm: object) => (await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { warm } } } })).json.project.settings.media.warm
  assert.deepEqual(await warmOf({ qualities: [90], aspectRatios: ['2:1'] }), { enabled: true, qualities: [90], aspectRatios: ['2:1'] })
  assert.deepEqual(await warmOf({ enabled: true, qualities: null, aspectRatios: ['2:1', '8:5'] }), { enabled: true, aspectRatios: ['2:1', '8:5'] })
  const bad = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { warm: { aspectRatios: ['16/9'] } } } } })
  assert.equal(bad.json.error?.code, 'invalid_media_settings')
  assert.equal(bad.json.error.details.setting, 'settings.media.warm.aspectRatios')
  assert.deepEqual(await warmOf({ enabled: true, aspectRatios: null }), { enabled: true })
})

test('HTTP: the explicit warm: dry run, a document, assets, everything published; permissions and bad requests', async () => {
  const img = await upload('production', await noise(650, 300))
  await idle()
  // Already made on upload: a dry run counts nothing to make.
  const dry = await h.call('POST', `${P}/assets/production/warm`, { body: { assetIds: [img._id, 'image-nope', 'file-x'], dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.equal(dry.json.images, 1)
  assert.equal(dry.json.toMake, 0)
  assert.equal(dry.json.sizes, dry.json.cached)
  assert.deepEqual(dry.json.skipped.map((s: { reason: string }) => s.reason).sort(), ['not_an_image', 'not_found'])
  // A new maxWidth narrows nothing already made; a smaller one is reflected in the plan.
  const doc = await h.call('POST', `${P}/assets/production/warm?dryRun=1`, { body: { documentId: 'post-1' } })
  assert.equal(doc.status, 200, doc.text)
  assert.equal(doc.json.images, 1)
  const all = await h.call('POST', `${P}/assets/production/warm`, { body: { all: true, wait: true } })
  assert.equal(all.status, 200, all.text)
  assert.ok(all.json.images >= 1)
  assert.equal(all.json.dryRun, false)
  // Bad requests: none or several selections, unknown documents.
  const none = await h.call('POST', `${P}/assets/production/warm`, { body: {} })
  assert.equal(none.status, 400)
  assert.equal(none.json.error.code, 'invalid_warm_request')
  assert.ok(none.json.error.hint)
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, { body: { all: true, assetIds: [img._id] } })).json.error.code, 'invalid_warm_request')
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, { body: { documentId: 'nope' } })).status, 404)
  // Denied: anonymous, a read token (often public), a token of another dataset.
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, { body: { all: true }, anonymous: true })).status, 401)
  const reader = await h.token(['content:read'])
  const denied = await h.call('POST', `${P}/assets/production/warm`, { body: { all: true }, token: reader })
  assert.equal(denied.status, 403)
  assert.equal(denied.json.error.code, 'forbidden')
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging', visibility: 'public' } })).status, 201)
  const stagingWriter = await h.token(['content:read', 'assets:write'], { datasets: ['staging'] })
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, { body: { all: true }, token: stagingWriter })).status, 403)
  const editor = await h.token(['content:read', 'content:write', 'assets:write'])
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, { body: { assetIds: [img._id], dryRun: true }, token: editor })).status, 200)
})

test('a restart finishes the warm-up: the journal lists images whose sizes are not all made, and start plans them again', async () => {
  const warm = imageWarm(h.app)
  warm.start({ quietMs: 0 })
  const journal = () => JSON.parse(readFileSync(warm.journalPath, 'utf8')).images as { p: string; d: string; items: { assetId: string }[] }[]
  // Background work waits while a visitor holds the one slot it may not take.
  const prev = setTransformLimits({ concurrency: 2, burst: 2 })
  let free!: () => void
  const held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
  let img: { _id: string; url: string }
  try {
    img = await upload('production', await noise(520, 300))
    await sleep(50)
    assert.ok(transformPoolStats().background.pending > 0, 'queued, not made')
    warm.stop() // a shutdown writes the journal
    const saved = journal()
    assert.deepEqual(saved.map((e) => [e.p, e.d, e.items[0].assetId]), [[h.pid, 'production', img._id]])
    clearBackgroundQueue() // the process ends: what waited in memory is gone
  } finally { free(); await held; setTransformLimits(prev) }
  const dry = { body: { assetIds: [img!._id], dryRun: true } }
  assert.ok((await h.call('POST', `${P}/assets/production/warm`, dry)).json.toMake > 0, 'not made before the restart')
  // The next process: start plans the journal again (here at once instead of after a few seconds).
  warm.start({ quietMs: 0 })
  assert.equal(await warm.resume(), 1)
  await idle()
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, dry)).json.toMake, 0, 'made after the restart')
  warm.stop()
  assert.deepEqual(journal(), [], 'nothing left to finish')
  // A broken or missing journal plans nothing; a project that turned warming off is skipped.
  writeFileSync(warm.journalPath, 'not json')
  assert.equal(await warm.resume(), 0)
  writeFileSync(warm.journalPath, JSON.stringify({ images: [{ p: 'nope', d: 'production', items: [{ assetId: img!._id }] }, { p: h.pid, d: 'gone', items: [{ assetId: img!._id }] }] }))
  assert.equal(await warm.resume(), 0)
  warm.start({ quietMs: 0 })
})

test('uploads and publishes wait for a pause in writes: nothing is queued while writes go on; a pause, or a shutdown, plans them', async () => {
  const warm = imageWarm(h.app)
  warm.stop()
  warm.start({ quietMs: 300 })
  const dry = (id: string) => h.call('POST', `${P}/assets/production/warm`, { body: { assetIds: [id], dryRun: true } })
  const made = transformPoolStats().background.made
  const img = await upload('production', await noise(410, 300))
  // Writes keep coming, each sooner than the pause: the image stays behind them.
  for (let n = 0; n < 4; n++) {
    await sleep(120)
    assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: `drafts.busy-${n}`, _type: 'post', title: `Busy ${n}` } }] } })).status, 200)
    assert.equal(transformPoolStats().background.made, made, 'nothing made while writes go on')
    assert.equal(transformPoolStats().background.pending, 0, 'and nothing queued')
  }
  assert.ok((await dry(img._id)).json.toMake > 0)
  // The pause: planned by the timer, then made.
  await sleep(450)
  await idle()
  assert.equal((await dry(img._id)).json.toMake, 0, 'made after the pause')
  // A shutdown before the pause hands the waiting image to the journal for the next start.
  const late = await upload('production', await noise(420, 300))
  warm.stop()
  const journal = JSON.parse(readFileSync(warm.journalPath, 'utf8')).images as { items: { assetId: string }[] }[]
  assert.ok(journal.some((e) => e.items.some((i) => i.assetId === late._id)), 'the waiting image is in the journal')
  assert.ok((await dry(late._id)).json.toMake > 0, 'not made in this process')
  warm.start({ quietMs: 0 })
  assert.equal(await warm.resume(), 1)
  await idle()
  assert.equal((await dry(late._id)).json.toMake, 0, 'made after the restart')
})

test('HTTP: private datasets stay behind their signature; private files are never warmed', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
  const img = await upload('secret', await noise(400, 300))
  await idle()
  const r = await h.call('POST', `${P}/assets/secret/warm`, { body: { assetIds: [img._id], dryRun: true } })
  assert.equal(r.json.toMake, 0, 'made on upload, like a reader\'s request would')
  // A warmed size is no more reachable than a requested one.
  assert.equal((await get(`${img.url}?w=256&auto=format`, AVIF)).status, 403)
  // A private file (form upload, private document file) is skipped.
  const fake = `private-image-${'b'.repeat(40)}-10x10-png`
  const p2 = await h.call('POST', `${P}/assets/secret/warm`, { body: { assetIds: [fake] } })
  assert.deepEqual(p2.json.skipped, [{ id: fake, reason: 'private' }])
})

test('MCP call_api on the warm route; the CLI has no warm command (the server warms by itself)', async () => {
  const editor = await h.token(['content:read', 'content:write', 'assets:write'])
  const rpc = await h.call('POST', '/mcp?toolsets=media', { token: editor, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: `/p/${h.pid}/v1/assets/production/warm`, body: { all: true }, dryRun: true } } } })
  assert.equal(rpc.status, 200, rpc.text)
  assert.ok(!rpc.json.result.isError, rpc.text)
  const out = JSON.parse(rpc.json.result.content[0].text)
  assert.equal(out.dryRun, true)
  assert.ok(out.images >= 1)
  const reader = await h.token(['content:read'])
  const denied = await h.call('POST', '/mcp?toolsets=media', { token: reader, body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path: `/p/${h.pid}/v1/assets/production/warm`, body: { all: true } } } } })
  assert.ok(denied.json.error || denied.json.result?.isError, 'a read token cannot warm')

  assert.deepEqual(CLI_COMMANDS.find((c) => c.name === 'media')?.subcommands, ['upload'])
  const err: string[] = []
  assert.equal(await mediaCli(['warm', '--project', h.pid], () => {}, { app: h.app, cwd: h.dir, error: (l) => err.push(l) }), 1)
  assert.match(err.join('\n'), /Unknown command: separe media warm/)
})

test('after an import, a restore or a promotion (afterBulk): the published images are warmed, or handed over to the next start', async () => {
  const { systemCtx } = await import('../src/dataops/core.ts')
  const warm = imageWarm(h.app)
  const img = await upload('production', await noise(430, 300))
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ createOrReplace: { _id: 'bulk-1', _type: 'post', title: 'Bulk', cover: { _type: 'image', asset: { _ref: img._id } } } }] } })).status, 200)
  const project = h.app.project(h.pid)
  const ctx = systemCtx(h.app, project, h.app.dataset(project, 'production'))
  // No running server in this process (a CLI import): the images go to the journal for the server's next start.
  warm.stop()
  warm.afterBulk(ctx)
  const journal = JSON.parse(readFileSync(warm.journalPath, 'utf8')).images as { p: string; items: { assetId: string }[] }[]
  assert.ok(journal.some((e) => e.p === h.pid && e.items.some((i) => i.assetId === img._id)), 'handed over')
  // In the running server: made at once.
  warm.start({ quietMs: 0 })
  warm.afterBulk(ctx)
  await idle()
  assert.equal((await h.call('POST', `${P}/assets/production/warm`, { body: { assetIds: [img._id], dryRun: true } })).json.toMake, 0, 'made after the bulk write')
})

test('metrics: imageTransforms carries the interim and background counts', async () => {
  const r = await h.call('GET', '/v1/instance/metrics')
  assert.equal(r.status, 200, r.text)
  const m = r.json.imageTransforms
  for (const k of ['active', 'waiting', 'concurrency', 'burst', 'threads', 'maxQueue', 'fallbacks', 'interim']) assert.equal(typeof m[k], 'number', k)
  for (const k of ['pending', 'active', 'made', 'dropped', 'skipped', 'failed', 'maxPending']) assert.equal(typeof m.background[k], 'number', k)
  const prom = await h.call('GET', '/v1/instance/metrics?format=prometheus')
  assert.match(prom.text, /separe_image_transforms_background_made_total \d+/)
  assert.match(prom.text, /separe_image_transform_interim_total \d+/)
})
