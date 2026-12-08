// TES-570: a very large commit (a restore of a whole dataset) runs in parts inside its one transaction: SQLite runs
// the statements as they are built, Postgres sends its queue in parts. This file pins that a commit in parts
//   - writes the same rows, revisions, Trash rows and transaction row as one in a single part (both engines);
//   - leaves the dataset as it was when it fails after some parts ran (building, in the database, in the outbox);
//   - is never half visible to another connection;
//   - tells the commit listeners what a commit in one part tells them (through replaceDataset, on the run's engine).
// The parts are forced small (STORE_LIMITS.commitStatements, PG_LIMITS.pendingBytes) instead of writing a large dataset.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import type { DatabaseSync } from 'node:sqlite'
import { mkdtempSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { engines, closeEngines, PG_URL, type Engine } from './engines.ts'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { PgDatabase, PG_LIMITS } from '../src/store/postgres/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore, STORE_LIMITS } from '../src/store/sqlite/content-store.ts'
import { loadConfig } from '../src/config.ts'
import { App } from '../src/server/context.ts'
import { replaceDataset } from '../src/dataops/core.ts'
import type { Dataset, PreparedWrite } from '../src/store/types.ts'
import type { Doc } from '../src/query/index.ts'

after(closeEngines)

const DEFAULTS = { statements: STORE_LIMITS.commitStatements, bytes: PG_LIMITS.pendingBytes }
/** Run `fn` with commits in parts of `statements` statements (Postgres: sent every `bytes` bytes). */
function withParts<T>(statements: number, bytes: number, fn: () => T): T {
  STORE_LIMITS.commitStatements = statements
  PG_LIMITS.pendingBytes = bytes
  try { return fn() } finally { STORE_LIMITS.commitStatements = DEFAULTS.statements; PG_LIMITS.pendingBytes = DEFAULTS.bytes }
}
const SINGLE = [1e9, 1e12] as const
const SMALL = [2, 1] as const

const doc = (id: string, n: number, extra: Record<string, unknown> = {}): Doc => ({
  _id: id, _type: 'post', _rev: `r-${id}-${n}`, _createdAt: '2026-01-01T00:00:00Z', _updatedAt: `2026-01-0${1 + (n % 8)}T00:00:00Z`,
  title: `Post ${id} ${n}`, body: 'x'.repeat(200 + n), ...extra,
}) as Doc
const write = (txId: string, upserts: Doc[], extra: Partial<PreparedWrite> = {}): PreparedWrite => ({
  transactionId: txId, author: 'usr_test', agent: null, upserts, deletes: [], validation: new Map(), mutations: [{ txId }],
  kinds: new Map(upserts.map((d) => [d._id, 'edit'])), schemaVersion: 3, previous: new Map(), ...extra,
})

interface Setup { db: DatabaseSync; store: SqliteContentStore; ds: Dataset; engine: Engine }
function setup(engine: Engine): Setup {
  const db = engine.open()
  const admin = new AdminStore(db)
  const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }] })
  const ds = admin.dataset(p.id, 'production')!
  return { db, store: new SqliteContentStore(db), ds, engine }
}

/** Everything a commit stores for the dataset, without the dataset id and the commit time. */
function dump({ db, ds }: Setup) {
  const rows = (sql: string) => (db.prepare(sql).all(ds.id) as Record<string, unknown>[]).map((r) => {
    const o: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(r)) if (k !== 'dataset_id' && k !== 'created_at' && k !== 'deleted_at') o[k] = v === null || typeof v === 'string' ? v : Number(v)
    return o
  })
  return {
    documents: rows('SELECT * FROM documents WHERE dataset_id = ? ORDER BY id'),
    revisions: rows('SELECT * FROM revisions WHERE dataset_id = ? ORDER BY document_id, rev'),
    transactions: rows('SELECT * FROM transactions WHERE dataset_id = ? ORDER BY id'),
    trash: rows('SELECT * FROM trash WHERE dataset_id = ? ORDER BY document_id'),
  }
}
const mirror = ({ store, ds }: Setup) => [...store.load(ds).entries()].map(([id, d]) => [id, d._rev]).sort()

/** A seed commit, then a large one: upserts of new and existing documents and drafts, deletes, Trash rows, issues, a coalesced edit. */
function scenario(s: Setup, parts: readonly [number, number]) {
  const { store, ds } = s
  const seed = Array.from({ length: 12 }, (_, i) => doc(`p${i}`, i))
  store.commit(ds, write('t-seed', seed, { kinds: new Map(seed.map((d) => [d._id, 'publish'])) }))
  store.commit(ds, write('t-edit', [doc('drafts.p0', 1)])) // coalesced by the next edit of drafts.p0 (same author, within a minute)
  const upserts = [...Array.from({ length: 30 }, (_, i) => doc(`n${i}`, i)), ...seed.slice(4).map((d, i) => doc(d._id, i + 50)), doc('drafts.p0', 2), doc('drafts.n1', 3)]
  const deletes = ['p0', 'p1', 'p2']
  const validation = new Map([['n3', { valid: false, errors: [{ path: 'title', message: 'Required', code: 'required' }], warnings: [] }]]) as unknown as PreparedWrite['validation']
  const trash = deletes.map((id) => ({ id, type: 'post', title: `Post ${id}`, published: store.load(ds).get(id) ?? null, draft: null }))
  const seen: { inside: number; rows: number }[] = []
  const w = write('t-big', upserts, {
    deletes, validation, trash, previous: new Map([...upserts, ...deletes.map((id) => ({ _id: id }))].map((d) => [d._id, store.load(ds).get(d._id) ?? null])),
    inTransaction: () => { seen.push({ inside: store.load(ds).size, rows: Number((s.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE dataset_id = ?').get(ds.id) as { n: number }).n) }) },
  })
  const pg = s.db as unknown as PgDatabase
  const before = s.engine.name === 'postgres' ? pg.stats.roundTrips : 0
  withParts(parts[0], parts[1], () => store.commit(ds, w))
  return { seen, roundTrips: s.engine.name === 'postgres' ? pg.stats.roundTrips - before : 0 }
}

for (const engine of engines()) {
  test(`TES-570 (${engine.name}): a commit in parts stores what a commit in one part stores`, { skip: engine.skip }, () => {
    const one = setup(engine), parts = setup(engine)
    const a = scenario(one, SINGLE)
    const b = scenario(parts, SMALL)
    assert.deepEqual(dump(parts), dump(one))
    assert.deepEqual(mirror(parts), mirror(one))
    assert.deepEqual(b.seen, a.seen, 'the outbox sees the whole write, in memory and in the database')
    assert.deepEqual(a.seen, [{ inside: 41, rows: 41 }])
    const d = dump(parts)
    assert.equal(d.revisions.filter((r) => r.document_id === 'drafts.p0').length, 1, 'the earlier edit was coalesced')
    assert.equal(d.trash.length, 3)
    assert.equal(d.documents.find((r) => r.id === 'n3')?.error_count, 1)
    if (engine.name === 'postgres') {
      assert.equal(a.roundTrips, 3, 'one part: the coalescing read (with BEGIN), the read of the outbox, COMMIT')
      assert.ok(b.roundTrips > 20, `in parts: ${b.roundTrips} round trips`)
    }
  })

  test(`TES-570 (${engine.name}): a commit that fails after some of its parts ran leaves the dataset as it was`, { skip: engine.skip }, () => {
    const s = setup(engine)
    const { store, ds } = s
    const seed = Array.from({ length: 10 }, (_, i) => doc(`p${i}`, i))
    store.commit(ds, write('t-seed', seed, { kinds: new Map(seed.map((d) => [d._id, 'publish'])) }))
    const stored = dump(s), held = mirror(s)
    const big = () => [...Array.from({ length: 40 }, (_, i) => doc(`n${i}`, i)), ...seed.map((d, i) => doc(d._id, i + 20))]
    const unchanged = (why: string) => {
      assert.deepEqual(dump(s), stored, why)
      assert.deepEqual(mirror(s), held, why)
      assert.equal(s.db.isTransaction, false, why)
    }
    withParts(...SMALL, () => {
      // While building: the last document cannot be written as JSON. On SQLite the parts before it already ran (the
      // transaction sees their rows); on Postgres a read would send them, the round trips of the first test show it.
      let ran = 0
      const bad = doc('bad', 1, { toJSON: () => { ran = Number((s.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE dataset_id = ?').get(ds.id) as { n: number }).n); throw new Error('cannot write bad') } })
      assert.throws(() => store.commit(ds, write('t-fail-build', [...big(), bad])), /cannot write bad/)
      if (engine.name === 'sqlite') assert.equal(ran, 50, 'the rows before it were written inside the transaction')
      unchanged('a failure while building')
      // In the database: the transaction row's id exists, the last statement of the commit.
      assert.throws(() => store.commit(ds, write('t-seed', big(), { deletes: ['p9'] })))
      unchanged('a failure of the last statement')
      // In the outbox, after every part ran.
      assert.throws(() => store.commit(ds, write('t-fail-outbox', big(), { inTransaction: () => { throw new Error('outbox down') } })), /outbox down/)
      unchanged('a failure in the outbox')
      // The connection is usable again.
      store.commit(ds, write('t-after', big()))
    })
    assert.equal(store.load(ds).size, 50)
    assert.equal(Number((s.db.prepare('SELECT COUNT(*) AS n FROM documents WHERE dataset_id = ?').get(ds.id) as { n: number }).n), 50)
  })

  test(`TES-570 (${engine.name}): another connection sees a commit in parts whole or not at all`, { skip: engine.skip }, () => {
    let s: Setup, reader: DatabaseSync
    if (engine.name === 'sqlite') {
      const file = join(mkdtempSync(join(tmpdir(), 'separe-parts-')), 'separe.db')
      const db = openDatabase(file)
      const admin = new AdminStore(db)
      const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }] })
      s = { db, store: new SqliteContentStore(db), ds: admin.dataset(p.id, 'production')!, engine }
      reader = openDatabase(file)
    } else {
      s = setup(engine)
      reader = new PgDatabase(PG_URL!, { schema: (s.db as unknown as PgDatabase).schema }) as unknown as DatabaseSync
    }
    try {
      const count = () => Number((reader.prepare('SELECT COUNT(*) AS n FROM documents WHERE dataset_id = ?').get(s.ds.id) as { n: number }).n)
      s.store.commit(s.ds, write('t-seed', [doc('p0', 0)]))
      const inside: number[] = []
      withParts(...SMALL, () => s.store.commit(s.ds, write('t-big', Array.from({ length: 30 }, (_, i) => doc(`n${i}`, i)), { inTransaction: () => { inside.push(count()) } })))
      assert.deepEqual(inside, [1], 'every part ran, nothing is visible before COMMIT')
      assert.equal(count(), 31)
    } finally { reader.close() }
  })
}

test('TES-570: a restore in parts tells the commit listeners what a restore in one part tells them', async () => {
  const SCHEMA = { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }, { name: 'body', type: 'text' }] }] }
  const run = (parts: readonly [number, number]) => {
    const app = new App(loadConfig({ dataDir: mkdtempSync(join(tmpdir(), 'separe-parts-app-')), publicUrl: 'http://cms.test' }))
    const project = app.admin.createProject({ name: 'Parts', datasets: [{ name: 'production', visibility: 'public' }] } as never)
    app.schemas.save(project.id, SCHEMA as never, { via: 'code', author: 'test', force: true })
    const ds = app.dataset(project, 'production')
    const heard: unknown[] = []
    const record = (name: string) => (ctx: { ds: Dataset }, w: PreparedWrite, events: { op: string; doc: Doc }[]) => heard.push({
      name, upserts: w.upserts.map((d) => [d._id, d.title]), deletes: w.deletes, kinds: [...w.kinds], events: events.map((e) => [e.op, e.doc._id]),
      previous: [...(w.previous ?? [])].map(([id, d]) => [id, d?.title ?? null]), mirror: app.store.load(ctx.ds).size,
    })
    app.content.listen({ name: 'probe-inside', drafts: true, quiet: true, inTransaction: true, run: record('inside') })
    app.content.listen({ name: 'probe-every', drafts: true, inTransaction: false, run: record('every') })
    app.content.listen({ name: 'probe-published', drafts: false, inTransaction: false, run: record('published') })
    const docs = (n: number, tag: string) => Array.from({ length: n }, (_, i) => ({ _id: i % 5 === 4 ? `drafts.post-${i}` : `post-${i}`, _type: 'post', title: `${tag} ${i}`, body: 'y'.repeat(300) }) as unknown as Doc)
    return withParts(...parts, () => {
      const first = replaceDataset(app, project, ds, docs(40, 'First'), { author: 'test', kind: 'restore', notify: true })
      const second = replaceDataset(app, project, ds, docs(25, 'Second'), { author: 'test', kind: 'restore', notify: true })
      const stored = (app.store as SqliteContentStore).db.prepare('SELECT COUNT(*) AS n FROM revisions WHERE dataset_id = ?').get(ds.id) as { n: number }
      return { first, second, heard, revisions: Number(stored.n), mirror: [...app.store.load(ds).values()].map((d) => [d._id, d.title]).sort() }
    })
  }
  const one = run(SINGLE), parts = run(SMALL)
  assert.deepEqual(parts, one)
  assert.equal(one.heard.length, 6, 'three listeners, two restores')
  assert.deepEqual(one.first, { dataset: 'production', upserted: 40, deleted: 0, unchanged: 0 })
  assert.equal(one.second.deleted, 15)
})
