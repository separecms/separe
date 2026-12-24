// TES-460 (review of the write pause): what happens to writes while heavy maintenance holds the main SQLite file.
// The pause is set as a run sets it (lease + pause) and the write lock is held by a second connection, as the
// maintenance worker holds it. The deferred queue (coalescing, caps, order, transactions), sessions that must not run
// out, read-only POSTs declared at their routes, MCP writes, jobs, the analytics collector, a pause started by the
// CLI, shutdown, busy errors without a pause, `separe-server database unlock` and the lease cap. SQLite only.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { hostname, tmpdir } from 'node:os'
import { mkdtempSync, rmSync } from 'node:fs'
import { spawn, spawnSync } from 'node:child_process'
import { DatabaseSync } from 'node:sqlite'
import { securityHarness } from './security-helpers.ts'
import { sessionClock, idleWindow } from '../src/auth/sessions.ts'
import { acquireLease, holderId, leaseOf, releaseLease, parseHolder } from '../src/store/maintenance/lease.ts'
import { setPause, clearPause, writePause, flushOnStop } from '../src/store/maintenance/pause.ts'
import { unlockMaintenance, recentRuns } from '../src/store/maintenance/index.ts'
import { runDeferred, flushDeferred, deferredStats, DEFERRED_LIMITS, tx } from '../src/store/sqlite/db.ts'
import { busyLog, resetBusyLog } from '../src/lib/errors.ts'
import { factsOf } from '../src/server/route-facts.ts'
import { analytics } from '../src/analytics/index.ts'
import { firewall } from '../src/firewall/index.ts'

const h = await securityHarness()
after(() => h.cleanup())
const FILE = join(h.dir, 'separe.db')

/** A run's pause and lock, as startMaintenance and its worker hold them. Returns the release. */
function holdPause(database: 'main' | 'analytics' = 'main', o: { lock?: boolean } = {}) {
  const holder = holderId(`dbm_t${Math.random().toString(36).slice(2, 8)}`)
  assert.ok(acquireLease(h.app, holder, 600_000))
  setPause(h.app, { database, action: 'vacuum', title: 'Vacuum (full)', holder, since: new Date().toISOString(), estimateSeconds: 60 })
  let lock: DatabaseSync | null = null
  if (o.lock !== false && database === 'main') {
    lock = new DatabaseSync(FILE)
    lock.exec('PRAGMA busy_timeout = 5000; BEGIN IMMEDIATE')
    lock.exec("INSERT INTO meta (key, value) VALUES ('zz_lock', '1') ON CONFLICT (key) DO UPDATE SET value = excluded.value")
  }
  return {
    holder,
    unlock: () => { if (lock) { lock.exec('ROLLBACK'); lock.close(); lock = null } },
    end: () => { if (lock) { lock.exec('ROLLBACK'); lock.close(); lock = null } clearPause(h.app, holder); releaseLease(h.app, holder); flushDeferred(h.app.admin.db) },
  }
}

// ------------------------------------------------------------------------------------------------ the queue

test('the queue: stamps coalesce per row (last value wins), counters add up, records keep their order', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-deferred-'))
  try {
    const f = join(dir, 'q.db')
    const db = new DatabaseSync(f)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 0; CREATE TABLE t (id TEXT PRIMARY KEY, seen TEXT, ip TEXT); CREATE TABLE c (k TEXT PRIMARY KEY, n INTEGER); CREATE TABLE log (seq INTEGER, what TEXT)')
    db.exec("INSERT INTO t VALUES ('a', '0', ''), ('b', '0', '')")
    const lock = new DatabaseSync(f)
    lock.exec('BEGIN IMMEDIATE; INSERT INTO log VALUES (-1, \'lock\')')
    for (let i = 1; i <= 100; i++) runDeferred(db, 'UPDATE t SET seen = ?, ip = ? WHERE id = ?', String(i), `ip${i}`, 'a')
    runDeferred(db, 'UPDATE t SET seen = ?, ip = ? WHERE id = ?', 'b1', '', 'b')
    for (let i = 0; i < 50; i++) runDeferred(db, 'INSERT INTO c (k, n) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET n = c.n + excluded.n', 'org', 2)
    for (let i = 0; i < 10; i++) runDeferred(db, 'INSERT INTO log (seq, what) VALUES (?, ?)', i, 'audit')
    assert.deepEqual(deferredStats(db), { items: 13, stamps: 2, records: 11, dropped: { stamps: 0, records: 0 } }, '100 touches of one row are one entry')
    // A write inside a transaction whose row waits in the queue joins it there (it would overtake it otherwise).
    lock.exec('ROLLBACK')
    tx(db, () => runDeferred(db, 'UPDATE t SET seen = ?, ip = ? WHERE id = ?', 'tx', 'iptx', 'a'))
    assert.equal(db.prepare("SELECT seen FROM t WHERE id = 'a'").get()!.seen, '0', 'not run ahead of the queue')
    assert.equal(flushDeferred(db), 0)
    assert.deepEqual({ ...db.prepare("SELECT seen, ip FROM t WHERE id = 'a'").get() }, { seen: 'tx', ip: 'iptx' })
    assert.equal(db.prepare("SELECT seen FROM t WHERE id = 'b'").get()!.seen, 'b1')
    assert.equal(db.prepare("SELECT n FROM c WHERE k = 'org'").get()!.n, 100, 'every count kept')
    assert.deepEqual(db.prepare("SELECT seq FROM log WHERE what = 'audit' ORDER BY rowid").all().map((r) => r.seq), [0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    lock.close(); db.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('the queue: stamps never push out records; records are dropped only past their own limit, and that is logged', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-deferred-cap-'))
  const saved = { ...DEFERRED_LIMITS }
  const errors: string[] = []
  const orig = console.error
  console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')) }
  try {
    DEFERRED_LIMITS.stamps = 5; DEFERRED_LIMITS.records = 3
    const f = join(dir, 'q.db')
    const db = new DatabaseSync(f)
    db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 0; CREATE TABLE t (id TEXT PRIMARY KEY, seen TEXT); CREATE TABLE log (seq INTEGER)')
    const lock = new DatabaseSync(f)
    lock.exec('BEGIN IMMEDIATE; INSERT INTO log VALUES (-1)')
    runDeferred(db, 'INSERT INTO log (seq) VALUES (?)', 1)
    for (let i = 0; i < 20; i++) runDeferred(db, 'UPDATE t SET seen = ? WHERE id = ?', 'x', `row${i}`)
    runDeferred(db, 'INSERT INTO log (seq) VALUES (?)', 2)
    assert.deepEqual(deferredStats(db), { items: 7, stamps: 5, records: 2, dropped: { stamps: 15, records: 0 } })
    runDeferred(db, 'INSERT INTO log (seq) VALUES (?)', 3)
    runDeferred(db, 'INSERT INTO log (seq) VALUES (?)', 4)
    assert.equal(deferredStats(db).dropped.records, 1)
    assert.ok(errors.some((e) => /1 deferred write\(s\).*dropped/.test(e)), errors.join('\n'))
    lock.exec('ROLLBACK'); lock.close()
    flushDeferred(db)
    assert.deepEqual(db.prepare('SELECT seq FROM log ORDER BY rowid').all().map((r) => r.seq), [2, 3, 4], 'the oldest record went, the rest kept their order')
    db.close()
  } finally { Object.assign(DEFERRED_LIMITS, saved); console.error = orig; rmSync(dir, { recursive: true, force: true }) }
})

test('through the server: GETs with a token do not grow the queue; an audit entry survives thousands of them; the touch is written', async () => {
  const tok = await h.token(['admin'])
  const p = holdPause()
  try {
    const sid = h.app.admin.db.prepare('SELECT id_hash, last_seen_at FROM sessions ORDER BY created_at DESC LIMIT 1').get() as { id_hash: string; last_seen_at: string }
    const real = sessionClock.now
    sessionClock.now = () => real() + 3600e3 // the next request touches the owner's session
    try { assert.equal((await h.call('GET', '/v1/auth/me')).status, 200) } finally { sessionClock.now = real }
    const before = deferredStats(h.app.admin.db).items
    for (let i = 0; i < 50; i++) assert.equal((await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=count(*)`, { token: tok })).status, 200)
    assert.ok(deferredStats(h.app.admin.db).items - before <= 2, `the queue grew by ${deferredStats(h.app.admin.db).items - before}`)
    h.app.activity.record({ action: 'zz.audit.early' as never /* an action no module records */, actor: { kind: 'system', id: null, label: 'test' }, target: { type: 'x', id: 'early' } })
    for (let i = 0; i < 2000; i++) await h.call('GET', `/p/${h.pid}/v1/data/query/production?query=count(*)`, { token: tok })
    assert.equal(deferredStats(h.app.admin.db).dropped.records, 0)
    p.end()
    assert.equal(deferredStats(h.app.admin.db).items, 0)
    assert.equal(Number((h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'zz.audit.early'").get() as { n: number }).n), 1)
    const now = h.app.admin.db.prepare('SELECT last_seen_at FROM sessions WHERE id_hash = ?').get(sid.id_hash) as { last_seen_at: string }
    assert.ok(now.last_seen_at > sid.last_seen_at, `the held-back touch was written (${sid.last_seen_at} → ${now.last_seen_at})`)
  } finally { p.end() }
})

test('sessions do not run out while their touches wait; Stay signed in answers during the pause', async () => {
  const limits = h.app.admin.sessionLimits()
  const idle = idleWindow(false, limits)
  const p = holdPause()
  const real = sessionClock.now
  try {
    sessionClock.now = () => real() + idle * 0.6
    assert.equal((await h.call('GET', '/v1/auth/me')).status, 200, 'touched (queued)')
    sessionClock.now = () => real() + idle * 1.2
    assert.equal((await h.call('GET', '/v1/auth/me')).status, 200, 'still signed in: the queued touch counts')
    const stay = await h.call('POST', '/v1/auth/session')
    assert.equal(stay.status, 200, stay.text)
  } finally { sessionClock.now = real; p.end() }
})

// ------------------------------------------------------------------------------------------------ requests

test('every POST, PUT, PATCH and DELETE route is either declared to answer during the pause or refused with 503', async () => {
  const allowed = h.http.routes.filter((r) => factsOf(r)?.whilePaused)
  const known = ['/p/:pid/:ver/data/doc/:dataset', '/p/:pid/:ver/data/query/:dataset', '/p/:pid/:ver/data/validate/:dataset', '/p/:pid/:ver/data/integrity/:dataset/check',
    '/p/:pid/:ver/structure/:dataset/resolve', '/v1/projects/:pid/embed/resolve', '/mcp', '/v1/instance/database/maintenance', '/v1/auth/session']
  for (const k of known) assert.ok(allowed.some((r) => r.path === k), `${k} is declared`)
  assert.ok(allowed.some((r) => /comments\/:dataset\/counts$/.test(r.path)) && allowed.some((r) => /calendar\/:dataset\/plan$/.test(r.path)) && allowed.some((r) => /preview\/:dataset\/check$/.test(r.path))
    && allowed.some((r) => /automations\/validate$/.test(r.path)) && allowed.some((r) => /automations\/dry-run$/.test(r.path)))
  const p = holdPause()
  try {
    const routes = h.http.routes.filter((r) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(r.method))
    const seen = new Set<string>()
    const wrong: string[] = []
    for (const r of routes) {
      const key = `${r.method} ${r.path}`
      if (seen.has(key)) continue
      seen.add(key)
      const path = r.path.replace(/:pid/g, h.pid).replace(/:ver/g, 'v1').replace(/:dataset/g, 'production').replace(/:[A-Za-z]+(\{[^}]*\})?/g, 'x').replace(/\*/g, 'x')
      const isAllowed = allowed.some((a) => a.method === r.method && a.path === r.path)
      if (isAllowed) continue // their handlers run (reads); the next test calls them
      const res = await h.call(r.method, path, { body: {} })
      const code = res.json?.error?.code
      const oauth = res.status === 503 && res.json?.error === 'temporarily_unavailable' // RFC 6749 shape
      if (!(res.status === 503 && code === 'maintenance_in_progress') && !oauth && code !== 'module_disabled') wrong.push(`${key} → ${res.status} ${code ?? res.text.slice(0, 80)}`)
    }
    assert.deepEqual(wrong, [], 'refused before their handler')
    // The read-only POSTs answer (whatever their answer to an empty body), never 503.
    for (const [path, body] of [[`/p/${h.pid}/v1/data/doc/production`, { ids: ['x'] }], [`/p/${h.pid}/v1/data/query/production`, { query: 'count(*)' }], [`/p/${h.pid}/v1/structure/production/resolve`, {}],
      [`/p/${h.pid}/v1/data/integrity/production/check`, { documents: [] }], [`/v1/auth/session`, undefined]] as [string, unknown][]) {
      const res = await h.call('POST', path, body === undefined ? {} : { body })
      assert.notEqual(res.json?.error?.code, 'maintenance_in_progress', `${path}: ${res.text.slice(0, 200)}`)
    }
  } finally { p.end() }
})

test('reads with a body that write a log entry or ask an index answer during the pause; the entry is written afterwards', async () => {
  const made = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.equal(made.status, 200, made.text)
  const view = await h.call('PUT', `/v1/views/documents/posts?scope=project:${h.pid}&dataset=production`, { body: { type: 'post', name: 'Posts', kind: 'table' } })
  assert.equal(view.status, 201, view.text)
  const exports = () => Number((h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'view.exported'").get() as { n: number }).n)
  assert.equal((await h.call('GET', `/p/${h.pid}/v1/search/production?q=first`)).status, 200) // the index exists
  const before = exports()
  const p = holdPause()
  try {
    const V = `/v1/projects/${h.pid}/datasets/production/views/posts`
    for (const [path, body] of [[`${V}/rows`, {}], [`${V}/export`, {}], [`/p/${h.pid}/v1/search/production`, { q: 'first' }], ['/v1/search', { q: 'first' }]] as [string, unknown][]) {
      const res = await h.call('POST', path, { body })
      assert.equal(res.status, 200, `${path}: ${res.text.slice(0, 200)}`)
    }
    assert.equal(exports(), before, 'the entry waits')
  } finally { p.end() }
  assert.equal(exports(), before + 1)
})

test('a refused change: the full answer for a signed-in caller, code and Retry-After only for anonymous ones, RFC 6749 for /oauth/token', async () => {
  const p = holdPause()
  try {
    const signed = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'x', permissions: ['admin'] } })
    assert.equal(signed.status, 503)
    assert.equal(signed.json.error.details.action, 'vacuum')
    const anon = await h.call('POST', '/v1/auth/login', { anonymous: true, body: { email: 'a@b.c', password: 'x' } })
    assert.deepEqual([anon.status, anon.json.error.code, anon.json.error.details], [503, 'maintenance_in_progress', undefined])
    assert.ok(Number(anon.headers.get('retry-after')) >= 5)
    const oauth = await h.call('POST', '/oauth/token', { anonymous: true, headers: { 'content-type': 'application/x-www-form-urlencoded' }, raw: 'grant_type=refresh_token&refresh_token=abc&client_id=x' })
    assert.equal(oauth.status, 503)
    assert.equal(oauth.json.error, 'temporarily_unavailable')
    assert.match(oauth.json.error_description, /Saving is paused/)
    assert.ok(Number(oauth.headers.get('retry-after')) >= 5)
  } finally { p.end() }
})

test('MCP: a content write during the pause answers maintenance_in_progress with retryAfter', async () => {
  const d = await h.call('POST', `/v1/projects/${h.pid}/schema/deploy`, { body: { schema: { types: [{ name: 'post', type: 'document', fields: [{ name: 'title', type: 'string' }] }] } } })
  assert.ok(d.status < 300, d.text)
  const tok = await h.token(['content:read', 'content:write'])
  const p = holdPause()
  try {
    const t0 = performance.now()
    const r = await h.call('POST', '/mcp?toolsets=all', { token: tok, body: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'create_document', arguments: { type: 'post', attributes: { title: 'x' } } } } })
    assert.ok(performance.now() - t0 < 1000)
    const err = JSON.parse(r.json.result.content[0].text).error
    assert.equal(err.code, 'maintenance_in_progress', JSON.stringify(err))
    assert.ok(err.details.retryAfter >= 5)
  } finally { p.end() }
})

test('busy errors without a pause: 503 database_busy and a logged stack (rate-limited); SQLITE_BUSY_SNAPSHOT stays a 500', async () => {
  const { App } = await import('../src/server/context.ts')
  const { loadConfig } = await import('../src/config.ts')
  const { createHttpApp } = await import('../src/server/http.ts')
  const dir = mkdtempSync(join(tmpdir(), 'separe-busy-'))
  const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
  const http = createHttpApp(app)
  const busy = Object.assign(new Error('database is locked'), { errcode: 5, code: 'ERR_SQLITE_ERROR' })
  const snapshot = Object.assign(new Error('database is locked'), { errcode: 517, code: 'ERR_SQLITE_ERROR' })
  http.get('/zz-busy', () => { throw busy })
  http.get('/zz-snapshot', () => { throw snapshot })
  const logged: unknown[] = []
  const orig = busyLog.log
  busyLog.log = (_line, e) => { logged.push(e) }
  resetBusyLog()
  const get = async (path: string) => { const r = await http.request(`http://cms.test${path}`); return { status: r.status, json: await r.json() as any } }
  try {
    const a = await get('/zz-busy')
    assert.deepEqual([a.status, a.json.error.code], [503, 'database_busy'])
    assert.equal(logged.length, 1)
    assert.equal(logged[0], busy, 'with the error and its stack')
    await get('/zz-busy')
    assert.equal(logged.length, 1, 'at most once a minute')
    const b = await get('/zz-snapshot')
    assert.deepEqual([b.status, b.json.error.code], [500, 'internal_error'])
  } finally { busyLog.log = orig; app.admin.db.close(); rmSync(dir, { recursive: true, force: true }) }
})

// ------------------------------------------------------------------------------------------------ jobs, analytics, firewall

test('jobs skip their ticks during a main-database pause; the collector keeps its buffer during an analytics pause', async () => {
  const p = holdPause('main', { lock: false })
  let n = 0
  try {
    const stop = h.app.jobs.every('webhook-probe', { intervalMs: 20, firstMs: 0, run: () => { n++ } })
    await new Promise((r) => setTimeout(r, 150))
    stop()
    assert.equal(n, 0)
  } finally { p.end() }
  const c = analytics(h.app)
  const store = c.store()
  let writes = 0
  const write = store.write.bind(store)
  store.write = ((b: Parameters<typeof store.write>[0]) => { writes++; return write(b) }) as typeof store.write
  const a = holdPause('analytics')
  try {
    c.firewallReport(h.pid, [{ action: 'block', rule: 'probe', n: 1 }])
    c.flush()
    assert.equal(writes, 0, 'kept in memory: analytics.db is held by the maintenance run')
    assert.equal(c.writesPaused(), true)
  } finally { a.end() }
  c.flush()
  assert.equal(writes, 1, 'written after the run')
  store.write = write
})

test('the firewall keeps a ban that could not be stored and stores it when the file is free', async () => {
  const fw = firewall(h.app)
  const p = holdPause()
  try {
    fw.ban('instance' as never, '203.0.113.7', 600, 'test ban', { auto: true })
    fw.flushBans()
    assert.ok(fw.bans('instance' as never).some((b) => b.ip.startsWith('203.0.113.7')), 'held in memory')
    p.unlock()
    fw.flushBans()
    assert.equal(Number((h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM firewall_bans WHERE ip LIKE '203.0.113.7%'").get() as { n: number }).n), 1, 'stored after the lock')
  } finally { p.end() }
})

test('shutdown writes what waits when the file is free, and says what it could not write', () => {
  const p = holdPause()
  try {
    h.app.activity.record({ action: 'zz.audit.shutdown' as never, actor: { kind: 'system', id: null, label: 'test' }, target: { type: 'x', id: 'shutdown' } })
    assert.ok(deferredStats(h.app.admin.db).records >= 1)
    const errors: string[] = []
    const orig = console.error
    console.error = (...a: unknown[]) => { errors.push(a.map(String).join(' ')) }
    try { assert.ok(flushOnStop(h.app, 50) >= 1) } finally { console.error = orig }
    assert.ok(errors.some((e) => /could not be written before the server stopped/.test(e)))
    p.unlock()
    assert.equal(flushOnStop(h.app, 50), 0)
    assert.equal(Number((h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'zz.audit.shutdown'").get() as { n: number }).n), 1)
  } finally { p.end(); h.app.admin.db.exec('PRAGMA busy_timeout = 5000') }
})

// ------------------------------------------------------------------------------------------------ the CLI's pause, unlock, the lease cap

test('a vacuum started by the CLI pauses this server\'s saving, and its queue is written after the CLI ends', async () => {
  const raw = new DatabaseSync(FILE)
  raw.exec('PRAGMA busy_timeout = 5000')
  const ins = raw.prepare("INSERT INTO meta (key, value) VALUES ('zz_bulk.' || hex(randomblob(8)), hex(randomblob(524288)))")
  raw.exec('BEGIN'); for (let i = 0; i < 400; i++) ins.run(); raw.exec('COMMIT')
  raw.exec("DELETE FROM meta WHERE key LIKE 'zz_bulk.%' AND rowid % 2 = 0; PRAGMA wal_checkpoint(TRUNCATE)")
  raw.close()
  const env: NodeJS.ProcessEnv = { ...process.env, SEPARE_DATA_DIR: h.dir, SEPARE_DATABASE_URL: 'sqlite:', SEPARE_ENV_FILE: 'none', SEPARE_PUBLIC_URL: 'http://cms.test' }
  delete env.SEPARE_DATABASE_SCHEMA
  const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'database', 'vacuum', '--yes'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
  let err = ''
  child.stderr!.on('data', (d) => { err += String(d) })
  let done = false
  const exited = new Promise<number | null>((ok) => child.once('exit', (c) => { done = true; ok(c) }))
  let refused: { status: number; ms: number } | null = null
  // Poll until the CLI's pause is seen or the CLI has ended, not a fixed number of times: on a loaded machine the CLI
  // takes seconds to start, and a fixed count ran out before its pause began.
  const until = Date.now() + 120e3
  for (let i = 0; !refused && !done && Date.now() < until; i++) {
    const t0 = performance.now()
    const w = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: `cli${i}`, permissions: ['admin'] } })
    if (w.status === 503 && w.json.error.code === 'maintenance_in_progress') refused = { status: w.status, ms: performance.now() - t0 }
    else await new Promise((r) => setTimeout(r, 10))
  }
  if (!refused || refused.ms >= 2500) await exited // a failure here must not leave the CLI's lock to the next tests
  assert.ok(refused, `the server saw the CLI's pause (${err})`)
  // Refused at once, not after the 5 s busy timeout; half of it leaves room for a loaded machine.
  assert.ok(refused.ms < 2500, `refused in ${Math.round(refused.ms)} ms`)
  assert.equal(Number((h.app.admin.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout), 0)
  const real = sessionClock.now
  sessionClock.now = () => real() + 7200e3
  try { assert.equal((await h.call('GET', '/v1/auth/me')).status, 200) } finally { sessionClock.now = real }
  assert.equal(await exited, 0, err)
  // The pause is over: saving works, and the queued touch is written by the queue's own retry.
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'after cli', permissions: ['admin'] } })).status, 201)
  for (let i = 0; i < 40 && deferredStats(h.app.admin.db).items; i++) await new Promise((r) => setTimeout(r, 100))
  assert.equal(deferredStats(h.app.admin.db).items, 0)
  assert.equal(Number((h.app.admin.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout), 5000)
  h.app.admin.db.exec("DELETE FROM meta WHERE key LIKE 'zz_bulk.%'")
})

test('unlock: refused while the holder runs on this host, --force clears it with a warning, a stale lock is cleared; all audited', async () => {
  const s = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
  const holder = `${hostname()}:${s.pid}:dbm_stuck`
  try {
    assert.ok(acquireLease(h.app, holder, 60_000))
    h.app.admin.settings.set('database.maintenance.pause', { database: 'main', action: 'vacuum', title: 'Vacuum (full)', holder, since: new Date().toISOString(), estimateSeconds: 10 })
    assert.equal(writePause(h.app)?.holder, holder)
    assert.throws(() => unlockMaintenance(h.app), (e: Error & { code?: string }) => e.code === 'maintenance_busy')
    const r = unlockMaintenance(h.app, { force: true })
    assert.deepEqual([r.cleared, (r as { forced?: boolean }).forced], [true, true])
    assert.equal(leaseOf(h.app), null)
    assert.equal(writePause(h.app), null)
    assert.equal(Number((h.app.admin.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout), 5000)
  } finally { s.kill('SIGKILL') }
  // A stale lock (a dead holder): the CLI clears it without --force.
  assert.ok(acquireLease(h.app, `${hostname()}:999999:dbm_dead`, 60_000))
  const env: NodeJS.ProcessEnv = { ...process.env, SEPARE_DATA_DIR: h.dir, SEPARE_DATABASE_URL: 'sqlite:', SEPARE_ENV_FILE: 'none', SEPARE_PUBLIC_URL: 'http://cms.test' }
  delete env.SEPARE_DATABASE_SCHEMA
  const cli = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'database', 'unlock', '--json'], { env, encoding: 'utf8', timeout: 60_000 })
  assert.equal(cli.status, 0, cli.stderr + cli.stdout)
  assert.equal(JSON.parse(cli.stdout).cleared, true)
  await new Promise((r) => setImmediate(r))
  assert.equal(Number((h.app.admin.db.prepare("SELECT COUNT(*) AS n FROM audit_log WHERE action = 'database.maintenance_unlocked'").get() as { n: number }).n), 2)
  assert.deepEqual(unlockMaintenance(h.app), { cleared: false, message: 'Nothing to unlock: no maintenance lock, pause or run is stored' })
})

test('a live holder keeps an expired lease at most once more its own length; the holder records its process start', async () => {
  const s = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 120000)'], { stdio: 'ignore' })
  try {
    const now = Date.now()
    const holder = `${hostname()}:${s.pid}:dbm_cap::${now - 600_000}`
    assert.ok(acquireLease(h.app, holder, 1, now - 590_000)) // taken 10 minutes ago for 10 seconds
    assert.equal(leaseOf(h.app), null, 'far past twice its length: not held')
    releaseLease(h.app, holder)
    const fresh = `${hostname()}:${s.pid}:dbm_cap2::${now - 30_000}`
    assert.ok(acquireLease(h.app, fresh, 20_000, now - 30_000)) // expired 10 s ago after a 20 s lease
    assert.equal(leaseOf(h.app)?.holder, fresh, 'within its length past expiry: still held')
    releaseLease(h.app, fresh)
  } finally { s.kill('SIGKILL') }
  const mine = parseHolder(holderId('dbm_x'))!
  assert.equal(mine.pid, process.pid)
  assert.ok(mine.since && Math.abs(mine.since - Date.now()) < 5000)
  if (process.platform === 'linux') assert.ok(mine.start, 'Linux: the process start from /proc')
  void recentRuns
})
