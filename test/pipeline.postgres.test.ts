// WS-B (0.11): the Postgres adapter's locks and round trips. Postgres only (npm run test:pg).
//  - TES-282: the write lock and the migration lock are keyed by the schema: instances in different schemas of one
//    database do not wait for each other; two connections on the same schema still do.
//  - TES-285: BEGIN (with its write lock) and queued write batches ride with the transaction's next statement that
//    needs an answer, so a content commit is one round trip; failures still abort the whole transaction.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { PgDatabase, openPostgres } from '../src/store/postgres/db.ts'
import { tx, runQueued } from '../src/store/sqlite/db.ts'
import { AdminStore } from '../src/store/sqlite/admin-store.ts'
import { SqliteContentStore } from '../src/store/sqlite/content-store.ts'
import type { PreparedWrite } from '../src/store/types.ts'
import type { Doc } from '../src/query/index.ts'
import { PG_URL as PG, POSTGRES_ONLY } from './engines.ts'

const skip = POSTGRES_ONLY
const tag = `${process.pid}_${Math.random().toString(36).slice(2, 7)}`
const open: PgDatabase[] = []
const db = (schema: string, opts: ConstructorParameters<typeof PgDatabase>[1] = {}) => { const d = new PgDatabase(PG!, { schema, ...opts }); open.push(d); return d }
const quick = { statementMs: 0, lockMs: 300, idleInTxMs: 0 }
const schemas = new Set<string>()
after(() => {
  if (!PG) return
  const admin = new PgDatabase(PG)
  for (const s of schemas) { try { admin.exec(`DROP SCHEMA IF EXISTS "${s}" CASCADE`) } catch { /* best effort */ } }
  admin.close()
  for (const d of open) d.close()
})
const schema = (name: string) => { const s = `b_${name}_${tag}`; schemas.add(s); return s }

test('TES-282: the write lock is per schema: another schema does not wait, the same schema does', { skip }, () => {
  const [sa, sb] = [schema('lock_a'), schema('lock_b')]
  const a = db(sa), a2 = db(sa, { timeouts: quick }), b = db(sb, { timeouts: quick })
  a.exec('BEGIN IMMEDIATE'); a.prepare('SELECT 1 AS one').get() // holds the write lock of schema a
  try {
    const t0 = performance.now()
    b.exec('BEGIN IMMEDIATE'); b.prepare('SELECT 1 AS one').get(); b.exec('COMMIT')
    assert.ok(performance.now() - t0 < 250, 'a writer in another schema does not wait')
    a2.exec('BEGIN IMMEDIATE')
    assert.throws(() => a2.prepare('SELECT 1 AS one').get(), (e: any) => e.code === 'PG_55P03', 'a writer in the same schema waits (lock timeout)')
    a2.exec('ROLLBACK')
  } finally { a.exec('ROLLBACK') }
  // The two-int form: a client that uses the old one-bigint key no longer blocks Separe.
  const other = db(sb)
  other.exec('BEGIN'); other.prepare('SELECT pg_advisory_xact_lock(7413002) AS l').get()
  try {
    const t0 = performance.now()
    b.exec('BEGIN IMMEDIATE'); b.prepare('SELECT 1 AS one').get(); b.exec('COMMIT')
    assert.ok(performance.now() - t0 < 250)
  } finally { other.exec('ROLLBACK') }
})

test('TES-282: migrations of another schema do not wait for the migration lock of this one', { skip }, () => {
  const sa = schema('mig_a')
  const holder = db(sa)
  holder.exec('BEGIN'); holder.prepare(`SELECT pg_advisory_xact_lock(7413001, hashtext(current_schema())) AS l`).get()
  try {
    const t0 = performance.now()
    const fresh = openPostgres(PG!, { schema: schema('mig_b') }); open.push(fresh) // would wait forever on a database-wide key
    assert.ok(new AdminStore(fresh as never), 'migrated')
    assert.ok(performance.now() - t0 < 20_000)
  } finally { holder.exec('ROLLBACK') }
})

const doc = (id: string, extra: Record<string, unknown> = {}): Doc => ({ _id: id, _type: 'post', _rev: `r-${id}`, _createdAt: '2026-01-01T00:00:00Z', _updatedAt: '2026-01-01T00:00:00Z', ...extra }) as Doc
const write = (txId: string, upserts: Doc[], extra: Partial<PreparedWrite> = {}): PreparedWrite => ({
  transactionId: txId, author: 'usr_test', agent: { id: 'agent' } as never, upserts, deletes: [], validation: new Map(), mutations: [{ txId }], kinds: new Map(upserts.map((d) => [d._id, 'publish'])), schemaVersion: 1, ...extra,
})

test('TES-285: a content commit is one round trip; with pipelining off it is three', { skip }, () => {
  for (const pipeline of [true, false]) {
    const d = openPostgres(PG!, { schema: schema(`commit_${pipeline}`), pipeline }); open.push(d)
    const admin = new AdminStore(d as never)
    const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }] })
    const ds = admin.dataset(p.id, 'production')!
    const store = new SqliteContentStore(d as never)
    store.load(ds)
    const before = d.stats.roundTrips
    store.commit(ds, write(`t-${pipeline}`, [doc('a'), doc('b')]))
    assert.equal(d.stats.roundTrips - before, pipeline ? 1 : 3, `pipeline ${pipeline}`)
    assert.equal(d.isTransaction, false)
    const rows = d.prepare('SELECT id FROM documents WHERE dataset_id = ? ORDER BY id').all(ds.id) as { id: string }[]
    assert.deepEqual(rows.map((r) => r.id), ['a', 'b'])
  }
})

test('TES-285: a read inside the transaction sees the queued writes; params survive inlining', { skip }, () => {
  const d = db(schema('read'))
  d.exec('CREATE TABLE IF NOT EXISTS t (id TEXT PRIMARY KEY, n INTEGER, b BYTEA, j TEXT)')
  const before = d.stats.roundTrips
  const r = tx(d as never, () => {
    runQueued(d as never, [['INSERT INTO t (id, n, b, j) VALUES (?, ?, ?, ?)', ['x', 42, Buffer.from([0, 1, 255]), `it's "quoted" $1 ?`]]])
    return d.prepare('SELECT id, n, b, j FROM t WHERE id = ? AND n = ?').get('x', 42) as { id: string; n: number; b: Buffer; j: string }
  })
  assert.equal(r.id, 'x'); assert.equal(r.n, 42); assert.deepEqual([...r.b], [0, 1, 255]); assert.equal(r.j, `it's "quoted" $1 ?`)
  assert.equal(d.stats.roundTrips - before, 2, 'BEGIN + write + read, then COMMIT')
})

test('TES-285: a failing queued write fails at COMMIT, rolls everything back, and the store restores memory', { skip }, () => {
  const d = db(schema('fail'))
  d.exec('CREATE TABLE IF NOT EXISTS u (id TEXT PRIMARY KEY)')
  d.prepare('INSERT INTO u (id) VALUES (?)').run('taken')
  assert.throws(() => tx(d as never, () => {
    runQueued(d as never, [['INSERT INTO u (id) VALUES (?)', ['new']], ['INSERT INTO u (id) VALUES (?)', ['taken']]])
  }), (e: any) => e.code === 'PG_23505')
  assert.equal(d.isTransaction, false)
  assert.deepEqual((d.prepare('SELECT id FROM u ORDER BY id').all() as { id: string }[]).map((r) => r.id), ['taken'], 'nothing of the transaction is written')
  // The connection is usable again (the aborted transaction was rolled back).
  tx(d as never, () => runQueued(d as never, [['INSERT INTO u (id) VALUES (?)', ['later']]]))
  assert.equal((d.prepare('SELECT count(*) AS n FROM u').get() as { n: number }).n, 2)

  // Through the content store: the outbox ran on the new state, the write failed at COMMIT, memory is restored.
  const s = openPostgres(PG!, { schema: schema('fail_store') }); open.push(s)
  const admin = new AdminStore(s as never)
  const p = admin.createProject({ name: 'P', datasets: [{ name: 'production', visibility: 'public' }] })
  const ds = admin.dataset(p.id, 'production')!
  const store = new SqliteContentStore(s as never)
  store.commit(ds, write('dup', [doc('a')]))
  const gen = store.generation(ds)
  let outboxSaw = false
  // The same transaction id again: the transactions row violates its primary key, which Postgres reports at COMMIT.
  assert.throws(() => store.commit(ds, write('dup', [doc('b')], { inTransaction: () => { outboxSaw = store.load(ds).has('b') } })), (e: any) => e.code === 'PG_23505')
  assert.ok(outboxSaw, 'the outbox saw the write in memory')
  assert.equal(store.load(ds).has('b'), false, 'memory restored')
  assert.notEqual(store.generation(ds), gen)
  assert.equal(s.prepare('SELECT 1 AS one FROM documents WHERE dataset_id = ? AND id = ?').get(ds.id, 'b'), undefined)
})

test('TES-285: a transaction rolled back before anything was sent costs no round trip', { skip }, () => {
  const d = db(schema('rb'))
  const before = d.stats.roundTrips
  d.exec('BEGIN IMMEDIATE')
  runQueued(d as never, [['SELECT 1', []]])
  d.exec('ROLLBACK')
  assert.equal(d.stats.roundTrips - before, 0)
  assert.equal(d.isTransaction, false)
})
