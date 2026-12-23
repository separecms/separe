// TES-982: the read paths of a private library file that are neither a query nor the library (those are in
// test/media-visibility.test.ts): webhooks, live updates, preview links, private-url, exports, history, plugins, AI,
// thumbnails and the activity log (automations: test/automations-engine.test.ts, sitemap and metadata:
// test/plugin-seo-sitemap-sites.test.ts), and the operations that carry the state (promote, snapshot, import). Each is asked
// by a caller without the right to the file and by one with it.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { gunzipSync } from 'node:zlib'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { PRIVATE_MEDIA, resolveAccess, type Access } from '../src/auth/permissions.ts'
import { definePlugin } from '../sdk/schema.js'
import { eventFor, live } from '../src/live/index.ts'
import type { LiveRecord } from '../src/live/hub.ts'
import { agents } from '../src/agent/index.ts'
import { automations } from '../src/automations/service.ts'

const uploads: string[] = []
const probe = definePlugin({ name: 'probe', version: '1.0.0', hooks: { onAssetUpload: (e: { assets: { _id: string }[] }) => { for (const a of e.assets) uploads.push(a._id) } } } as never)
const h = await securityHarness({}, { plugins: [{ use: probe, enabled: true }] })
const { app, call, pid } = h
after(async () => { agents(app).resetProvider(); automations(app).engine.stop(); await app.plugins.dispose(); h.cleanup() })
const P = `/p/${pid}/v1`
const A = `${P}/assets/production`
const ok = (r: { status: number; text: string; json: any }, status = 200) => { assert.equal(r.status, status, r.text); return r.json }
let shade = 0
const png = async () => new Uint8Array(await sharp({ create: { width: 40, height: 20, channels: 3, background: { r: (shade += 11) % 256, g: (shade * 3) % 256, b: 9 } } }).png().toBuffer())
const up = async (query = '', dataset = 'production', raw?: Uint8Array) => ok(await call('POST', `${P}/assets/images/${dataset}${query}`, { raw: (raw ?? await png()) as BodyInit }), 201).document as { _id: string; url: string }
const visibility = async (id: string, v: string) => ok(await call('POST', `${A}/bulk`, { body: { action: 'update', ids: [id], visibility: v } }))
const mutate = async (mutations: unknown[]) => ok(await call('POST', `${P}/data/mutate/production`, { body: { mutations } }))
const cover = (id: string) => ({ _type: 'image', asset: { _type: 'reference', _ref: id } })
const hash = (id: string) => /([a-f0-9]{40})/.exec(id)![1]

ok(await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'cover', type: 'image' }] },
] } } }))
const ALL = ['content:read', 'content:write', 'content:publish', 'assets:write']
const GRANT = { types: { read: ['*', PRIVATE_MEDIA], write: null } }
const plainToken = await h.token(ALL)
const grant = await h.token(ALL, GRANT)
const member = await h.member('reader@sec.test', 'viewer')
const tokenAccess = (types?: { read: string[] }): Access =>
  resolveAccess({ kind: 'token', token: app.admin.createToken({ projectId: pid, label: 'x', permissions: ALL as never, ...(types ? { types: types as never } : {}) }).token }, pid, () => undefined, app.identity.aiContext?.(pid))
const anonymous = resolveAccess({ kind: 'anonymous' }, pid, () => undefined)

test('webhooks: a hook without private data hears that a file left and came back, never about a private one', async () => {
  const hook = async (body: Record<string, unknown>) => ok(await call('POST', `/v1/projects/${pid}/hooks`, { body: { url: 'https://hooks.example.com/x', dataset: 'production', events: ['asset.created', 'asset.updated', 'asset.replaced', 'asset.deleted'], ...body } }), 201).hook.id as string
  const open = await hook({ name: 'open' }), all = await hook({ name: 'all', includePrivate: true })
  const heard = (id: string) => (app.admin.db.prepare('SELECT operation, body FROM webhook_deliveries WHERE webhook_id = ? ORDER BY rowid').all(id) as { operation: string; body: string }[]).map((r) => ({ op: r.operation, assets: JSON.parse(r.body).assets as Record<string, any>[] }))
  const f = await up('?visibility=private&title=Secret')
  await call('PATCH', `${A}/${f._id}`, { body: { title: 'Still secret' } })
  assert.deepEqual(heard(open), [])
  assert.deepEqual(heard(all).map((x) => [x.op, x.assets[0].private]), [['asset.created', true], ['asset.updated', true]])
  await visibility(f._id, 'public')
  assert.deepEqual(heard(open).map((x) => [x.op, x.assets[0]._id]), [['asset.created', f._id]])
  assert.deepEqual(heard(all).at(-1)!.assets[0].changed, ['visibility'])
  await visibility(f._id, 'private')
  assert.deepEqual(heard(open).map((x) => x.op), ['asset.created', 'asset.deleted'])
  ok(await call('DELETE', `${A}/${f._id}`))
  assert.equal(heard(open).length, 2, 'its delete is not news to a hook that lost it already')
  assert.equal(heard(all).at(-1)!.op, 'asset.deleted')
  for (const id of [open, all]) await call('DELETE', `/v1/projects/${pid}/hooks/${id}`)
})

test('live updates: anonymous listeners and tokens without the grant hear nothing about a private file', async () => {
  const ds = app.dataset(app.project(pid), 'production')
  const records: LiveRecord[] = []
  const hub = live(app), publish = hub.publish.bind(hub)
  hub.publish = ((r: LiveRecord) => { const out = publish(r); records.push({ ...r, id: 'x-1', at: '2026-01-01T00:00:00Z' }); return out }) as never
  try {
    const f = await up('?visibility=private')
    await new Promise((r) => setTimeout(r, 20))
    const sees = (access: Access) => records.some((r) => eventFor(app, { ctx: { project: app.project(pid), ds, access }, perspective: 'published' }, r)?.documentIds.includes(f._id))
    assert.deepEqual([sees(anonymous), sees(tokenAccess()), sees(tokenAccess({ read: ['*', PRIVATE_MEDIA] }))], [false, false, true])
    records.length = 0
    await visibility(f._id, 'public')
    await new Promise((r) => setTimeout(r, 20))
    assert.equal(sees(anonymous), true, 'a file that turns public is news')
  } finally { hub.publish = publish as never }
})

test('preview links never show a private library file', async () => {
  const shown = await up(), hidden = await up('?visibility=private')
  await mutate([{ createOrReplace: { _id: 'pl-a', _type: 'page', title: 'A', cover: cover(shown._id) } }, { createOrReplace: { _id: 'pl-b', _type: 'page', title: 'B', cover: cover(hidden._id) } }])
  const open = async (id: string) => {
    const link = ok(await call('POST', `/v1/projects/${pid}/preview-links`, { body: { document: id } }), 201)
    const r = await call('GET', link.url.replace('http://cms.test', ''), { anonymous: true })
    assert.equal(r.status, 200)
    return r.text
  }
  assert.ok((await open('pl-a')).includes(hash(shown._id)))
  const page = await open('pl-b')
  assert.match(page, /B/)
  assert.ok(!page.includes(hash(hidden._id)))
})

test('signed URLs, history and the per-document activity follow the right to the file', async () => {
  const f = await up('?visibility=private')
  await call('PATCH', `${A}/${f._id}`, { body: { title: 'Two' } })
  for (const path of [`${P}/assets/private-url/production/${f._id}`, `${P}/data/history/production/documents/${f._id}`, `/v1/projects/${pid}/activity/documents/${f._id}`]) {
    assert.ok([401, 403, 404].includes((await call('GET', path, { anonymous: true })).status), `anonymous ${path}`)
    assert.equal((await call('GET', path, { token: plainToken })).status, 404, `token ${path}`)
    assert.equal((await call('GET', path, { token: grant })).status, 200, `grant ${path}`)
    assert.equal((await call('GET', path, { cookie: member.cookie })).status, 200, `member ${path}`)
  }
  const signed = ok(await call('GET', `${P}/assets/private-url/production/${f._id}`, { token: grant })).url as string
  assert.equal((await h.http.request(signed)).status, 200)
  // A revision from the time the file was private stays private after it is opened.
  const rev = ok(await call('GET', `${P}/data/history/production/documents/${f._id}`)).revisions.at(-1).rev as string // the upload
  await visibility(f._id, 'public')
  const at = `${P}/data/history/production/documents/${f._id}?revision=${rev}`
  assert.equal((await call('GET', at, { token: plainToken })).status, 404)
  ok(await call('GET', at, { token: grant }))
})

test('folders: a token without the grant does not learn that a private folder exists', async () => {
  const outer = ok(await call('POST', `${A}/folders`, { body: { name: 'Contracts', visibility: 'private' } }), 201).folder.id as string
  const inner = ok(await call('POST', `${A}/folders`, { body: { name: 'Drafts', parent: outer } }), 201).folder.id as string
  const names = async (o: Record<string, unknown>) => (ok(await call('GET', `${A}/folders`, o)).folders as { id: string }[]).map((x) => x.id).filter((x) => x === outer || x === inner)
  assert.deepEqual([await names({ token: plainToken }), await names({ token: grant }), await names({ cookie: member.cookie })], [[], [outer, inner], [outer, inner]])
  for (const id of [outer, inner]) assert.deepEqual([(await call('GET', `${A}/folders/${id}`, { token: plainToken })).status, (await call('GET', `${A}/folders/${id}`, { token: grant })).status], [404, 200])
  assert.equal((await call('GET', `${A}?folder=${outer}`, { token: plainToken })).status, 404)
})

test('exports hold a private file only for those who may read it', async () => {
  const f = await up('?visibility=private')
  const holds = async (o: Record<string, unknown>) => {
    const headers: Record<string, string> = o.token ? { authorization: `Bearer ${o.token}` } : { cookie: (o.cookie as string) ?? h.owner.cookie }
    const r = await h.http.request(`http://cms.test/v1/projects/${pid}/export?dataset=production`, { headers })
    assert.equal(r.status, 200)
    return gunzipSync(new Uint8Array(await r.arrayBuffer())).includes(Buffer.from(hash(f._id)))
  }
  assert.deepEqual([await holds({ token: plainToken }), await holds({ token: grant }), await holds({ cookie: member.cookie }), await holds({})], [false, true, true, true])
})

test('plugins: no upload hook for a private file, and reading one is a decision of its own', async () => {
  uploads.length = 0
  const priv = await up('?visibility=private'), pub = await up()
  await new Promise((r) => setTimeout(r, 20))
  assert.deepEqual([uploads.includes(priv._id), uploads.includes(pub._id)], [false, true])
  const ctx = (access: Access) => app.plugins.context(app.plugins.plugins.get('probe')!, app.project(pid), app.dataset(app.project(pid), 'production'), access) as any
  assert.equal(ctx(tokenAccess()).assets.get(priv._id), null)
  await assert.rejects(() => ctx(tokenAccess()).assets.read(priv._id, { allowPrivate: true }), (e: any) => e.status === 404)
  const reader = ctx(tokenAccess({ read: ['*', PRIVATE_MEDIA] }))
  assert.equal(reader.assets.get(priv._id).visibility, 'private')
  await assert.rejects(() => reader.assets.read(priv._id), (e: any) => e.code === 'plugin_private_asset' && /allowPrivate/.test(e.hint))
  assert.equal((await reader.assets.read(priv._id, { allowPrivate: true })).mimeType, 'image/png')
})

test('AI: a private file is sent only with settings.ai.privateMedia, and only for a caller who may read it', async () => {
  let sent = 0
  agents(app).setProvider({ name: 'fake', model: 'fake', complete: async () => { sent++; return { output: { alt: 'A box', __alt: 'A box', altText: 'A box' } } } } as never)
  const f = await up('?visibility=private')
  const ask = (o: Record<string, unknown>) => call('POST', `${P}/agent/action/production`, { ...o, body: { action: 'altText', assetId: f._id, dryRun: true } })
  ok(await call('PATCH', `/v1/projects/${pid}/ai`, { body: { enabled: true } }))
  const ai = [...ALL, 'ai:use']
  const blind = await h.token(ai), sees = await h.token(ai, GRANT)
  const unseen = await ask({ token: blind })
  assert.equal(unseen.status, 404, unseen.text)
  const refused = await ask({ token: sees })
  assert.deepEqual([refused.status, refused.json.error.code, sent], [403, 'ai_private_media', 0], refused.text)
  const settings = app.admin.project(pid)!.settings as any
  app.admin.updateProject(pid, { settings: { ...settings, ai: { ...(settings.ai ?? {}), privateMedia: true } } })
  try {
    assert.equal((await ask({ token: blind })).status, 404)
    const r = await ask({ token: sees })
    assert.deepEqual([r.status, sent], [200, 1], r.text)
  } finally { app.admin.updateProject(pid, { settings }) }
})

test('the activity log does not keep the name of a private file', async () => {
  const f = await up('?visibility=private&filename=merger-plan.png'), open = await up('?filename=team-photo.png')
  await new Promise((r) => setTimeout(r, 50))
  const text = (await call('GET', `/v1/projects/${pid}/activity?pageSize=100`)).text
  assert.ok(text.includes('team-photo.png') && text.includes(open._id))
  assert.ok(!text.includes('merger-plan.png'), 'the log is read by people without content rights')
  assert.ok(text.includes(f._id))
})

test('promote, snapshot and import carry the state, and never leave a file more visible than it was', async () => {
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'staging', visibility: 'public' } }), 201)
  const dir = ok(await call('POST', `${P}/assets/staging/folders`, { body: { name: 'Legal', visibility: 'private' } }), 201).folder.id as string
  const own = await up('?visibility=private', 'staging'), inside = await up(`?folder=${dir}`, 'staging')
  const promote = async () => ok(await call('POST', `/v1/projects/${pid}/datasets/staging/promote`, { body: { to: 'production', mode: 'overwrite' } }))
  const closed = async (id: string) => (await call('GET', `${A}/${id}`)).json.asset?.visibility
  await promote()
  assert.deepEqual([await closed(own._id), await closed(inside._id)], ['private', 'private'])
  // Closed here, open in the source: a promotion does not open it.
  const both = await up('', 'staging')
  await promote()
  assert.equal(await closed(both._id), 'public')
  await visibility(both._id, 'private')
  await promote()
  assert.equal(await closed(both._id), 'private')

  // A snapshot from the time a file was public does not open it again.
  const f = await up()
  const snap = ok(await call('POST', `/v1/projects/${pid}/snapshots`, { body: { datasets: ['production'] } }), 201).snapshot.id
  await visibility(f._id, 'private')
  ok(await call('POST', `/v1/projects/${pid}/snapshots/${snap}/restore`, { body: { schema: false } }))
  assert.equal(await closed(f._id), 'private')
  // One from the time it was private keeps it private when the file is gone here.
  const snap2 = ok(await call('POST', `/v1/projects/${pid}/snapshots`, { body: { datasets: ['production'] } }), 201).snapshot.id
  ok(await call('DELETE', `${A}/${f._id}`))
  ok(await call('POST', `/v1/projects/${pid}/snapshots/${snap2}/restore`, { body: { schema: false } }))
  assert.equal(await closed(f._id), 'private')

  // An archive: the state travels with the file, into a dataset that never had it.
  ok(await call('POST', `/v1/projects/${pid}/datasets`, { body: { name: 'fresh', visibility: 'public' } }), 201)
  const archive = await h.http.request(`http://cms.test/v1/projects/${pid}/export?dataset=staging`, { headers: { cookie: h.owner.cookie } })
  const r = await call('POST', `${P}/import/fresh?as=published`, { raw: new Uint8Array(await archive.arrayBuffer()) as BodyInit })
  ok(r, 201)
  const there = async (id: string) => (await call('GET', `${P}/assets/fresh/${id}`)).json.asset?.visibility
  assert.deepEqual([await there(own._id), await there(inside._id), await there(both._id)], ['private', 'private', 'public'])
  assert.equal((await h.http.request(String(inside.url).replace('/staging/', '/fresh/').split('?')[0])).status, 403)
})

test('preview pictures (/thumbs) follow the file', async () => {
  const f = await up()
  const sha = hash(f._id)
  await app.blobs.put(app.blobKey(pid, `thumbs/production/${sha}.webp`), new Uint8Array(await sharp(await png()).webp().toBuffer()))
  const url = `/thumbs/${pid}/production/${sha}.webp`
  assert.equal((await call('GET', url, { anonymous: true })).status, 200)
  await visibility(f._id, 'private')
  assert.equal((await call('GET', url, { anonymous: true })).status, 403)
  assert.equal((await call('GET', url, { token: plainToken })).status, 403)
  assert.equal((await call('GET', url, { token: grant })).status, 200)
  assert.equal((await call('GET', url, { cookie: member.cookie })).status, 200)
})
