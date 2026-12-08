// WS-S review of WS-P (media library) and WS-L (field types): S-39 image metadata, S-40 PDF disposition, S-42
// thumbnails, and the `user` field never exposing member emails.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { createHash } from 'node:crypto'
import { securityHarness } from './security-helpers.ts'
import { stripImageMetadata } from '../src/media/strip.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const xmp = '<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:creator>Jane Owner</dc:creator></rdf:Description></rdf:RDF></x:xmpmeta>'
const photo = (fmt: 'jpeg' | 'png' | 'webp', color = '#a00') => sharp({ create: { width: 30, height: 20, channels: 3, background: color } })[fmt]()
  .withMetadata({ orientation: 6 })
  .withExif({ IFD0: { Artist: 'Jane Owner', Make: 'Canon', Model: 'EOS R5', BodySerialNumber: 'SN-123456' }, IFD3: { GPSLatitudeRef: 'N', GPSLatitude: '48/1 8/1 30/1', GPSLongitudeRef: 'E', GPSLongitude: '17/1 6/1 0/1' } })
  .withXmp(xmp).toBuffer()
const download = async (url: string) => Buffer.from(await (await h.http.request(`http://cms.test${new URL(url).pathname}?original=1`)).arrayBuffer()) // the stored file (QQ: plain URLs are optimized)

test('S-39: uploaded originals lose EXIF (GPS, owner, serials), XMP and text chunks; orientation stays', async () => {
  for (const fmt of ['jpeg', 'png', 'webp'] as const) {
    const src = await photo(fmt)
    assert.ok(src.includes('Jane Owner'), 'fixture carries metadata')
    const up = await h.call('POST', `${P}/assets/images/production`, { raw: src })
    assert.equal(up.status, 201, up.text)
    const doc = up.json.document
    const stored = await download(doc.url)
    assert.ok(!stored.includes('Jane Owner') && !stored.includes('SN-123456'), `${fmt}: owner or serial left in the original`)
    const meta = await sharp(stored).metadata()
    assert.equal(meta.xmp, undefined, `${fmt}: XMP left`)
    assert.equal(meta.orientation, 6, `${fmt}: orientation lost`)
    assert.deepEqual(doc.metadata.dimensions, { width: 20, height: 30, aspectRatio: 0.6667 })
    assert.equal(doc.metadata.exif?.gps, undefined)
    assert.ok(doc.metadata.metadataRemoved.includes('EXIF'))
    // The asset id and URL are those of the stored (cleaned) bytes.
    assert.match(doc._id, new RegExp(sha1(stored)))
  }
})

test('S-39: the GPS-free EXIF summary is kept for editors; projects can keep originals untouched', async () => {
  const src = await photo('jpeg', '#0a0')
  const up = await h.call('POST', `${P}/assets/images/production`, { raw: src })
  assert.equal(up.json.document.metadata.exif.make, 'Canon')
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { metadata: 'yes' } } } })).status, 400)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { metadata: 'keep' } } } })).status, 200)
  const kept = await h.call('POST', `${P}/assets/images/production`, { raw: await photo('jpeg', '#00a') })
  assert.ok((await download(kept.json.document.url)).includes('Jane Owner'))
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { metadata: 'strip' } } } })
})

test('S-39: the stripper leaves files without metadata, and malformed files, alone', async () => {
  const plain = await sharp({ create: { width: 4, height: 4, channels: 3, background: '#000' } }).jpeg().toBuffer()
  const r = await stripImageMetadata(new Uint8Array(plain), 'image/jpeg')
  assert.deepEqual(r.removed, [])
  assert.equal(Buffer.compare(Buffer.from(r.bytes), plain), 0)
  const junk = new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0xff, 0xff, 1, 2, 3])
  assert.deepEqual((await stripImageMetadata(junk, 'image/jpeg')).removed, [])
})

test('S-40: PDFs open inline only in the Studio (or when the project opts in); otherwise they download', async () => {
  const pdf = Buffer.from('%PDF-1.4\n1 0 obj<</Type/Catalog/Pages 2 0 R>>endobj 2 0 obj<</Type/Pages/Kids[]/Count 0>>endobj\ntrailer<</Root 1 0 R>>\n%%EOF\n')
  const up = await h.call('POST', `${P}/assets/files/production?filename=report.pdf`, { raw: pdf })
  assert.equal(up.status, 201, up.text)
  const path = new URL(up.json.document.url).pathname
  const get = (headers: Record<string, string> = {}) => h.http.request(`http://cms.test${path}`, { headers })
  const cross = await get({ 'sec-fetch-site': 'cross-site', 'sec-fetch-dest': 'document' })
  assert.match(cross.headers.get('content-disposition') ?? '', /^attachment/)
  assert.equal(cross.headers.get('x-frame-options'), 'SAMEORIGIN')
  assert.match((await get()).headers.get('content-disposition') ?? '', /^attachment/)
  assert.equal((await get({ 'sec-fetch-site': 'same-origin', 'sec-fetch-dest': 'iframe' })).headers.get('content-disposition'), 'inline')
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { inlinePdf: true } } } })
  assert.equal((await get({ 'sec-fetch-site': 'cross-site' })).headers.get('content-disposition'), 'inline')
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { media: { inlinePdf: false } } } })
})

test('S-42: thumbnails are per dataset and never made for private files', async () => {
  await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'staging', visibility: 'private' } })
  const pdf = Buffer.from('%PDF-1.4\n%%EOF\n%thumb-test\n')
  const prod = await h.call('POST', `${P}/assets/files/production?filename=a.pdf`, { raw: pdf })
  const stag = await h.call('POST', `${P}/assets/files/staging?filename=a.pdf`, { raw: pdf })
  assert.equal(prod.json.document._id, stag.json.document._id)
  const red = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#f00' } }).png().toBuffer()
  const blue = await sharp({ create: { width: 8, height: 8, channels: 3, background: '#00f' } }).png().toBuffer()
  const tp = await h.call('PUT', `${P}/assets/production/${prod.json.document._id}/thumbnail`, { raw: red, headers: { 'content-type': 'image/png' } })
  assert.equal(tp.status, 200, tp.text)
  // A writer limited to staging replaces the staging preview only.
  const stagingWriter = await h.token(['content:read', 'assets:write'], { datasets: ['staging'] })
  assert.equal((await h.call('PUT', `${P}/assets/staging/${stag.json.document._id}/thumbnail`, { token: stagingWriter, raw: blue, headers: { 'content-type': 'image/png' } })).status, 200)
  const prodThumb = new URL(tp.json.asset.metadata.thumbnail.url).pathname
  const px = await sharp(Buffer.from(await (await h.http.request(`http://cms.test${prodThumb}`)).arrayBuffer())).raw().toBuffer()
  assert.ok(px[0] > 200 && px[2] < 50, 'production keeps its red preview')
  // Private file (form upload style): no public thumbnail.
  const priv = await h.call('POST', `${P}/assets/files/production?filename=cv.pdf&private=1`, { raw: Buffer.from('%PDF-1.4\n%private\n%%EOF\n') })
  assert.equal(priv.status, 201, priv.text)
  const r = await h.call('PUT', `${P}/assets/production/${priv.json.document._id}/thumbnail`, { raw: red, headers: { 'content-type': 'image/png' } })
  assert.ok(r.status === 422 || r.status === 404, `private thumbnail refused (${r.status})`)
})

test('user field: values carry only ids; anonymous readers and read tokens never get member emails', async () => {
  await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'owner', type: 'user' }] }] } } })
  const ownerId = h.app.admin.userByEmail('owner@sec.test')!.id
  assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'p1', _type: 'post', title: 'T', owner: ownerId } }] } })).status, 200)
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent('*[_id == "p1"][0]{owner, "o": owner->}')}`, { anonymous: true })
  assert.deepEqual(q.json.result, { owner: { _type: 'userRef', id: ownerId }, o: null })
  assert.doesNotMatch(q.text, /owner@sec\.test/)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/members`, { anonymous: true })).status, 401)
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}/members`, { token: await h.token(['content:read']) })).status, 403)
})

function sha1(b: Buffer) { return createHash('sha1').update(b).digest('hex') }
