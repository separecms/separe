// TES-460 (0.79): database maintenance (src/store/maintenance/, GET/POST /v1/instance/database/maintenance, MCP
// get_instance_status { part: "maintenance" } and call_api POST /v1/instance/database/maintenance, `separe-server database …`). Runs on the engine of the run:
// `npm test` (SQLite) and `npm run test:pg` (Postgres: the main database is Postgres, analytics.db stays SQLite). Each
// action of both engines, the lock across processes, the free-space refusal, the permission denials (non-admin, tokens,
// an agent on a heavy action, "see as"), the CLI, the activity log and the overview's integrity fact.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { inProcess } from './cli-helpers.ts'
import { spawn, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { writeFileSync } from 'node:fs'
import { AnalyticsStore } from '../src/analytics/sqlite/store.ts'
import { hashPassword } from '../src/auth/password.ts'
import { ACTION_DEFS, acquireLease, diskOverride, releaseLease, testHooks, LEASE, startMaintenance, waitForRun } from '../src/store/maintenance/index.ts'
import { databaseOverview, forgetMeasurement } from '../src/store/inspect/index.ts'
import type { PgDatabase } from '../src/store/postgres/db.ts'
import { securityHarness } from './security-helpers.ts'
import { ENGINE, POSTGRES_ONLY } from './engines.ts'

const h = await securityHarness()
new AnalyticsStore(join(h.dir, 'analytics.db')).close() // analytics.db exists once the server has recorded a request
after(() => h.cleanup())
const OWNER_PASSWORD = 'owner-password-1'
const M = '/v1/instance/database/maintenance'
const run = (body: Record<string, unknown>, opts: Parameters<typeof h.call>[2] = {}) => h.call('POST', M, { ...opts, body })
const main = ENGINE // the main database's engine in this run

test('the list: both targets, the actions of each engine with descriptions, locks, estimates and the CLI command', async () => {
  const r = await h.call('GET', M)
  assert.equal(r.status, 200, r.text)
  assert.equal(r.headers.get('cache-control'), 'no-store')
  assert.equal(r.json.engine, main)
  assert.deepEqual(r.json.targets.map((t: any) => [t.id, t.engine, t.exists]), [['main', main, true], ['analytics', 'sqlite', true]])
  const ids = (t: any) => t.actions.map((a: any) => a.id)
  assert.deepEqual(ids(r.json.targets[1]), ACTION_DEFS.sqlite.map((a) => a.id))
  assert.deepEqual(ids(r.json.targets[0]), ACTION_DEFS[main].map((a) => a.id))
  for (const a of r.json.targets.flatMap((t: any) => t.actions)) {
    assert.ok(a.title && a.description && a.locks && a.duration, a.id)
    assert.equal(typeof a.estimateSeconds, 'number')
    assert.equal(a.needs.stepUp, a.heavy)
    assert.equal(a.needs.agents, !a.heavy)
    assert.match(a.cli, /^separe-server database /)
  }
  const heavy = (t: any) => t.actions.filter((a: any) => a.heavy).map((a: any) => a.id).sort()
  assert.deepEqual(heavy(r.json.targets[1]), ['reindex', 'vacuum'])
  if (main === 'postgres') {
    assert.deepEqual(heavy(r.json.targets[0]), ['reindex', 'vacuum-full'])
    assert.match(r.json.targets[0].actions.find((a: any) => a.id === 'vacuum-full').warning, /offline/)
    assert.ok(r.json.targets[0].postgres.schema)
  }
  // analytics.db is made without incremental auto-vacuum: that action says why it cannot run.
  const inc = r.json.targets[1].actions.find((a: any) => a.id === 'incremental-vacuum')
  assert.deepEqual([inc.available, inc.unavailable.code], [false, 'maintenance_unavailable'])
  assert.equal(r.json.running, null)
})

test('every light action of both engines runs, records its result, the last run and an activity event', async () => {
  const targets: [string, string[]][] = [
    ['analytics', ['optimize', 'analyze', 'quick-check', 'integrity-check']],
    ['main', main === 'sqlite' ? ['optimize', 'analyze', 'quick-check', 'integrity-check', 'incremental-vacuum'] : ['analyze', 'vacuum', 'integrity-check']],
  ]
  for (const [database, actions] of targets) {
    for (const action of actions) {
      const dry = await run({ action, database, dryRun: true })
      assert.equal(dry.status, 200, dry.text)
      assert.deepEqual([dry.json.dryRun, dry.json.ok, dry.json.problems], [true, true, []], `${database} ${action}`)
      assert.equal(dry.json.needs.stepUp, false)
      const noConfirm = await run({ action, database })
      assert.deepEqual([noConfirm.status, noConfirm.json.error.code], [400, 'confirmation_required'])
      const r = await run({ action, database, confirm: true, wait: 60 })
      assert.equal(r.status, 200, r.text)
      assert.equal(r.json.run.status, 'ok', `${database} ${action}: ${JSON.stringify(r.json.run)}`)
      assert.ok(r.json.run.result.summary, 'a summary')
      assert.equal(r.json.run.by.kind, 'user')
      assert.ok(r.json.run.ms >= 0 && r.json.run.finishedAt)
    }
  }
  const check = await run({ action: 'integrity-check', confirm: true, wait: 60 })
  assert.equal(check.json.run.status, 'ok')
  if (main === 'postgres') assert.ok(['scan', 'amcheck'].includes(check.json.run.result.method))
  const view = (await h.call('GET', M)).json
  const last = view.targets[0].actions.find((a: any) => a.id === 'integrity-check').lastRun
  assert.equal(last.status, 'ok')
  assert.equal(view.targets[0].actions.find((a: any) => a.id === 'integrity-check').estimateBasis, 'last run')
  assert.equal(view.recent[0].action, 'integrity-check')
  assert.equal(view.running, null)
  // The activity log has one event per run.
  const events = h.app.admin.db.prepare("SELECT action, outcome, summary, target_id FROM audit_log WHERE action = 'database.maintenance' ORDER BY ts DESC").all() as any[]
  assert.equal(events.length, targets.reduce((n, [, a]) => n + a.length, 0) + 1)
  assert.equal(events[0].outcome, 'success')
  assert.match(events[0].summary, /Integrity check of the main database/)
  // The overview's integrity fact shows the newest check of the main database.
  forgetMeasurement(h.app)
  const o = await databaseOverview(h.app)
  assert.equal(o.backups.integrity.source, 'maintenance')
  assert.equal(o.backups.integrity.status, 'ok')
})

test('heavy actions: a person confirms it\'s them (step-up), then they run', async () => {
  const actions: [string, string][] = [['analytics', 'vacuum'], ['analytics', 'reindex'], ...(main === 'sqlite' ? [['main', 'vacuum'], ['main', 'reindex']] as [string, string][] : [['main', 'reindex'], ['main', 'vacuum-full']] as [string, string][])]
  for (const [database, action] of actions) {
    const dry = await run({ action, database, dryRun: true })
    assert.deepEqual([dry.json.ok, dry.json.needs.stepUp, dry.json.needs.agents], [true, true, false], `${database} ${action}: ${dry.text}`)
    const bare = await run({ action, database, confirm: true })
    assert.deepEqual([bare.status, bare.json.error.code], [403, 'reauth_required'], `${database} ${action}`)
    const wrong = await run({ action, database, confirm: true, currentPassword: 'not-it' })
    assert.deepEqual([wrong.status, wrong.json.error.code], [403, 'invalid_credentials'])
    const r = await run({ action, database, confirm: true, currentPassword: OWNER_PASSWORD, wait: 60 })
    assert.equal(r.status, 200, r.text)
    assert.equal(r.json.run.status, 'ok', `${database} ${action}: ${JSON.stringify(r.json.run)}`)
  }
  // The database still works after a full vacuum and a reindex.
  assert.equal((await h.call('GET', `/v1/projects/${h.pid}`)).status, 200)
})

test('SQLite: the integrity check reports problems (a foreign key that points nowhere), and the overview says so', { skip: main === 'sqlite' ? false : 'the main database is Postgres in this run' }, async () => {
  const { DatabaseSync } = await import('node:sqlite')
  const raw = new DatabaseSync(join(h.dir, 'separe.db'))
  raw.exec('PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = OFF')
  raw.prepare("INSERT INTO datasets (id, project_id, name, visibility, created_at) VALUES ('ds_orphan', 'p_missing', 'orphan', 'public', '2026-01-01')").run()
  try {
    const r = await run({ action: 'integrity-check', confirm: true, wait: 60 })
    assert.equal(r.json.run.status, 'problems', JSON.stringify(r.json.run))
    assert.match(r.json.run.result.problems.join('\n'), /datasets .* points to a missing row of projects/)
    assert.match(r.json.run.result.summary, /found 1 problem/)
    forgetMeasurement(h.app)
    const o = await databaseOverview(h.app)
    assert.deepEqual([o.backups.integrity.status, o.backups.integrity.source], ['failed', 'maintenance'])
    const ev = h.app.admin.db.prepare("SELECT outcome FROM audit_log WHERE action = 'database.maintenance' ORDER BY ts DESC LIMIT 1").get() as { outcome: string }
    assert.equal(ev.outcome, 'success', 'the check ran; what it found is in the result')
  } finally {
    raw.prepare("DELETE FROM datasets WHERE id = 'ds_orphan'").run()
    raw.close()
  }
  assert.equal((await run({ action: 'integrity-check', confirm: true, wait: 60 })).json.run.status, 'ok')
})

test('unknown and unavailable actions, unknown databases', async () => {
  const bad = await run({ action: 'defrag', dryRun: true })
  assert.deepEqual([bad.status, bad.json.error.code], [400, 'bad_request'])
  assert.ok(bad.json.error.details.actions.includes('analyze'))
  const other = await run({ action: main === 'sqlite' ? 'vacuum-full' : 'quick-check', confirm: true })
  assert.deepEqual([other.status, other.json.error.code], [409, 'maintenance_unavailable'])
  const inc = await run({ action: 'incremental-vacuum', database: 'analytics', confirm: true })
  assert.deepEqual([inc.status, inc.json.error.code], [409, 'maintenance_unavailable'])
  assert.match(inc.json.error.hint, /full/)
  const db = await run({ action: 'analyze', database: 'firewall', dryRun: true })
  assert.deepEqual([db.status, db.json.error.code], [404, 'database_not_found'])
})

test('a full vacuum is refused without free disk space for twice the data', async () => {
  diskOverride.free = () => 1024
  try {
    const dry = await run({ action: 'vacuum', database: 'analytics', dryRun: true })
    assert.equal(dry.json.ok, false)
    assert.equal(dry.json.problems[0].code, 'insufficient_disk_space')
    assert.ok(dry.json.problems[0].details.requiredBytes > dry.json.problems[0].details.freeBytes)
    const r = await run({ action: 'vacuum', database: 'analytics', confirm: true, currentPassword: OWNER_PASSWORD })
    assert.deepEqual([r.status, r.json.error.code], [507, 'insufficient_disk_space'])
    assert.match(r.json.error.message, /needs .* free/)
    const view = (await h.call('GET', M)).json
    const v = view.targets[1].actions.find((a: any) => a.id === 'vacuum')
    assert.deepEqual([v.available, v.unavailable.code], [false, 'insufficient_disk_space'])
    // Light actions need no space.
    assert.equal((await run({ action: 'quick-check', database: 'analytics', dryRun: true })).json.ok, true)
  } finally { diskOverride.free = null }
})

// ------------------------------------------------------------------------------------------------ the lock

/** A second process on the same database: it takes the lease (or tries to) with the same code as the server. */
function childEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, SEPARE_DATA_DIR: h.dir, SEPARE_PUBLIC_URL: 'http://cms.test', SEPARE_ENV_FILE: 'none' }
  if (main === 'postgres') env.SEPARE_DATABASE_SCHEMA = (h.app.admin.db as unknown as PgDatabase).schema
  return env
}
const CHILD = `
  const { App } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/server/context.ts')).href)})
  const { loadConfig } = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/config.ts')).href)})
  const m = await import(${JSON.stringify(pathToFileURL(join(import.meta.dirname, '../src/store/maintenance/index.ts')).href)})
  const app = new App(loadConfig())
  const mode = process.argv[2]
  if (mode === 'try') { console.log(m.acquireLease(app, 'child:try', 60000) ? 'acquired' : 'busy'); m.releaseLease(app, 'child:try'); app.admin.db.close?.(); process.exit(0) }
  console.log(m.acquireLease(app, 'child:hold', 60000) ? 'held' : 'busy')
  process.stdin.once('data', () => { m.releaseLease(app, 'child:hold'); console.log('released'); app.admin.db.close?.(); process.exit(0) })
`
// A file, not `-e`: worker threads inherit the eval code from execArgv, and the Postgres connection runs in one.
const CHILD_FILE = join(h.dir, 'maintenance-child.mjs')
writeFileSync(CHILD_FILE, CHILD)
const childArgs = (mode: string) => ['--disable-warning=ExperimentalWarning', CHILD_FILE, mode]

test('the lock holds across processes: a run elsewhere refuses this one, and a run here refuses the other process', async () => {
  // Another process holds the lock: this server refuses, and the list says something runs.
  const child = spawn(process.execPath, childArgs('hold'), { env: childEnv(), stdio: ['pipe', 'pipe', 'inherit'] })
  const lines: string[] = []
  const next = () => new Promise<string>((ok, fail) => {
    const t = setTimeout(() => fail(new Error(`child: ${lines.join('|')}`)), 60_000)
    const on = (d: Buffer) => { lines.push(...d.toString().split('\n').filter(Boolean)); const l = lines.shift(); if (l) { clearTimeout(t); child.stdout!.off('data', on); ok(l) } }
    child.stdout!.on('data', on)
  })
  try {
    assert.equal(await next(), 'held')
    const r = await run({ action: 'analyze', database: 'analytics', confirm: true })
    assert.deepEqual([r.status, r.json.error.code], [409, 'maintenance_busy'])
    assert.ok((await h.call('GET', M)).json.running?.elsewhere)
    const dry = await run({ action: 'analyze', database: 'analytics', dryRun: true })
    assert.equal(dry.json.problems.at(-1).code, 'maintenance_busy')
    child.stdin!.write('go\n')
    assert.equal(await next(), 'released')
  } finally { child.kill() }
  // Now a run of this server holds it: the other process cannot take it, and neither can this server.
  testHooks.delayMs = 3000
  try {
    const r = await run({ action: 'quick-check', database: 'analytics', confirm: true })
    assert.equal(r.status, 202, r.text)
    assert.equal(r.json.run.status, 'running')
    const other = spawnSync(process.execPath, childArgs('try'), { env: childEnv(), encoding: 'utf8', timeout: 60_000 })
    assert.equal(other.stdout.trim(), 'busy', other.stderr)
    const again = await run({ action: 'optimize', database: 'analytics', confirm: true })
    assert.deepEqual([again.status, again.json.error.code], [409, 'maintenance_busy'])
    const view = (await h.call('GET', M)).json
    assert.equal(view.running.id, r.json.run.id)
    assert.ok(!view.running.elsewhere)
    const done = await waitForRun(h.app, r.json.run.id, 30_000)
    assert.equal(done?.status, 'ok')
  } finally { testHooks.delayMs = 0 }
  // Released: the other process takes it now.
  const free = spawnSync(process.execPath, childArgs('try'), { env: childEnv(), encoding: 'utf8', timeout: 60_000 })
  assert.equal(free.stdout.trim(), 'acquired', free.stderr)
})

test('a run whose process went away shows as interrupted, and its expired lock is taken over', async () => {
  // A crashed holder: a lease that has expired and its running record.
  assert.ok(acquireLease(h.app, 'gone:1', 1, Date.now() - 10_000))
  h.app.admin.settings.set('database.maintenance.running', { id: 'dbm_gone', database: 'analytics', engine: 'sqlite', action: 'reindex', title: 'Rebuild indexes', status: 'running', startedAt: new Date(Date.now() - 60_000).toISOString(),
    finishedAt: null, ms: null, estimateSeconds: 1, by: { kind: 'user', id: null, label: 'x' }, via: 'studio', holder: 'gone:1', bytesBefore: 1, bytesAfter: null })
  const view = (await h.call('GET', M)).json
  assert.equal(view.running, null)
  assert.equal(view.recent[0].status, 'interrupted')
  const r = await startMaintenance(h.app, { action: 'quick-check', database: 'analytics' }, { actor: { kind: 'system', id: 'test', label: 'test' }, via: 'system' })
  assert.equal((await waitForRun(h.app, r.id, 30_000))?.status, 'ok')
  const after = (await h.call('GET', M)).json.recent
  assert.equal(after[0].id, r.id)
  assert.ok(after.some((x: any) => x.id === 'dbm_gone' && x.status === 'interrupted'), 'kept in the history')
  releaseLease(h.app, 'gone:1')
  assert.equal(h.app.admin.db.prepare('SELECT COUNT(*) AS n FROM scheduler_leases WHERE name = ?').get(LEASE)?.n, 0)
})

// ------------------------------------------------------------------------------------------------ permissions

test('denied: anonymous, project tokens, project members, instance tokens (they only read), and "see as"', async () => {
  const body = { action: 'analyze', database: 'analytics', confirm: true }
  assert.equal((await h.call('GET', M, { anonymous: true })).status, 401)
  assert.equal((await run(body, { anonymous: true })).status, 401)
  const projectAdmin = await h.token(['admin'])
  assert.ok([401, 403].includes((await h.call('GET', M, { token: projectAdmin })).status), 'project token GET')
  assert.ok([401, 403].includes((await run(body, { token: projectAdmin })).status), 'project token POST')
  const member = await h.member('maint-member@sec.test', 'admin')
  assert.equal((await h.call('GET', M, { cookie: member.cookie, csrf: member.csrf })).status, 403)
  const denied = await run(body, { cookie: member.cookie, csrf: member.csrf })
  assert.deepEqual([denied.status, denied.json.error.code], [403, 'forbidden'])
  // An `ops` instance token reads the list, never runs anything.
  const ops = await h.call('POST', '/v1/instance/tokens', { body: { currentPassword: 'owner-password-1', label: 'ops', scope: 'ops', expiresInDays: 30 } })
  assert.equal(ops.status, 201, ops.text)
  assert.equal((await h.call('GET', M, { token: ops.json.secret })).status, 200)
  const opsRun = await run(body, { token: ops.json.secret })
  assert.deepEqual([opsRun.status, opsRun.json.error.code], [403, 'forbidden'])
  // "See as another user", even another instance admin with changes allowed.
  const other = h.app.admin.createUser({ email: 'second-admin@sec.test', name: 'Second admin', passwordHash: await hashPassword('second-admin-1'), isInstanceAdmin: true, status: 'active' })
  const start = await h.call('POST', '/v1/see-as', { body: { userId: other.id } })
  assert.equal(start.status, 201, start.text)
  assert.equal((await h.call('PATCH', '/v1/see-as', { body: { allowChanges: true } })).status, 200)
  try {
    const seen = await run(body)
    assert.deepEqual([seen.status, seen.json.error.code], [403, 'see_as_not_allowed'])
    const heavy = await run({ action: 'reindex', database: 'analytics', confirm: true, currentPassword: OWNER_PASSWORD })
    assert.equal(heavy.status, 403)
  } finally { assert.equal((await h.call('DELETE', '/v1/see-as')).status, 200) }
  assert.equal((h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'database.maintenance' AND actor_id = ?").get(other.id) as { n: number }).n, 0)
})

test('MCP: agents read the actions, run light ones with confirm: true, and are refused the heavy ones', async () => {
  const pat = (await h.call('POST', '/v1/auth/agent-tokens', { body: { currentPassword: 'owner-password-1', label: 'maintenance agent' } })).json.secret as string
  let id = 0
  const rpc = async (token: string, method: string, params?: unknown) => (await h.call('POST', '/mcp?toolsets=all', { token, body: { jsonrpc: '2.0', id: ++id, method, params } })).json
  const call = async (name: string, args: Record<string, unknown>, token = pat) => {
    const r = await rpc(token, 'tools/call', { name, arguments: args })
    const text = r.result?.content?.[0]?.text
    let data: any
    try { data = JSON.parse(text) } catch { data = text }
    return { ok: !!r.result && !r.result.isError && !r.error, data, raw: r }
  }
  const tools = (await rpc(pat, 'tools/list')).result.tools
  assert.ok(tools.some((t: any) => t.name === 'get_instance_status') && tools.some((t: any) => t.name === 'call_api'))
  // TES-712: the action runs through call_api (confirm: true in the body for the route, confirm: true for call_api).
  const maint = (body: Record<string, unknown>, more: Record<string, unknown> = {}) => call('call_api', { method: 'POST', path: '/v1/instance/database/maintenance', body, ...more })
  const status = await call('get_instance_status', { part: 'maintenance' })
  assert.ok(status.ok, JSON.stringify(status.raw))
  assert.equal(status.data.maintenance.targets.length, 2)
  const noConfirm = await maint({ action: 'analyze', database: 'analytics' })
  assert.equal(noConfirm.ok, false)
  assert.match(JSON.stringify(noConfirm.raw), /confirmation_required/)
  const dry = await maint({ action: 'reindex', database: 'analytics' }, { dryRun: true })
  assert.ok(dry.ok)
  assert.deepEqual([dry.data.needs.agents, dry.data.needs.stepUp], [false, true])
  const light = await maint({ action: 'integrity-check', database: 'analytics', confirm: true, wait: 30 }, { confirm: true })
  assert.ok(light.ok, JSON.stringify(light.raw))
  assert.equal(light.data.run.status, 'ok')
  assert.equal(light.data.run.via, 'mcp')
  assert.equal(light.data.run.by.kind, 'agent')
  for (const action of ['reindex', 'vacuum']) {
    const heavy = await maint({ action, database: 'analytics', confirm: true }, { confirm: true })
    assert.equal(heavy.ok, false)
    assert.match(JSON.stringify(heavy.raw), /step_up_people_only/, action)
  }
  // A personal agent token is for MCP only: over HTTP it is no credential at all.
  assert.equal((await run({ action: 'quick-check', database: 'analytics', confirm: true }, { token: pat })).status, 401)
  // A project token's call_api never reaches the instance routes (TES-712: refused before anything runs).
  const projectToken = await h.token(['admin'])
  const refused = await call('call_api', { method: 'POST', path: '/v1/instance/database/maintenance', body: { action: 'analyze', database: 'analytics', confirm: true }, confirm: true }, projectToken)
  assert.equal(refused.ok, false)
  assert.match(JSON.stringify(refused.raw), /path_not_allowed/)
})

// ------------------------------------------------------------------------------------------------ Postgres: amcheck

test('Postgres: the integrity check uses amcheck when it is installed', { skip: main === 'postgres' ? POSTGRES_ONLY : 'the main database is SQLite in this run' }, async (t) => {
  const pg = h.app.admin.db as unknown as PgDatabase
  const schema = pg.schema!
  try { pg.exec(`CREATE EXTENSION IF NOT EXISTS amcheck WITH SCHEMA "${schema}"`) } catch (e) { t.skip(`amcheck cannot be created here: ${(e as Error).message}`); return }
  try {
    const r = await run({ action: 'integrity-check', confirm: true, wait: 60 })
    assert.equal(r.json.run.status, 'ok', JSON.stringify(r.json.run))
    assert.equal(r.json.run.result.method, 'amcheck')
    assert.match(r.json.run.result.summary, /amcheck/)
  } finally { try { pg.exec('DROP EXTENSION IF EXISTS amcheck') } catch { /* gone with the schema */ } }
})

// ------------------------------------------------------------------------------------------------ the CLI

test('CLI: separe-server database status, a dry run, a check, the lock and --yes for heavy actions', async () => {
  const cli = (...args: string[]) => spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'database', ...args], { encoding: 'utf8', env: childEnv(), timeout: 120_000 })
  // A bare group and an unknown subcommand return before the database is opened: databaseCli in-process. The rest is
  // another process on this server's databases (its history, the lock).
  const { databaseCli } = await import('../src/cli/database.ts')
  const bare = await inProcess(() => databaseCli([]))
  assert.equal(bare.code, 1, 'a bare group exits 1')
  assert.match(bare.out, /separe database status/) // TES-473: help names commands `separe <command>`
  const status = cli('status', '--json')
  assert.equal(status.status, 0, status.stderr)
  const view = JSON.parse(status.stdout)
  assert.deepEqual(view.targets.map((t: any) => t.id), ['main', 'analytics'])
  const text = cli('status')
  assert.equal(text.status, 0, text.stderr)
  assert.match(text.stdout, /Integrity check/)
  const dry = cli('vacuum', '--database', 'analytics', '--dry-run', '--json')
  assert.equal(dry.status, 0, dry.stderr)
  assert.equal(JSON.parse(dry.stdout).dryRun, true)
  const check = cli('check', '--quick', '--database', 'analytics', '--json')
  assert.equal(check.status, 0, check.stderr + check.stdout)
  const out = JSON.parse(check.stdout)
  assert.deepEqual([out.action, out.status, out.via], ['quick-check', 'ok', 'cli'])
  // A heavy action needs --yes without a terminal; with it, it runs.
  const heavy = cli('reindex', '--database', 'analytics', '--json')
  assert.equal(heavy.status, 1)
  assert.match(heavy.stdout + heavy.stderr, /confirmation_required/)
  const yes = cli('reindex', '--database', 'analytics', '--yes')
  assert.equal(yes.status, 0, yes.stderr + yes.stdout)
  assert.match(yes.stdout, /Indexes rebuilt/)
  // The CLI's run is in the server's history (the same database). The server's read cache looks at SQLite's
  // data_version once per event-loop turn, and spawnSync held this one.
  await new Promise((r) => setImmediate(r))
  assert.equal((await h.call('GET', M)).json.recent[0].via, 'cli')
  // The server holds the lock: the CLI is refused.
  assert.ok(acquireLease(h.app, 'server:busy', 60_000))
  try {
    const busy = cli('optimize', '--database', 'analytics')
    assert.equal(busy.status, 1)
    assert.match(busy.stdout + busy.stderr, /maintenance_busy|already running|is running/)
  } finally { releaseLease(h.app, 'server:busy') }
  assert.equal((await inProcess(() => databaseCli(['defrag']))).code, 1)
})
