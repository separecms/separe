// TES-460 (review of feat/db-maintenance): the findings and test gaps of the independent review, on the engine of the
// run (`npm test`: SQLite; `npm run test:pg`: Postgres). Lease lifetime (a holder alive past its expiry, a dead holder,
// recovery at start), the temporary folder SQLite really uses, server backups and restores against maintenance,
// the stored history size, the `ops` view without paths, MCP for organization-scoped and non-admin agent tokens and
// call_api, the worker's error path, and on Postgres: tables skipped for privileges, the leftovers
// of a failed REINDEX CONCURRENTLY, invalid indexes, the poll during an exclusive lock and a second schema.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { hostname } from 'node:os'
import { mkdtempSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { DatabaseSync } from 'node:sqlite'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { RunStore } from '../src/backups/store.ts'
import { acquireLease, leaseOf, releaseLease, recoverMaintenance, runSqliteWorker, sqliteTempDir, startMaintenance, targetFacts, KEEP_MESSAGES } from '../src/store/maintenance/index.ts'
import { pgDriver, runPostgresAction } from '../src/store/maintenance/postgres.ts'
import type { PgDatabase } from '../src/store/postgres/db.ts'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, PG_URL } from './engines.ts'

const h = await securityHarness()
const analyticsFile = join(h.dir, 'analytics.db')
new AnalyticsStore(analyticsFile).close()
after(() => h.cleanup())
const OWNER_PASSWORD = 'owner-password-1'
const M = '/v1/instance/database/maintenance'
const run = (body: Record<string, unknown>, opts: Parameters<typeof h.call>[2] = {}) => h.call('POST', M, { ...opts, body })
const PG_MAIN = ENGINE === 'postgres' ? (PG_URL ? false : 'needs SEPARE_TEST_PG_URL') : 'the main database is SQLite in this run'

/** A process that lives until killed, for a holder on this host. */
function sleeper() {
  const p = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
  return { pid: p.pid!, kill: () => new Promise<void>((ok) => { p.once('exit', () => ok()); p.kill('SIGKILL') }) }
}
const RUNNING = 'database.maintenance.running'

// ------------------------------------------------------------------------------------------------ finding 6: the lease

test('a holder on this host whose process lives keeps the lock past its expiry; the run is never shown as interrupted', async () => {
  const s = sleeper()
  const holder = `${hostname()}:${s.pid}:dbm_long`
  try {
    assert.ok(acquireLease(h.app, holder, 1, Date.now() - 60_000), 'taken with an expiry in the past (a long VACUUM that could not renew)')
    h.app.admin.settings.set(RUNNING, { id: 'dbm_long', database: 'analytics', engine: 'sqlite', action: 'vacuum', title: 'Vacuum (full)', status: 'running', startedAt: new Date(Date.now() - 600_000).toISOString(),
      finishedAt: null, ms: null, estimateSeconds: 10, by: { kind: 'system', id: 'cli', label: 'cli' }, via: 'cli', holder, bytesBefore: 1, bytesAfter: null })
    assert.equal(leaseOf(h.app)?.holder, holder)
    assert.equal(leaseOf(h.app)?.expired, true)
    const r = await run({ action: 'quick-check', database: 'analytics', confirm: true })
    assert.deepEqual([r.status, r.json.error.code], [409, 'maintenance_busy'])
    const view = (await h.call('GET', M)).json
    assert.equal(view.running.id, 'dbm_long')
    assert.ok(!view.recent.some((x: any) => x.id === 'dbm_long'), 'not interrupted while its process lives')
    // A second look gives the same start (no made-up times).
    assert.equal((await h.call('GET', M)).json.running.startedAt, view.running.startedAt)
    // Server backups and restores wait for it (finding 7).
    const backup = await h.call('POST', '/v1/instance/backups/run', { body: {} })
    assert.deepEqual([backup.status, backup.json.error.code], [409, 'maintenance_busy'], backup.text)
    const restore = await h.call('POST', '/v1/instance/backups/archives/bkr_none/restore', { body: { confirm: 'cms.test', currentPassword: OWNER_PASSWORD } })
    assert.deepEqual([restore.status, restore.json.error.code], [409, 'maintenance_busy'], restore.text)
  } finally { await s.kill() }
  // The process is gone: the lock is free at once (its expiry would have been hours away), the run is interrupted.
  assert.equal(leaseOf(h.app), null)
  const view = (await h.call('GET', M)).json
  assert.equal(view.running, null)
  assert.equal(view.recent[0].id, 'dbm_long')
  assert.equal(view.recent[0].status, 'interrupted')
  // Server start cleans up what the dead process left.
  const rec = recoverMaintenance(h.app)
  assert.equal(rec.lease, holder)
  assert.equal(rec.interrupted, 'dbm_long')
  assert.equal(h.app.admin.settings.get(RUNNING), undefined)
  const ok = await run({ action: 'quick-check', database: 'analytics', confirm: true, wait: 30 })
  assert.equal(ok.json.run?.status, 'ok', ok.text)
})

test('a holder with a dead pid and an expiry hours away does not hold the lock', async () => {
  const s = sleeper()
  const pid = s.pid
  await s.kill()
  assert.ok(acquireLease(h.app, `${hostname()}:${pid}:dbm_dead`, 6 * 3600e3))
  assert.equal(leaseOf(h.app), null)
  assert.equal((await run({ action: 'quick-check', database: 'analytics', confirm: true, wait: 30 })).json.run?.status, 'ok')
})

// ------------------------------------------------------------------------------------------------ finding 7: restores and backups

test('a pending restore refuses maintenance (the CLI too); a running server backup refuses the heavy actions', async () => {
  const pending = join(h.dir, 'restore-pending.json')
  writeFileSync(pending, JSON.stringify({ restoreId: 'rst_x', mode: 'next-start', archive: 'bkr_x' }))
  try {
    const r = await run({ action: 'quick-check', database: 'analytics', confirm: true })
    assert.deepEqual([r.status, r.json.error.code, r.json.error.details.reason], [409, 'maintenance_busy', 'restore_pending'])
    await assert.rejects(startMaintenance(h.app, { action: 'quick-check', database: 'analytics' }, { actor: { kind: 'system', id: 'cli', label: 'cli' }, via: 'cli' }), /restore/)
  } finally { rmSync(pending, { force: true }) }
  const runs = new RunStore(h.app.admin.db)
  const b = runs.start({ kind: 'server', source: 'manual', details: { heartbeatAt: new Date().toISOString() } })
  try {
    const heavy = await run({ action: 'reindex', database: 'analytics', dryRun: true })
    assert.ok(heavy.json.problems.some((p: any) => p.code === 'maintenance_busy' && p.details.reason === 'backup'), heavy.text)
    assert.equal((await run({ action: 'quick-check', database: 'analytics', dryRun: true })).json.ok, true, 'light actions go on')
  } finally { h.app.admin.db.prepare("UPDATE backup_runs SET status = 'error' WHERE id = ?").run(b.id) }
})

// ------------------------------------------------------------------------------------------------ finding 5: the temporary folder

test('the free-space check measures the folder SQLite writes its temporary copy to (SQLITE_TMPDIR, TMPDIR, /var/tmp, …)', { skip: process.platform === 'win32' ? 'Unix rule' : false }, async () => {
  const a = mkdtempSync(join(tmpdir(), 'separe-sqlite-tmp-'))
  const saved = { s: process.env.SQLITE_TMPDIR, t: process.env.TMPDIR }
  try {
    process.env.SQLITE_TMPDIR = a
    assert.equal(sqliteTempDir(), a)
    assert.equal((await targetFacts(h.app, 'analytics')).tempDisk?.path, a)
    delete process.env.SQLITE_TMPDIR
    process.env.TMPDIR = a
    assert.equal(sqliteTempDir(), a)
    process.env.TMPDIR = join(a, 'missing')
    const fallback = sqliteTempDir()
    assert.ok(['/var/tmp', '/usr/tmp', '/tmp'].includes(fallback), fallback)
    assert.equal(fallback, existsSync('/var/tmp') ? '/var/tmp' : existsSync('/usr/tmp') ? '/usr/tmp' : '/tmp', 'SQLite tries /var/tmp before /tmp (os.tmpdir() says /tmp)')
  } finally {
    if (saved.s === undefined) delete process.env.SQLITE_TMPDIR; else process.env.SQLITE_TMPDIR = saved.s
    if (saved.t === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = saved.t
    rmSync(a, { recursive: true, force: true })
  }
})

// ------------------------------------------------------------------------------------------------ minor findings

test('the `ops` view has no paths or process ids; lastRun per action is a summary', async () => {
  const ops = await h.call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', label: 'ops view', scope: 'ops', expiresInDays: 30 } })
  const v = (await h.call('GET', M, { token: ops.json.secret })).json
  const text = JSON.stringify(v)
  assert.ok(!text.includes(h.dir), 'no data directory path')
  assert.ok(!text.includes(`${hostname()}:`), 'no host:pid holders')
  const admin = (await h.call('GET', M)).json
  assert.ok(JSON.stringify(admin).includes(h.dir), 'instance admins see the paths')
  const last = admin.targets[1].actions.find((a: any) => a.lastRun)?.lastRun
  assert.ok(last && typeof last.summary === 'string')
  assert.ok(!('result' in last), 'the full result is in recent, not repeated per action')
})

test('SQLite: a stored run keeps at most KEEP_MESSAGES problems, with the total', { skip: ENGINE === 'sqlite' ? false : 'SQLite main database' }, async () => {
  const raw = new DatabaseSync(join(h.dir, 'separe.db'))
  raw.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF')
  const ins = raw.prepare("INSERT INTO datasets (id, project_id, name, visibility, created_at) VALUES (?, 'p_missing', ?, 'public', '2026-01-01')")
  for (let i = 0; i < 30; i++) ins.run(`ds_orphan_${i}`, `orphan${i}`)
  try {
    const r = await run({ action: 'integrity-check', confirm: true, wait: 60 })
    assert.equal(r.json.run.status, 'problems')
    assert.equal(r.json.run.result.problems.length, 30, 'the answer has them all')
    const stored = (await h.call('GET', M)).json.recent.find((x: any) => x.id === r.json.run.id)
    assert.equal(stored.result.problems.length, KEEP_MESSAGES)
    assert.equal(stored.result.problemsTotal, 30)
  } finally { raw.exec("DELETE FROM datasets WHERE id LIKE 'ds_orphan_%'"); raw.close() }
})

test('MCP: organization-scoped and non-admin agent tokens cannot run maintenance; call_api cannot run a heavy action', async () => {
  const { agents } = await import('../src/agent/index.ts')
  const owner = h.app.admin.userByEmail('owner@sec.test')!
  const org = h.app.project(h.pid).organizationId!
  const scoped = agents(h.app).credentials.createPersonal({ userId: owner.id, kind: 'pat', label: 'org agent', scope: 'organizations', organizations: [{ organizationId: org }] }).secret
  const member = await h.member('maint-review@sec.test', 'admin')
  const memberPat = (await h.call('POST', '/v1/auth/agent-tokens', { cookie: member.cookie, csrf: member.csrf, body: { label: 'member agent', currentPassword: 'member-password-1' } })).json.secret as string
  assert.ok(memberPat, 'a project admin (not an instance admin) has a personal agent token')
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'instance agent' } })).json.secret as string
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  for (const t of [scoped, memberPat]) {
    const names = ((await rpc(t, 'tools/list')).result?.tools ?? []).map((x: any) => x.name)
    assert.ok(!names.includes('get_instance_status'), names.filter((n: string) => /database|instance_status/.test(n)).join())
    // TES-712: call_api refuses the instance routes for an organization-scoped agent and a non-admin's agent.
    const denied = await rpc(t, 'tools/call', { name: 'call_api', arguments: { method: 'POST', path: '/v1/instance/database/maintenance', body: { action: 'analyze', database: 'analytics', confirm: true }, confirm: true } })
    assert.ok(denied.error || denied.result?.isError, JSON.stringify(denied))
    assert.match(JSON.stringify(denied), /path_not_allowed/)
  }
  const viaApi = await rpc(pat, 'tools/call', { name: 'call_api', arguments: { method: 'POST', path: '/v1/instance/database/maintenance', body: { action: 'reindex', database: 'analytics', confirm: true, currentPassword: OWNER_PASSWORD }, confirm: true } })
  assert.ok(viaApi.result?.isError || viaApi.error, JSON.stringify(viaApi))
  assert.match(JSON.stringify(viaApi), /step_up_people_only/, 'call_api reaches the route as the agent, and heavy actions are for people')
})

test('the worker reports an action it cannot run as an error (the run fails, nothing hangs)', async () => {
  await assert.rejects(runSqliteWorker({ path: analyticsFile, action: 'vacuum-full' }), (e: Error & { code?: string }) => e.code === 'maintenance_unavailable' && /not an SQLite action/.test(e.message))
  await assert.rejects(runSqliteWorker({ path: join(h.dir, 'missing', 'x.db'), action: 'quick-check' }), /unable to open|no such|cannot open/i)
})

// ------------------------------------------------------------------------------------------------ Postgres: findings 2, 3, 4

const pg = () => h.app.admin.db as unknown as PgDatabase
const schemaOf = () => pg().schema!
const q = (s: string) => `"${s.replace(/"/g, '""')}"`

test('Postgres: tables the role may not maintain are reported, not "ok" (ANALYZE, VACUUM, VACUUM FULL)', { skip: PG_MAIN }, async () => {
  const role = `maint_r_${process.pid}_${Math.random().toString(36).slice(2, 7)}`
  const sch = `${role}_s`
  const db = pg()
  db.exec(`CREATE ROLE ${q(role)} LOGIN PASSWORD 'pw-${role}'`)
  db.exec(`CREATE SCHEMA ${q(sch)} AUTHORIZATION ${q(role)}`)
  db.exec(`CREATE TABLE ${q(sch)}.mine (id int primary key, v text)`)
  db.exec(`ALTER TABLE ${q(sch)}.mine OWNER TO ${q(role)}`)
  db.exec(`CREATE TABLE ${q(sch)}.theirs (id int primary key, v text)`) // owned by the test's superuser
  db.exec(`GRANT ALL ON ${q(sch)}.theirs TO ${q(role)}`)
  try { db.exec(`REVOKE MAINTAIN ON ${q(sch)}.theirs FROM ${q(role)}`) } catch { /* before PostgreSQL 17 there is no MAINTAIN */ }
  try {
    const u = new URL(PG_URL!)
    u.username = role; u.password = `pw-${role}`
    for (const action of ['analyze', 'vacuum', 'vacuum-full'] as const) {
      const r = await runPostgresAction({ url: u.toString(), schema: sch, action, versionNum: 170000 }, () => {})
      assert.equal(r.ok, false, `${action}: ${JSON.stringify(r)}`)
      assert.match(r.summary, /for 1 of 2 tables; 1 failed or was skipped/, action)
      assert.ok(r.problems!.some((p) => p.startsWith('theirs:')), JSON.stringify(r.problems))
      assert.ok(!r.problems!.some((p) => p.startsWith('mine:')), JSON.stringify(r.problems))
    }
  } finally {
    db.exec(`DROP SCHEMA ${q(sch)} CASCADE`)
    db.exec(`DROP ROLE ${q(role)}`)
  }
})

test('Postgres: a failed REINDEX CONCURRENTLY leaves no invalid index; invalid indexes are reported and never pass as "ok"', { skip: PG_MAIN }, async () => {
  const db = pg()
  const s = q(schemaOf())
  // An invalid index: a unique index built concurrently over duplicates.
  db.exec(`CREATE TABLE ${s}.zz_dupe (id serial primary key, v int)`)
  db.exec(`INSERT INTO ${s}.zz_dupe (v) VALUES (1), (1)`)
  assert.throws(() => db.exec(`CREATE UNIQUE INDEX CONCURRENTLY zz_dupe_v ON ${s}.zz_dupe (v)`))
  try {
    const check = await run({ action: 'integrity-check', confirm: true, wait: 60 })
    assert.equal(check.json.run.status, 'problems', JSON.stringify(check.json.run))
    assert.match(check.json.run.result.problems.join('\n'), /zz_dupe_v of zz_dupe is invalid.*drop it/)
    // REINDEX skips an invalid index with a WARNING: a problem, not "ok".
    const re = await run({ action: 'reindex', confirm: true, currentPassword: OWNER_PASSWORD, wait: 60 })
    assert.equal(re.json.run.status, 'failed', JSON.stringify(re.json.run))
    assert.match(re.json.run.result.problems.join('\n'), /zz_dupe: .*skipping reindex of invalid index/i)
  } finally { db.exec(`DROP TABLE ${s}.zz_dupe`) }
  // An old snapshot makes the concurrent rebuild wait and time out: the leftovers are dropped and the run stops early.
  const { default: pgmod } = await import('pg' as string) as any
  const holder = new pgmod.Client({ connectionString: PG_URL })
  await holder.connect()
  await holder.query('BEGIN ISOLATION LEVEL REPEATABLE READ')
  await holder.query('SELECT count(*) FROM pg_class')
  const { pgTimeouts } = await import('../src/store/maintenance/postgres.ts')
  const saved = { ...pgTimeouts }
  pgTimeouts.light = 1000
  pgTimeouts.oldTxSeconds = 0
  try {
    const re = await run({ action: 'reindex', confirm: true, currentPassword: OWNER_PASSWORD, wait: 60 })
    assert.equal(re.json.run.status, 'failed', JSON.stringify(re.json.run))
    const p = re.json.run.result.problems.join('\n')
    assert.match(p, /older transaction or snapshot/)
    assert.match(p, /Stopped after 2 tables in a row/)
    assert.ok(re.json.run.result.warnings?.some((w: string) => /open for up to/.test(w)), JSON.stringify(re.json.run.result.warnings))
  } finally { Object.assign(pgTimeouts, saved); await holder.query('ROLLBACK'); await holder.end() }
  const left = db.prepare(`SELECT ic.relname AS name FROM pg_index i JOIN pg_class ic ON ic.oid = i.indexrelid JOIN pg_class t ON t.oid = i.indrelid JOIN pg_namespace n ON n.oid = t.relnamespace
    WHERE NOT i.indisvalid AND (n.nspname = current_schema() OR t.oid IN (SELECT reltoastrelid FROM pg_class c2 JOIN pg_namespace n2 ON n2.oid = c2.relnamespace WHERE n2.nspname = current_schema()))`).all()
  assert.deepEqual(left, [], 'no invalid *_ccnew index left behind')
  assert.equal((await run({ action: 'integrity-check', confirm: true, wait: 60 })).json.run.status, 'ok')
})

test('Postgres: the list answers at once while a table is locked exclusively (as during VACUUM FULL)', { skip: PG_MAIN }, async () => {
  const { default: pgmod } = await import('pg' as string) as any
  const locker = new pgmod.Client({ connectionString: PG_URL })
  await locker.connect()
  await locker.query(`SET search_path TO ${q(schemaOf())}`)
  await locker.query('BEGIN')
  await locker.query('LOCK TABLE documents, revisions IN ACCESS EXCLUSIVE MODE')
  try {
    const t0 = performance.now()
    const r = await h.call('GET', M)
    const ms = performance.now() - t0
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.targets[0].error, undefined)
    assert.ok(r.json.targets[0].bytes > 0)
    assert.ok(ms < 2000, `the list took ${Math.round(ms)} ms behind the lock`)
  } finally { await locker.query('ROLLBACK'); await locker.end() }
})

test('Postgres: the Database overview and its table sizes never wait for an exclusive lock (VACUUM FULL)', { skip: PG_MAIN }, async () => {
  const { forgetMeasurement } = await import('../src/store/inspect/index.ts')
  const { default: pgmod } = await import('pg' as string) as any
  const locker = new pgmod.Client({ connectionString: PG_URL })
  await locker.connect()
  await locker.query(`SET search_path TO ${q(schemaOf())}`)
  await locker.query('BEGIN')
  await locker.query('LOCK TABLE documents, revisions IN ACCESS EXCLUSIVE MODE')
  try {
    forgetMeasurement(h.app)
    const t0 = performance.now()
    const o = await h.call('GET', '/v1/instance/database?refresh=1')
    const tables = o
    const ms = performance.now() - t0
    assert.equal(o.status, 200, o.text)
    assert.equal(o.json.postgresError, undefined)
    assert.ok(ms < 3000, `the overview took ${Math.round(ms)} ms behind the lock`)
    const docs = tables.json.tables.find((t: any) => t.name === 'documents')
    assert.ok(docs, 'the locked table is listed')
    assert.equal(docs.rowsExact, false, 'its rows are the estimate, not COUNT(*)')
    assert.ok(tables.json.tables.find((t: any) => t.name === 'users')?.rowsExact, 'other tables are still counted')
    assert.equal(o.json.totals.assets, null, 'the asset totals wait for the next measurement')
  } finally { await locker.query('ROLLBACK'); await locker.end() }
  forgetMeasurement(h.app)
  const after = await h.call('GET', '/v1/instance/database?refresh=1')
  assert.ok(after.json.tables.find((t: any) => t.name === 'documents')?.rowsExact, 'counted again once the lock is gone')
})

test('Postgres: a second schema with odd names is never touched; odd names in Separe\'s schema are quoted', { skip: PG_MAIN }, async () => {
  const db = pg()
  const other = `o'dd "sch ${process.pid}`
  const odd = `we"ird'x; drop`
  db.exec(`CREATE SCHEMA ${q(other)}`)
  db.exec(`CREATE TABLE ${q(other)}.${q(odd)} (id int primary key, v text)`)
  db.exec(`INSERT INTO ${q(other)}.${q(odd)} SELECT g, md5(g::text) FROM generate_series(1, 200) g`)
  db.exec(`CREATE TABLE ${q(schemaOf())}.${q(odd)} (id int primary key, v text)`)
  db.exec(`CREATE INDEX ${q('ix "o\'dd"')} ON ${q(schemaOf())}.${q(odd)} (v)`)
  try {
    for (const a of ['analyze', 'vacuum', 'integrity-check']) {
      const r = await run({ action: a, confirm: true, wait: 60 })
      assert.equal(r.json.run.status, 'ok', `${a}: ${JSON.stringify(r.json.run)}`)
    }
    assert.equal((await run({ action: 'reindex', confirm: true, currentPassword: OWNER_PASSWORD, wait: 60 })).json.run.status, 'ok')
    const stats = db.prepare('SELECT last_analyze, last_vacuum FROM pg_stat_user_tables WHERE schemaname = ?').all(other) as any[]
    assert.ok(stats.every((s) => !s.last_analyze && !s.last_vacuum), JSON.stringify(stats))
  } finally {
    db.exec(`DROP SCHEMA ${q(other)} CASCADE`)
    db.exec(`DROP TABLE ${q(schemaOf())}.${q(odd)}`)
  }
})

void pgDriver

test('Postgres: no write pause ever applies to the main database; another host\'s analytics pause does not apply here', { skip: PG_MAIN }, async () => {
  const { writePause } = await import('../src/store/maintenance/pause.ts')
  const { holderId } = await import('../src/store/maintenance/lease.ts')
  const holder = holderId('dbm_pgpause')
  assert.ok(acquireLease(h.app, holder, 60_000))
  try {
    h.app.admin.settings.set('database.maintenance.pause', { database: 'main', action: 'vacuum', title: 'Vacuum (full)', holder, since: new Date().toISOString(), estimateSeconds: 60 })
    await new Promise((r) => setTimeout(r, 1100)) // the lookup is cached for a second on Postgres
    assert.equal(writePause(h.app), null)
    const w = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'pg no pause', permissions: ['admin'] } })
    assert.equal(w.status, 201, w.text)
    const other = holder.replace(/^[^:]*/, 'another-host')
    h.app.admin.db.prepare('UPDATE scheduler_leases SET holder = ? WHERE name = ?').run(other, 'database.maintenance')
    h.app.admin.settings.set('database.maintenance.pause', { database: 'analytics', action: 'vacuum', title: 'Vacuum (full)', holder: other, since: new Date().toISOString(), estimateSeconds: 60 })
    await new Promise((r) => setTimeout(r, 1100))
    assert.equal(writePause(h.app), null, 'analytics.db of another host')
    h.app.admin.db.prepare('UPDATE scheduler_leases SET holder = ? WHERE name = ?').run(holder, 'database.maintenance')
  } finally { h.app.admin.settings.delete('database.maintenance.pause'); releaseLease(h.app, holder) }
})
