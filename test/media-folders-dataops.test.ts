// TES-546 (review R4): media folders travel with their files through every data operation: a promote (merged, or
// mirrored with mode "all"), an export and its import into another instance, a snapshot and its restore (all, or
// selected documents). A file the target sorted into one of its own folders keeps it. The copy to another server is a
// snapshot restored there; test/dataops-targets.test.ts checks it end to end.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import sharp from 'sharp'
import { securityHarness } from './security-helpers.ts'
import { dataops } from '../src/dataops/service.ts'
import { systemCtx } from '../src/dataops/core.ts'
import { chunks, collect } from './dataops-helpers.ts'

const h = await securityHarness()
after(() => h.cleanup())
const P = `/p/${h.pid}/v1`
const F = (ds: string) => `${P}/assets/${ds}/folders`
const png = (color: string) => sharp({ create: { width: 30, height: 20, channels: 3, background: color } }).png().toBuffer()
const upload = async (color: string, ds: string, folder?: string) => {
  const r = await h.call('POST', `${P}/assets/images/${ds}${folder ? `?folder=${folder}` : ''}`, { raw: new Uint8Array(await png(color)), headers: { 'content-type': 'image/png' } })
  assert.ok(r.status < 300, r.text)
  return r.json.document as { _id: string; folder?: string }
}
const mkdir = async (ds: string, name: string, parent?: string) => {
  const r = await h.call('POST', F(ds), { body: { name, ...(parent ? { parent } : {}) } })
  assert.equal(r.status, 201, r.text)
  return r.json.folder as { id: string; path: string }
}
const tree = async (ds: string) => (await h.call('GET', F(ds))).json as { folders: { id: string; name: string; path: string; assetCount: number }[] }
const folderOf = (ds: string, id: string) => h.app.store.load(h.app.dataset(h.app.project(h.pid), ds)).get(id)?.folder
const dataset = async (name: string) => assert.ok((await h.call('POST', `/v1/projects/${h.pid}/datasets`, { body: { name: name } })).status < 300)

test('promote (merge): the source folders join the target; the target keeps its own sorting', async () => {
  await dataset('stage')
  const target = await mkdir('stage', 'TargetFolder')
  const shared = await upload('#222', 'stage', target.id)
  const src = await mkdir('production', 'SourceFolder')
  const nested = await mkdir('production', 'Nested', src.id)
  const same = await upload('#222', 'production')
  assert.equal(same._id, shared._id)
  const other = await upload('#333', 'production', nested.id)
  // Same name in both datasets, different folders: the incoming one gets a suffix.
  await mkdir('stage', 'Clash')
  const clash = await mkdir('production', 'Clash')
  const inClash = await upload('#444', 'production', clash.id)
  const dry = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'stage', dryRun: true } })
  assert.ok(dry.status < 300, dry.text)
  assert.ok(!(await tree('stage')).folders.some((f) => f.name === 'SourceFolder'), 'a dry run adds no folder')
  const pr = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'stage', mode: 'published' } })
  assert.ok(pr.status < 300, pr.text)
  const t = await tree('stage')
  assert.ok(t.folders.some((f) => f.path === 'SourceFolder / Nested'))
  assert.equal(folderOf('stage', other._id), nested.id)
  assert.equal(folderOf('stage', shared._id), target.id, 'TargetFolder: the target\'s sorting wins')
  assert.ok(t.folders.some((f) => f.path === 'Clash (2)' && f.id === clash.id))
  assert.equal(folderOf('stage', inClash._id), clash.id)
  // Again: nothing doubles.
  await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'stage' } })
  assert.equal((await tree('stage')).folders.length, t.folders.length)
})

test('promote (mode "all"): the target mirrors the source tree', async () => {
  await dataset('mirror')
  await mkdir('mirror', 'Only in the target')
  const pr = await h.call('POST', `/v1/projects/${h.pid}/datasets/production/promote`, { body: { to: 'mirror', mode: 'all' } })
  assert.ok(pr.status < 300, pr.text)
  assert.deepEqual((await tree('mirror')).folders.map((f) => f.id).sort(), (await tree('production')).folders.map((f) => f.id).sort())
})

test('export and import: folders travel in the manifest and join the target dataset', async () => {
  const gz = await collect(dataops(h.app).export(h.pid, { datasets: ['production'], kind: 'dataset' }).stream)
  await dataset('imported')
  const mine = await mkdir('imported', 'SourceFolder') // a folder of the same name, another id
  const project = h.app.project(h.pid)
  const r = await dataops(h.app).import(systemCtx(h.app, project, h.app.dataset(project, 'imported'), 'test'), chunks(gz), { as: 'archive' })
  assert.ok(r.counts.create, JSON.stringify(r.counts))
  const t = await tree('imported')
  const prod = await tree('production')
  for (const f of prod.folders) assert.ok(t.folders.some((x) => x.id === f.id), f.path)
  assert.ok(t.folders.some((f) => f.id === mine.id && f.path === 'SourceFolder'))
  assert.ok(t.folders.some((f) => f.path === 'SourceFolder (2) / Nested'))
  for (const f of prod.folders) assert.equal(t.folders.find((x) => x.id === f.id)!.assetCount, f.assetCount, f.path)
})

test('snapshots: a restore brings the tree back; selected documents add the folders their files use', async () => {
  const ops = dataops(h.app)
  const before = await tree('production')
  const snap = await ops.snapshots.create(h.pid, { datasets: ['production'] })
  const manifest = await ops.snapshots.manifest(h.pid, snap.id)
  assert.equal(manifest.datasets[0].folders?.length, before.folders.length)
  // Change the tree: rename, delete with contents to the top level, add one.
  const first = before.folders.find((f) => f.path === 'SourceFolder')!
  await h.call('PATCH', `${F('production')}/${first.id}`, { body: { name: 'Renamed' } })
  await h.call('DELETE', `${F('production')}/${first.id}?moveTo=root`)
  await mkdir('production', 'After the snapshot')
  await ops.restore(h.pid, snap.id, { author: 'test', datasets: ['production'] })
  const after = await tree('production')
  assert.deepEqual(after.folders.map((f) => `${f.id} ${f.path} ${f.assetCount}`), before.folders.map((f) => `${f.id} ${f.path} ${f.assetCount}`))
  // Restore into an empty dataset with only some documents: the folders of the files that come along.
  await dataset('partial')
  const asset = [...h.app.store.load(h.app.dataset(h.app.project(h.pid))).values()].find((d) => d.folder === before.folders.find((f) => f.path === 'SourceFolder / Nested')!.id)!
  await ops.restore(h.pid, snap.id, { author: 'test', datasets: ['production'], mapDatasets: { production: 'partial' }, ids: [asset._id] })
  assert.deepEqual((await tree('partial')).folders.map((f) => f.path), ['SourceFolder', 'SourceFolder / Nested'])
})
