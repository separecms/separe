// TES-536 review fixes of the dataset freeze: the writers that do not go through the content commit (releases and
// versions, document schedules, Trash restore and purge, redirects, revision retention) refuse a frozen dataset; the
// scheduler waits instead of failing; an operation's freeze is a compare-and-set that never overwrites or lifts an
// admin's, its bypass is bound to its own freeze, and a lost renewal stops its writes; the error names no person,
// note or operation; only admins see who froze a dataset.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { releases } from '../src/releases/service.ts'
import { withFreeze, activeFreeze } from '../src/content/freeze.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { runRevisionRetention } from '../src/content/retention.ts'

const h = await securityHarness()
test.after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const A = `/v1/projects/${h.pid}`
const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64')
await h.call('POST', `${A}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
await h.call('POST', `${P}/data/mutate/production`, { body: { mutations: [
  { createOrReplace: { _id: 'p1', _type: 'post', title: 'One' } }, { createOrReplace: { _id: 'p2', _type: 'post', title: 'Two' } }, { createOrReplace: { _id: 'p3', _type: 'post', title: 'Three' } },
] } })
const writer = await h.token(['content:read', 'content:write', 'content:publish', 'assets:write'])
const reader = await h.token(['content:read'])
assert.equal((await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ delete: { id: 'p2' } }, { delete: { id: 'p3' } }] } })).status, 200)
const up = await h.call('POST', `${P}/assets/images/production`, { token: writer, raw: PNG, headers: { 'content-type': 'image/png' } })
assert.ok(up.status < 300, up.text)
const assetId = (up.json.document ?? up.json)._id as string
assert.equal((await h.call('DELETE', `${P}/assets/production/${assetId}`, { token: writer })).status, 200)
const freeze = (on: boolean, note?: string, ds = 'production') => h.call('PATCH', `${A}/datasets/${ds}`, { body: { frozen: on, ...(note ? { note } : {}) } })
const frozenErr = (r: { status: number; json: any; text: string }, label: string) => {
  assert.equal(r.status, 409, `${label}: ${r.text}`)
  assert.equal(r.json.error.code, 'dataset_frozen', label)
}
const actions = (list: unknown[]) => h.call('POST', `${P}/data/actions/production`, { token: writer, body: { actions: list } })

test('releases, versions and document schedules refuse a frozen dataset', async () => {
  assert.equal((await actions([{ actionType: 'sanity.action.release.create', releaseId: 'rel1', metadata: { title: 'R1' } }])).status, 200)
  assert.equal((await freeze(true)).status, 200)
  try {
    frozenErr(await actions([{ actionType: 'sanity.action.release.create', releaseId: 'rel2', metadata: { title: 'R2' } }]), 'release create')
    frozenErr(await actions([{ actionType: 'sanity.action.document.version.create', versionId: 'versions.rel1.p1', publishedId: 'p1', document: { _id: 'versions.rel1.p1', _type: 'post', title: 'v' } }]), 'version create')
    frozenErr(await actions([{ actionType: 'sanity.action.release.schedule', releaseId: 'rel1', publishAt: new Date(Date.now() + 60_000).toISOString() }]), 'release schedule')
    frozenErr(await h.call('POST', `${P}/schedules/production`, { token: writer, body: { documentId: 'p1', action: 'unpublish', at: new Date(Date.now() + 60_000).toISOString() } }), 'document schedule')
  } finally { await freeze(false) }
})

test('the scheduler waits while a dataset is frozen, then publishes', async () => {
  assert.equal((await actions([
    { actionType: 'sanity.action.document.version.create', versionId: 'versions.rel1.p1', publishedId: 'p1', document: { _id: 'versions.rel1.p1', _type: 'post', title: 'From the release' } },
    { actionType: 'sanity.action.release.schedule', releaseId: 'rel1', publishAt: new Date(Date.now() + 60_000).toISOString() },
  ])).status, 200)
  const s = await h.call('POST', `${P}/schedules/production`, { token: writer, body: { documentId: 'p1', action: 'unpublish', at: new Date(Date.now() + 120_000).toISOString() } })
  assert.equal(s.status, 201, s.text)
  await freeze(true)
  const out = releases(h.app).runDue(new Date(Date.now() + 600_000))
  assert.deepEqual(out, { releases: [], schedules: [] }, 'nothing was attempted')
  assert.equal(releases(h.app).store.release(h.app.admin.dataset(h.pid, 'production')!.id, 'rel1')!.state, 'scheduled')
  await freeze(false)
  const after = releases(h.app).runDue(new Date(Date.now() + 600_000))
  assert.deepEqual(after.releases.map((r) => r.ok), [true])
})

test('Trash restore (documents and assets, dry runs too) and purge refuse a frozen dataset; no file moves', async () => {
  await freeze(true)
  try {
    frozenErr(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'p2' } }), 'restore')
    frozenErr(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'p2', dryRun: true } }), 'restore dry run')
    const blobs = JSON.stringify(h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).has(assetId))
    frozenErr(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: assetId, dryRun: true } }), 'asset restore dry run')
    frozenErr(await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: assetId } }), 'asset restore')
    assert.equal(JSON.stringify(h.app.store.load(h.app.dataset(h.app.project(h.pid), 'production')).has(assetId)), blobs)
    frozenErr(await h.call('POST', `${P}/trash/production/purge`, { body: { id: 'p3' } }), 'purge')
    frozenErr(await h.call('POST', `${P}/trash/production/purge`, { body: { id: 'p3', dryRun: true } }), 'purge dry run')
  } finally { await freeze(false) }
  const ok = await h.call('POST', `${P}/trash/production/restore`, { token: writer, body: { id: 'p2' } })
  assert.equal(ok.status, 200, ok.text)
})

test('redirects refuse a frozen dataset (create, import, update, delete)', async () => {
  const made = await h.call('POST', `${A}/redirects/production`, { body: { from: '/a', to: '/b', status: 301 } })
  assert.equal(made.status, 201, made.text)
  const id = made.json.redirect?.id ?? made.json.id
  await freeze(true)
  try {
    frozenErr(await h.call('POST', `${A}/redirects/production`, { body: { from: '/old', to: '/new', status: 301 } }), 'create')
    frozenErr(await h.call('POST', `${A}/redirects/production`, { body: { from: '/old', to: '/new', status: 301, dryRun: true } }), 'create dry run')
    frozenErr(await h.call('POST', `${A}/redirects/production/import`, { body: { csv: 'from,to\n/x,/y\n' } }), 'import')
    frozenErr(await h.call('PATCH', `${A}/redirects/production/${id}`, { body: { to: '/c' } }), 'update')
    frozenErr(await h.call('POST', `${A}/redirects/production/delete`, { body: { ids: [id] } }), 'delete')
    assert.equal((await h.call('GET', `${A}/redirects/production`)).status, 200, 'reads work')
  } finally { await freeze(false) }
})

test('revision retention: a frozen dataset named is refused; a run over all datasets skips it', async () => {
  await freeze(true)
  try {
    await assert.rejects(runRevisionRetention(h.app, h.pid, { datasets: ['production'], days: 1, keepLast: 1 }), (e: any) => e.code === 'dataset_frozen')
    const r = await runRevisionRetention(h.app, h.pid, { days: 1, keepLast: 1, dryRun: true })
    assert.ok(!r.datasets.some((d) => d.dataset === 'production'), JSON.stringify(r.datasets))
  } finally { await freeze(false) }
})

test('the error names no person, note or operation; only admins see who froze a dataset', async () => {
  await freeze(true, 'Launch of Jane\'s campaign')
  try {
    const r = await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ patch: { id: 'p1', set: { title: 'x' } } }] } })
    frozenErr(r, 'write')
    assert.doesNotMatch(r.text, /Jane|Launch|owner@sec\.test/)
    const asReader = (await h.call('GET', `${A}/datasets`, { token: reader })).json.datasets.find((d: any) => d.name === 'production')
    assert.ok(asReader.frozen, 'readers see that it is frozen')
    assert.equal(asReader.frozen.by, undefined, 'but not who froze it')
    assert.equal((await h.call('GET', `${A}/datasets/production`, { token: reader })).json.dataset.frozen.by, undefined)
    const asAdmin = (await h.call('GET', `${A}/datasets`)).json.datasets.find((d: any) => d.name === 'production')
    assert.equal(asAdmin.frozen.by.kind, 'user')
  } finally { await freeze(false) }
  const op = withFreeze(h.app.admin, h.pid, ['production'], { reason: 'promote', label: 'promote staging → production' }, async () => { await new Promise((r) => setTimeout(r, 30)) })
  await new Promise((r) => setTimeout(r, 5))
  const r = await h.call('POST', `${P}/data/mutate/production`, { token: writer, body: { mutations: [{ patch: { id: 'p1', set: { title: 'x' } } }] } })
  frozenErr(r, 'write during an operation')
  assert.doesNotMatch(r.text, /promote staging/)
  await op
})

test('an operation never overwrites or lifts an admin\'s freeze set after its check (compare-and-set)', async () => {
  const store = h.app.admin
  let calls = 0
  const racing = {
    dataset: (pid: string, n: string) => { const d = store.dataset(pid, n); calls++; return calls === 1 ? { ...d!, frozen: null } : d },
    setDatasetFrozen: store.setDatasetFrozen.bind(store),
    freezeIfFree: store.freezeIfFree.bind(store),
  }
  assert.equal((await freeze(true, 'admin')).status, 200)
  try {
    await assert.rejects(withFreeze(racing as never, h.pid, ['production'], { reason: 'promote', label: 'promote x' }, async () => {}), (e: any) => e.code === 'dataset_frozen')
    assert.equal(activeFreeze(store.dataset(h.pid, 'production'))?.note, 'admin', 'the admin\'s freeze is untouched')
  } finally { await freeze(false) }
})

test('an operation\'s bypass is bound to its own freeze: replaced by an admin\'s, or a lost renewal, stops its writes', async () => {
  const project = h.app.project(h.pid)
  const ctx = () => systemCtx(h.app, project, h.app.dataset(project, 'production'), 'op')
  await assert.rejects(withFreeze(h.app.admin, h.pid, ['production'], { reason: 'restore', label: 'restore' }, async () => {
    h.app.content.mutate(ctx(), [{ createOrReplace: { _id: 'drafts.op1', _type: 'post', title: 'own write' } }])
    assert.equal((await freeze(true, 'admin took over')).status, 200)
    h.app.content.mutate(ctx(), [{ createOrReplace: { _id: 'drafts.op2', _type: 'post', title: 'after the takeover' } }])
  }), (e: any) => e.code === 'dataset_frozen')
  assert.equal(activeFreeze(h.app.admin.dataset(h.pid, 'production'))?.note, 'admin took over')
  await freeze(false)
  // A renewal that finds another freeze in place: the operation's later writes are refused even once it is lifted.
  await assert.rejects(withFreeze(h.app.admin, h.pid, ['production'], { reason: 'restore', label: 'restore', renewMs: 10 }, async () => {
    const ds = h.app.admin.dataset(h.pid, 'production')!
    h.app.admin.setDatasetFrozen(ds.id, { at: new Date().toISOString(), by: { kind: 'system', id: 'x', label: 'x' }, reason: 'promote', operation: { id: 'frz_other', label: 'other', expiresAt: new Date(Date.now() + 60_000).toISOString() } })
    await new Promise((r) => setTimeout(r, 40))
    h.app.admin.setDatasetFrozen(ds.id, null)
    h.app.content.mutate(ctx(), [{ createOrReplace: { _id: 'drafts.op3', _type: 'post', title: 'after the lease was lost' } }])
  }), (e: any) => e.code === 'freeze_lost')
  assert.ok(!h.app.store.load(h.app.dataset(project, 'production')).has('drafts.op3'))
})

