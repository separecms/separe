// TES-541: the validation pass after bulk writes runs in chunks that yield to the event loop, and stays correct while it
// runs: writes meanwhile keep their own results, a second import starts it over, a restart redoes an unfinished pass.
// TES-509 (3): a commit of more than 32,766 `edit` documents works on SQLite (the revision coalescing query in parts).
// Runs on the engine of the run (npm test: SQLite; npm run test:pg: Postgres).
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { rmSync } from 'node:fs'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { replaceDataset, revalidate, systemCtx } from '../src/dataops/core.ts'
import { STORE_LIMITS } from '../src/store/sqlite/content-store.ts'
import type { Doc } from '../src/query/index.ts'
import { tmp } from './dataops-helpers.ts'
import { SQLITE_ONLY } from './engines.ts'

const apps: App[] = []
const dirs: string[] = []
after(async () => {
  await new Promise<void>((r) => setImmediate(r)) // passes a schema save scheduled
  for (const a of apps) await a.content.validationIdle()
  for (const a of apps) { try { (a.admin.db as unknown as { close(): void }).close() } catch { /* closed by the test */ } }
  for (const d of dirs) rmSync(d, { recursive: true, force: true })
})

const SCHEMA = { types: [
  { name: 'author', type: 'document', fields: [{ name: 'name', type: 'string', validation: { required: true } }] },
  { name: 'post', type: 'document', fields: [{ name: 'title', type: 'string', validation: { required: true } }, { name: 'author', type: 'reference', to: [{ type: 'author' }] }] },
] }

function open(dir = tmp('scale')) {
  if (!dirs.includes(dir)) dirs.push(dir)
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  // The search index is not under test (its catch-up would log about the database the restart test closes).
  const listeners = app.content.listeners as unknown as { name: string }[] // the live list (read-only by type)
  for (const l of listeners.filter((x) => x.name === 'search')) listeners.splice(listeners.indexOf(l), 1)
  apps.push(app)
  return app
}
function setup() {
  const app = open()
  const owner = app.localOwner()
  const project = app.admin.createProject({ name: 'Scale', ownerId: owner.id, datasets: [{ name: 'production', visibility: 'public' }] })
  app.schemas.save(project.id, SCHEMA as never, { via: 'code', author: owner.id, force: true })
  return { app, pid: project.id, dir: dirs[dirs.length - 1] }
}
const dsOf = (app: App, pid: string) => app.dataset(app.project(pid), 'production')
const ctxOf = (app: App, pid: string) => systemCtx(app, app.project(pid), dsOf(app, pid), 'test')
/** `n` posts `<prefix>-<i>`; the ones `bad(i)` says have no title (invalid). Drafts too when `drafts`. */
const posts = (n: number, bad: (i: number) => boolean, prefix = 'post', drafts = false): Doc[] => Array.from({ length: n }, (_, i) => {
  const d = { _id: `${prefix}-${i}`, _type: 'post', ...(bad(i) ? {} : { title: `Post ${i}` }) } as Doc
  return drafts ? [d, { ...d, _id: `drafts.${prefix}-${i}`, title: `Draft ${i}` } as Doc] : [d]
}).flat()
const invalid = (app: App, pid: string) => app.content.issues(ctxOf(app, pid)).documents.map((d) => d.id).sort()
const expected = (n: number, bad: (i: number) => boolean, prefix = 'post') => Array.from({ length: n }, (_, i) => i).filter(bad).map((i) => `${prefix}-${i}`).sort()
const pending = (app: App) => app.admin.settings.get<string[]>('content.validation.pending') ?? []
const tick = () => new Promise<void>((r) => setImmediate(r))

test('a small project is validated in the call; a large one in the background, and the issues report says so', async () => {
  const { app, pid } = setup()
  const bad = (i: number) => i % 10 === 0
  replaceDataset(app, app.project(pid), dsOf(app, pid), posts(300, bad), { author: 'test', kind: 'import' })
  revalidate(app, pid)
  assert.deepEqual(invalid(app, pid), expected(300, bad), 'complete when the call returns')
  assert.equal(app.content.issues(ctxOf(app, pid)).validating, undefined)
  // 1500 documents: the call returns at once, the report says the pass is not complete.
  replaceDataset(app, app.project(pid), dsOf(app, pid), posts(1500, bad), { author: 'test', kind: 'import' })
  // A second dataset with its own documents: each dataset's report counts its own progress only.
  const staging = app.admin.createDataset(pid, 'staging', 'private')
  replaceDataset(app, app.project(pid), staging, posts(700, () => false, 's'), { author: 'test', kind: 'import' })
  const stagingCtx = systemCtx(app, app.project(pid), staging, 'test')
  const done = app.content.revalidateProject(pid)
  const report = app.content.issues(ctxOf(app, pid))
  assert.deepEqual(report.validating, { done: 0, total: 1500 })
  assert.deepEqual(app.content.issues(stagingCtx).validating, { done: 0, total: 700 })
  // A caller who does not read the whole dataset (a type scope) learns only that the report is not complete.
  const scoped = { ...ctxOf(app, pid), access: { ...ctxOf(app, pid).access, types: { read: ['post'], write: null } } } as never
  assert.equal(app.content.issues(scoped).validating, true)
  assert.deepEqual(pending(app), [pid], 'recorded, so a restart redoes it')
  let steps = 0, oneDone = false
  while (app.content.validationProgress(pid)) {
    const a = app.content.validationProgress(pid, dsOf(app, pid).id), b = app.content.validationProgress(pid, staging.id)
    if (!a !== !b) oneDone = true
    await tick(); steps++
  }
  await done
  assert.ok(steps > 1, `the pass yielded to the event loop (${steps} turns)`)
  assert.ok(oneDone, 'a dataset the pass has finished is complete while it goes on with the next')
  assert.deepEqual(invalid(app, pid), expected(1500, bad))
  assert.equal(app.content.issues(ctxOf(app, pid)).validating, undefined)
  assert.equal(app.content.issues(stagingCtx).validating, undefined)
  assert.deepEqual(pending(app), [])
  assert.equal(app.content.lastPass?.documents, 2200)
})

test('a write between two chunks keeps its own result: the pass validates documents as they are when it reaches them', async () => {
  const { app, pid } = setup()
  replaceDataset(app, app.project(pid), dsOf(app, pid), posts(1500, () => false, 'post', true), { author: 'test', kind: 'import' })
  const done = app.content.revalidateProject(pid)
  await tick(); await tick()
  const progress = app.content.validationProgress(pid)!
  assert.ok(progress.done > 0 && progress.done < progress.total, `halfway (${progress.done} of ${progress.total})`)
  // Two drafts lose their title: one the pass has validated already, one it has not reached.
  app.content.mutate(ctxOf(app, pid), [{ createOrReplace: { _id: 'drafts.post-0', _type: 'post' } }, { createOrReplace: { _id: 'drafts.post-1499', _type: 'post' } }] as never)
  assert.deepEqual(invalid(app, pid), ['drafts.post-0', 'drafts.post-1499'], 'the write stores its own results at once')
  await done
  assert.deepEqual(invalid(app, pid), ['drafts.post-0', 'drafts.post-1499'], 'and the pass does not overwrite them')
})

test('a second import during a pass starts it over: the report matches the second import, nothing of the first is left', async () => {
  const { app, pid } = setup()
  const first = (i: number) => i % 10 === 0, second = (i: number) => i % 7 === 3
  replaceDataset(app, app.project(pid), dsOf(app, pid), posts(1500, first, 'a'), { author: 'test', kind: 'import' })
  const done = app.content.revalidateProject(pid)
  await tick(); await tick()
  assert.ok(app.content.validationProgress(pid))
  replaceDataset(app, app.project(pid), dsOf(app, pid), posts(1500, second, 'b'), { author: 'test', kind: 'import' })
  assert.equal(app.content.revalidateProject(pid), done, 'the running pass is joined')
  await app.content.validationIdle(pid)
  assert.deepEqual(invalid(app, pid), expected(1500, second, 'b'))
  assert.ok((app.content.lastPass?.restarts ?? 0) >= 1, 'the pass started over')
  // A schema change during a pass starts it over too (with the new schema).
  void app.content.revalidateProject(pid)
  await tick()
  app.schemas.save(pid, { types: SCHEMA.types.map((t) => t.name === 'post' ? { ...t, fields: [{ name: 'title', type: 'string' }, t.fields[1]] } : t) } as never, { via: 'code', author: 'test', force: true })
  await tick()
  await app.content.validationIdle(pid)
  assert.deepEqual(invalid(app, pid), [], 'checked against the new schema: a title is optional now')
})

test('a restart redoes a pass the previous process did not finish', async () => {
  const { app, pid, dir } = setup()
  const bad = (i: number) => i % 9 === 0
  replaceDataset(app, app.project(pid), dsOf(app, pid), posts(1500, bad), { author: 'test', kind: 'import' })
  void app.content.revalidateProject(pid)
  // The process dies before the pass has stored anything (its next chunk fails on the closed database).
  const warn = console.warn
  console.warn = () => {}
  try {
    ;(app.admin.db as unknown as { close(): void }).close()
    await app.content.validationIdle(pid)
  } finally { console.warn = warn }
  const next = open(dir)
  assert.deepEqual(invalid(next, pid), [], 'the imported documents are not checked yet')
  assert.deepEqual(next.content.resumeValidation(), [pid])
  await next.content.validationIdle()
  assert.deepEqual(invalid(next, pid), expected(1500, bad))
  assert.deepEqual(pending(next), [])
  assert.deepEqual(next.content.resumeValidation(), [], 'nothing left for the next start')
})

test('TES-509: the revision coalescing query runs in parts (a test limit of 7 ids per query)', () => {
  const { app, pid } = setup()
  const ds = dsOf(app, pid)
  const was = STORE_LIMITS.coalesceIds
  STORE_LIMITS.coalesceIds = 7
  try {
    // Edits by the same author within a minute replace the previous edit revision: every document keeps one.
    replaceDataset(app, app.project(pid), ds, posts(40, () => false), { author: 'editor', kind: 'edit' })
    replaceDataset(app, app.project(pid), ds, posts(40, () => false).map((d) => ({ ...d, title: `Changed ${d._id}` })), { author: 'editor', kind: 'edit' })
  } finally { STORE_LIMITS.coalesceIds = was }
  for (const id of ['post-0', 'post-6', 'post-7', 'post-39']) assert.equal(app.store.history(ds, id, 10).length, 1, id)
})

test('TES-509: a commit of more than 32,766 edit documents works on SQLite', { skip: SQLITE_ONLY('the SQLite parameter limit') }, () => {
  const { app, pid } = setup()
  const ds = dsOf(app, pid)
  const many = (title: string) => Array.from({ length: 33_000 }, (_, i) => ({ _id: `e-${i}`, _type: 'author', name: `${title} ${i}` }) as Doc)
  replaceDataset(app, app.project(pid), ds, many('First'), { author: 'editor', kind: 'edit' })
  const r = replaceDataset(app, app.project(pid), ds, many('Second'), { author: 'editor', kind: 'edit' })
  assert.equal(r.upserted, 33_000)
  assert.equal(app.store.history(ds, 'e-32999', 10).length, 1, 'coalesced with the first edit')
})
