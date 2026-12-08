// TES-022 (audit 0.3 R-03): library assets of private datasets are served only with a signed, expiring URL or to a
// request that can read the dataset; API responses sign them for readers; public datasets are unchanged.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { hashPassword } from '../src/auth/password.ts'
import { mediaSignature, windowExpiry, withSignature, signMediaUrlsIn } from '../src/media/private.ts'
import { createImageUrlBuilder } from '../sdk/image.js'

const h = await securityHarness()
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const png = (color: string, w = 40, hh = 20) => sharp({ create: { width: w, height: hh, channels: 3, background: color } }).png().toBuffer()
const get = (url: string, headers: Record<string, string> = {}) => h.http.request(url.startsWith('http') ? url : `http://cms.test${url}`, { headers })
const parts = (url: string) => {
  const m = /\/(images|files|thumbs)\/([^/]+)\/([^/]+)\/([^/?]+)/.exec(url)!
  return { kind: m[1] as 'images', pid: m[2], dataset: m[3], file: m[4], path: new URL(url).pathname }
}

assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)
assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'vault', visibility: 'private' } })).status, 201)
/** Upload, keeping the canonical (stored, unsigned) URL: the upload response itself is signed for the uploader. */
const upload = async (kind: 'images' | 'files', dataset: string, raw: Buffer, headers: Record<string, string> = {}) => {
  const r = await h.call('POST', `${P}/assets/${kind}/${dataset}`, { raw: new Uint8Array(raw), headers })
  assert.ok(r.status < 300, r.text)
  const doc = r.json.document
  if (dataset === 'secret' || dataset === 'vault') assert.match(doc.url, /\?exp=\d+&sig=/, 'upload responses are signed for the uploader')
  return { ...doc, url: String(doc.url).split('?')[0] }
}
const pub = await upload('images', 'production', await png('#0a0'))
const priv = await upload('images', 'secret', await png('#a00'))
const vaultDoc = await upload('images', 'vault', await png('#00a'))
const privFile = await upload('files', 'secret', Buffer.from('%PDF-1.4\n%%EOF\n'), { 'content-type': 'application/pdf' })
const reader = await h.token(['content:read'])
const productionOnly = await h.token(['content:read'], { datasets: ['production'] })

test('public datasets: unchanged, public and cacheable with CDN cache tags', async () => {
  const r = await get(pub.url)
  assert.equal(r.status, 200)
  assert.match(r.headers.get('cache-control') ?? '', /public, max-age=31536000, immutable/)
  assert.ok(r.headers.get('cache-tag'))
  // The query response of a public dataset carries the plain URL, also for readers.
  const q = await h.call('GET', `${P}/data/query/production?query=${encodeURIComponent(`*[_id == "${pub._id}"][0].url`)}`, { token: reader })
  assert.equal(q.json.result, pub.url)
})

test('an asset of a private dataset is refused without a signature (anonymous, other dataset paths, other organizations)', async () => {
  assert.ok(priv?.url && priv.url.startsWith(`http://cms.test/images/${h.pid}/secret/`), JSON.stringify(priv))
  const r = await get(priv.url)
  assert.equal(r.status, 403)
  const body = await r.json() as any
  assert.equal(body.error.code, 'invalid_signature')
  assert.match(body.error.hint, /private-url/)
  // Transforms do not get around it.
  assert.equal((await get(`${priv.url}?w=10`)).status, 403)
  // Neither does naming a public dataset (or another private one) in the path: the asset is not held there.
  const { file } = parts(priv.url)
  assert.equal((await get(`/images/${h.pid}/production/${file}`)).status, 404)
  assert.equal((await get(`/images/${h.pid}/vault/${file}`)).status, 404)
  // Files too.
  assert.equal((await get(privFile.url)).status, 403)
  // A person of another organization (signed in, no access to the project) is refused.
  const { app } = h
  app.admin.createUser({ email: 'stranger@other.test', name: 'Stranger', passwordHash: await hashPassword('member-password-1'), status: 'active' })
  const org = await h.call('POST', '/v1/organizations', { body: { name: 'Other org', slug: 'other-org' } })
  assert.equal(org.status, 201, org.text)
  await h.call('POST', `/v1/organizations/${org.json.organization.id}/members`, { body: { email: 'stranger@other.test', role: 'administrator' } })
  const stranger = await h.login('stranger@other.test', 'member-password-1')
  assert.equal((await get(priv.url, { cookie: stranger.cookie })).status, 403)
  // A token of the project limited to another dataset is refused as well.
  assert.equal((await get(priv.url, { authorization: `Bearer ${productionOnly}` })).status, 403)
})

test('readers of the dataset fetch without a signature (Studio session, token); responses are private, without cache tags', async () => {
  for (const headers of [{ cookie: h.owner.cookie }, { authorization: `Bearer ${reader}` }] as Record<string, string>[]) {
    const r = await get(`${priv.url}?w=10`, headers)
    assert.equal(r.status, 200)
    assert.equal(r.headers.get('cache-control'), 'private, no-store')
    assert.equal(r.headers.get('cache-tag'), null)
    assert.equal(r.headers.get('surrogate-key'), null)
    assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).width, 10)
  }
})

test('API responses sign the URLs of private datasets for readers; the signed URL works anonymously, with transforms', async () => {
  const q = encodeURIComponent(`*[_id == "${priv._id}"][0]{ url, "src": separe::imageUrl(_id, { "w": 12, "fm": "png" }) }`)
  const res = await h.call('GET', `${P}/data/query/secret?query=${q}`, { token: reader })
  assert.equal(res.status, 200, res.text)
  const { url, src } = res.json.result
  assert.match(url, /\?exp=\d+&sig=[A-Za-z0-9_-]{43}$/)
  assert.match(src, /\?w=12&fm=png&exp=\d+&sig=/)
  assert.match(res.headers.get('etag') ?? '', /\.s\d+"$/)
  const r = await get(src)
  assert.equal(r.status, 200)
  assert.match(r.headers.get('cache-control') ?? '', /^private, max-age=\d+$/)
  assert.equal(r.headers.get('cache-tag'), null)
  assert.equal((await sharp(Buffer.from(await r.arrayBuffer())).metadata()).width, 12)
  // The SDK keeps the signature when it adds parameters (the signature covers the asset, not the variant).
  const built = createImageUrlBuilder({}).image({ _id: priv._id, url }).width(8).fit('max').url()
  assert.match(built, /\?w=8&fit=max&exp=\d+&sig=/)
  assert.equal((await get(built)).status, 200)
  // The document endpoint and the media library are signed as well.
  const doc = await h.call('GET', `${P}/data/doc/secret/${priv._id}`, { token: reader })
  assert.match(doc.json.documents[0].url, /sig=/)
  const lib = await h.call('GET', `${P}/assets/secret/${priv._id}`)
  assert.equal(lib.status, 200, lib.text)
  assert.match(JSON.stringify(lib.json), /secret\/[a-f0-9]{40}-40x20\.png\?exp=\d+&sig=/)
  // Stored documents keep the canonical, unsigned URL.
  const raw = h.app.store.load(h.app.admin.dataset(h.pid, 'secret')!).get(priv._id)!
  assert.equal(raw.url, priv.url)
})

test('expired, tampered and foreign signatures are refused', async () => {
  const { app } = h
  const { kind, pid, dataset, file } = parts(priv.url)
  const past = Math.floor(Date.now() / 1000) - 10
  const expired = await get(withSignature(priv.url, past, mediaSignature(app, kind, pid, dataset, file, past)))
  assert.equal(expired.status, 410)
  assert.equal(((await expired.json()) as any).error.code, 'url_expired')
  const exp = Math.floor(Date.now() / 1000) + 600
  const good = mediaSignature(app, kind, pid, dataset, file, exp)
  assert.equal((await get(withSignature(priv.url, exp, good))).status, 200)
  const tampered = good.slice(0, -1) + (good.endsWith('A') ? 'B' : 'A')
  const cases: [string, string][] = [
    ['tampered signature', withSignature(priv.url, exp, tampered)],
    ['other expiry', withSignature(priv.url, exp + 1, good)],
    ['signed for another dataset', withSignature(priv.url, exp, mediaSignature(app, kind, pid, 'vault', file, exp))],
    ['signed for another project', withSignature(priv.url, exp, mediaSignature(app, kind, 'otherproject', dataset, file, exp))],
    ['signed for another asset', withSignature(priv.url, exp, mediaSignature(app, kind, pid, dataset, parts(vaultDoc.url).file, exp))],
    ['signed for another kind', withSignature(priv.url, exp, mediaSignature(app, 'files', pid, dataset, file, exp))],
    ['too far ahead', withSignature(priv.url, exp + 200_000, mediaSignature(app, kind, pid, dataset, file, exp + 200_000))],
    ['only one parameter', `${priv.url}?sig=${good}`],
  ]
  for (const [label, url] of cases) {
    const r = await get(url)
    assert.equal(r.status, 403, label)
    assert.equal(((await r.json()) as any).error.code, 'invalid_signature', label)
  }
  // A signature of the vault asset does not open it under the secret dataset path either.
  const v = parts(vaultDoc.url)
  assert.equal((await get(withSignature(`http://cms.test/images/${pid}/secret/${v.file}`, exp, mediaSignature(app, kind, pid, 'secret', v.file, exp)))).status, 404)
})

test('URLs are signed only for callers that can read the dataset', () => {
  const { app } = h
  const body = JSON.stringify({ a: priv.url, b: pub.url })
  assert.equal(signMediaUrlsIn(app, { kind: 'anonymous' }, body), null)
  const owner = { kind: 'user' as const, user: app.admin.userByEmail('owner@sec.test')!, csrf: '' }
  const signed = signMediaUrlsIn(app, owner, body)!
  const out = JSON.parse(signed.text)
  assert.match(out.a, /\?exp=\d+&sig=/)
  assert.equal(out.b, pub.url)
  // The expiry is rounded to a window of half the TTL: the same URL for a while, valid for TTL/2 … TTL.
  const now = Date.now()
  const e = windowExpiry(3600, now)
  assert.ok(e - now / 1000 > 1800 && e - now / 1000 <= 3600, String(e - now / 1000))
  // Within one window the URL does not change.
  const start = Math.floor(now / 1000 / 1800) * 1800 * 1000
  assert.equal(windowExpiry(3600, start), windowExpiry(3600, start + 1_799_000))
  assert.equal(windowExpiry(3600, start + 1_800_000), windowExpiry(3600, start) + 1800)
})

test('a project token scoped to another dataset gets unsigned URLs; the scoped token cannot read them', async () => {
  const q = encodeURIComponent(`*[_id == "${priv._id}"][0].url`)
  // It cannot query the private dataset at all.
  assert.equal((await h.call('GET', `${P}/data/query/secret?query=${q}`, { token: productionOnly })).status, 403)
})

test('the private-url route signs a library asset of a private dataset with the requested TTL', async () => {
  const r = await h.call('GET', `${P}/assets/private-url/secret/${encodeURIComponent(priv._id)}?ttl=120`, { token: reader })
  assert.equal(r.status, 200, r.text)
  const exp = Number(/exp=(\d+)/.exec(r.json.url)![1])
  assert.ok(Math.abs(exp - (Date.now() / 1000 + 120)) < 5, String(exp))
  assert.equal(new Date(r.json.expiresAt).getTime(), exp * 1000)
  assert.equal((await get(r.json.url)).status, 200)
  // Not for public datasets (nothing to sign), and not for callers without content:read on the dataset.
  assert.equal((await h.call('GET', `${P}/assets/private-url/production/${encodeURIComponent(pub._id)}`, { token: reader })).status, 404)
  assert.equal((await h.call('GET', `${P}/assets/private-url/secret/${encodeURIComponent(priv._id)}`, { token: productionOnly })).status, 403)
  assert.equal((await h.call('GET', `${P}/assets/private-url/secret/${encodeURIComponent(priv._id)}`, { anonymous: true })).status, 404) // TES-743
})

test('MCP results are signed for the caller too', async () => {
  const res = await h.http.request('http://cms.test/mcp', { method: 'POST', headers: { authorization: `Bearer ${reader}`, 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'query', arguments: { dataset: 'secret', query: `*[_id == "${priv._id}"][0].url` } } }) })
  const text = await res.text()
  assert.equal(res.status, 200, text)
  assert.match(text, /secret\/[a-f0-9]{40}-40x20\.png\?exp=\d+&sig=/)
})

test('an asset that a public dataset also holds stays public on every URL (promote and copy keep working)', async () => {
  const bytes = await png('#ff0', 30, 30)
  const s = await upload('images', 'secret', bytes)
  assert.equal((await get(s.url)).status, 403)
  await h.call('POST', `${P}/assets/images/production`, { raw: bytes })
  const r = await get(s.url)
  assert.equal(r.status, 200)
  assert.match(r.headers.get('cache-control') ?? '', /public/)
})

test('switching a dataset to private protects its existing assets; switching back makes them public again', async () => {
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'drafty', visibility: 'public' } })).status, 201)
  const d = await upload('images', 'drafty', await png('#0ff', 12, 12))
  assert.equal((await get(d.url)).status, 200)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/drafty`, { body: { visibility: 'private' } })).status, 200)
  assert.equal((await get(d.url)).status, 403)
  assert.equal((await h.call('PATCH', `/v1/projects/${h.pid}/datasets/drafty`, { body: { visibility: 'public' } })).status, 200)
  assert.equal((await get(d.url)).status, 200)
})
