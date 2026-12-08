// TES-610: a snapshot restore, an archive import and a dataset promotion write new revisions. They used to keep the
// archived `_rev`, which overwrote that revision's history row (author, kind, time) and brought the document back to a
// revision clients had already seen, so a stale ifRevisionID passed again.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { dataops } from '../src/dataops/service.ts'
import { systemCtx } from '../src/dataops/core.ts'
import type { App } from '../src/server/context.ts'
import type { Project } from '../src/store/types.ts'
import { hostedApp, seedProject, tmp, collect, chunks } from './dataops-helpers.ts'

const dirs: string[] = []
const mk = (p: string) => { const d = tmp(p); dirs.push(d); return d }
after(() => { for (const d of dirs) rmSync(d, { recursive: true, force: true }) })

const doc = (app: App, project: Project, ds: string, id: string) => app.store.load(app.dataset(project, ds)).get(id)!
const history = (app: App, project: Project, ds: string, id: string) => app.store.history(app.dataset(project, ds), id, 50)
const edit = (app: App, project: Project, ds: string, title: string) =>
  app.content.mutate(systemCtx(app, project, app.dataset(project, ds), 'editor'), [{ patch: { id: 'post-1', set: { title } } }])

/** The first revision of post-1 keeps its author and kind, and the document is on a revision nobody saw before. */
function assertFresh(app: App, project: Project, ds: string, seen: { rev: string; author: string; kind: string }, earlier: string[], kind: string) {
  const rows = history(app, project, ds, 'post-1')
  const first = rows.find((r) => r.rev === seen.rev)
  assert.ok(first, 'the original revision row is still there')
  assert.equal(first.author, seen.author)
  assert.equal(first.kind, seen.kind)
  const now = String(doc(app, project, ds, 'post-1')._rev)
  assert.ok(!earlier.includes(now), `a new revision, not one of ${earlier.join(', ')}`)
  assert.equal(rows.find((r) => r.rev === now)?.kind, kind)
  assert.equal(new Set(rows.map((r) => r.rev)).size, rows.length, 'no revision id is used twice')
  // A client that read the document at the first revision cannot write over the restored state with it.
  assert.throws(() => app.content.mutate(systemCtx(app, project, app.dataset(project, ds), 'stale'), [{ patch: { id: 'post-1', ifRevisionID: seen.rev, set: { title: 'Stale' } } }]),
    (e: any) => e.status === 409 && e.code === 'revision_mismatch')
}

const firstRow = (app: App, project: Project, ds: string) => { const r = history(app, project, ds, 'post-1').at(-1)!; return { rev: r.rev, author: r.author, kind: r.kind } }

test('a snapshot restore writes a new revision and keeps the history rows', async () => {
  const app = hostedApp(mk('rev-restore'))
  const { project } = await seedProject(app)
  const ops = dataops(app)
  const seen = firstRow(app, project, 'production')
  const snap = await ops.snapshots.create(project.id)
  edit(app, project, 'production', 'Changed')
  const r2 = String(doc(app, project, 'production', 'post-1')._rev)
  await ops.restore(project.id, snap.id, { datasets: ['production'], author: 'restorer' })
  assert.equal(doc(app, project, 'production', 'post-1').title, 'First')
  assertFresh(app, project, 'production', seen, [seen.rev, r2], 'restore')
})

test('an archive import writes a new revision and keeps the history rows', async () => {
  const app = hostedApp(mk('rev-import'))
  const { project } = await seedProject(app)
  const ops = dataops(app)
  const seen = firstRow(app, project, 'production')
  const gz = await collect(ops.export(project.id, { datasets: ['production'], kind: 'dataset' }).stream)
  edit(app, project, 'production', 'Changed')
  const r2 = String(doc(app, project, 'production', 'post-1')._rev)
  await ops.import(systemCtx(app, project, app.dataset(project, 'production'), 'importer'), chunks(gz), { conflict: 'overwrite', as: 'archive' })
  assert.equal(doc(app, project, 'production', 'post-1').title, 'First')
  assertFresh(app, project, 'production', seen, [seen.rev, r2], 'import')
})

test('a promotion writes a new revision in the target and keeps its history rows', async () => {
  const app = hostedApp(mk('rev-promote'))
  const { project } = await seedProject(app)
  const ops = dataops(app)
  const source = String(doc(app, project, 'production', 'post-1')._rev)
  await ops.promote(project.id, 'production', 'copy', { createTarget: true, author: 'promoter' })
  const seen = firstRow(app, project, 'copy')
  assert.notEqual(seen.rev, source, 'the copy has its own revision')
  edit(app, project, 'copy', 'Changed in the copy')
  const r2 = String(doc(app, project, 'copy', 'post-1')._rev)
  await ops.promote(project.id, 'production', 'copy', { author: 'promoter' })
  assert.equal(doc(app, project, 'copy', 'post-1').title, 'First')
  assertFresh(app, project, 'copy', seen, [source, seen.rev, r2], 'promote')
})

test('documents whose content did not change keep their revision', async () => {
  const app = hostedApp(mk('rev-unchanged'))
  const { project } = await seedProject(app)
  const ops = dataops(app)
  const before = String(doc(app, project, 'production', 'post-2')._rev)
  const snap = await ops.snapshots.create(project.id)
  edit(app, project, 'production', 'Changed')
  const r = await ops.restore(project.id, snap.id, { datasets: ['production'], author: 'restorer' })
  assert.equal(r.datasets[0].upserted, 1, 'only post-1 is written')
  assert.equal(String(doc(app, project, 'production', 'post-2')._rev), before)
})
