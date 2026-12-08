// WS-Y (0.6 security audit): the Postgres adapter. Postgres only (npm run test:pg; a scratch database the test
// may create roles and schemas in), e.g. postgres://separe:…@127.0.0.1:5472/separe.
//  - Y-03: a connection lost inside a transaction must not let the rest of it commit on a new connection.
//  - Y-06: a call that timed out must not hand its late reply to the next call.
//  - Y-07: statement timeout on the server; search_path pinned (no "$user" schema hijacking); passwords redacted.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { PgDatabase, openPostgres, redactUrl } from '../src/store/postgres/db.ts'
import { postgresBasics } from '../src/setup/doctor.ts'
import { PG_URL as PG, POSTGRES_ONLY } from './engines.ts'

const skip = POSTGRES_ONLY
const schema = `y_sec_${process.pid}`
const open: PgDatabase[] = []
const db = (opts: ConstructorParameters<typeof PgDatabase>[1] = {}, url = PG!) => { const d = new PgDatabase(url, { schema, ...opts }); open.push(d); return d }
after(() => {
  if (!PG) return
  try { const d = db(); d.exec(`DROP SCHEMA IF EXISTS ${schema} CASCADE`) } catch { /* best effort */ }
  for (const d of open) d.close()
})

test('Y-03: a connection lost inside a transaction fails the transaction instead of committing the rest', { skip }, async () => {
  const a = db()
  const admin = db()
  a.exec('DROP TABLE IF EXISTS loss; CREATE TABLE loss (id TEXT PRIMARY KEY)')
  const pid = (a.prepare('SELECT pg_backend_pid() AS pid').get() as { pid: number }).pid
  a.exec('BEGIN IMMEDIATE')
  a.prepare('INSERT INTO loss (id) VALUES (?)').run('one')
  admin.prepare('SELECT pg_terminate_backend(?)').get(pid)
  await new Promise((r) => setTimeout(r, 300)) // the worker notices the closed socket while idle
  assert.throws(() => a.prepare('INSERT INTO loss (id) VALUES (?)').run('two'), (e: any) => e.code === 'database_connection_lost')
  assert.throws(() => a.exec('COMMIT'), (e: any) => e.code === 'database_connection_lost', 'COMMIT must not pretend to succeed')
  a.exec('ROLLBACK')
  assert.deepEqual(admin.prepare('SELECT id FROM loss').all(), [], 'nothing of the transaction is written')
  // The adapter recovers: a new connection, the same schema.
  a.prepare('INSERT INTO loss (id) VALUES (?)').run('three')
  assert.deepEqual(admin.prepare('SELECT id FROM loss').all(), [{ id: 'three' }])
})

test('Y-03: the same through the stores\' tx() helper: an error and no partial rows', { skip }, async () => {
  const { tx } = await import('../src/store/sqlite/db.ts')
  const a = db()
  const admin = db()
  a.exec('DROP TABLE IF EXISTS loss2; CREATE TABLE loss2 (id TEXT PRIMARY KEY)')
  const pid = (a.prepare('SELECT pg_backend_pid() AS pid').get() as { pid: number }).pid
  let killed = false
  const write = () => tx(a as never, () => {
    a.prepare('INSERT INTO loss2 (id) VALUES (?)').run('a')
    if (!killed) { killed = true; admin.prepare('SELECT pg_terminate_backend(?)').get(pid); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 300) }
    a.prepare('INSERT INTO loss2 (id) VALUES (?)').run('b')
  })
  assert.throws(write, (e: any) => e.code === 'database_connection_lost')
  assert.deepEqual(admin.prepare('SELECT id FROM loss2').all(), [])
  write()
  assert.deepEqual(admin.prepare('SELECT id FROM loss2 ORDER BY id').all(), [{ id: 'a' }, { id: 'b' }])
})

test('Y-06: a timed-out call never answers the next one', { skip }, () => {
  const a = db({ timeoutMs: 300 })
  assert.throws(() => a.prepare('SELECT pg_sleep(0.8) AS slept').get(), /timed out/)
  // The worker is still busy with the sleep; the next call waits for its own reply, not the sleep's.
  a.worker.timeoutMs = 10_000
  assert.deepEqual(a.prepare('SELECT 42 AS answer').get(), { answer: 42 })
  assert.deepEqual(a.prepare('SELECT 43 AS answer').get(), { answer: 43 })
})

test('Y-07: Postgres cancels long statements (statement_timeout) before the bridge gives up', { skip }, () => {
  const a = db({ timeouts: { statementMs: 200, lockMs: 200, idleInTxMs: 1000 } })
  assert.throws(() => a.prepare('SELECT pg_sleep(2)').get(), (e: any) => e.code === 'PG_57014')
  assert.deepEqual(a.prepare('SELECT 1 AS one').get(), { one: 1 })
  // Defaults are on.
  const b = db()
  assert.equal((b.prepare('SHOW statement_timeout').get() as { statement_timeout: string }).statement_timeout, '30s')
  assert.equal((b.prepare('SHOW idle_in_transaction_session_timeout').get() as Record<string, string>).idle_in_transaction_session_timeout, '1min')
})

test('Y-07: without SEPARE_DATABASE_SCHEMA the search_path is pinned to public ("$user" schemas cannot shadow tables)', { skip }, () => {
  const role = `y_sec_role_${process.pid}`
  const admin = db()
  admin.exec(`DROP SCHEMA IF EXISTS ${role} CASCADE; DROP ROLE IF EXISTS ${role}; CREATE ROLE ${role} LOGIN PASSWORD 'y-sec-pass'; CREATE SCHEMA ${role} AUTHORIZATION ${role}`)
  try {
    const u = new URL(PG!)
    u.username = role
    u.password = 'y-sec-pass'
    const d = new PgDatabase(u.toString())
    try {
      // Unpinned, "$user" (the schema named like the role, which another database user may have created) comes first.
      assert.equal((d.prepare('SELECT current_schema() AS s').get() as { s: string }).s, 'public')
      assert.equal((d.prepare('SHOW search_path').get() as { search_path: string }).search_path, 'public')
    } finally { d.close() }
  } finally { admin.exec(`DROP SCHEMA IF EXISTS ${role} CASCADE; DROP ROLE IF EXISTS ${role}`) }
})

test('TES-507: a least-privilege role that owns only its schema connects, migrates and writes; nothing else is granted', { skip }, () => {
  const role = `y_lp_role_${process.pid}`, own = `y_lp_schema_${process.pid}`
  const admin = db()
  const drop = `DROP SCHEMA IF EXISTS ${own} CASCADE; DROP SCHEMA IF EXISTS ${own}_other CASCADE; DROP ROLE IF EXISTS ${role}`
  // The role of the hardening guide (docs/self-hosting/storage.md#postgres-role): no superuser, no CREATE on the database.
  admin.exec(`${drop}; CREATE ROLE ${role} LOGIN PASSWORD 'y-lp-pass' NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION; CREATE SCHEMA ${own} AUTHORIZATION ${role}`)
  try {
    const u = new URL(PG!)
    u.username = role
    u.password = 'y-lp-pass'
    // Before 0.63 this failed with "permission denied for database": CREATE SCHEMA IF NOT EXISTS ran on every connection.
    const d = openPostgres(u.toString(), { schema: own })
    try {
      const native = (sql: string) => d.worker.call<{ rows: Record<string, unknown>[] }>('query', [sql, []]).rows
      const basics = postgresBasics(native)
      assert.deepEqual([basics.user, basics.superuser, basics.canCreate, basics.canCreateTables], [role, false, false, true])
      assert.ok(Number(native(`SELECT COUNT(*) AS n FROM pg_tables WHERE schemaname = '${own}'`)[0].n) > 80, 'the migrations ran in the role\'s schema')
      d.prepare("INSERT INTO meta (key, value) VALUES ('lp', 'works')").run()
      assert.equal((d.prepare("SELECT value FROM meta WHERE key = 'lp'").get() as { value: string }).value, 'works')
      // Outside its schema the role can do nothing.
      // Postgres 14 still lets every role create tables in `public` (the guide revokes that); 15 and newer do not.
      if (basics.num >= 150000) assert.throws(() => d.worker.call('exec', ['CREATE TABLE public.y_lp_intruder (a int)']), /permission denied/)
      assert.throws(() => d.worker.call('exec', [`CREATE SCHEMA ${own}_other`]), /permission denied/)
      // An extension no server creates (TES-432: the search engine creates pg_trgm in public when it may).
      assert.throws(() => d.worker.call('exec', ['CREATE EXTENSION hstore']), /permission denied|no schema has been selected|must be/)
    } finally { d.close() }
    // A schema that does not exist cannot be created by this role: a clear error, not a hang.
    assert.throws(() => new PgDatabase(u.toString(), { schema: `${own}_other` }), (e: any) => e.code === 'database_unavailable' && /permission denied/.test(e.message) && !e.message.includes('y-lp-pass'))
  } finally { admin.exec(drop) }
})

test('TES-507: U+0000 in a text value is removed on every path (one statement, a batch, a queued write, a deferred write)', { skip }, () => {
  const d = db()
  d.exec('DROP TABLE IF EXISTS nul; CREATE TABLE nul (id TEXT PRIMARY KEY, v TEXT)')
  const NUL = 'a\u0000b\u0000'
  d.prepare('INSERT INTO nul (id, v) VALUES (?, ?)').run('one', NUL)
  d.batch([['INSERT INTO nul (id, v) VALUES (?, ?)', ['batch-1', NUL]], ['INSERT INTO nul (id, v) VALUES (?, ?)', ['batch-2', `it's ${NUL}`]]])
  d.exec('BEGIN')
  d.queue([['INSERT INTO nul (id, v) VALUES (?, ?)', ['queued', NUL]]])
  d.exec('COMMIT')
  d.defer('INSERT INTO nul (id, v) VALUES (?, ?)', ['deferred', NUL])
  d.flush()
  const rows = Object.fromEntries((d.prepare('SELECT id, v FROM nul').all() as { id: string; v: string }[]).map((r) => [r.id, r.v]))
  assert.deepEqual(rows, { one: 'ab', 'batch-1': 'ab', 'batch-2': "it's ab", queued: 'ab', deferred: 'ab' })
  // TES-509: a search for a value with the character does not fail, and finds nothing (no stored text holds it).
  assert.equal(Number((d.prepare("SELECT COUNT(*) AS n FROM nul WHERE v LIKE ? ESCAPE '\\'").get(`%${NUL}%`) as { n: number }).n), 0)
  d.exec('DROP TABLE nul')
})

test('TES-509: a lookup with U+0000 does not match the value without it (ids, emails), on every path', { skip }, () => {
  const d = db()
  d.exec('DROP TABLE IF EXISTS nul2; CREATE TABLE nul2 (id TEXT PRIMARY KEY, email TEXT, v TEXT)')
  d.prepare('INSERT INTO nul2 (id, email, v) VALUES (?, ?, ?)').run('ab', 'ab@x.test', 'kept')
  const n = (sql: string, ...p: unknown[]) => Number((d.prepare(sql).get(...p) as { n: number }).n)
  assert.equal(n('SELECT COUNT(*) AS n FROM nul2 WHERE id = ?', 'a\u0000b'), 0, 'an id')
  assert.equal(n('SELECT COUNT(*) AS n FROM nul2 WHERE lower(email) = lower(?)', 'a\u0000b@x.test'), 0, 'an email')
  assert.equal(n('SELECT COUNT(*) AS n FROM nul2 WHERE id IN (?, ?)', 'a\u0000b', 'zz'), 0, 'an IN list')
  assert.equal(n('SELECT COUNT(*) AS n FROM nul2 WHERE id = ?', 'ab'), 1, 'the plain value still matches')
  // An update or delete by such an id changes nothing; the value it stores is still stripped.
  assert.equal(Number(d.prepare('UPDATE nul2 SET v = ? WHERE id = ?').run('changed', 'a\u0000b').changes), 0)
  assert.equal(Number(d.prepare('DELETE FROM nul2 WHERE id = ?').run('a\u0000b').changes), 0)
  d.batch([['UPDATE nul2 SET v = ? WHERE id = ?', ['batched', 'a\u0000b']], ['UPDATE nul2 SET v = ? WHERE id = ?', ['x\u0000y', 'ab']]])
  d.exec('BEGIN')
  d.queue([['DELETE FROM nul2 WHERE id = ?', ['a\u0000b']]])
  d.exec('COMMIT')
  d.defer('DELETE FROM nul2 WHERE email = ?', ['a\u0000b@x.test'])
  d.flush()
  assert.deepEqual(d.prepare('SELECT id, email, v FROM nul2').all(), [{ id: 'ab', email: 'ab@x.test', v: 'xy' }])
  // An upsert keyed by such an id stores the stripped value (a value it stores, not one it compares with).
  d.prepare('INSERT INTO nul2 (id, email, v) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET v = excluded.v').run('c\u0000d', 'cd@x.test', 'new')
  assert.equal(n('SELECT COUNT(*) AS n FROM nul2 WHERE id = ?', 'cd'), 1)
  d.exec('DROP TABLE nul2')
})

test('redactUrl hides passwords in the URL and in its parameters', () => {
  const r = redactUrl('postgres://u:secret1@db:5432/x?sslmode=verify-full&password=secret2&sslpassword=secret3')
  assert.doesNotMatch(r, /secret/)
  assert.match(r, /sslmode=verify-full/)
})
