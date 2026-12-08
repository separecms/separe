// H (0.15): media on a separate CDN host, like Sanity's cdn.sanity.io. SEPARE_MEDIA_URL builds asset URLs; the media
// host serves only /images, /files and /thumbs (no Studio, API, MCP or auth, no cookies); stored URLs are rewritten with
// POST /v1/projects/:pid/media/rewrite-urls (MCP rewrite_asset_urls, CLI separe api POST media/rewrite-urls); the SDK image
// builder takes a Sanity-style baseUrl or the client's mediaUrl.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { mediaUrlProblem, mediaOnlyHosts, loadConfig } from '../src/config.ts'
import { createHttpApp } from '../src/server/http.ts'
import { createImageUrlBuilder } from '../sdk/image.js'
import { createClient } from '../sdk/index.js'

const CDN = 'https://cdn.cms.test'
const png = (color = '#a00', w = 30, h = 20) => sharp({ create: { width: w, height: h, channels: 3, background: color } }).png().toBuffer()
const pdf = Buffer.from('%PDF-1.4\n1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n2 0 obj\n<< /Type /Pages /Kids [] /Count 0 >>\nendobj\ntrailer\n<< /Root 1 0 R >>\n%%EOF\n')

const plain = await securityHarness()
const cdn = await securityHarness({ mediaUrl: CDN, mediaHosts: ['media-origin.cms.test'] })
test.after(() => { plain.cleanup(); cdn.cleanup() })
const P = (pid: string) => `/p/${pid}/v1`

test('default: without SEPARE_MEDIA_URL asset URLs stay on the public URL', async () => {
  const up = await plain.call('POST', `${P(plain.pid)}/assets/images/production`, { raw: await png() })
  assert.equal(up.status, 201, up.text)
  assert.match(up.json.document.url, new RegExp(`^http://cms\\.test/images/${plain.pid}/production/[a-f0-9]{40}-30x20\\.png$`))
  const r = await plain.http.request(up.json.document.url)
  assert.equal(r.status, 200)
  assert.equal(plain.app.mediaBase, 'http://cms.test')
})

test('SEPARE_MEDIA_URL: upload responses, GROQ imageUrl, asset presets and llms.txt use the media host', async () => {
  const up = await cdn.call('POST', `${P(cdn.pid)}/assets/images/production`, { raw: await png('#0a0') })
  assert.equal(up.status, 201, up.text)
  const doc = up.json.document
  assert.ok(doc.url.startsWith(`${CDN}/images/${cdn.pid}/production/`), doc.url)
  const q = encodeURIComponent(`*[_id == "${doc._id}"][0]{ url, "src": separe::imageUrl(_id, { "w": 10 }) }`)
  const res = await cdn.call('GET', `${P(cdn.pid)}/data/query/production?query=${q}`)
  assert.equal(res.status, 200, res.text)
  assert.equal(res.json.result.url, doc.url)
  assert.equal(res.json.result.src, `${doc.url}?w=10`)
  const detail = await cdn.call('GET', `${P(cdn.pid)}/assets/production/${doc._id}`)
  assert.ok(detail.json.urls.presets.thumbnail.startsWith(`${CDN}/images/`))
  const llms = await cdn.call('GET', `${P(cdn.pid)}/llms.txt`)
  assert.match(llms.text, new RegExp(`Image URLs: ${CDN.replace(/\./g, '\\.')}/images/`))
})

test('media host: serves asset paths only, anonymously, with no cookies; everything else is a 404', async () => {
  const up = await cdn.call('POST', `${P(cdn.pid)}/assets/images/production`, { raw: await png('#00a') })
  const path = new URL(up.json.document.url).pathname
  for (const host of ['cdn.cms.test', 'media-origin.cms.test']) {
    // The owner's session cookie and a token are ignored: the asset is public and no credential is read or refreshed.
    const r = await cdn.http.request(`https://${host}${path}?w=10`, { headers: { host, cookie: cdn.owner.cookie, authorization: 'Bearer not-a-token' } })
    assert.equal(r.status, 200, host)
    assert.equal(r.headers.get('set-cookie'), null)
    assert.equal(r.headers.get('access-control-allow-origin'), '*')
    assert.match(r.headers.get('cache-control') ?? '', /immutable/)
    const head = await cdn.http.request(`https://${host}${path}`, { method: 'HEAD', headers: { host } })
    assert.equal(head.status, 200)
    const blocked: [string, string, RequestInit?][] = [
      ['GET', '/admin/'], ['GET', '/v1/auth/me'], ['POST', '/v1/auth/login', { body: JSON.stringify({ email: 'owner@sec.test', password: 'owner-password-1' }), headers: { 'content-type': 'application/json' } }],
      ['POST', '/mcp?toolsets=all', { body: '{"jsonrpc":"2.0","id":1,"method":"tools/list"}', headers: { 'content-type': 'application/json' } }],
      ['GET', `/p/${cdn.pid}/v1/data/query/production?query=*`], ['GET', '/llms.txt'], ['GET', '/healthz'], ['GET', '/v1/projects'],
      ['GET', `/files/private/${cdn.pid}/${'a'.repeat(40)}.pdf?exp=1&sig=x`], ['DELETE', path], ['POST', path], ['GET', '/oauth/authorize'], ['GET', '/.well-known/oauth-authorization-server'],
    ]
    for (const [method, p, init] of blocked) {
      const r = await cdn.http.request(`https://${host}${p}`, { method, ...init, headers: { host, cookie: cdn.owner.cookie, ...(init?.headers as Record<string, string> ?? {}) } })
      assert.equal(r.status, 404, `${host} ${method} ${p}`)
      assert.equal(r.headers.get('set-cookie'), null, `${method} ${p} set a cookie`)
      assert.equal(((await r.json()) as any).error.code, 'not_found')
    }
  }
  // The CMS host still serves the same asset (old URLs keep working; CDNs may pull from it).
  assert.equal((await cdn.http.request(`http://cms.test${path}`)).status, 200)
  // And the API keeps working there.
  assert.equal((await cdn.call('GET', '/v1/auth/me')).status, 200)
})

test('media host: SEPARE_ALLOWED_HOSTS lets the media hosts in and keeps refusing others', async () => {
  const saved = process.env.SEPARE_ALLOWED_HOSTS
  process.env.SEPARE_ALLOWED_HOSTS = 'cms.test'
  try {
    const http = createHttpApp(cdn.app)
    const up = await cdn.call('POST', `${P(cdn.pid)}/assets/images/production`, { raw: await png('#0aa') })
    const path = new URL(up.json.document.url).pathname
    assert.equal((await http.request(`https://cdn.cms.test${path}`, { headers: { host: 'cdn.cms.test' } })).status, 200)
    assert.equal((await http.request(`https://media-origin.cms.test${path}`, { headers: { host: 'media-origin.cms.test' } })).status, 200)
    const evil = await http.request(`https://evil.test${path}`, { headers: { host: 'evil.test' } })
    assert.equal(evil.status, 403)
    assert.equal(((await evil.json()) as any).error.code, 'host_not_allowed')
  } finally {
    if (saved === undefined) delete process.env.SEPARE_ALLOWED_HOSTS
    else process.env.SEPARE_ALLOWED_HOSTS = saved
  }
})

test('config: SEPARE_MEDIA_URL must be an origin; the public host is never media-only', () => {
  assert.equal(mediaUrlProblem({ mediaUrl: undefined }), null)
  assert.equal(mediaUrlProblem({ mediaUrl: 'https://cdn.example.com' }), null)
  for (const bad of ['cdn.example.com', 'ftp://cdn.example.com', 'https://cdn.example.com/media', 'https://cdn.example.com?x=1', 'https://u:p@cdn.example.com']) assert.ok(mediaUrlProblem({ mediaUrl: bad }), bad)
  assert.equal(loadConfig({}, { SEPARE_MEDIA_URL: 'https://cdn.example.com/' }).mediaUrl, 'https://cdn.example.com')
  assert.deepEqual(loadConfig({}, { SEPARE_MEDIA_HOSTS: 'A.example.com, b.example.com' }).mediaHosts, ['a.example.com', 'b.example.com'])
  assert.deepEqual(mediaOnlyHosts({ publicUrl: 'https://cms.example.com', mediaUrl: 'https://cms.example.com', mediaHosts: [] }), [])
  assert.deepEqual(mediaOnlyHosts({ publicUrl: 'https://cms.example.com', mediaUrl: 'https://cdn.example.com', mediaHosts: ['o.example.com'] }).sort(), ['cdn.example.com', 'o.example.com'])
  const app = { ...plain.app, config: { ...plain.app.config, mediaUrl: 'https://cdn.example.com/images' } }
  assert.throws(() => createHttpApp(app as never), (e: any) => e.code === 'media_url_invalid' && !!e.hint)
})

test('rewrite-urls: dry run reports, the real run rewrites url and preview URLs, a second run changes nothing', async () => {
  const h = plain
  const img = await h.call('POST', `${P(h.pid)}/assets/images/production`, { raw: await png('#123', 12, 8) })
  const file = await h.call('POST', `${P(h.pid)}/assets/files/production?filename=report.pdf`, { raw: pdf })
  assert.equal(file.status, 201, file.text)
  const thumb = await h.call('PUT', `${P(h.pid)}/assets/production/${file.json.document._id}/thumbnail`, { raw: await png('#456', 8, 8) })
  assert.equal(thumb.status, 200, thumb.text)
  assert.match(thumb.json.asset.metadata.thumbnail.url, /^http:\/\/cms\.test\/thumbs\//)
  // The instance moves its media to a CDN host (as after a restart with SEPARE_MEDIA_URL).
  h.app.config.mediaUrl = CDN
  try {
    const dry = await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { body: { dryRun: true } })
    assert.equal(dry.status, 200, dry.text)
    assert.equal(dry.json.dryRun, true)
    assert.equal(dry.json.mediaBase, CDN)
    assert.ok(dry.json.changed >= 2)
    const ex = dry.json.datasets[0].documents.find((d: any) => d.id === img.json.document._id)
    assert.equal(ex.from, img.json.document.url)
    assert.equal(ex.to, img.json.document.url.replace('http://cms.test', CDN))
    assert.equal(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get(img.json.document._id)!.url, img.json.document.url, 'dry run wrote')

    const run = await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { body: {} })
    assert.equal(run.status, 200, run.text)
    assert.equal(run.json.changed, dry.json.changed)
    const after = await h.call('GET', `${P(h.pid)}/assets/production/${file.json.document._id}`)
    assert.ok(after.json.asset.url.startsWith(`${CDN}/files/`))
    assert.ok(after.json.asset.metadata.thumbnail.url.startsWith(`${CDN}/thumbs/${h.pid}/production/`))
    assert.match(after.json.asset.metadata.thumbnail.url, /\?v=[a-f0-9]{8}$/)
    const q = encodeURIComponent(`*[_id == "${img.json.document._id}"][0].url`)
    assert.ok((await h.call('GET', `${P(h.pid)}/data/query/production?query=${q}`)).json.result.startsWith(CDN))

    const again = await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls?dryRun=1`)
    assert.equal(again.json.changed, 0)
  } finally {
    h.app.config.mediaUrl = undefined
  }
  // Back on the public URL: the same operation moves them back.
  const back = await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { body: { datasets: ['production'] } })
  assert.ok(back.json.changed >= 2)
  assert.ok(String(h.app.store.load(h.app.dataset(h.app.project(h.pid))).get(img.json.document._id)!.url).startsWith('http://cms.test/'))
})

test('rewrite-urls: needs admin, refuses unknown datasets, and is reachable over MCP', async () => {
  const h = plain
  const editor = await h.token(['content:read', 'content:write', 'assets:write'])
  const denied = await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { token: editor, body: { dryRun: true } })
  assert.equal(denied.status, 403)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { anonymous: true, body: { dryRun: true } })).status, 401)
  const unknown = await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { body: { dryRun: true, datasets: ['nope'] } })
  assert.equal(unknown.status, 404)
  assert.ok(unknown.json.error.hint)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/media/rewrite-urls`, { body: { datasets: 'production' } })).status, 400)

  const admin = await h.token(['admin'])
  // 0.17: an admin route reached over MCP through call_api (dry run supported, confirm for the real run).
  const path = `/v1/projects/${h.pid}/media/rewrite-urls`
  const call = await h.call('POST', '/mcp', { token: admin, body: { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path, body: {}, dryRun: true } } } })
  const out = JSON.parse(call.json.result.content[0].text)
  assert.equal(out.dryRun, true)
  assert.equal(out.mediaBase, 'http://cms.test')
  const editorList = await h.call('POST', '/mcp', { token: editor, body: { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'call_api', arguments: { method: 'POST', path, body: {}, dryRun: true } } } })
  assert.ok(editorList.json.error || editorList.json.result?.isError, 'editor may not run it')
})

test('SDK: baseUrl works like @sanity/image-url, the client mediaUrl and the asset url are used', () => {
  const ref = 'image-3f2ac9e1b0d4c5a6f7e8d9c0b1a2f3e4d5c6b7a8-2400x1600-jpg'
  const file = '3f2ac9e1b0d4c5a6f7e8d9c0b1a2f3e4d5c6b7a8-2400x1600.jpg'
  // Sanity-style: the host; the builder adds /images/<projectId>/<dataset>/.
  assert.equal(createImageUrlBuilder({ baseUrl: 'https://cdn.example.com/', projectId: 'p1', dataset: 'production' }).image(ref).width(100).url(),
    `https://cdn.example.com/images/p1/production/${file}?w=100`)
  // The client's mediaUrl, ahead of apiHost.
  const client = createClient({ apiHost: 'http://separe:4400', projectId: 'p1', dataset: 'production', mediaUrl: 'https://cdn.example.com' } as any)
  assert.equal(createImageUrlBuilder(client).image(ref).url(), `https://cdn.example.com/images/p1/production/${file}`)
  // Without either, a dereferenced asset's absolute url (built by the server on its media host) wins over apiHost.
  const plainClient = createClient({ apiHost: 'http://separe:4400', projectId: 'p1', dataset: 'production' })
  assert.equal(createImageUrlBuilder(plainClient).image({ asset: { _id: ref, url: `https://cdn.example.com/images/p1/production/${file}` } }).width(50).url(),
    `https://cdn.example.com/images/p1/production/${file}?w=50`)
  assert.equal(createImageUrlBuilder(plainClient).image(ref).url(), `http://separe:4400/images/p1/production/${file}`)
  // baseUrl without project and dataset takes them from the asset url.
  assert.equal(createImageUrlBuilder({ baseUrl: 'https://cdn.example.com' }).image({ asset: { _id: ref, url: `http://old.example.com/images/p2/staging/${file}` } }).url(),
    `https://cdn.example.com/images/p2/staging/${file}`)
  assert.throws(() => createImageUrlBuilder({ baseUrl: 'https://cdn.example.com' }).image(ref).url(), /projectId, dataset/)
  // baseUrl is a host: the builder always adds /images/<projectId>/<dataset>/.
  assert.equal(createImageUrlBuilder({ baseUrl: 'https://cms.example.com/', projectId: 'p1', dataset: 'production' }).image(ref).url(), `https://cms.example.com/images/p1/production/${file}`)
})

test('asset responses carry a cache tag, and deleting the file purges it at the CDN (settings.cache.purge)', async () => {
  const h = plain
  const { purger } = await import('../src/cache/index.ts')
  const sent: { url: string; body: string }[] = []
  purger(h.app).send = async (url, init) => { sent.push({ url, body: init.body }); return { status: 200, text: '{}' } }
  const set = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { cache: { purge: { provider: 'generic', url: 'https://purge.example.com/separe' } } } } })
  assert.equal(set.status, 200, set.text)
  const up = await h.call('POST', `${P(h.pid)}/assets/images/production`, { raw: await png('#789', 9, 9) })
  const doc = up.json.document
  const tag = `separe:${h.pid}:asset:${doc.assetId}`
  for (const q of ['', '?w=4']) {
    const r = await h.http.request(`${doc.url}${q}`)
    assert.equal(r.headers.get('cache-tag'), tag)
    assert.equal(r.headers.get('surrogate-key'), tag)
  }
  const del = await h.call('DELETE', `${P(h.pid)}/assets/production/${doc._id}`)
  assert.equal(del.status, 200, del.text)
  for (let i = 0; i < 50 && !sent.some((s) => s.body.includes(tag)); i++) await new Promise((r) => setTimeout(r, 10))
  assert.ok(sent.some((s) => s.url === 'https://purge.example.com/separe' && JSON.parse(s.body).tags.includes(tag)), JSON.stringify(sent))
  await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { cache: null } } })
})
