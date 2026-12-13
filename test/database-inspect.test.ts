// Server admin › Database & storage (2026-11-16): the read-only database statistics (src/store/inspect/, GET /v1/instance/database,
// MCP get_instance_status { part: "database" }). The SQLite measurement (dbstat and the estimate), sizes by area and table, the Postgres SQL
// (always) and a real Postgres run with SEPARE_TEST_PG_URL, and the permission denials. TES-642: no table browser, no
// row preview: the routes are gone (404) and the tool takes no table.
import { test, describe, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { areaOf } from '../src/store/inspect/areas.ts'
import { measureSqlite } from '../src/store/inspect/sqlite.ts'
import { exactCountsSql, pgTables, pgOverview, EXACT_ROWS_LIMIT, type PgQuery } from '../src/store/inspect/postgres.ts'
import { inspectOptions } from '../src/store/inspect/index.ts'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, PG_URL as PG, POSTGRES_ONLY, SQLITE_ONLY as sqliteOnly } from './engines.ts'
import { migrationNames, migrationsDir } from '../src/store/migrations.ts'

// TES-469: the suite also runs on Postgres (SEPARE_DATABASE_URL); these tests read the SQLite file itself.
const SQLITE_ONLY = sqliteOnly('dbstat sizes and sqlite_master DDL; Postgres: the "Postgres:" test below')
const tmp = mkdtempSync(join(tmpdir(), 'separe-dbinspect-'))
after(() => rmSync(tmp, { recursive: true, force: true }))

// ------------------------------------------------------------------------------------------------ areas

describe('areas', () => {
  test('areas from table names', () => {
    assert.equal(areaOf('main', 'documents'), 'content')
    assert.equal(areaOf('main', 'revisions'), 'history')
    assert.equal(areaOf('main', 'oauth_tokens'), 'identity')
    assert.equal(areaOf('main', 'organization_email'), 'email')
    assert.equal(areaOf('main', 'automation_runs'), 'automations')
    assert.equal(areaOf('main', 'form_idempotency'), 'forms')
    assert.equal(areaOf('main', 'plugin_kv'), 'plugins')
    assert.equal(areaOf('main', 'my_plugin_table'), 'other')
    assert.equal(areaOf('analytics', 'meta'), 'analytics')
    assert.equal(areaOf('firewall', 'meta'), 'firewall')
  })
})

// ------------------------------------------------------------------------------------------------ SQLite measuring

describe('SQLite measuring', () => {
  const file = join(tmp, 'm.db')
  const w = new DatabaseSync(file)
  w.exec(`CREATE TABLE a (id INTEGER PRIMARY KEY, t TEXT); CREATE INDEX a_t ON a(t);
    CREATE TABLE b (k TEXT PRIMARY KEY, v TEXT) WITHOUT ROWID; CREATE TABLE empty (x)`)
  w.exec('BEGIN')
  for (let i = 0; i < 3000; i++) w.prepare('INSERT INTO a (t) VALUES (?)').run(`row ${i} ${'y'.repeat(200)}`)
  for (let i = 0; i < 1500; i++) w.prepare('INSERT INTO b VALUES (?, ?)').run(`k${String(i).padStart(5, '0')}`, 'v'.repeat(100))
  w.exec('COMMIT')
  w.close()

  test('dbstat: exact rows (rowid and WITHOUT ROWID tables), data and index bytes per table', () => {
    const db = new DatabaseSync(file, { readOnly: true })
    const m = measureSqlite(db)
    db.close()
    assert.equal(m.sizeSource, 'dbstat')
    const t = Object.fromEntries(m.tables.map((x) => [x.name, x]))
    assert.equal(t.a.rows, 3000)
    assert.equal(t.b.rows, 1500)
    assert.equal(t.b.withoutRowid, true)
    assert.equal(t.empty.rows, 0)
    assert.ok(t.a.dataBytes > 600_000 && t.a.indexBytes > 600_000, JSON.stringify(t.a))
    assert.deepEqual(t.a.indexes.map((i) => i.name), ['a_t'])
    const used = (m.facts.pageCount - m.facts.freelistCount) * m.facts.pageSize
    const sum = m.tables.reduce((n, x) => n + x.dataBytes + x.indexBytes, 0)
    assert.ok(sum <= used && sum > used * 0.9, `${sum} of ${used}`)
  })

  test('without dbstat: exact rows, sizes estimated and scaled to the pages in use', () => {
    const db = new DatabaseSync(file, { readOnly: true })
    const m = measureSqlite(db, { dbstat: false })
    db.close()
    assert.equal(m.sizeSource, 'estimate')
    const t = Object.fromEntries(m.tables.map((x) => [x.name, x]))
    assert.equal(t.a.rows, 3000)
    assert.equal(t.b.rows, 1500)
    const used = (m.facts.pageCount - m.facts.freelistCount) * m.facts.pageSize
    const sum = m.tables.reduce((n, x) => n + x.dataBytes + x.indexBytes, 0)
    assert.ok(Math.abs(sum - used) < used * 0.01, `${sum} vs ${used}`)
    assert.ok(t.a.dataBytes > t.b.dataBytes, 'the larger table stays larger')
  })
})

// ------------------------------------------------------------------------------------------------ Postgres SQL (always)

describe('Postgres SQL', () => {
  test('exact counts: one quoted SELECT per table', () => {
    assert.equal(exactCountsSql(['a', 'b"c']), 'SELECT 0 AS i, COUNT(*) AS n FROM "a" UNION ALL SELECT 1 AS i, COUNT(*) AS n FROM "b""c"')
  })

  test('tables: exact counts for small tables in one round trip, the estimate for large ones', () => {
    const calls: string[] = []
    const q: PgQuery = (sql) => {
      calls.push(sql)
      if (sql.includes('FROM pg_class')) return [
        { name: 'documents', reltuples: '2500000', n_live_tup: '2400000', data_bytes: '900000000', index_bytes: '100000000', index_count: '4', last_analyze: null, last_autoanalyze: '2026-11-15T10:00:00Z' },
        { name: 'users', reltuples: '-1', n_live_tup: '3', data_bytes: '16384', index_bytes: '32768', index_count: '2' },
      ]
      if (sql.includes('UNION ALL') || sql.startsWith('SELECT 0 AS i')) return [{ i: 0, n: '3' }]
      return []
    }
    const t = Object.fromEntries(pgTables(q).map((x) => [x.name, x]))
    assert.deepEqual([t.documents.rows, t.documents.rowsExact], [2_500_000, false])
    assert.deepEqual([t.users.rows, t.users.rowsExact], [3, true])
    assert.equal(t.documents.lastAnalyze, '2026-11-15T10:00:00.000Z')
    assert.equal(calls.length, 2)
    assert.ok(2_500_000 > EXACT_ROWS_LIMIT)
  })

  test('tables: a table held exclusively (VACUUM FULL) is sized from the catalog and never counted', () => {
    const calls: string[] = []
    const q: PgQuery = (sql) => {
      calls.push(sql)
      if (sql.includes('FROM pg_locks')) return [
        { name: 'documents', reltuples: '40', n_live_tup: '40', locked: 1, data_bytes: '81920', index_bytes: '16384', index_count: '2' },
        { name: 'users', reltuples: '3', n_live_tup: '3', locked: 0, data_bytes: '16384', index_bytes: '32768', index_count: '2' },
      ]
      if (sql.includes('UNION ALL') || sql.startsWith('SELECT 0 AS i')) return [{ i: 0, n: '3' }]
      return []
    }
    const t = Object.fromEntries(pgTables(q).map((x) => [x.name, x]))
    assert.deepEqual([t.documents.rows, t.documents.rowsExact, t.documents.locked], [40, false, true])
    assert.deepEqual([t.users.rows, t.users.rowsExact, t.users.locked], [3, true, undefined])
    assert.ok(!calls[1].includes('"documents"'), 'COUNT(*) would wait for the lock')
    assert.match(calls[0], /CASE WHEN t\.is_locked THEN .*relpages/)
  })

  test('overview: cache hit ratio and connections from the statistics views', () => {
    const q: PgQuery = (sql) => sql.includes('version()') ? [{ server_version: '17.2', version_num: 170002, database: 'separe', user: 'app', schema: 'public', database_bytes: '1048576', uptime_seconds: '3600', max_connections: 100 }]
      : sql.includes('pg_stat_activity') ? [{ connections: '7', active: '1', idle_in_transaction: '0' }] : [{ blks_hit: '990', blks_read: '10' }]
    const o = pgOverview(q)
    assert.equal(o.cacheHitRatio, 0.99)
    assert.deepEqual(o.connections, { total: 7, active: 1, idleInTransaction: 0, max: 100 })
    assert.equal(o.databaseBytes, 1048576)
  })
})

// ------------------------------------------------------------------------------------------------ HTTP and MCP

describe('GET /v1/instance/database', () => {
  test('overview: engine, files, sizes by area and by table, largest first', { skip: SQLITE_ONLY }, async () => {
    const h = await securityHarness()
    try {
      const o = await h.call('GET', '/v1/instance/database')
      assert.equal(o.status, 200, o.text)
      assert.equal(o.json.engine, 'sqlite')
      assert.match(o.json.engineVersion, /^SQLite 3\./)
      const main = o.json.databases.find((d: any) => d.id === 'main')
      assert.equal(main.sqlite.journalMode, 'wal')
      assert.equal(main.sqlite.foreignKeys, true)
      assert.equal(main.sqlite.sizeSource, 'dbstat')
      assert.ok(main.files.some((f: any) => f.role === 'wal'))
      assert.equal(o.json.migrations.pending.length, 0)
      const files = migrationNames(migrationsDir('sqlite'))
      assert.deepEqual([o.json.migrations.applied, o.json.migrations.latest.number, o.json.migrations.latest.name], [files.length, Number(files.at(-1)!.split('_')[0]), files.at(-1)])
      assert.equal(o.json.totals.users.rows, 1)
      assert.ok(o.json.areas.length > 3 && Math.abs(o.json.areas.reduce((n: number, a: any) => n + a.share, 0) - 1) < 0.01)
      assert.equal(o.json.backups.integrity.status, 'unknown')
      assert.equal(o.headers.get('cache-control'), 'no-store')
      // TES-642: sizes by table in the overview, largest first; together they are the tables' bytes.
      const sizes = o.json.tables.map((x: any) => x.totalBytes)
      assert.ok(sizes.length > 50)
      assert.deepEqual(sizes, [...sizes].sort((a: number, b: number) => b - a), 'largest first')
      assert.equal(sizes.reduce((n: number, b: number) => n + b, 0), o.json.bytes.tables)
      const users = o.json.tables.find((x: any) => x.name === 'users')
      assert.deepEqual([users.database, users.area, users.rows, users.rowsExact], ['main', 'identity', 1, true])
      assert.equal(o.json.sizeSource.main, 'dbstat')
      // No row leaves the server: the overview names tables, never their contents.
      assert.ok(!o.text.includes(h.owner.csrf))
    } finally { h.cleanup() }
  })

  test('TES-642: the table browser and the row preview are gone', async () => {
    const h = await securityHarness()
    try {
      for (const p of ['/v1/instance/database/tables', '/v1/instance/database/tables/users', '/v1/instance/database/tables/meta?database=analytics']) {
        assert.equal((await h.call('GET', p)).status, 404, p)
      }
    } finally { h.cleanup() }
  })

  test('the estimate when dbstat is missing is reported as such', { skip: SQLITE_ONLY }, async () => {
    const h = await securityHarness()
    inspectOptions.dbstat = false
    try {
      const o = await h.call('GET', '/v1/instance/database')
      assert.equal(o.json.sizeSource.main, 'estimate')
      assert.equal(o.json.databases[0].sqlite.sizeSource, 'estimate')
    } finally { inspectOptions.dbstat = undefined; h.cleanup() }
  })

  test('denied to anonymous callers, project tokens, project members and non-admin agents; MCP for instance admins only', async () => {
    const h = await securityHarness()
    try {
      const paths = ['/v1/instance/database', '/v1/instance/database/maintenance']
      const projectAdmin = await h.token(['admin'])
      const member = await h.member('db-member@sec.test', 'admin')
      const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'member agent' } })).json.secret as string
      for (const p of paths) {
        assert.equal((await h.call('GET', p, { anonymous: true })).status, 401, p)
        assert.ok([401, 403].includes((await h.call('GET', p, { token: projectAdmin })).status), `${p}: project token`)
        assert.equal((await h.call('GET', p, { cookie: member.cookie, csrf: member.csrf })).status, 403, `${p}: member`)
        if (memberPat) assert.ok([401, 403].includes((await h.call('GET', p, { token: memberPat })).status), `${p}: member agent`)
      }
      const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'db agent' } })).json.secret as string
      const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: 1, method, params } })).json
      const list = (await rpc(pat, 'tools/list')).result.tools
      assert.ok(!list.some((t: any) => t.name === 'get_instance_database'), 'FAM-7: get_instance_status { part: "database" }')
      const tool = list.find((t: any) => t.name === 'get_instance_status')
      assert.deepEqual([tool.annotations.readOnlyHint, tool.annotations.destructiveHint, tool.annotations.idempotentHint], [true, false, true])
      const all = await rpc(pat, 'tools/call', { name: 'get_instance_status', arguments: { part: 'database' } })
      assert.ok(!all.result.isError, JSON.stringify(all.result))
      const body = JSON.parse(all.result.content[0].text).database
      assert.equal(body.engine, ENGINE)
      assert.ok(body.tables.some((t: any) => t.name === 'users' && t.area === 'identity'))
      assert.ok(!('preview' in body.tables[0]) && !('columns' in body.tables[0]))
      for (const t of [projectAdmin, ...(memberPat ? [memberPat] : [])]) {
        assert.ok(!(await rpc(t, 'tools/list')).result?.tools?.some((x: any) => x.name === 'get_instance_status'))
        const denied = await rpc(t, 'tools/call', { name: 'get_instance_status', arguments: { part: 'database' } })
        assert.ok(denied.error || denied.result?.isError)
      }
    } finally { h.cleanup() }
  })
})

// ------------------------------------------------------------------------------------------------ Postgres (SEPARE_TEST_PG_URL)

test('Postgres: the overview and sizes by table through the server\'s connection', { skip: POSTGRES_ONLY }, async () => {
  const h = await securityHarness({ databaseUrl: PG, databaseSchema: 'dbinspect_*' })
  try {
    const o = await h.call('GET', '/v1/instance/database')
    assert.equal(o.status, 200, o.text)
    assert.equal(o.json.engine, 'postgres')
    assert.match(o.json.engineVersion, /^PostgreSQL \d+/)
    // The password never appears: as part of the URL, and anywhere at all unless it is also the user or database name
    // (the documented test database is separe:separe@…/separe).
    const pgUrl = new URL(PG!)
    assert.ok(!o.text.includes(`:${pgUrl.password || '\u0000'}@`), 'no password in the URL')
    if (pgUrl.password && pgUrl.password !== pgUrl.username && pgUrl.password !== pgUrl.pathname.slice(1)) assert.ok(!o.text.includes(pgUrl.password), 'no password')
    assert.match(o.json.location.url, pgUrl.password ? /:\*\*\*@/ : /^postgres/)
    assert.equal(o.json.location.passwordSet, !!new URL(PG!).password)
    assert.ok(o.json.postgres.connections.total >= 1)
    assert.ok(o.json.databases[0].tables > 50)
    assert.equal(o.json.migrations.pending.length, 0)
    assert.ok(o.json.tables.some((x: any) => x.name === 'users' && x.rowsExact && x.rows === 1))
    assert.equal(o.json.sizeSource.main, 'postgres')
    assert.ok(!o.text.includes(h.owner.csrf))
  } finally {
    try { const pg = h.app.admin.db as unknown as { schema?: string; exec(sql: string): void; close(): void }; if (pg.schema) pg.exec(`DROP SCHEMA IF EXISTS "${pg.schema}" CASCADE`); pg.close() } catch { /* closed */ }
    h.cleanup()
  }
})
