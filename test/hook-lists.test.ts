// TES-878: the explicit, ordered hook lists that replaced wrapping store and service methods: the content store
// (commit guards, before-commit hooks, loads, purges, dropped datasets), the schema service (guards, changes, saves) and
// deletions (accounts, projects, datasets, organizations).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { HookList, aroundHooks, type AroundHook } from '../src/lib/hooks.ts'
import { StoreHooks } from '../src/store/hooks.ts'
import type { Dataset, PreparedWrite } from '../src/store/types.ts'
import { SepareError } from '../src/lib/errors.ts'

const dir = mkdtempSync(join(tmpdir(), 'separe-hooks-'))
after(() => rmSync(dir, { recursive: true, force: true }))
const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))

test('HookList: runs in the order added, names them, and a remover takes one out', () => {
  const trace: string[] = []
  const l = new HookList<(x: number) => void>()
  l.add('a', (x) => trace.push(`a${x}`))
  const off = l.add('b', (x) => trace.push(`b${x}`))
  l.add('c', (x) => trace.push(`c${x}`))
  l.run(1)
  assert.deepEqual(l.names, ['a', 'b', 'c'])
  off()
  l.run(2)
  assert.deepEqual(trace, ['a1', 'b1', 'c1', 'a2', 'c2'])
})

test('aroundHooks: every hook before the operation, in order; what they return after it, in the same order', () => {
  const trace: string[] = []
  const l = new HookList<AroundHook<[id: string]>>()
  l.add('one', (id) => { trace.push(`one:before:${id}`); return () => trace.push('one:after') })
  l.add('two', (id) => { trace.push(`two:before:${id}`) })
  l.add('three', () => () => trace.push('three:after'))
  aroundHooks(l, ['x'], () => trace.push('delete'))
  assert.deepEqual(trace, ['one:before:x', 'two:before:x', 'delete', 'one:after', 'three:after'])
})

const ds = { id: 'ds', projectId: 'p', name: 'production' } as Dataset
const write = (inTransaction?: () => void) => ({ transactionId: 't', author: 'a', upserts: [], deletes: [], validation: new Map(), mutations: [], kinds: new Map(), schemaVersion: 0, inTransaction }) as PreparedWrite

test('StoreHooks.commit: guards first (a refusal runs nothing else), then before-commit hooks, then the in-transaction steps after the write\'s own', () => {
  const trace: string[] = []
  const h = new StoreHooks()
  let refuse = false
  h.guards.add('gate', () => { trace.push('guard'); if (refuse) throw new SepareError(409, 'project_archived', 'archived') })
  h.beforeCommit.add('search', () => { trace.push('before:search') })
  h.beforeCommit.add('automations', () => { trace.push('before:automations'); return () => trace.push('inside:automations') })
  const w = write(() => trace.push('inside:own'))
  const own = w.inTransaction
  h.commit(ds, w, () => { trace.push('store:write'); w.inTransaction?.() })
  assert.deepEqual(trace, ['guard', 'before:search', 'before:automations', 'store:write', 'inside:own', 'inside:automations'])
  assert.equal(w.inTransaction, own, 'the write\'s own inTransaction is put back')

  trace.length = 0
  refuse = true
  assert.throws(() => h.commit(ds, write(), () => trace.push('store:write')), { code: 'project_archived' })
  assert.deepEqual(trace, ['guard'])

  // A store that runs no transaction: the in-transaction steps run right after the commit.
  trace.length = 0
  refuse = false
  h.commit(ds, write(), () => trace.push('store:write'))
  assert.deepEqual(trace, ['guard', 'before:search', 'before:automations', 'store:write', 'inside:automations'])
})

test('the app: every hook list holds what the modules attached, in the order they run', () => {
  assert.deepEqual(app.store.hooks.guards.names, ['write-gate'])
  assert.deepEqual(app.store.hooks.beforeCommit.names, ['search', 'automations'])
  assert.deepEqual(app.store.hooks.afterLoad.names, ['inherited-visibility'])
  assert.deepEqual(app.store.hooks.afterPurge.names, ['content-reviews', 'search'])
  assert.deepEqual(app.store.hooks.afterDrop.names, ['search', 'passages'])
  assert.deepEqual(app.schemas.hooks.guards.names, ['sharing'])
  assert.deepEqual(app.schemas.hooks.changed.names, ['revalidate', 'automations'])
  assert.deepEqual(app.schemas.hooks.saved.names, ['activity'])
  assert.deepEqual(app.admin.deletion.user.names, ['welcome', 'profiles', 'comments', 'notes', 'ai-memory'])
  assert.deepEqual(app.admin.deletion.project.names.filter((n) => n !== 'firewall'), ['branding', 'comments'])
  assert.deepEqual(app.admin.deletion.dataset.names, ['comments'])
  assert.deepEqual(app.identity.orgs.deletion.names, ['branding'])
})

test('the app: a commit to an archived project is refused by the write gate before any other hook runs', () => {
  const project = app.admin.listProjects()[0] ?? app.admin.createProject({ name: 'Hooks' })
  const dataset = app.admin.dataset(project.id, project.settings.defaultDataset)!
  const ran: string[] = []
  const off = app.store.hooks.beforeCommit.add('probe', () => { ran.push('probe') })
  app.admin.setArchived(project.id, true)
  try {
    assert.throws(() => app.store.commit(dataset, write()), { code: 'project_archived' })
    assert.deepEqual(ran, [])
  } finally { app.admin.setArchived(project.id, false); off() }
})
