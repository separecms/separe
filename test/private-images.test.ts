// TES-452: images of private documents (a private handbook page's cover and gallery, form uploads) are private files.
// Readers get short-lived signed URLs that also take image transform parameters (Studio thumbnails); everyone else gets
// nothing: anonymous visitors, read tokens without the private-type grant, tokens of another project. Private variants
// are made in memory (no shared image cache) and never cached outside the browser.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readdirSync } from 'node:fs'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { signPrivateUrl } from '../src/forms/signed.ts'
import { setTransformLimits, transformPoolStats, withTransformSlot } from '../src/media/media.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const get = (url: string, headers: Record<string, string> = {}) => h.http.request(url.startsWith('http') ? url : `http://cms.test${url}`, { headers })
const mcp = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  return { error: r.json.result.isError as boolean, text: r.json.result.content[0].text as string }
}

assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'handbook', type: 'document', visibility: 'private', perDocumentVisibility: true, fields: [
    { name: 'title', type: 'string' }, { name: 'cover', type: 'image' },
    { name: 'gallery', type: 'array', of: [{ type: 'image' }], options: { layout: 'grid' } },
  ] },
] } } })).status, 200)
const photo = await sharp({ create: { width: 400, height: 300, channels: 3, background: '#2b3fd8' } }).jpeg().toBuffer()
const shot = await sharp({ create: { width: 320, height: 200, channels: 3, background: '#d82b3f' } }).png().toBuffer()
const upload = async (raw: Buffer) => {
  const r = await h.call('POST', `${P}/assets/images/production?private=1`, { raw: new Uint8Array(raw) })
  assert.equal(r.status < 300, true, r.text)
  return r.json.document._id as string
}
const coverId = await upload(photo)
const galleryId = await upload(shot)
assert.match(coverId, /^private-image-/)
const img = (ref: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: ref } })
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { create: { _id: 'onboarding', _type: 'handbook', title: 'Onboarding', cover: img(coverId), gallery: [{ _key: 'g1', ...img(galleryId) }] } },
] } })).status, 200)

const granted = await h.token(['content:read'], { types: { read: ['*', 'handbook'] } })
const ungranted = await h.token(['content:read'])
const other = (await h.call('POST', '/v1/projects', { body: { name: 'Other' } })).json.project.id as string
const otherToken = await h.token(['content:read'], {}, other)
const signedUrl = async (id: string, auth: { token?: string; anonymous?: boolean } = {}) => h.call('GET', `${P}/assets/private-url/production/${encodeURIComponent(id)}`, auth)

test('members and granted tokens get a signed URL for the cover and the gallery images', async () => {
  for (const id of [coverId, galleryId]) {
    const owner = await signedUrl(id)
    assert.equal(owner.status, 200, owner.text)
    assert.match(owner.json.url, new RegExp(`^http://cms\\.test/files/private/${h.pid}/[a-f0-9]{40}-\\d+x\\d+\\.(jpg|png)\\?exp=\\d+&sig=`))
    assert.equal(owner.headers.get('cache-control'), 'private, no-store')
    assert.equal((await signedUrl(id, { token: granted })).status, 200)
  }
  // An editor member (the Studio's session) too.
  const editor = await h.member('editor@sec.test', 'editor')
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${coverId}`, { cookie: editor.cookie, csrf: editor.csrf })).status, 200)
})

test('denied: anonymous, a read token without the grant, another project, and the public CDN', async () => {
  assert.equal((await signedUrl(coverId, { anonymous: true })).status, 401)
  const r = await signedUrl(coverId, { token: ungranted })
  assert.equal(r.status, 404)
  assert.equal(r.json.error.code, 'not_found')
  // A token of another project: refused on this project's routes, and the id does not exist in its own project.
  assert.equal((await signedUrl(coverId, { token: otherToken })).status, 404) // TES-902: as for an unknown project
  assert.equal((await h.call('GET', `/p/${other}/v1/assets/private-url/production/${coverId}`, { token: otherToken })).status, 404)
  // The public image API does not know private files, with or without transforms.
  const file = coverId.replace(/^private-image-([a-f0-9]{40})-(\d+x\d+)-(\w+)$/, '$1-$2.$3')
  assert.equal((await get(`/images/${h.pid}/production/${file}?w=100`)).status, 404)
  assert.equal((await get(`/files/${h.pid}/production/${file}`)).status, 404)
  // The signed route needs the signature; a signature of this project does not open the file under another project id.
  assert.equal((await get(`/files/private/${h.pid}/${file}?w=100`)).status, 403)
  const { url } = (await signedUrl(coverId)).json
  assert.equal((await get(url.replace(`/files/private/${h.pid}/`, `/files/private/${other}/`))).status, 403)
  // MCP: the same rule for agents.
  const denied = await mcp(ungranted, 'get_asset', { id: coverId })
  assert.equal(denied.error, true)
  assert.doesNotMatch(denied.text, /files\/private/)
})

test('signed URLs take transform parameters: small, private, never in the shared image cache', async () => {
  const { url } = (await signedUrl(coverId)).json
  const before = existsSync(h.app.cacheDir) ? readdirSync(h.app.cacheDir, { recursive: true }).length : 0
  const r = await get(`${url}&w=120&h=120&fit=crop&auto=format`, { accept: 'image/avif,image/webp,*/*' })
  assert.equal(r.status, 200)
  assert.equal(r.headers.get('content-type'), 'image/avif')
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  assert.equal(r.headers.get('vary'), 'Accept')
  assert.match(r.headers.get('content-security-policy') ?? '', /sandbox/)
  assert.match(r.headers.get('content-disposition') ?? '', /^inline; filename="[a-f0-9]{40}-400x300\.avif"$/)
  const meta = await sharp(Buffer.from(await r.arrayBuffer())).metadata()
  assert.equal(meta.width, 120)
  assert.equal(meta.height, 120)
  const after = existsSync(h.app.cacheDir) ? readdirSync(h.app.cacheDir, { recursive: true }).length : 0
  assert.equal(after, before, 'private variants are not written to the image cache')
  // Without parameters: the stored original, as before.
  const orig = await get(url)
  assert.equal(orig.status, 200)
  assert.equal(orig.headers.get('content-type'), 'image/jpeg')
  assert.equal(Buffer.from(await orig.arrayBuffer()).length, photo.length)
  // A download ignores transform parameters.
  const dl = await get(`${url}&w=50&dl=1`)
  assert.match(dl.headers.get('content-disposition') ?? '', /^attachment/)
  assert.equal(Buffer.from(await dl.arrayBuffer()).length, photo.length)
  // Bad parameters are a 400 only after the signature checked out.
  assert.equal((await get(`${url}&w=abc`)).status, 400)
})

test('under load: identical requests share a transform, AVIF becomes WebP, a late variant is the original (200, never 503); signatures still hold', async () => {
  const { url } = (await signedUrl(galleryId)).json
  const AVIF = { accept: 'image/avif,image/webp,*/*' }
  const prev = setTransformLimits({ concurrency: 1, burst: 1, waitMs: 5_000 })
  let free!: () => void
  let held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
  try {
    // A busy pool: auto=format asks for AVIF, the answer is WebP (half the work, nothing is cached for later anyway).
    // Two identical requests wait for one transform.
    const waits = [get(`${url}&w=90&auto=format`, AVIF), get(`${url}&w=90&auto=format`, AVIF)]
    await new Promise((r) => setTimeout(r, 50))
    assert.equal(transformPoolStats().waiting, 1, 'one transform queued for both requests')
    free(); await held
    for (const r of await Promise.all(waits)) {
      assert.equal(r.status, 200)
      assert.equal(r.headers.get('content-type'), 'image/webp')
      assert.equal(r.headers.get('x-image-fallback'), 'webp')
      assert.equal(r.headers.get('cache-control'), 'private, no-store')
      assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).width, 90)
    }
    // Not ready in time: the stored file, never cached, instead of 503.
    setTransformLimits({ waitMs: 40 })
    held = withTransformSlot(() => new Promise<void>((r) => { free = r }))
    const late = await get(`${url}&w=80&fm=webp`)
    assert.equal(late.status, 200)
    assert.equal(late.headers.get('content-type'), 'image/png')
    assert.equal(late.headers.get('x-image-fallback'), 'original')
    assert.equal(late.headers.get('cache-control'), 'private, no-store')
    assert.match(late.headers.get('content-security-policy') ?? '', /sandbox/)
    assert.equal(Buffer.from(await late.arrayBuffer()).length, shot.length)
    // Denied under load as at any time: no signature, a tampered one, an expired one, another project.
    const file = galleryId.replace(/^private-image-([a-f0-9]{40})-(\d+x\d+)-(\w+)$/, '$1-$2.$3')
    assert.equal((await get(`/files/private/${h.pid}/${file}?w=80`)).status, 403)
    assert.equal((await get(url.replace(/exp=(\d+)/, (_m: string, e: string) => `exp=${Number(e) + 10}`) + '&w=80')).status, 403)
    assert.equal((await get(`${signPrivateUrl(h.app.config, h.pid, file, 60, Date.now() - 120_000).url}&w=80`)).status, 410)
    assert.equal((await get(url.replace(`/files/private/${h.pid}/`, `/files/private/${other}/`) + '&w=80')).status, 403)
  } finally {
    free(); await held
    setTransformLimits(prev)
  }
  // Idle again: the AVIF that auto=format asked for.
  const r = await get(`${url}&w=90&auto=format`, AVIF)
  assert.equal(r.headers.get('content-type'), 'image/avif')
  assert.equal(r.headers.get('x-image-fallback'), null)
})

test('signed URLs expire; tampering is refused', async () => {
  const file = coverId.replace(/^private-image-([a-f0-9]{40})-(\d+x\d+)-(\w+)$/, '$1-$2.$3')
  const old = signPrivateUrl(h.app.config, h.pid, file, 60, Date.now() - 120_000)
  const expired = await get(`${old.url}&w=100`)
  assert.equal(expired.status, 410)
  const body = await expired.json() as any
  assert.equal(body.error.code, 'url_expired')
  assert.match(body.error.hint, /private-url/)
  const fresh = signPrivateUrl(h.app.config, h.pid, file, 60)
  assert.equal((await get(fresh.url)).status, 200)
  assert.equal((await get(fresh.url.replace(/exp=(\d+)/, (_m, e) => `exp=${Number(e) + 10}`))).status, 403)
  // The TTL is capped at an hour.
  const long = await h.call('GET', `${P}/assets/private-url/production/${coverId}?ttl=99999`)
  assert.ok(Date.parse(long.json.expiresAt) - Date.now() <= 3_600_000 + 1000)
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${coverId}?ttl=soon`)).status, 400)
})

test('agents read private images with get_asset (a signed URL for readers)', async () => {
  const r = await mcp(granted, 'get_asset', { id: galleryId })
  assert.equal(r.error, false, r.text)
  const out = JSON.parse(r.text)
  assert.equal(out.private, true)
  assert.equal(out.asset._id, galleryId)
  assert.deepEqual(out.asset.dimensions && { w: out.asset.dimensions.width, h: out.asset.dimensions.height }, { w: 320, h: 200 })
  assert.match(out.url, /\/files\/private\//)
  const res = await get(`${out.url}&w=64&fm=webp`)
  assert.equal(res.status, 200)
  assert.equal(res.headers.get('content-type'), 'image/webp')
})
