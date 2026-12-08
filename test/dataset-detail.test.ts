// Dataset detail: GET /v1/projects/:pid/datasets/:name (counts from the store's indexes, endpoints, access, operations),
// PATCH …/datasets/:name (visibility, default), MCP get_dataset, ContentStore.stats, and the
// denial paths: other datasets of a scoped token, anonymous callers, non-admin changes, hidden types and admin-only fields.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import './all-modules.ts' // optional modules are off by default; this file runs with every module on
const { securityHarness } = await import('./security-helpers.ts')
const { analytics } = await import('../src/analytics/index.ts')
const { SqliteContentStore } = await import('../src/store/sqlite/content-store.ts')

const h = await securityHarness()
after(() => { analytics(h.app).close(); h.cleanup() })
const P = `/p/${h.pid}/v1`
const D = `/v1/projects/${h.pid}/datasets`

assert.equal((await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', title: 'Blog post', fields: [{ name: 'title', type: 'string' }] },
  { name: 'page', type: 'document', fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', fields: [{ name: 'email', type: 'string' }] },
] } } })).status, 200)
assert.equal((await h.call('POST', D, { body: { name: 'staging', visibility: 'private' } })).status, 201)
const mutate = async (dataset: string, mutations: unknown[]) => {
  const r = await h.call('POST', `${P}/data/mutate/${dataset}`, { body: { mutations } })
  assert.equal(r.status, 200, r.text)
}
await mutate('production', [
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } }, { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two' } },
  { createOrReplace: { _id: 'p3', _type: 'post', title: 'Three' } }, { createOrReplace: { _id: 'drafts.p4', _type: 'post', title: 'Draft' } },
  { createOrReplace: { _id: 'g1', _type: 'page', title: 'Page' } }, { createOrReplace: { _id: 'l1', _type: 'lead', email: 'a@b.c' } },
])
await mutate('staging', [{ createOrReplace: { _id: 's1', _type: 'post', title: 'Staging' } }])
const png = await sharp({ create: { width: 30, height: 20, channels: 3, background: '#0a0' } }).png().toBuffer()
const img = await h.call('POST', `${P}/assets/images/production?filename=a.png`, { raw: new Uint8Array(png), headers: { 'content-type': 'image/png' } })
assert.ok(img.status < 300, img.text)
const pdf = await h.call('POST', `${P}/assets/files/production?filename=a.pdf`, { raw: new TextEncoder().encode('%PDF-1.4\n%%EOF\n'), headers: { 'content-type': 'application/pdf' } })
assert.ok(pdf.status < 300, pdf.text)
// A version of p1 in an open release.
const rel = await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.release.create', metadata: { title: 'Spring' } }] } })
assert.equal(rel.status, 200, rel.text)
const rid = rel.json.releases[0].id
assert.equal((await h.call('POST', `${P}/data/actions/production`, { body: { actions: [{ actionType: 'sanity.action.document.edit', publishedId: 'p1', versionId: `versions.${rid}.p1`, patch: { set: { title: 'Spring post' } } }] } })).status, 200)

const reader = await h.token(['content:read'])
const productionOnly = await h.token(['content:read'], { datasets: ['production'], label: 'Website' })
const stagingOnly = await h.token(['content:read'], { datasets: ['staging'] })

test('owner: counts per type, assets, history, last write, URLs and the client snippet', async () => {
  const r = await h.call('GET', `${D}/production`)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control'), 'private, no-store')
  const d = r.json
  assert.equal(d.dataset.name, 'production')
  assert.equal(d.dataset.default, true)
  assert.equal(d.dataset.visibility, 'public')
  assert.match(d.dataset.id, /^dst/)
  assert.ok(d.dataset.createdAt)
  assert.deepEqual(d.documents.types.map((t: any) => [t.type, t.published, t.drafts, t.versions]), [['post', 3, 1, 1], ['lead', 1, 0, 0], ['page', 1, 0, 0]])
  assert.equal(d.documents.types[0].title, 'Blog post')
  assert.equal(d.documents.types.find((t: any) => t.type === 'lead').private, true)
  assert.deepEqual([d.documents.published, d.documents.drafts, d.documents.versions, d.documents.releases], [5, 1, 1, 1])
  assert.equal(d.assets.images.count, 1)
  assert.equal(d.assets.files.count, 1)
  assert.equal(d.assets.bytes, img.json.document.size + pdf.json.document.size)
  assert.ok(d.history.revisions >= 6)
  assert.ok(d.history.transactions >= 2)
  assert.equal(d.history.retention.days, 90)
  assert.equal(d.lastWrite.author.kind, 'user')
  assert.equal(d.lastWrite.author.name, 'owner@sec.test')
  assert.equal(d.storage.bytes, null)
  assert.ok(d.storage.note)
  assert.equal(d.urls.query, `http://cms.test/p/${h.pid}/v1/data/query/production`)
  assert.equal(d.urls.live, `http://cms.test/p/${h.pid}/v1/data/live/production`)
  assert.match(d.client, /dataset: 'production'/)
  assert.match(d.client, /useCdn: true/)
  assert.ok(Array.isArray(d.access.tokens) && d.access.tokens.some((t: any) => t.label === 'Website' && t.scope === 'dataset'))
  assert.ok(!d.access.tokens.some((t: any) => t.datasets?.includes('staging')), 'tokens of other datasets are left out')
  assert.ok(Array.isArray(d.access.cors) && Array.isArray(d.access.webhooks))
  assert.match(d.access.anonymous, /without a token/)
  // Requests: analytics is on in this test (test/all-modules.ts) and the owner may read it.
  assert.equal(typeof d.requests.requests, 'number')
  assert.deepEqual(d.requests.excluded, ['studio'])
})

test('operations: permission, allowed and the reason they are blocked', async () => {
  const ops = Object.fromEntries((await h.call('GET', `${D}/production`)).json.operations.map((o: any) => [o.id, o]))
  assert.equal(ops.setDefault.allowed, false)
  assert.match(ops.setDefault.reason, /default dataset already/)
  assert.equal(ops.delete.allowed, false)
  assert.match(ops.delete.reason, /cannot be deleted/)
  assert.equal(ops.copy.allowed, true)
  assert.equal(ops.export.mcp, 'export_dataset')
  assert.equal(ops.backup.mcp, 'create_snapshot')
  assert.equal(ops.visibility.body.visibility, 'private')
  const asReader = Object.fromEntries((await h.call('GET', `${D}/production`, { token: reader })).json.operations.map((o: any) => [o.id, o]))
  assert.equal(asReader.copy.allowed, false)
  assert.match(asReader.copy.reason, /admin/)
  assert.equal(asReader.export.allowed, true)
})

test('a reader without grants: private types, tokens, roles and webhooks are left out and said so', async () => {
  const r = await h.call('GET', `${D}/production`, { token: reader })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.documents.types.map((t: any) => t.type), ['post', 'page'])
  assert.equal(r.json.documents.published, 4)
  assert.equal(r.json.access.tokens, undefined)
  assert.equal(r.json.access.webhooks, undefined)
  assert.ok(r.json.unavailable.some((u: any) => u.field === 'documents.types'))
  assert.ok(r.json.unavailable.some((u: any) => u.field === 'access.tokens'))
  assert.equal(r.json.requests, null, 'no analytics:read')
  assert.ok(r.json.unavailable.some((u: any) => u.field === 'requests' && /analytics:read/.test(u.reason)))
})

test('a type-scoped member sees only the types of the role', async () => {
  const role = await h.call('POST', `/v1/projects/${h.pid}/roles`, { body: { name: 'Pages', permissions: ['content:read', 'content:write'], types: { read: ['page'], write: ['page'] } } })
  assert.equal(role.status, 201, role.text)
  const m = await h.member('pages@sec.test', role.json.role.id)
  const r = await h.call('GET', `${D}/production`, { cookie: m.cookie, csrf: m.csrf })
  assert.equal(r.status, 200, r.text)
  assert.deepEqual(r.json.documents.types.map((t: any) => t.type), ['page'])
  assert.equal(r.json.documents.versions, 0, 'versions of hidden types are not counted')
})

test('denials: other datasets of a scoped token, unknown datasets, anonymous callers', async () => {
  const other = await h.call('GET', `${D}/staging`, { token: productionOnly })
  assert.equal(other.status, 403)
  assert.equal((await h.call('GET', `${D}/nope`, { token: productionOnly })).status, 403, 'no existence leak outside the scope')
  const missing = await h.call('GET', `${D}/nope`)
  assert.equal(missing.status, 404)
  assert.ok(missing.json.error.hint)
  assert.equal((await h.call('GET', `${D}/production`, { anonymous: true })).status, 401)
})

test('a private dataset read by a token scoped to it', async () => {
  const r = await h.call('GET', `${D}/staging`, { token: stagingOnly })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.dataset.visibility, 'private')
  assert.equal(r.json.dataset.default, false)
  assert.equal(r.json.documents.published, 1)
  assert.match(r.json.access.anonymous, /Nothing is readable without a token/)
  assert.match(r.json.client, /SEPARE_READ_TOKEN/)
})

test('PATCH: dry run, set default, visibility, validation and denial', async () => {
  const dry = await h.call('PATCH', `${D}/staging`, { body: { default: true, dryRun: true } })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.dryRun, true)
  assert.deepEqual(dry.json.changes, [{ field: 'default', from: 'production', to: 'staging' }])
  assert.equal(h.app.project(h.pid).settings.defaultDataset, 'production')
  assert.equal((await h.call('PATCH', `${D}/staging`, { token: reader, body: { default: true } })).status, 403)
  const bad = await h.call('PATCH', `${D}/staging`, { body: { default: false } })
  assert.equal(bad.status, 400)
  assert.ok(bad.json.error.hint)
  assert.equal((await h.call('PATCH', `${D}/staging`, { body: {} })).status, 400)
  assert.equal((await h.call('PATCH', `${D}/staging`, { body: { visibility: 'secret' } })).status, 400)
  assert.equal((await h.call('PATCH', `${D}/staging`, { body: { name: 'x' } })).status, 400)

  const set = await h.call('PATCH', `${D}/staging`, { body: { default: true, visibility: 'public' } })
  assert.equal(set.status, 200, set.text)
  assert.equal(set.json.changed, true)
  assert.equal(set.json.dataset.default, true)
  assert.equal(set.json.dataset.visibility, 'public')
  assert.equal(h.app.project(h.pid).settings.defaultDataset, 'staging')
  const again = await h.call('PATCH', `${D}/staging`, { body: { default: true } })
  assert.equal(again.json.changed, false)
  // The old default can now be deleted; the new one cannot.
  const ops = Object.fromEntries((await h.call('GET', `${D}/production`)).json.operations.map((o: any) => [o.id, o]))
  assert.equal(ops.delete.allowed, true)
  assert.equal((await h.call('DELETE', `${D}/staging?confirm=staging`)).status, 400)
  const audit = await h.call('GET', `/v1/projects/${h.pid}/activity?action=dataset.updated`)
  assert.ok(audit.json.events.some((e: any) => e.details?.changes?.some((c: any) => c.field === 'default')), JSON.stringify(audit.json))
  // PATCH /v1/projects/:pid refuses a default dataset that does not exist.
  const unknown = await h.call('PATCH', `/v1/projects/${h.pid}`, { body: { settings: { defaultDataset: 'nope' } } })
  assert.equal(unknown.status, 400)
  assert.ok(unknown.json.error.hint)
  // Back to production for the tests that follow.
  assert.equal((await h.call('PATCH', `${D}/production`, { body: { default: true } })).status, 200)
  assert.equal((await h.call('PATCH', `${D}/staging`, { body: { visibility: 'private' } })).status, 200)
})

test('MCP get_dataset: read-only, the same numbers, denied outside the scope', async () => {
  const rpc = async (method: string, params: unknown, token = reader) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
  const t = (await rpc('tools/list', {})).result.tools.find((x: any) => x.name === 'get_dataset')
  assert.ok(t, 'get_dataset is listed')
  assert.equal(t.annotations.readOnlyHint, true)
  assert.equal(t.annotations.destructiveHint, false)
  const r = await rpc('tools/call', { name: 'get_dataset', arguments: { dataset: 'production' } })
  assert.ok(!r.result.isError, r.result.content[0].text)
  const d = JSON.parse(r.result.content[0].text)
  assert.equal(d.documents.published, 4)
  assert.equal(d.dataset.name, 'production')
  assert.ok(Array.isArray(d.operations) && d.operations.every((o: any) => !('method' in o)), 'SIZE-8: operations as a summary')
  const full = JSON.parse((await rpc('tools/call', { name: 'get_dataset', arguments: { dataset: 'production', detail: true } })).result.content[0].text)
  assert.ok(full.operations.some((o: any) => o.method && o.path))
  const denied = await rpc('tools/call', { name: 'get_dataset', arguments: { dataset: 'staging' } }, productionOnly)
  assert.ok(denied.result?.isError || denied.error, JSON.stringify(denied))
})

test('ContentStore.stats on SQLite: the same asset bytes with and without the in-memory mirror', () => {
  const ds = h.app.admin.dataset(h.pid, 'production')!
  const store = h.app.store as InstanceType<typeof SqliteContentStore>
  const warm = store.stats(ds)
  const cold = new SqliteContentStore(store.db).stats(ds)
  assert.deepEqual(cold.assetBytes, warm.assetBytes)
  assert.deepEqual(cold.types.sort((a, b) => a.type.localeCompare(b.type)), warm.types.sort((a, b) => a.type.localeCompare(b.type)))
})
