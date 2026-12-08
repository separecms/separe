// TES-543: named image transform presets (settings.media.presets, ?preset=<name>) and "presets only"
// (settings.media.transforms.mode): validation, the image route for anonymous, signed-in and token requests, the asset
// detail's URLs, the SDK builder and next/image loader, separe::imageUrl and the agent path.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { createImageUrlBuilder, separeImageLoader } from '../sdk/image.js'
import { normalizePresets, resolveImageQuery, snapWidth } from '../src/media/presets.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const media = (m: Record<string, unknown>) => h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: m } } })
const get = (path: string, headers: Record<string, string> = {}) => h.http.request(`http://cms.test${path}`, { headers })
const dims = async (r: Response) => { const m = await sharp(Buffer.from(await r.arrayBuffer())).metadata(); return [m.width, m.height] }
const pathOf = (url: string) => { const u = new URL(url); return u.pathname }
const photo = () => sharp({ create: { width: 1600, height: 1000, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 40 } } }).jpeg().toBuffer()

const up = await h.call('POST', `${P}/assets/images/production?filename=photo.jpg`, { raw: new Uint8Array(await photo()) })
assert.equal(up.status, 201, up.text)
const asset = up.json.document
const path = pathOf(asset.url)

test('settings: presets and transforms are validated (400 invalid_media_settings with a hint)', async () => {
  for (const bad of [
    { presets: { 'Bad Name': 'w=100' } }, { presets: { card: '' } }, { presets: { card: 'w=abc' } }, { presets: { card: 'preset=other' } },
    { presets: { card: 'exp=1&w=10' } }, { presets: { card: 'colour=red' } }, { presets: { card: 42 } }, { presets: 'card' },
    { presets: Object.fromEntries(Array.from({ length: 51 }, (_, i) => [`p${i}`, 'w=10'])) },
    { transforms: { mode: 'some' } }, { transforms: { widths: [] } }, { transforms: { widths: [0] } }, { transforms: { widths: [1.5] } }, { transforms: { other: 1 } },
  ]) {
    const r = await media(bad)
    assert.equal(r.status, 400, JSON.stringify(bad).slice(0, 80))
    assert.equal(r.json.error.code, 'invalid_media_settings')
    assert.match(r.json.error.hint, /presets|transforms/)
  }
  // Stored canonical: a leading "?" goes, an object becomes a query string, commas stay readable; null removes one.
  assert.deepEqual(normalizePresets({ a: '?w=10&rect=0,0,5,5', b: { w: 20, fit: 'crop', h: 10 } }), { a: 'w=10&rect=0,0,5,5', b: 'w=20&fit=crop&h=10' })
  assert.equal((await media({ presets: { card: 'w=800&h=500&fit=crop&fm=webp', thumb: { w: 200, h: 200, fit: 'crop' }, gone: 'w=1' }, transforms: { widths: [400, 100, 400, 800] } })).status, 200)
  assert.equal((await media({ presets: { gone: null } })).status, 200) // settings deep-merge: null removes one preset
  const s = (await h.call('GET', `/v1/projects/${h.pid}`)).json.project.settings.media
  assert.deepEqual(s.presets, { card: 'w=800&h=500&fit=crop&fm=webp', thumb: 'w=200&h=200&fit=crop' })
  assert.deepEqual(s.transforms, { widths: [100, 400, 800] })
})

test('settings: only admins change presets (the denial path)', async () => {
  const editor = await h.token(['content:read', 'content:write', 'assets:write'])
  const r = await h.call('PATCH', `/v1/projects/${h.pid}`, { token: editor, body: { settings: { media: { presets: { hack: 'w=1' } } } } })
  assert.equal(r.status, 403)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}`)).json.project.settings.media.presets.hack, undefined)
})

test('mode any (default): ?preset=<name> serves the preset, parameters next to it override it, unknown names are 400', async () => {
  await media({ transforms: { mode: 'any' } })
  const card = await get(`${path}?preset=card`)
  assert.equal(card.status, 200)
  assert.equal(card.headers.get('content-type'), 'image/webp')
  assert.deepEqual(await dims(card), [800, 500])
  // w replaces the preset's width and scales its height; fm overrides the format.
  const wide = await get(`${path}?preset=card&w=400&fm=png`)
  assert.equal(wide.headers.get('content-type'), 'image/png')
  assert.deepEqual(await dims(wide), [400, 250])
  // The same pixels as the spelled-out URL (one cache variant).
  assert.equal(card.headers.get('etag'), (await get(`${path}?w=800&h=500&fit=crop&fm=webp`)).headers.get('etag'))
  // Free parameters still work for anonymous visitors.
  assert.equal((await get(`${path}?w=123`)).status, 200)
  const unknown = await get(`${path}?preset=nope`)
  assert.equal(unknown.status, 400)
  const j = await unknown.json() as any
  assert.equal(j.error.code, 'unknown_image_preset')
  assert.deepEqual(j.error.details.presets, ['card', 'thumb'])
  assert.match(j.error.hint, /card, thumb/)
})

test('presets only: anonymous requests may use presets (plus w rounded up to the widths), never free parameters', async () => {
  await media({ transforms: { mode: 'presets' } })
  for (const q of ['w=300', 'w=300&h=200', 'fm=webp', 'preset=card&q=20', 'preset=card&h=100', 'preset=card&rect=0,0,10,10', 'auto=format', 'blur=5']) {
    const r = await get(`${path}?${q}`)
    assert.equal(r.status, 403, q)
    const j = await r.json() as any
    assert.equal(j.error.code, 'image_presets_only', q)
    assert.deepEqual(j.error.details.presets, ['card', 'thumb'])
    assert.match(j.error.hint, /preset=/)
  }
  const card = await get(`${path}?preset=card`)
  assert.equal(card.status, 200)
  assert.deepEqual(await dims(card), [800, 500])
  // w=250 is rounded up to the next allowed width (400) and the height follows.
  const srcset = await get(`${path}?preset=card&w=250`)
  assert.equal(srcset.status, 200)
  assert.deepEqual(await dims(srcset), [400, 250])
  assert.equal(srcset.headers.get('etag'), (await get(`${path}?preset=card&w=400`)).headers.get('etag'))
  // Above every width: the largest.
  assert.deepEqual(await dims(await get(`${path}?preset=card&w=4000`)), [800, 500])
  // Untransformed URLs keep working: the optimized plain URL, the original and the download.
  assert.equal((await get(path, { accept: 'image/webp' })).status, 200)
  assert.equal((await get(`${path}?original=1`)).status, 200)
  assert.equal((await get(`${path}?dl=photo.jpg`)).status, 200)
  // A malformed w is still a 400, not a silent default.
  assert.equal((await get(`${path}?preset=card&w=abc`)).status, 400)
})

test('presets only: the Studio session and tokens with content:read keep free parameters; other tokens do not', async () => {
  await media({ transforms: { mode: 'presets' } })
  const owner = await h.call('GET', `${path}?w=300&h=200&fit=crop`)
  assert.equal(owner.status, 200, owner.text)
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('GET', `${path}?w=300&blur=3`, { token: reader })).status, 200)
  // A token without read access to this dataset (another dataset only, or no content:read) is a public request.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging' } })).status, 201)
  const other = await h.token(['content:read'], { datasets: ['staging'] })
  const r = await h.call('GET', `${path}?w=300`, { token: other })
  assert.equal(r.status, 403)
  assert.equal(r.json.error.code, 'image_presets_only')
  const writer = await h.token(['dictionary:register']) // write-only: no content:read
  assert.equal((await h.call('GET', `${path}?w=300`, { token: writer })).status, 403)
  assert.equal((await h.call('GET', `${path}?w=300`, { anonymous: true })).status, 403)
})

test('presets only: a signed URL of a private dataset counts as public (the signature covers the asset, not the parameters)', async () => {
  await media({ transforms: { mode: 'presets' } })
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
  const p = await h.call('POST', `${P}/assets/images/secret?filename=p.jpg`, { raw: new Uint8Array(await sharp({ create: { width: 900, height: 600, channels: 3, background: '#335577', noise: { type: 'gaussian', mean: 100, sigma: 30 } } }).jpeg().toBuffer()) })
  assert.equal(p.status, 201, p.text)
  const signed = new URL(p.json.document.url)
  assert.ok(signed.searchParams.get('sig'))
  assert.equal((await get(`${signed.pathname}${signed.search}&w=300`)).status, 403)
  const ok = await get(`${signed.pathname}${signed.search}&preset=thumb`)
  assert.equal(ok.status, 200)
  assert.deepEqual(await dims(ok), [200, 200])
})

test('asset detail and get_asset: named presets as ready-made URLs (only those in a presets-only project)', async () => {
  await media({ transforms: { mode: 'any' } })
  let d = await h.call('GET', `${P}/assets/production/${asset._id}`)
  assert.equal(d.json.urls.presets.card, `${asset.url}?preset=card`)
  assert.ok(d.json.urls.presets.thumbnail, 'the built-in presets stay in mode any')
  assert.deepEqual(d.json.urls.namedPresets, ['card', 'thumb'])
  await media({ transforms: { mode: 'presets' } })
  d = await h.call('GET', `${P}/assets/production/${asset._id}`)
  assert.deepEqual(Object.keys(d.json.urls.presets), ['card', 'thumb'])
  const tok = await h.token(['content:read'])
  const mcp = async (name: string, args: Record<string, unknown>) => {
    const r = await h.call('POST', '/mcp', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
    return JSON.parse(r.json.result.content[0].text)
  }
  assert.equal((await mcp('get_asset', { id: asset._id })).urls.presets.card, `${asset.url}?preset=card`)
  const ctx = await mcp('get_project_context', {})
  assert.deepEqual(ctx.media.presets, { card: 'w=800&h=500&fit=crop&fm=webp', thumb: 'w=200&h=200&fit=crop' })
  assert.equal(ctx.media.transforms.mode, 'presets')
  assert.deepEqual(ctx.media.transforms.widths, [100, 400, 800])
})

test('separe::imageUrl(image, { preset }) and the SDK builder send preset= without the crop rectangle', async () => {
  const field = { asset: { _ref: asset._id }, crop: { top: 0.1, bottom: 0, left: 0, right: 0 } }
  const urlFor = createImageUrlBuilder({ apiHost: 'http://cms.test', projectId: h.pid, dataset: 'production' }).image
  assert.match(urlFor(field).width(400).url(), /rect=/) // the field's crop without a preset
  assert.equal(urlFor(field).preset('card').url(), `http://cms.test${path}?preset=card`)
  assert.equal(urlFor(field).preset('card').width(640).url(), `http://cms.test${path}?preset=card&w=640`)
  assert.throws(() => urlFor(field).preset('Not ok' as never), /Invalid preset/)
  const q = await h.call('POST', `${P}/data/query/production`, { body: { query: '{ "src": separe::imageUrl($img, { "preset": "card" }) }', params: { img: field } } })
  assert.equal(q.status, 200, q.text)
  assert.equal(q.json.result.src, `${asset.url}?preset=card`)
  const badQ = await h.call('POST', `${P}/data/query/production`, { body: { query: '{ "src": separe::imageUrl($img, { "preset": "Bad name" }) }', params: { img: field } } })
  assert.equal(badQ.status, 400)
})

test('separeImageLoader: a preset URL only gets w', () => {
  assert.equal(separeImageLoader({ src: 'https://cdn.test/images/p/d/a-10x10.jpg?preset=card', width: 640, quality: 50 }), 'https://cdn.test/images/p/d/a-10x10.jpg?preset=card&w=640')
  assert.equal(separeImageLoader({ src: 'https://cdn.test/images/p/d/a-10x10.jpg?preset=card&w=100', width: 828 }), 'https://cdn.test/images/p/d/a-10x10.jpg?preset=card&w=828')
  // Without a preset: w and h as before, on the width ladder (TES-707), never wider than the image.
  assert.equal(separeImageLoader({ src: 'https://cdn.test/images/p/d/a-1000x500.jpg?w=100&h=50', width: 256 }), 'https://cdn.test/images/p/d/a-1000x500.jpg?w=256&h=128&auto=format&fit=max')
  assert.equal(separeImageLoader({ src: 'https://cdn.test/images/p/d/a-10x10.jpg?w=100&h=50', width: 200 }), 'https://cdn.test/images/p/d/a-10x10.jpg?w=10&h=5&auto=format&fit=max')
})

test('resolveImageQuery and snapWidth (unit)', () => {
  const m = { presets: { hero: 'w=1600&h=900&fit=crop' }, transforms: { mode: 'presets' as const, widths: [640, 1280] } }
  const of = (q: string, free: boolean) => Object.fromEntries(resolveImageQuery(new URLSearchParams(q), m, { free }))
  assert.deepEqual(of('preset=hero&w=700', false), { w: '1280', h: '720', fit: 'crop' })
  assert.deepEqual(of('preset=hero&w=700', true), { w: '700', h: '394', fit: 'crop' })
  assert.equal(resolveImageQuery(new URLSearchParams('preset=hero&h=100'), m, { free: true }).get('h'), '100')
  assert.equal(resolveImageQuery(new URLSearchParams('original=1'), m, { free: false }).toString(), 'original=1')
  assert.throws(() => resolveImageQuery(new URLSearchParams('w=1'), m, { free: false }), /presets/)
  assert.equal(snapWidth(1, [16, 32]), 16)
  assert.equal(snapWidth(33, [16, 32]), 32)
})
