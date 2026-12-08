// QQ: image optimization and the media settings (settings.media): optimized delivery of plain image URLs, resize on
// upload, metadata modes and credit from tags, per-project upload limits, the alt text policy, the delivered
// rendition and Optimize for images stored before optimization, and the permission checks of each.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { normalizeMediaSettings, uploadLimit } from '../src/media/settings.ts'
import { readCredit } from '../src/media/credit.ts'
import { transformPoolStats } from '../src/media/media.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const media = (m: Record<string, unknown>) => h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: m } } })
const get = (path: string, headers: Record<string, string> = {}) => h.http.request(`http://cms.test${path}`, { headers })
const pathOf = (url: string) => new URL(url).pathname
/** TES-707: wait for background transforms (the AVIF made after a WebP answer). */
async function idle() { for (let i = 0; i < 1000; i++) { const s = transformPoolStats(); if (!s.active && !s.waiting && !s.background.pending) return; await new Promise((r) => setTimeout(r, 10)) } }
/** A photo-like JPEG (noise compresses like a photo; flat colours would make every rendition tiny). */
const photo = (w: number, h2: number, opts: { exif?: Record<string, Record<string, string>>; xmp?: string; orientation?: number } = {}) => {
  let img = sharp({ create: { width: w, height: h2, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 50 } } }).blur(1)
  if (opts.exif) img = img.withExif(opts.exif)
  if (opts.xmp) img = img.withXmp(opts.xmp)
  if (opts.orientation) img = img.withMetadata({ orientation: opts.orientation })
  return img.jpeg({ quality: 92 }).toBuffer()
}
const upload = async (raw: Buffer, name = 'photo.jpg', token?: string) => h.call('POST', `${P}/assets/images/production?filename=${name}`, { raw: new Uint8Array(raw), token })

test('settings: validation (400 invalid_media_settings with a hint), defaults, metadata (keepImageMetadata is refused)', async () => {
  for (const bad of [{ delivery: { quality: 0 } }, { delivery: { maxDimension: 99999 } }, { upload: { maxDimension: 10 } }, { upload: { size: 1 } }, { metadata: 'some' },
    { altText: 'always' }, { maxImageMb: 0 }, { creditFromMetadata: 'yes' }, { delivery: 'on' }, { unknown: true }]) {
    const r = await media(bad)
    assert.equal(r.status, 400, JSON.stringify(bad))
    assert.equal(r.json.error.code, 'invalid_media_settings')
    assert.match(r.json.error.hint, /settings\.media/)
  }
  for (const old of [{ keepImageMetadata: true }, { keepImageMetadata: false }]) {
    const r = await media(old)
    assert.equal(r.status, 400, JSON.stringify(old))
    assert.equal(r.json.error.details.setting, 'settings.media.keepImageMetadata')
    assert.ok(!r.json.error.details.allowed.includes('keepImageMetadata') && r.json.error.details.allowed.includes('metadata'))
    assert.match(r.json.error.hint, /metadata: "strip" \| "keepCredit" \| "keep"/)
  }
  assert.equal((await media({ metadata: 'keep' })).status, 200)
  let s = (await h.call('GET', `/v1/projects/${h.pid}`)).json.project.settings.media
  assert.equal(s.metadata, 'keep')
  assert.equal((await media({ metadata: 'strip' })).status, 200)
  s = (await h.call('GET', `/v1/projects/${h.pid}`)).json.project.settings.media
  assert.equal(s.metadata, 'strip')
  assert.deepEqual(normalizeMediaSettings({ delivery: { quality: 70 } }), { delivery: { quality: 70 } })
  // The project response carries the server limits for the Studio.
  assert.deepEqual(Object.keys((await h.call('GET', `/v1/projects/${h.pid}`)).json.mediaLimits).sort(), ['maxFileMb', 'maxImageMb'])
  // get_project_context shows the effective values to agents.
  const tok = await h.token(['content:read'])
  const ctx = await h.call('POST', '/mcp', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'get_project_context', arguments: {} } } })
  const m = JSON.parse(ctx.json.result.content[0].text).media
  assert.equal(m.altText, 'warn')
  assert.deepEqual(m.delivery, { optimize: true, maxDimension: 2560, quality: 80 })
  assert.deepEqual(m.upload, { resize: true, maxDimension: 4096 })
})

test('settings: only admins change them (HTTP and MCP update_settings)', async () => {
  const editor = await h.token(['content:read', 'content:write', 'assets:write'])
  const r = await h.call('PATCH', `/v1/projects/${h.pid}`, { token: editor, body: { settings: { media: { delivery: { optimize: false } } } } })
  assert.equal(r.status, 403)
  const mcp = await h.call('POST', '/mcp?toolsets=all', { token: editor, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'update_settings', arguments: { section: 'project', value: { settings: { media: { altText: 'required' } } } } } } })
  assert.ok(mcp.json.error || mcp.json.result?.isError, mcp.text)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}`)).json.project.settings.media?.altText, undefined)
})

test('delivery: a plain URL serves AVIF or WebP by Accept, capped, never enlarged; original=1 and dl serve the stored file', async () => {
  await media({ delivery: { maxDimension: 400 }, upload: { resize: false } })
  const src = await photo(1200, 800)
  const up = await upload(src)
  assert.equal(up.status, 201, up.text)
  const path = pathOf(up.json.document.url)
  // TES-707: the first AVIF request gets the WebP at once (short-lived); the AVIF is made in the background.
  const first = await get(path, { accept: 'image/avif,image/webp,*/*' })
  assert.equal(first.headers.get('content-type'), 'image/webp')
  assert.equal(first.headers.get('x-image-fallback'), 'webp')
  await idle()
  const avif = await get(path, { accept: 'image/avif,image/webp,*/*' })
  assert.equal(avif.status, 200)
  assert.equal(avif.headers.get('content-type'), 'image/avif')
  assert.equal(avif.headers.get('vary'), 'Accept')
  assert.match(avif.headers.get('cache-control') ?? '', /immutable/)
  const meta = await sharp(Buffer.from(await avif.arrayBuffer())).metadata()
  assert.deepEqual([meta.width, meta.height], [400, 267])
  const webp = await get(path, { accept: 'image/webp,*/*' })
  assert.equal(webp.headers.get('content-type'), 'image/webp')
  const jpeg = await get(path, { accept: '*/*' })
  assert.equal(jpeg.headers.get('content-type'), 'image/jpeg')
  const jbytes = Buffer.from(await jpeg.arrayBuffer())
  assert.ok(jbytes.length < src.length, 'smaller than the original')
  // ETag and 304.
  const etag = webp.headers.get('etag')!
  assert.ok(etag)
  assert.equal((await get(path, { accept: 'image/webp,*/*', 'if-none-match': etag })).status, 304)
  // The stored file, byte for byte.
  const orig = await get(`${path}?original=1`)
  assert.equal(orig.headers.get('content-type'), 'image/jpeg')
  assert.equal(Buffer.compare(Buffer.from(await orig.arrayBuffer()), src), 0)
  const dl = await get(`${path}?dl=holiday.jpg`)
  assert.match(dl.headers.get('content-disposition') ?? '', /^attachment; filename="holiday\.jpg"/)
  assert.equal(Buffer.compare(Buffer.from(await dl.arrayBuffer()), src), 0)
  // Transform parameters work as before (no cap, no forced format).
  const w = await get(`${path}?w=600`, { accept: 'image/avif,*/*' })
  assert.equal(w.headers.get('content-type'), 'image/jpeg')
  assert.equal((await sharp(Buffer.from(await w.arrayBuffer())).metadata()).width, 600)
  // Never enlarged: a small image keeps its size (or is served as stored when that is smaller).
  const small = await upload(await photo(120, 80), 'small.jpg')
  const s = await get(pathOf(small.json.document.url), { accept: 'image/webp' })
  const sm = await sharp(Buffer.from(await s.arrayBuffer())).metadata()
  assert.deepEqual([sm.width, sm.height], [120, 80])
  // optimize: false restores the old behaviour.
  await media({ delivery: { optimize: false } })
  const plain = await get(path, { accept: 'image/avif,*/*' })
  assert.equal(Buffer.compare(Buffer.from(await plain.arrayBuffer()), src), 0)
  assert.equal(plain.headers.get('vary'), null)
  await media({ delivery: null, upload: null })
})

test('delivery: animated GIF and SVG are served as stored', async () => {
  const frame = (c: string) => sharp({ create: { width: 40, height: 30, channels: 3, background: c } }).png().toBuffer()
  const gif = await sharp([await frame('#f00'), await frame('#00f')], { join: { animated: true } }).gif().toBuffer()
  const up = await upload(gif, 'anim.gif')
  assert.equal(up.status, 201, up.text)
  assert.equal(up.json.document.metadata.frames, 2)
  const r = await get(pathOf(up.json.document.url), { accept: 'image/avif,image/webp,*/*' })
  assert.equal(r.headers.get('content-type'), 'image/gif')
  assert.equal(Buffer.compare(Buffer.from(await r.arrayBuffer()), gif), 0)
  const svg = await upload(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'), 'a.svg')
  const sr = await get(pathOf(svg.json.document.url), { accept: 'image/avif,*/*' })
  assert.equal(sr.headers.get('content-type'), 'image/svg+xml')
})

test('delivery: assets of private datasets still need a signed URL', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
  const up = await h.call('POST', `${P}/assets/images/secret?filename=p.jpg`, { raw: await photo(300, 200) })
  assert.equal(up.status, 201, up.text)
  const path = pathOf(up.json.document.url)
  assert.equal((await get(path, { accept: 'image/webp' })).status, 403)
  assert.equal((await get(`${path}?original=1`)).status, 403)
  const signed = new URL(up.json.document.url) // the response signed it for the owner
  assert.ok(signed.searchParams.get('sig'))
  const ok = await get(`${signed.pathname}${signed.search}`, { accept: 'image/webp' })
  assert.equal(ok.status, 200)
  assert.equal(ok.headers.get('content-type'), 'image/webp')
  assert.match(ok.headers.get('cache-control') ?? '', /^private/)
})

test('upload: large images are stored downscaled (JPEG re-encoded, PNG lossless, orientation applied); small ones untouched; dedupe', async () => {
  await media({ upload: { maxDimension: 1024 } })
  const big = await photo(2000, 1500)
  const up = await upload(big, 'big.jpg')
  assert.equal(up.status, 201, up.text)
  const doc = up.json.document
  assert.deepEqual([doc.metadata.dimensions.width, doc.metadata.dimensions.height], [1024, 768])
  assert.deepEqual(doc.metadata.optimized.from, { width: 2000, height: 1500, size: big.length })
  assert.deepEqual([doc.metadata.optimized.to.width, doc.metadata.optimized.to.height], [1024, 768])
  assert.equal(doc.metadata.optimized.to.size, doc.size)
  assert.ok(doc.size < big.length)
  assert.match(doc._id, /-1024x768-jpg$/)
  const stored = Buffer.from(await (await get(`${pathOf(doc.url)}?original=1`)).arrayBuffer())
  assert.equal((await sharp(stored).metadata()).format, 'jpeg')
  // The same file again is the same asset.
  const again = await upload(big, 'big-again.jpg')
  assert.equal(again.status, 200)
  assert.equal(again.json.deduplicated, true)
  assert.equal(again.json.document._id, doc._id)
  // PNG: lossless, still PNG.
  const pngSrc = await sharp({ create: { width: 1600, height: 400, channels: 4, background: { r: 10, g: 200, b: 30, alpha: 0.5 } } }).png().toBuffer()
  const pngUp = await upload(pngSrc, 'wide.png')
  assert.match(pngUp.json.document._id, /-1024x256-png$/)
  // EXIF orientation 6 (rotated): the stored file is upright, without the tag.
  const rotated = await photo(1600, 800, { orientation: 6 })
  const rot = await upload(rotated, 'rotated.jpg')
  assert.deepEqual([rot.json.document.metadata.dimensions.width, rot.json.document.metadata.dimensions.height], [512, 1024])
  const rs = await sharp(Buffer.from(await (await get(`${pathOf(rot.json.document.url)}?original=1`)).arrayBuffer())).metadata()
  assert.deepEqual([rs.width, rs.height, rs.orientation ?? 1], [512, 1024, 1])
  // Within the limit: stored byte for byte, nothing recorded.
  const small = await photo(800, 600)
  const su = await upload(small, 'small.jpg')
  assert.equal(su.json.document.metadata.optimized, undefined)
  assert.equal(Buffer.compare(Buffer.from(await (await get(`${pathOf(su.json.document.url)}?original=1`)).arrayBuffer()), small), 0)
  // resize: false stores the original.
  await media({ upload: { resize: false } })
  const off = await upload(await photo(1500, 1000), 'off.jpg')
  assert.match(off.json.document._id, /-1500x1000-jpg$/)
  await media({ upload: null })
})

test('metadata: keepCredit keeps creator and copyright only; creditFromMetadata fills credit, license and description, never alt', async () => {
  const tagged = () => photo(300, 200, {
    exif: { IFD0: { Artist: 'Jane Photographer', Copyright: 'Copyright 2026 Jane Photographer', Make: 'Canon', Model: 'EOS' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 8/1 0/1', GPSLongitudeRef: 'E', GPSLongitude: '17/1 6/1 0/1' } },
    xmp: '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:photoshop="http://ns.adobe.com/photoshop/1.0/" photoshop:Credit="News Agency"><dc:description><rdf:Alt><rdf:li xml:lang="x-default">Sunset over the Danube</rdf:li></rdf:Alt></dc:description></rdf:Description></rdf:RDF></x:xmpmeta>',
  })
  const src = await tagged()
  const c = readCredit(await sharp(src).metadata())
  assert.deepEqual(c, { creator: 'Jane Photographer', copyright: 'Copyright 2026 Jane Photographer', credit: 'News Agency', caption: 'Sunset over the Danube' })
  // Default: strip, but fill the fields first.
  const up = await upload(src, 'tagged.jpg')
  const d = up.json.document
  assert.equal(d.creditLine, 'Jane Photographer / News Agency')
  assert.equal(d.license, 'Copyright 2026 Jane Photographer')
  assert.equal(d.description, 'Sunset over the Danube')
  assert.equal(d.altText, '')
  const strippedMeta = await sharp(Buffer.from(await (await get(`${pathOf(d.url)}?original=1`)).arrayBuffer())).metadata()
  assert.equal(strippedMeta.exif, undefined)
  // keepCredit: Artist and Copyright stay; GPS and the camera go.
  await media({ metadata: 'keepCredit', creditFromMetadata: false })
  const src2 = await photo(310, 200, { exif: { IFD0: { Artist: 'Jane Photographer', Copyright: 'Copyright Jane', Make: 'Canon' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 8/1 0/1' } } })
  const kc = await upload(src2, 'kc.jpg')
  assert.equal(kc.json.document.creditLine ?? '', '')
  const kept = Buffer.from(await (await get(`${pathOf(kc.json.document.url)}?original=1`)).arrayBuffer())
  const kc2 = readCredit(await sharp(kept).metadata())
  assert.equal(kc2.creator, 'Jane Photographer')
  assert.equal(kc2.copyright, 'Copyright Jane')
  assert.ok(!kept.includes('Canon'))
  const exifMeta = await sharp(kept).metadata()
  assert.ok(exifMeta.exif && !exifMeta.exif.includes('Canon'))
  // keep: byte for byte.
  await media({ metadata: 'keep' })
  const src3 = await tagged()
  const k = await upload(src3, 'keep.jpg')
  assert.equal(Buffer.compare(Buffer.from(await (await get(`${pathOf(k.json.document.url)}?original=1`)).arrayBuffer()), src3), 0)
  await media({ metadata: null, creditFromMetadata: null })
})

test('upload limits: a project limit below the server limit refuses with 413 too_large naming the setting', async () => {
  assert.equal(uploadLimit({ maxImageMb: 5000 }, 'image', 25 * 1048576).bytes, 25 * 1048576) // capped by the server
  await media({ maxImageMb: 1 })
  const big = await sharp({ create: { width: 1000, height: 1000, channels: 3, background: '#808080', noise: { type: 'gaussian', mean: 128, sigma: 90 } } }).png().toBuffer()
  assert.ok(big.length > 1048576)
  const r = await upload(big, 'big.png')
  assert.equal(r.status, 413)
  assert.equal(r.json.error.code, 'too_large')
  assert.match(r.json.error.hint, /settings\.media\.maxImageMb/)
  await media({ maxImageMb: null })
  assert.equal((await upload(big, 'big.png')).status, 201)
})

test('alt text policy: required blocks publishing images without alt (field or asset, in the document language); warn warns; optional is silent', async () => {
  const deploy = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
    { name: 'article', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image', fields: [{ name: 'alt', type: 'string' }] }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }] },
    { name: 'memo', type: 'document', visibility: 'private', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'array', of: [{ type: 'block' }, { type: 'image' }] }] },
  ] } } })
  assert.equal(deploy.status, 200, deploy.text)
  const img = (await upload(await photo(64, 48), 'alt.jpg')).json.document._id
  const act = (actions: unknown[]) => h.call('POST', `${P}/data/actions/production`, { body: { actions } })
  const validate = async (id: string) => (await h.call('POST', `${P}/data/validate/production`, { body: { ids: [id] } }))
  // warn (default): a warning, publishing works.
  assert.equal((await act([{ actionType: 'sanity.action.document.create', publishedId: 'a1', attributes: { _type: 'article', title: 'A', cover: { _type: 'image', asset: { _type: 'reference', _ref: img } } } }])).status, 200)
  const v = await validate('drafts.a1')
  assert.equal(v.status, 200, v.text)
  const w = v.json.results[0].warnings.find((i: { code: string }) => i.code === 'alt_text_missing')
  assert.equal(w.path, 'cover')
  assert.match(w.hint, /alt/)
  assert.equal(v.json.results[0].valid, true)
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a1' }])).status, 200)
  // required: publishing fails, with the path of the image and a hint.
  await media({ altText: 'required' })
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'a2', attributes: { _type: 'article', title: 'B', body: [{ _type: 'image', _key: 'i1', asset: { _type: 'reference', _ref: img } }] } }])
  const fail = await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a2' }])
  assert.ok(fail.status >= 400, fail.text)
  assert.match(fail.text, /alt_text_missing/)
  assert.match(fail.text, /body\[_key==\\"i1\\"\]|body\[0\]/)
  // The field's own alt, or the asset's alt text, satisfies it.
  await act([{ actionType: 'sanity.action.document.edit', publishedId: 'a2', patch: { set: { 'body[_key=="i1"].alt': 'A grey square' } } }])
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a2' }])).status, 200)
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'a3', attributes: { _type: 'article', title: 'C', cover: { _type: 'image', asset: { _type: 'reference', _ref: img } } } }])
  assert.ok((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a3' }])).status >= 400)
  assert.equal((await h.call('PATCH', `${P}/assets/production/${img}`, { body: { altText: 'Noise' } })).status, 200)
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a3' }])).status, 200)
  // A private type is not a website's content: the rule does not apply, also while it is "required".
  const pic = (await upload(await photo(70, 48), 'memo.jpg')).json.document._id
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'm1', attributes: { _type: 'memo', title: 'M', body: [{ _type: 'image', _key: 'i1', asset: { _type: 'reference', _ref: pic } }] } }])
  const memo = (await validate('drafts.m1')).json.results[0]
  assert.equal([...memo.errors, ...memo.warnings].some((i: { code: string }) => i.code === 'alt_text_missing'), false)
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'm1' }])).status, 200)
  // optional: nothing.
  await media({ altText: 'optional' })
  const other = (await upload(await photo(66, 48), 'other.jpg')).json.document._id
  await act([{ actionType: 'sanity.action.document.create', publishedId: 'a4', attributes: { _type: 'article', title: 'D', cover: { _type: 'image', asset: { _type: 'reference', _ref: other } } } }])
  assert.equal((await act([{ actionType: 'sanity.action.document.publish', publishedId: 'a4' }])).status, 200)
  await media({ altText: null })
})

test('details, rendition and Optimize: state per setting, dry run, references repointed, refused when off or not allowed', async () => {
  await media({ upload: { resize: false } })
  const big = await photo(2000, 1000)
  const up = await upload(big, 'legacy.jpg')
  const id = up.json.document._id
  assert.match(id, /-2000x1000-jpg$/)
  await act2([{ actionType: 'sanity.action.document.create', publishedId: 'o1', attributes: { _type: 'article', title: 'O', cover: { _type: 'image', asset: { _type: 'reference', _ref: id }, alt: 'x', crop: { top: 0.1, bottom: 0, left: 0, right: 0 } } } },
    { actionType: 'sanity.action.document.publish', publishedId: 'o1' }])
  assert.equal((await h.call('PATCH', `${P}/assets/production/${id}`, { body: { altText: 'Legacy', hotspot: { x: 0.3, y: 0.5, width: 0.2, height: 0.2 } } })).status, 200)
  // Resize off: no upload state; Optimize is refused.
  let d = await h.call('GET', `${P}/assets/production/${id}`)
  assert.equal(d.json.optimization.upload, null)
  assert.deepEqual(d.json.optimization.delivery, { maxDimension: 2560, quality: 80 })
  const off = await h.call('POST', `${P}/assets/production/${id}/optimize`, { body: { dryRun: true } })
  assert.equal(off.status, 409)
  assert.equal(off.json.error.code, 'optimization_disabled')
  assert.match(off.json.error.hint, /settings\.media\.upload\.resize/)
  // Resize on, limit 1024: not optimized yet, Optimize offered.
  await media({ upload: { resize: true, maxDimension: 1024 } })
  d = await h.call('GET', `${P}/assets/production/${id}`)
  assert.deepEqual(d.json.optimization.upload, { state: 'notOptimized', reason: 'before', maxDimension: 1024, longEdge: 2000 })
  assert.equal(d.json.optimization.canOptimize, true)
  assert.equal(d.json.urls.optimized, d.json.asset.url)
  assert.equal(d.json.urls.original, `${d.json.asset.url}?original=1`)
  // The delivered rendition, read from the server.
  const r = await h.call('GET', `${P}/assets/production/${id}/rendition`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.format, 'avif')
  assert.equal(r.json.original, false)
  assert.equal(Math.max(r.json.width, r.json.height), 2000) // under the 2560 cap: not enlarged
  assert.ok(r.json.size < r.json.originalSize)
  // Permission: a token without assets:write cannot optimize (reading the rendition is fine).
  const reader = await h.token(['content:read'])
  assert.equal((await h.call('GET', `${P}/assets/production/${id}/rendition`, { token: reader })).status, 200)
  const denied = await h.call('POST', `${P}/assets/production/${id}/optimize`, { token: reader, body: {} })
  assert.equal(denied.status, 403)
  assert.equal((await h.call('GET', `${P}/assets/production/${id}`, { token: reader })).json.optimization.canOptimize, false)
  // Dry run: the plan, nothing changes.
  const dry = await h.call('POST', `${P}/assets/production/${id}/optimize`, { body: { dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.deepEqual(dry.json.optimized.to.width, 1024)
  assert.deepEqual(dry.json.documents.map((x: { id: string }) => x.id), ['o1'])
  assert.equal((await h.call('GET', `${P}/assets/production/${id}`)).status, 200)
  // Run: a new asset, references repointed, metadata, hotspot and crop kept, the old asset removed.
  const run = await h.call('POST', `${P}/assets/production/${id}/optimize`, { body: {} })
  assert.equal(run.status, 201, run.text)
  const nid = run.json.newId
  assert.match(nid, /-1024x512-jpg$/)
  assert.equal(run.json.deletedOld, true)
  const fresh = (await h.call('GET', `${P}/assets/production/${nid}`)).json
  assert.equal(fresh.asset.altText, 'Legacy')
  assert.deepEqual(fresh.asset.hotspot, { x: 0.3, y: 0.5, width: 0.2, height: 0.2 })
  assert.equal(fresh.optimization.upload.state, 'optimized')
  assert.ok(fresh.history.length >= 1)
  const o1 = await h.call('GET', `${P}/data/doc/production/o1`)
  const docs = o1.json.documents ?? [o1.json]
  assert.equal(JSON.stringify(docs).includes(nid), true, o1.text)
  assert.equal((await h.call('GET', `${P}/assets/production/${id}`)).status, 404)
  // Nothing left to do.
  const again = await h.call('POST', `${P}/assets/production/${nid}/optimize`, { body: {} })
  assert.equal(again.json.error.code, 'nothing_to_optimize')
  // Optimized delivery off: the rendition endpoint says so, the block's delivery part is gone.
  await media({ delivery: { optimize: false }, upload: { resize: false } })
  const fd = (await h.call('GET', `${P}/assets/production/${nid}`)).json.optimization
  assert.deepEqual(fd, { upload: null, canOptimize: false, delivery: null })
  assert.equal((await h.call('GET', `${P}/assets/production/${nid}/rendition`)).json.error.code, 'optimization_disabled')
  await media({ delivery: null, upload: null })
})

test('MCP: get_asset with delivery; optimize through call_api (0.121: no optimize_asset tool), with its dry run', async () => {
  await media({ upload: { resize: false } })
  const id = (await upload(await photo(1800, 900), 'mcp.jpg')).json.document._id
  await media({ upload: { resize: true, maxDimension: 1024 } })
  const tok = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
  const call = (name: string, args: Record<string, unknown>) => h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const list = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/list' } })
  assert.ok(!list.json.result.tools.some((x: { name: string }) => x.name === 'optimize_asset'), 'the Studio\'s route only')
  const g = JSON.parse((await call('get_asset', { id, delivery: true })).json.result.content[0].text)
  assert.equal(g.optimization.upload.state, 'notOptimized')
  assert.equal(g.delivered.format, 'avif')
  const path = `/p/${h.pid}/v1/assets/production/${id}/optimize`
  const dry = JSON.parse((await call('call_api', { method: 'POST', path, dryRun: true })).json.result.content[0].text)
  assert.equal(dry.dryRun, true, JSON.stringify(dry))
  assert.equal(dry.optimized.to.width, 1024)
  const reader = await h.token(['content:read'])
  const denied = await h.call('POST', '/mcp?toolsets=all', { token: reader, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path, dryRun: true } } } })
  assert.ok(denied.json.error || denied.json.result?.isError, denied.text)
  await media({ upload: null })
})

const act2 = (actions: unknown[]) => h.call('POST', `${P}/data/actions/production`, { body: { actions } })
