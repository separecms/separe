// TES-878: the one write gate of content (src/content/gate.ts): what assertContentWritable refuses, and the store guard
// every commit passes (the form retention job's erasures pass a read-only project).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { assertContentWritable } from '../src/content/gate.ts'
import { setFrozen } from '../src/content/freeze.ts'
import type { PreparedWrite } from '../src/store/types.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-gate-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
const project = app.admin.createProject({ name: 'Gate' })
const ds = app.admin.dataset(project.id, project.settings.defaultDataset)!
const doc = (id: string) => ({ _id: id, _type: 'post', _rev: 'r1', _createdAt: '2026-01-01T00:00:00Z', _updatedAt: '2026-01-01T00:00:00Z' })
const write = (w: Partial<PreparedWrite>): PreparedWrite => ({ transactionId: `tx-${Math.random().toString(36).slice(2)}`, author: 'test', upserts: [], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0, ...w })

test('assertContentWritable: an archived project, and a frozen dataset; datasetOnly checks the dataset alone', () => {
  assert.doesNotThrow(() => assertContentWritable(app.admin, project.id, ds.name))
  app.admin.setArchived(project.id, true)
  try {
    assert.throws(() => assertContentWritable(app.admin, project.id), { code: 'project_archived' })
    assert.throws(() => assertContentWritable(app.admin, project.id, ds.name), { code: 'project_archived' })
    assert.doesNotThrow(() => assertContentWritable(app.admin, project.id, ds.name, { datasetOnly: true }))
  } finally { app.admin.setArchived(project.id, false) }
  setFrozen(app.admin, project.id, ds.name, { by: { kind: 'system', id: null, label: 'test' } as never })
  try {
    assert.throws(() => assertContentWritable(app.admin, project.id, ds.name), { code: 'dataset_frozen' })
    assert.throws(() => assertContentWritable(app.admin, project.id, ds.name, { datasetOnly: true }), { code: 'dataset_frozen' })
    assert.doesNotThrow(() => assertContentWritable(app.admin, project.id)) // the project alone
  } finally { setFrozen(app.admin, project.id, ds.name, null) }
})

test('the store guard: every commit passes the gate; a retention erasure (deletes only) passes a read-only project', () => {
  app.store.commit(ds, write({ upserts: [doc('kept')], kinds: new Map([['kept', 'edit']]) }))
  app.admin.setArchived(project.id, true)
  try {
    assert.throws(() => app.store.commit(ds, write({ upserts: [doc('new')] })), { code: 'project_archived' })
    assert.throws(() => app.store.commit(ds, write({ deletes: ['kept'] })), { code: 'project_archived' })
    app.store.commit(ds, write({ deletes: ['kept'], erasure: 'retention' }))
    assert.equal(app.store.load(ds).has('kept'), false)
  } finally { app.admin.setArchived(project.id, false) }
})
