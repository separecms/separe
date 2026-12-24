// TES-460 (review, finding 1): heavy maintenance of the main SQLite file (a full VACUUM holds its write lock for the
// whole statement) must not freeze the server. While it runs: a GET with a stale session (it touches last_seen_at)
// answers, the event loop never waits for the lock, and a change is refused at once with 503 maintenance_in_progress.
// SQLite only: Postgres has no file-wide write lock.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { securityHarness } from './security-helpers.ts'
import { sessionClock } from '../src/auth/sessions.ts'
import { spawn } from 'node:child_process'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { App } from '../src/server/context.ts'
import { loadConfig } from '../src/config.ts'
import { waitForRun, testHooks, leaseOf, recentRuns, startMaintenance } from '../src/store/maintenance/index.ts'
import { writePause } from '../src/store/maintenance/pause.ts'

const h = await securityHarness()
after(() => h.cleanup())
const M = '/v1/instance/database/maintenance'
const OWNER_PASSWORD = 'owner-password-1'

/** Wait until another connection cannot take the write lock (the worker's VACUUM holds it). */
async function lockHeld(file: string, ms = 10_000): Promise<boolean> {
  const probe = new DatabaseSync(file)
  probe.exec('PRAGMA busy_timeout = 0')
  try {
    for (const end = Date.now() + ms; Date.now() < end;) {
      try { probe.exec('BEGIN IMMEDIATE'); probe.exec('ROLLBACK') } catch { return true }
      await new Promise((r) => setTimeout(r, 5))
    }
    return false
  } finally { probe.close() }
}

test('a full VACUUM of a large main database: reads answer, the event loop stays free, a change gets a fast 503', async () => {
  const file = join(h.dir, 'separe.db')
  const raw = new DatabaseSync(file)
  raw.exec('PRAGMA busy_timeout = 5000')
  // Bulk rows in a table of the schema: a table of its own would make the database one the server refuses (0.84)
  const ins = raw.prepare("INSERT INTO meta (key, value) VALUES ('zz_bulk.' || hex(randomblob(8)), hex(randomblob(524288)))")
  raw.exec('BEGIN'); for (let i = 0; i < 400; i++) ins.run(); raw.exec('COMMIT')
  raw.exec("DELETE FROM meta WHERE key LIKE 'zz_bulk.%' AND rowid % 2 = 0")
  raw.exec('PRAGMA wal_checkpoint(TRUNCATE)')
  raw.close()

  const start = await h.call('POST', M, { body: { action: 'vacuum', confirm: true, currentPassword: OWNER_PASSWORD } })
  assert.equal(start.status, 202, start.text)
  assert.ok(await lockHeld(file), 'the VACUUM took the write lock (make the table larger if it finished first)')
  const pause = writePause(h.app)
  assert.equal(pause?.database, 'main')

  let maxLag = 0, last = performance.now()
  const iv = setInterval(() => { const n = performance.now(); maxLag = Math.max(maxLag, n - last - 10); last = n }, 10)
  try {
    // A stale session: the request touches last_seen_at, which is a write.
    const real = sessionClock.now
    sessionClock.now = () => real() + 3600e3
    let me
    const t0 = performance.now()
    try { me = await h.call('GET', '/v1/auth/me') } finally { sessionClock.now = real }
    const getMs = performance.now() - t0
    assert.equal(me.status, 200, me.text)
    assert.ok(getMs < 500, `GET took ${Math.round(getMs)} ms`)

    // A change: refused at once, with Retry-After.
    const t1 = performance.now()
    const w = await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'during vacuum', permissions: ['admin'] } })
    const writeMs = performance.now() - t1
    assert.deepEqual([w.status, w.json.error.code], [503, 'maintenance_in_progress'], w.text)
    assert.ok(Number(w.headers.get('retry-after')) >= 5)
    assert.match(w.json.error.message, /Saving is paused/)
    assert.ok(writeMs < 500, `the refusal took ${Math.round(writeMs)} ms`)

    // Reads that are POSTs (GROQ) still answer.
    const q = await h.call('POST', `/p/${h.pid}/v1/data/query/production`, { body: { query: 'count(*[_type == "post"])' } })
    assert.equal(q.status, 200, q.text)

    // A write that slips through (a module writing on its own) fails fast as 503, not as a 500 after 5 seconds.
    const t2 = performance.now()
    assert.throws(() => h.app.admin.db.prepare("INSERT INTO meta (key, value) VALUES ('probe', '1') ON CONFLICT (key) DO UPDATE SET value = excluded.value").run(), /locked|busy/i)
    assert.ok(performance.now() - t2 < 200, 'a direct write fails at once (busy_timeout 0)')
    await new Promise((r) => setTimeout(r, 50))
    assert.ok(maxLag < 200, `the event loop waited ${Math.round(maxLag)} ms`)
  } finally { clearInterval(iv) }

  const done = await waitForRun(h.app, start.json.run.id, 120_000)
  assert.equal(done?.status, 'ok', JSON.stringify(done))
  // Saving works again, at the normal busy timeout, and the touch the pause held back was written.
  assert.equal(writePause(h.app), null)
  assert.equal(Number((h.app.admin.db.prepare('PRAGMA busy_timeout').get() as { timeout: number }).timeout), 5000)
  assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'after vacuum', permissions: ['admin'] } })).status, 201)
})

test('a run that only holds analytics.db pauses the analytics writers, never the saving of content', async () => {
  testHooks.delayMs = 1500
  try {
    const { AnalyticsStore } = await import('../src/analytics/sqlite/store.ts')
    new AnalyticsStore(join(h.dir, 'analytics.db')).close()
    const r = await h.call('POST', M, { body: { action: 'reindex', database: 'analytics', confirm: true, currentPassword: OWNER_PASSWORD } })
    assert.equal(r.status, 202, r.text)
    assert.equal(writePause(h.app)?.database, 'analytics')
    assert.equal((await h.call('POST', `/v1/projects/${h.pid}/tokens`, { body: { currentPassword: 'owner-password-1', label: 'analytics paused', permissions: ['admin'] } })).status, 201)
    // The jobs that write to analytics.db skip their ticks; the others run.
    let analytics = 0, other = 0
    const stopA = h.app.jobs.every('analytics-probe', { intervalMs: 20, firstMs: 0, run: () => { analytics++ } })
    const stopB = h.app.jobs.every('other-probe', { intervalMs: 20, firstMs: 0, run: () => { other++ } })
    await new Promise((x) => setTimeout(x, 200))
    stopA(); stopB()
    assert.equal(analytics, 0)
    assert.ok(other > 0)
    assert.equal((await waitForRun(h.app, r.json.run.id, 60_000))?.status, 'ok')
    assert.equal(writePause(h.app), null)
  } finally { testHooks.delayMs = 0 }
})

test('CLI: Ctrl-C during a full vacuum records the run as interrupted and frees the lock for the next process', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-maint-sigint-'))
  try {
    const setup = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
    setup.admin.db.close()
    const raw = new DatabaseSync(join(dir, 'separe.db'))
    raw.exec('PRAGMA busy_timeout = 5000')
    const ins = raw.prepare("INSERT INTO meta (key, value) VALUES ('zz_bulk.' || hex(randomblob(8)), hex(randomblob(524288)))")
    raw.exec('BEGIN'); for (let i = 0; i < 400; i++) ins.run(); raw.exec('COMMIT')
    raw.exec("DELETE FROM meta WHERE key LIKE 'zz_bulk.%' AND rowid % 2 = 0; PRAGMA wal_checkpoint(TRUNCATE)")
    raw.close()
    const env: NodeJS.ProcessEnv = { ...process.env, SEPARE_DATA_DIR: dir, SEPARE_DATABASE_URL: 'sqlite:', SEPARE_ENV_FILE: 'none', SEPARE_PUBLIC_URL: 'http://cms.test' }
    delete env.SEPARE_DATABASE_SCHEMA
    const child = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '../src/cli.ts'), 'database', 'vacuum', '--yes'], { env, stdio: ['ignore', 'pipe', 'pipe'] })
    let err = ''
    child.stderr!.on('data', (d) => { err += String(d) })
    const exited = new Promise<number | null>((ok) => child.once('exit', (code) => ok(code)))
    for (let i = 0; i < 600 && !/started/.test(err); i++) await new Promise((r) => setTimeout(r, 50))
    assert.match(err, /started/)
    assert.ok(await lockHeld(join(dir, 'separe.db')), 'the VACUUM holds the write lock')
    child.kill('SIGINT')
    assert.equal(await exited, 130, err)
    assert.match(err, /interrupted \(SIGINT\)/)
    const app = new App(loadConfig({ dataDir: dir, publicUrl: 'http://cms.test' }))
    try {
      assert.equal(leaseOf(app), null, 'the lock is free: released, or its holder is gone')
      assert.equal(recentRuns(app)[0].status, 'interrupted')
      const quick = await startMaintenance(app, { action: 'quick-check' }, { actor: { kind: 'system', id: 'test', label: 'test' }, via: 'system' })
      assert.equal((await waitForRun(app, quick.id, 60_000))?.status, 'ok', 'the file is intact (the interrupted VACUUM rolled back)')
    } finally { app.admin.db.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
