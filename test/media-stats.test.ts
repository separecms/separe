// RR: the media library's storage overview (GET /p/:pid/v1/assets/:dataset/stats, MCP get_media_stats) and the
// "Missing alt text" filter: totals by kind, growth per month, largest files, unused files, images without alt text,
// project totals across the datasets the caller may read (private datasets included only for their readers), the
// organization quota, the instance transform cache (instance admins only) and the permission-denied paths.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { lastMonths, mediaStats, parseStatsQuery } from '../src/media/stats.ts'

const h = await securityHarness()
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const png = (color: string, w = 40, hh = 20) => sharp({ create: { width: w, height: hh, channels: 3, background: color } }).png().toBuffer()

const schema = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
] } } })
assert.equal(schema.status, 200, schema.text)
assert.equal((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: 'secret', visibility: 'private' } })).status, 201)

const upload = async (kind: 'images' | 'files', dataset: string, raw: Buffer, headers: Record<string, string> = {}, filename?: string) => {
  const r = await h.call('POST', `${P}/assets/${kind}/${dataset}${filename ? `?filename=${filename}` : ''}`, { raw: new Uint8Array(raw), headers })
  assert.ok(r.status < 300, r.text)
  return r.json.document as { _id: string; size: number; assetId: string }
}
const big = await upload('images', 'production', await png('#0a0', 400, 300), {}, 'big.png')
const small = await upload('images', 'production', await png('#a00'), {}, 'small.png')
const svg = await upload('images', 'production', Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><rect width="10" height="10"/></svg>'), {}, 'logo.svg')
const pdf = await upload('files', 'production', Buffer.from('%PDF-1.4\n%%EOF\n'), { 'content-type': 'application/pdf' }, 'doc.pdf')
// The same file in the private dataset (one blob in the project) and one only there.
await upload('images', 'secret', await png('#0a0', 400, 300))
const secretOnly = await upload('images', 'secret', await png('#00a', 30, 30))

// big is used by a post; small gets alt text; svg and big have none.
const m = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [{ create: { _id: 'post-1', _type: 'post', title: 'Hello', cover: { _type: 'image', asset: { _type: 'reference', _ref: big._id } } } }] } })
assert.equal(m.status, 200, m.text)
assert.equal((await h.call('PATCH', `${P}/assets/production/${encodeURIComponent(small._id)}`, { body: { altText: 'A red box' } })).status, 200)

const reader = await h.token(['content:read'])
const productionOnly = await h.token(['content:read'], { datasets: ['production'] })
const secretOnlyToken = await h.token(['content:read'], { datasets: ['secret'] })
const writerToken = await h.token(['content:read', 'assets:write'])

test('totals, kinds, unused files and images without alt text', async () => {
  const r = await h.call('GET', `${P}/assets/production/stats`, { token: reader })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  const s = r.json
  const sum = big.size + small.size + svg.size + pdf.size
  assert.deepEqual(s.totals, { count: 4, bytes: sum })
  assert.deepEqual(s.byKind.image, { count: 2, bytes: big.size + small.size })
  assert.deepEqual(s.byKind.vector, { count: 1, bytes: svg.size })
  assert.deepEqual(s.byKind.pdf, { count: 1, bytes: pdf.size })
  assert.deepEqual(s.byKind.video, { count: 0, bytes: 0 })
  assert.deepEqual(s.unused, { count: 3, bytes: small.size + svg.size + pdf.size })
  assert.deepEqual(s.missingAlt, { count: 2, images: 3 }) // big.png and logo.svg; the PDF is not an image
  assert.equal(s.dataset, 'production')
  assert.equal(s.transformCache, undefined, 'tokens never see the instance cache')
  assert.equal(s.quota, null)
})

test('largest files: sorted by size, with usage, kind and dimensions; ?largest limits them', async () => {
  const s = (await h.call('GET', `${P}/assets/production/stats?largest=2`, { token: reader })).json
  assert.equal(s.largest.length, 2)
  assert.equal(s.largest[0]._id, big._id)
  assert.ok(s.largest[0].size >= s.largest[1].size)
  assert.equal(s.largest[0].usageCount, 1)
  assert.equal(s.largest[0].kind, 'image')
  assert.deepEqual(s.largest[0].dimensions, { width: 400, height: 300 })
  assert.equal(s.largest[0].optimizable, false, 'within the upload limit')
  assert.equal(s.largest[0].originalFilename, 'big.png')
})

test('growth: files and bytes per upload month with running totals', async () => {
  const s = (await h.call('GET', `${P}/assets/production/stats`, { token: reader })).json
  assert.equal(s.growth.months, 12)
  assert.equal(s.growth.series.length, 12)
  const last = s.growth.series.at(-1)
  assert.equal(last.month, new Date().toISOString().slice(0, 7))
  assert.equal(last.count, 4)
  assert.equal(last.totalBytes, s.totals.bytes)
  // Three months later the uploads sit in the fourth-last month; the running total carries them forward.
  const ctx = { project: h.app.project(h.pid), ds: h.app.dataset(h.app.project(h.pid), 'production'), access: { principal: { kind: 'token', token: {} }, projectId: h.pid, perms: new Set(['content:read']), datasets: null, types: { read: null, write: null }, author: 'test' } as never }
  const now = new Date()
  const later = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 3, 15))
  const l = mediaStats(h.app, ctx, { months: 6, largest: 1 }, later) as any
  assert.deepEqual(l.growth.series.map((x: any) => x.count), [0, 0, 4, 0, 0, 0])
  assert.deepEqual(l.growth.series.map((x: any) => x.totalCount), [0, 0, 4, 4, 4, 4])
  // Two years later everything is older than the window: no monthly additions, the totals still start at 4.
  const far = mediaStats(h.app, ctx, { months: 3, largest: 1 }, new Date(Date.UTC(now.getUTCFullYear() + 2, 0, 1))) as any
  assert.deepEqual(far.growth.series.map((x: any) => [x.count, x.totalCount]), [[0, 4], [0, 4], [0, 4]])
  assert.deepEqual(lastMonths(3, new Date(Date.UTC(2026, 0, 31))), ['2025-11', '2025-12', '2026-01'])
})

test('project totals: readable datasets only, each file once; private datasets for their readers only', async () => {
  const all = (await h.call('GET', `${P}/assets/production/stats`, { token: reader })).json.project
  assert.deepEqual(all.datasets.map((d: any) => d.name).sort(), ['production', 'secret'])
  // The shared PNG is stored once: production's 4 files + the secret-only one.
  assert.equal(all.count, 5)
  assert.equal(all.bytes, big.size + small.size + svg.size + pdf.size + secretOnly.size)
  assert.equal(all.datasets.find((d: any) => d.name === 'secret').count, 2)
  const scoped = (await h.call('GET', `${P}/assets/production/stats`, { token: productionOnly })).json.project
  assert.deepEqual(scoped.datasets.map((d: any) => d.name), ['production'])
  assert.equal(scoped.count, 4)
  // A token limited to the private dataset reads its stats, not production's.
  const sec = await h.call('GET', `${P}/assets/secret/stats`, { token: secretOnlyToken })
  assert.equal(sec.status, 200, sec.text)
  assert.equal(sec.json.totals.count, 2)
  assert.deepEqual(sec.json.project.datasets.map((d: any) => d.name), ['secret'])
})

test('permission denied: anonymous, out-of-scope tokens and tokens without content:read', async () => {
  const anon = await h.call('GET', `${P}/assets/production/stats`, { anonymous: true })
  assert.equal(anon.status, 401)
  const other = await h.call('GET', `${P}/assets/secret/stats`, { token: productionOnly })
  assert.equal(other.status, 403)
  assert.equal(other.json.error.code, 'forbidden')
  const noRead = await h.token(['dictionary:register']) // write-only: no content:read
  assert.equal((await h.call('GET', `${P}/assets/production/stats`, { token: noRead })).status, 403)
  // Invalid parameters: 400 with a hint, but only for callers who may read.
  const bad = await h.call('GET', `${P}/assets/production/stats?months=0`, { token: reader })
  assert.equal(bad.status, 400)
  assert.match(bad.json.error.hint, /1–60/)
  assert.equal((await h.call('GET', `${P}/assets/production/stats?months=0`, { anonymous: true })).status, 401)
  assert.throws(() => parseStatsQuery({ largest: 101 }), /largest/)
})

test('quota for uploaders when the organization has one; the transform cache for instance admins', async () => {
  const orgId = h.app.admin.project(h.pid)!.organizationId
  assert.equal((await h.call('PATCH', `/v1/organizations/${orgId}`, { body: { quotas: { storageBytes: 10_000_000 } } })).status, 200)
  const w = (await h.call('GET', `${P}/assets/production/stats`, { token: writerToken })).json
  assert.equal(w.quota.limit, 10_000_000)
  assert.ok(w.quota.used >= w.project.bytes)
  assert.equal((await h.call('GET', `${P}/assets/production/stats`, { token: reader })).json.quota, null, 'readers do not see it')
  const owner = (await h.call('GET', `${P}/assets/production/stats`)).json
  assert.equal(typeof owner.transformCache.bytes, 'number')
  assert.equal(owner.transformCache.maxBytes, h.app.config.imageCacheMb * 1024 * 1024)
  await h.call('PATCH', `/v1/organizations/${orgId}`, { body: { quotas: { storageBytes: null } } })
})

test('library filter alt=missing|present with its facet', async () => {
  const miss = (await h.call('GET', `${P}/assets/production?alt=missing`, { token: reader })).json
  assert.deepEqual(miss.assets.map((a: any) => a._id).sort(), [big._id, svg._id].sort())
  assert.deepEqual(miss.facets.altText, { missing: 2, present: 1 })
  const has = (await h.call('GET', `${P}/assets/production?alt=present`, { token: reader })).json
  assert.deepEqual(has.assets.map((a: any) => a._id), [small._id])
  assert.equal((await h.call('GET', `${P}/assets/production?alt=all`, { token: reader })).json.total, 4)
  const bad = await h.call('GET', `${P}/assets/production?alt=nope`, { token: reader })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
})

test('MCP get_media_stats: read-only, the same numbers, no thumbnails; list_assets takes alt', async () => {
  const rpc = async (method: string, params: unknown, token = reader) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const list = await rpc('tools/list', {})
  const t = list.result.tools.find((x: any) => x.name === 'get_media_stats')
  assert.ok(t, 'get_media_stats is listed')
  assert.equal(t.annotations.readOnlyHint, true)
  assert.equal(t.annotations.destructiveHint, false)
  const r = await rpc('tools/call', { name: 'get_media_stats', arguments: { dataset: 'production', largest: 3 } })
  assert.ok(!r.result.isError, r.result.content[0].text)
  const s = JSON.parse(r.result.content[0].text)
  assert.equal(s.totals.count, 4)
  assert.equal(s.largest.length, 3)
  assert.equal(s.largest[0].thumbnail, undefined)
  assert.deepEqual(s.missingAlt, { count: 2, images: 3 })
  const denied = await rpc('tools/call', { name: 'get_media_stats', arguments: { dataset: 'secret' } }, productionOnly)
  assert.ok(denied.result?.isError || denied.error, JSON.stringify(denied))
  const la = await rpc('tools/call', { name: 'list_assets', arguments: { dataset: 'production', alt: 'missing' } })
  assert.equal(JSON.parse(la.result.content[0].text).total, 2)
})

test('TES-979: public files that nothing uses, with the biggest of them; private ones are not among them', async () => {
  const before = (await h.call('GET', `${P}/assets/production/stats`, { token: reader })).json
  assert.equal(before.unusedPublic.count, before.unused.count, 'every unused file is public so far')
  assert.deepEqual(before.unusedPublic.files.map((f: any) => f.usageCount), Array(before.unused.count).fill(0))
  assert.ok(!before.unusedPublic.files.some((f: any) => f._id === big._id), 'a used file is not listed')
  const closed = await h.call('POST', `${P}/assets/production/bulk`, { body: { action: 'update', ids: [pdf._id], visibility: 'private' } })
  assert.equal(closed.status, 200, closed.text)
  const owner = (await h.call('GET', `${P}/assets/production/stats`)).json
  assert.deepEqual([owner.unused.count, owner.unusedPublic.count, owner.unusedPublic.bytes], [before.unused.count, before.unused.count - 1, before.unused.bytes - pdf.size])
  const list = (await h.call('GET', `${P}/assets/production?usage=unused&visibility=public`)).json
  assert.equal(list.total, owner.unusedPublic.count, 'the same as the filter the Studio opens')
  assert.equal((await h.call('GET', `${P}/assets/secret/stats`, { token: secretOnlyToken })).json.unusedPublic, null, 'nothing is public in a private dataset')
})
