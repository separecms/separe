// TES-536: dataset freeze. An admin makes a dataset read-only (HTTP, MCP); every write path refuses with 409
// dataset_frozen and a hint (documents, actions, dry runs, bulk, trees, assets, imports, form intake, MCP); reads and
// other datasets keep working. Promote, restore, a copy from another server and migrations freeze the datasets they
// rewrite and unfreeze them; their own writes pass, other writers wait. An operation's freeze expires when it stops
// being renewed (a crash), and an admin can always unfreeze.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { dataops } from '../src/dataops/service.ts'
import { renameField } from '../src/dataops/migrate.ts'
import { withFreeze, activeFreeze, OPERATION_FREEZE_MS } from '../src/content/freeze.ts'
import { systemCtx } from '../src/dataops/core.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const A = `/v1/projects/${h.pid}`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')

await h.call('POST', `${A}/schema/deploy`, { body: { schema: { types: [
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'subtitle', type: 'string' }] },
  { name: 'page', type: 'document', tree: { maxDepth: 3 }, fields: [{ name: 'title', type: 'string' }] },
  { name: 'lead', type: 'document', visibility: 'private', form: { enabled: true }, fields: [{ name: 'email', type: 'string' }] },
] } } })
assert.equal((await h.call('POST', `${A}/datasets`, { body: { name: 'staging', visibility: 'private' } })).status, 201)
const seed = await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } }, { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two' } },
  { createOrReplace: { _id: 'pg1', _type: 'page', title: 'Home', order: 10 } }, { createOrReplace: { _id: 'pg2', _type: 'page', title: 'About', order: 20 } },
] } })
assert.equal(seed.status, 200, seed.text)
const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const adminToken = await h.token(['admin'])

const freeze = (body: Record<string, unknown>, opts: Record<string, unknown> = {}) => h.call('PATCH', `${A}/datasets/production`, { body, ...opts })
const isFrozenErr = (r: { status: number; json: any }, label: string) => {
  assert.equal(r.status, 409, `${label}: ${JSON.stringify(r.json)}`)
  assert.equal(r.json.error.code, 'dataset_frozen', label)
  assert.match(r.json.error.hint, /frozen": false|update_dataset/, label)
}
const rpc = async (token: string, name: string, args: Record<string, unknown>) => {
  const r = await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } } })
  const text = r.json.result?.content?.[0]?.text ?? JSON.stringify(r.json)
  return { error: !!r.json.result?.isError, json: (() => { try { return JSON.parse(text) } catch { return text } })() }
}
const docs = (ds = 'production') => h.app.store.load(h.app.dataset(h.app.project(h.pid), ds))

test('freeze: admins only; dryRun changes nothing; get_dataset and the list show who, when and why', async () => {
  assert.equal((await freeze({ frozen: true }, { token: writer })).status, 403, 'a writer may not freeze')
  assert.equal((await freeze({ frozen: 'yes' })).status, 400)
  assert.equal((await freeze({ note: 'why' })).status, 400, 'a note needs frozen: true')
  const dry = await freeze({ frozen: true, note: 'Launch', dryRun: true })
  assert.equal(dry.status, 200, dry.text)
  assert.equal(dry.json.changed, true)
  assert.equal(activeFreeze(h.app.admin.dataset(h.pid, 'production')), null, 'dry run')
  const r = await freeze({ frozen: true, note: 'Launch' })
  assert.equal(r.status, 200, r.text)
  assert.equal(r.json.dataset.frozen.reason, 'manual')
  assert.equal(r.json.dataset.frozen.note, 'Launch')
  assert.equal(r.json.dataset.frozen.by.kind, 'user')
  const detail = await h.call('GET', `${A}/datasets/production`)
  assert.equal(detail.json.dataset.frozen.note, 'Launch')
  assert.ok(detail.json.operations.some((o: any) => o.id === 'unfreeze' && o.allowed && o.mcp === 'update_dataset'))
  assert.ok((await h.call('GET', `${A}/datasets`)).json.datasets.find((d: any) => d.name === 'production').frozen)
})

test('every write path refuses a frozen dataset with 409 dataset_frozen and a hint; reads and other datasets work', async () => {
  const mut = (mutations: unknown[], q = '') => h.call('POST', `${P}/data/mutate/production${q}`, { token: writer, body: { mutations } })
  isFrozenErr(await mut([{ createOrReplace: { _id: 'p3', _type: 'post', title: 'Three' } }]), 'mutate')
  isFrozenErr(await mut([{ patch: { id: 'p1', set: { title: 'Changed' } } }], '?dryRun=true'), 'mutate dry run')
  isFrozenErr(await h.call('POST', `${P}/data/actions/production`, { token: writer, body: { actions: [{ actionType: 'sanity.action.document.create', publishedId: 'p7', attributes: { _type: 'post', title: 'Seven' } }] } }), 'actions')
  isFrozenErr(await h.call('POST', `${P}/data/bulk/production`, { token: writer, body: { ids: ['p1', 'p2'], action: 'unpublish' } }), 'bulk')
  isFrozenErr(await h.call('POST', `${P}/tree/production/page/move`, { token: writer, body: { id: 'pg2', before: 'pg1' } }), 'tree move')
  // Assets: refused before the file is stored.
  const blobsBefore = [...docs().values()].filter((d) => d._type === 'separe.imageAsset').length
  isFrozenErr(await h.call('POST', `${P}/assets/images/production`, { token: writer, raw: PNG, headers: { 'content-type': 'image/png' } }), 'image upload')
  isFrozenErr(await h.call('POST', `${P}/assets/import/production`, { token: writer, body: { url: 'https://example.com/x.png' } }), 'import from a URL (before fetching it)')
  assert.equal([...docs().values()].filter((d) => d._type === 'separe.imageAsset').length, blobsBefore)
  // Form intake (a public website POST).
  const form = await h.call('POST', `${P}/forms/production/lead`, { anonymous: true, body: { email: 'jane@example.com' } })
  isFrozenErr(form, 'form submission')
  assert.match(form.json.error.message, /frozen by an admin$/)
  assert.doesNotMatch(form.text, /Launch/, 'the note is not in the error (anonymous callers see it)')
  assert.doesNotMatch(JSON.stringify(form.json), /owner@sec\.test|usr_/, 'the error names no person (anonymous callers see it)')
  // Imports: documents into one dataset, also with the archive's schema (admin).
  const exported = await h.http.request(`http://cms.test${A}/export?dataset=staging`, { headers: { authorization: `Bearer ${adminToken}` } })
  const archive = new Uint8Array(await exported.arrayBuffer())
  isFrozenErr(await h.call('POST', `${P}/import/production?dryRun=1`, { token: writer, raw: archive, headers: { 'content-type': 'application/gzip' } }), 'import documents')
  isFrozenErr(await h.call('POST', `${P}/import/production?conflict=overwrite&schema=1`, { token: adminToken, raw: archive, headers: { 'content-type': 'application/gzip' } }), 'admin import with the schema')
  // Deleting the dataset is refused too.
  await h.call('PATCH', `${A}/datasets/staging`, { body: { default: true } })
  isFrozenErr(await h.call('DELETE', `${A}/datasets/production?dryRun=true`), 'delete dataset')
  await h.call('PATCH', `${A}/datasets/production`, { body: { default: true } })
  // MCP.
  const m = await rpc(writer, 'create_document', { type: 'post', attributes: { title: 'Via MCP' }, dataset: 'production' })
  assert.ok(m.error, JSON.stringify(m.json))
  assert.equal(m.json.error?.code ?? m.json.code, 'dataset_frozen')
  // The in-process paths the CLI and plugins use.
  const ctx = systemCtx(h.app, h.app.project(h.pid), h.app.dataset(h.app.project(h.pid), 'production'), 'cli')
  assert.throws(() => h.app.content.mutate(ctx, [{ createOrReplace: { _id: 'p9', _type: 'post', title: 'x' } }]), /dataset_frozen|read-only/)
  await assert.rejects(dataops(h.app).promote(h.pid, 'staging', 'production', { author: 'cli' }), (e: any) => e.code === 'dataset_frozen')
  await assert.rejects(dataops(h.app).promote(h.pid, 'staging', 'production', { author: 'cli', dryRun: true }), (e: any) => e.code === 'dataset_frozen', 'dry runs say so too')
  // Reads keep working; nothing changed; another dataset is writable.
  const q = await h.call('POST', `${P}/data/query/production`, { token: writer, body: { query: 'count(*[_type == "post"])' } })
  assert.equal(q.json.result, 2)
  assert.equal(docs().get('p1')!.title, 'One')
  const other = await h.call('POST', `${P}/data/mutate/staging`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 's1', _type: 'post', title: 'Staging' } }] } })
  assert.equal(other.status, 200, other.text)
})

test('unfreeze over MCP: writes work again; a writer\'s token cannot', async () => {
  const denied = await rpc(writer, 'update_dataset', { dataset: 'production', frozen: false })
  assert.ok(denied.error)
  const r = await rpc(adminToken, 'update_dataset', { dataset: 'production', frozen: false })
  assert.ok(!r.error, JSON.stringify(r.json))
  assert.equal(r.json.dataset.frozen, null)
  const w = await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ patch: { id: 'p1', set: { subtitle: 'after' } } }] } })
  assert.equal(w.status, 200, w.text)
  // And freeze again through MCP (dry run first).
  const dry = await rpc(adminToken, 'update_dataset', { dataset: 'staging', frozen: true, note: 'x', dryRun: true })
  assert.equal(dry.json.dryRun, true)
  assert.equal(activeFreeze(h.app.admin.dataset(h.pid, 'staging')), null)
})

test('an operation freezes what it rewrites: its own writes pass, other writers get 409, and it unfreezes at the end', async () => {
  let release!: () => void
  const gate = new Promise<void>((r) => { release = r })
  const project = h.app.project(h.pid)
  const ctx = () => systemCtx(h.app, project, h.app.dataset(project, 'staging'), 'op')
  let inside: unknown
  const op = withFreeze(h.app.admin, h.pid, ['staging'], { reason: 'promote', label: 'promote production → staging' }, async () => {
    inside = h.app.content.mutate(ctx(), [{ createOrReplace: { _id: 's2', _type: 'post', title: 'by the operation' } }])
    await gate
    // Still its own after an await.
    h.app.content.mutate(ctx(), [{ createOrReplace: { _id: 's3', _type: 'post', title: 'after an await' } }])
    return 'done'
  })
  await new Promise((r) => setTimeout(r, 5))
  assert.ok(inside, 'the operation wrote')
  const f = activeFreeze(h.app.admin.dataset(h.pid, 'staging'))!
  assert.equal(f.reason, 'promote')
  assert.ok(Date.parse(f.operation!.expiresAt) - Date.now() > OPERATION_FREEZE_MS - 5_000, 'expires unless renewed')
  const blocked = await h.call('POST', `${P}/data/mutate/staging`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 's4', _type: 'post', title: 'other writer' } }] } })
  isFrozenErr(blocked, 'another writer during the operation')
  assert.match(blocked.json.error.hint, /Try again when the promote has finished/)
  assert.doesNotMatch(blocked.text, /production → staging/, 'the operation is not named in the error')
  // A second operation on the same dataset is refused.
  await assert.rejects(withFreeze(h.app.admin, h.pid, ['staging'], { reason: 'restore', label: 'restore' }, () => 1), (e: any) => e.code === 'dataset_frozen')
  release()
  assert.equal(await op, 'done')
  assert.equal(h.app.admin.dataset(h.pid, 'staging')!.frozen, null, 'unfrozen at the end')
  assert.ok(docs('staging').has('s3'))
})

test('an operation that fails still unfreezes; an admin\'s freeze during an operation stays', async () => {
  await assert.rejects(withFreeze(h.app.admin, h.pid, ['staging'], { reason: 'migration', label: 'migration' }, async () => { throw new Error('boom') }), /boom/)
  assert.equal(h.app.admin.dataset(h.pid, 'staging')!.frozen, null)
  await withFreeze(h.app.admin, h.pid, ['staging'], { reason: 'migration', label: 'migration' }, async () => {
    assert.equal((await h.call('PATCH', `${A}/datasets/staging`, { body: { frozen: true, note: 'admin' } })).status, 200)
  })
  assert.equal(activeFreeze(h.app.admin.dataset(h.pid, 'staging'))?.note, 'admin', 'the admin\'s freeze is not lifted by the operation')
  assert.equal((await h.call('PATCH', `${A}/datasets/staging`, { body: { frozen: false } })).status, 200)
})

test('crash: an operation\'s freeze that is no longer renewed ends by itself; an admin can unfreeze it at once', async () => {
  const ds = h.app.admin.dataset(h.pid, 'staging')!
  const by = { kind: 'system', id: 'system', label: 'System' }
  // A process froze it and died a while ago: the expiry passed.
  h.app.admin.setDatasetFrozen(ds.id, { at: new Date(Date.now() - 3_600_000).toISOString(), by, reason: 'restore', operation: { id: 'frz_dead', label: 'restore of snp_1', expiresAt: new Date(Date.now() - 60_000).toISOString() } })
  const w = await h.call('POST', `${P}/data/mutate/staging`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 's5', _type: 'post', title: 'after the crash' } }] } })
  assert.equal(w.status, 200, w.text)
  assert.equal((await h.call('GET', `${A}/datasets/staging`)).json.dataset.frozen, null)
  // A process that died a minute ago: still frozen until it expires; an admin unfreezes it.
  h.app.admin.setDatasetFrozen(ds.id, { at: new Date().toISOString(), by, reason: 'restore', operation: { id: 'frz_recent', label: 'restore of snp_2', expiresAt: new Date(Date.now() + 5 * 60_000).toISOString() } })
  const blocked = await h.call('POST', `${P}/data/mutate/staging`, { token: writer, body: { mutations: [{ createOrReplace: { _id: 's6', _type: 'post', title: 'x' } }] } })
  isFrozenErr(blocked, 'a recent operation freeze')
  assert.match(blocked.json.error.hint, /ends by itself by/)
  const detail = await h.call('GET', `${A}/datasets/staging`)
  assert.ok(detail.json.operations.some((o: any) => o.id === 'unfreeze' && /still holds the freeze/.test(o.effect)))
  const un = await h.call('PATCH', `${A}/datasets/staging`, { body: { frozen: false } })
  assert.equal(un.status, 200, un.text)
  assert.equal(un.json.changes[0].field, 'frozen')
  assert.equal(h.app.admin.dataset(h.pid, 'staging')!.frozen, null)
  // The operation's renewal does not bring back a freeze an admin lifted.
  assert.equal(h.app.admin.setDatasetFrozen(ds.id, { at: '', by, reason: 'restore', operation: { id: 'frz_recent', label: '', expiresAt: '' } }, 'frz_recent'), false)
})

test('promote, restore and rename-field freeze their datasets while they run and unfreeze them', async () => {
  const seen: { ds: string; reason: string | null }[] = []
  const orig = h.app.admin.setDatasetFrozen.bind(h.app.admin)
  h.app.admin.setDatasetFrozen = (id, f, op) => { seen.push({ ds: id, reason: f?.reason ?? null }); return orig(id, f, op) }
  const origCas = h.app.admin.freezeIfFree.bind(h.app.admin)
  h.app.admin.freezeIfFree = (id, f, expected) => { seen.push({ ds: id, reason: f.reason }); return origCas(id, f, expected) }
  try {
    const staging = h.app.admin.dataset(h.pid, 'staging')!.id
    const production = h.app.admin.dataset(h.pid, 'production')!.id
    const pr = await h.call('POST', `${A}/datasets/production/promote`, { body: { to: 'staging' } })
    assert.equal(pr.status, 200, pr.text)
    assert.deepEqual(seen.filter((s) => s.ds === staging).map((s) => s.reason), ['promote', null])
    assert.ok(!seen.some((s) => s.ds === production), 'the source is only read')
    seen.length = 0
    const snap = await h.call('POST', `${A}/snapshots`, { body: { datasets: ['staging'] } })
    assert.equal(snap.status, 201, snap.text)
    const rs = await h.call('POST', `${A}/snapshots/${snap.json.snapshot?.id ?? snap.json.id}/restore`, { body: { datasets: ['staging'], schema: false } })
    assert.equal(rs.status, 200, rs.text)
    assert.deepEqual(seen.filter((s) => s.ds === staging).map((s) => s.reason), ['restore', null])
    seen.length = 0
    const rn = await renameField(h.app, h.pid, { type: 'post', from: 'subtitle', to: 'kicker', datasets: ['production'], schema: false, author: 'test' })
    assert.ok(!rn.datasets.some((d) => d.errors.length), JSON.stringify(rn))
    assert.deepEqual(seen.filter((s) => s.ds === production).map((s) => s.reason), ['migration', null])
    assert.equal(docs().get('p1')!.kicker, 'after')
    // A frozen target refuses each of them, dry runs included.
    seen.length = 0
    await h.call('PATCH', `${A}/datasets/staging`, { body: { frozen: true } })
    isFrozenErr(await h.call('POST', `${A}/datasets/production/promote`, { body: { to: 'staging', dryRun: true } }), 'promote dry run into a frozen dataset')
    isFrozenErr(await h.call('POST', `${A}/snapshots/${snap.json.snapshot?.id ?? snap.json.id}/restore`, { body: { datasets: ['staging'], schema: false, dryRun: true } }), 'restore into a frozen dataset')
    await h.call('PATCH', `${A}/datasets/production`, { body: { frozen: true } })
    await assert.rejects(renameField(h.app, h.pid, { type: 'post', from: 'kicker', to: 'subtitle', datasets: ['production'], schema: false, author: 'test', dryRun: true }), (e: any) => e.code === 'dataset_frozen')
  } finally {
    h.app.admin.setDatasetFrozen = orig
    h.app.admin.freezeIfFree = origCas
    await h.call('PATCH', `${A}/datasets/staging`, { body: { frozen: false } })
    await h.call('PATCH', `${A}/datasets/production`, { body: { frozen: false } })
  }
})
