// The translation overview reads when its documents were edited together, not one history per document, with the answer
// the history gives; and the history of one document is read by the document, however long the dataset's is.
import './all-modules.ts'
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { securityHarness } from './security-helpers.ts'
import { stmt } from '../src/store/sqlite/db.ts'

const h = await securityHarness()
after(() => h.cleanup())
const { app, call, pid } = h
const ds = () => app.dataset(app.project(pid), 'production')
const KINDS = ['edit', 'restore', 'translate']
/** One document's history, as the overview read it for each document. */
const fromHistory = (id: string, limit = 50) => app.store.history(ds(), id, limit).find((r) => KINDS.includes(r.kind) && !r.deleted)?.createdAt
let n = 0
const revision = (id: string, kind: string, minute: number, deleted = false) =>
  stmt(app.admin.db, 'INSERT INTO revisions (dataset_id, document_id, rev, transaction_id, author, kind, snapshot, created_at, agent) VALUES (?,?,?,?,?,?,?,?,NULL)')
    .run(ds().id, id, `r${++n}`, `t${n}`, 'user:x', kind, deleted ? null : JSON.stringify({ _id: id, _type: 'page' }), new Date(Date.UTC(2026, 0, 1, 0, minute)).toISOString())

// First: a statement is prepared once per database, and this test looks at the preparing.
test('one document\'s history is read through the index of its document (SQLite keeps no statistics to find it)', { skip: (app.admin.db as any).dialect === 'postgres' && 'SQLite only' }, () => {
  const db = app.admin.db as any
  const seen: string[] = []
  const prepare = db.prepare
  db.prepare = function (sql: string) { seen.push(sql); return prepare.call(this, sql) }
  try { app.store.history(ds(), 'drafts.both', 7); app.store.history(ds(), 'both', 7) } finally { delete db.prepare }
  const sqls = [...new Set(seen.filter((s) => /revisions/.test(s)))]
  assert.equal(sqls.length, 2)
  for (const sql of sqls) {
    const plan = (prepare.call(db, `EXPLAIN QUERY PLAN ${sql}`).all(...Array((sql.match(/\?/g) ?? []).length).fill(1)) as { detail: string }[]).map((r) => r.detail).filter((d) => /revisions/.test(d))
    assert.ok(plan.length && plan.every((d) => /revisions_doc_time \(dataset_id=\? AND document_id=\?/.test(d)), plan.join('\n'))
  }
})

test('lastRevisionOf answers what the history of each document answers', () => {
  revision('only-published', 'edit', 1); revision('only-published', 'publish', 2)
  revision('drafts.only-draft', 'edit', 3); revision('drafts.only-draft', 'review', 4)
  revision('both', 'edit', 5); revision('drafts.both', 'translate', 7); revision('both', 'publish', 8)
  revision('older-draft', 'restore', 9); revision('drafts.older-draft', 'edit', 6)
  revision('never', 'publish', 10); revision('never', 'duplicate', 11)
  revision('deleted', 'edit', 12); revision('deleted', 'edit', 13, true)
  // More than 50 revisions: an edit among the newest 50 counts, an older one does not.
  revision('long-in', 'edit', 20); for (let i = 0; i < 49; i++) revision(i % 2 ? 'long-in' : 'drafts.long-in', 'publish', 30 + i)
  revision('long-out', 'edit', 20); for (let i = 0; i < 60; i++) revision(i % 2 ? 'long-out' : 'drafts.long-out', 'publish', 30 + i)
  revision('long-edited', 'edit', 20); for (let i = 0; i < 60; i++) revision('long-edited', i === 40 ? 'edit' : 'publish', 30 + i)
  const ids = ['only-published', 'only-draft', 'both', 'older-draft', 'never', 'deleted', 'long-in', 'long-out', 'long-edited', 'no-history']
  const got = app.store.lastRevisionOf(ds(), ids, KINDS, 50)
  assert.deepEqual(Object.fromEntries(ids.map((id) => [id, got.get(id)])), Object.fromEntries(ids.map((id) => [id, fromHistory(id)])))
  assert.deepEqual(ids.filter((id) => !got.has(id)), ['never', 'long-out', 'no-history'])
  // More documents than one statement takes.
  const many = [...Array.from({ length: 1200 }, (_, i) => `none-${i}`), 'both']
  assert.deepEqual([...app.store.lastRevisionOf(ds(), many, KINDS, 50)], [['both', fromHistory('both')]])
  assert.equal(app.store.lastRevisionOf(ds(), [], KINDS, 50).size, 0)
})

test('the overview of a type and of one document give every cell its edit time, in a few reads of the history', async () => {
  const set = await call('PATCH', `/v1/projects/${pid}/i18n`, { body: { i18n: { languages: [{ id: 'en', title: 'English' }, { id: 'sk', title: 'Slovak' }], defaultLanguage: 'en' } } })
  assert.ok(set.status < 300, set.text)
  const deployed = await call('POST', `/v1/projects/${pid}/schema/deploy`, { body: { schema: { types: [{ name: 'page', type: 'document', i18n: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(deployed.status, 200, deployed.text)
  const docs = Array.from({ length: 30 }, (_, i) => ({ create: { _id: `s${i}`, _type: 'page', _lang: 'en', title: `S${i}` } }))
  const translated = Array.from({ length: 10 }, (_, i) => ({ create: { _id: `t${i}`, _type: 'page', _lang: 'sk', _translationOf: `s${i}`, title: `T${i}` } }))
  const w = await call('POST', `/p/${pid}/v1/data/mutate/production`, { body: { mutations: [...docs, ...translated] } })
  assert.equal(w.status, 200, w.text)
  let reads = 0
  const { history, lastRevisionOf } = app.store
  app.store.history = function (this: any, ...a: any[]) { reads++; return (history as any).apply(this, a) } as never
  app.store.lastRevisionOf = function (this: any, ...a: any[]) { reads++; return (lastRevisionOf as any).apply(this, a) } as never
  const r = await call('GET', `/p/${pid}/v1/data/translations/production?type=page`)
  delete (app.store as any).history; delete (app.store as any).lastRevisionOf
  assert.equal(r.status, 200, r.text)
  assert.ok(reads <= 2, `${reads} reads`)
  const cells = r.json.types.flatMap((t: any) => t.groups).flatMap((g: any) => Object.values(g.translations)).filter(Boolean) as { id: string; editedAt: string }[]
  assert.equal(cells.length, 40)
  for (const c of cells) assert.equal(c.editedAt, fromHistory(c.id), c.id)
})
