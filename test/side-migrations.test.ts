// TES-555: the versioned steps of the side SQLite files (analytics.db, the firewall's shared state). A file made before
// the runner (its baseline schema, no version) is upgraded with its rows kept; a later step applies once and keeps the
// data; a failing step changes nothing; a file of a newer Separe is refused.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { DatabaseSync } from 'node:sqlite'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { migrateSideDb, sideDir, sideSteps, sideVersion } from '../src/store/side-migrations.ts'
import { AnalyticsStore } from '../src/analytics/store.ts'
import { SharedState } from '../src/firewall/shared.ts'
import { SepareError } from '../src/lib/errors.ts'

const temp = () => mkdtempSync(join(tmpdir(), 'separe-side-'))
const schemaOf = (file: string) => {
  const db = new DatabaseSync(file, { readOnly: true })
  try { return (db.prepare("SELECT type, name, sql FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all() as unknown[]).map((r) => JSON.stringify(r)) } finally { db.close() }
}
/** A file as Separe 0.102.0 left it: the baseline's tables (the same SQL the store ran then), rows, no version. */
const legacy = (file: string, area: 'analytics' | 'firewall', rows: string) => {
  const db = new DatabaseSync(file)
  db.exec(readFileSync(join(sideDir(area), '001_baseline.sql'), 'utf8'))
  db.exec(rows)
  db.close()
}

for (const area of ['analytics', 'firewall'] as const) {
  test(`TES-555 ${area}: each folder starts with an idempotent baseline`, () => {
    const steps = sideSteps(sideDir(area))
    assert.equal(steps[0]?.name, '001_baseline.sql')
    assert.deepEqual(steps.map((s) => s.level), steps.map((_, i) => i + 1), 'numbered 001, 002, … without gaps')
    for (const stmt of steps[0].sql.split(';').map((x) => x.replace(/--.*$/gm, '').trim()).filter(Boolean)) {
      assert.match(stmt, /^(CREATE (TABLE|INDEX) IF NOT EXISTS|DROP (TABLE|INDEX) IF EXISTS|INSERT OR IGNORE)/, `the baseline runs on a file made before the runner: ${stmt.slice(0, 60)}`)
    }
  })
}

test('TES-555 analytics.db of 0.102.0 is upgraded in place, rows kept, and matches a fresh file', () => {
  const dir = temp()
  try {
    const old = join(dir, 'old.db'), fresh = join(dir, 'fresh.db')
    legacy(old, 'analytics', "INSERT INTO meta (k, v) VALUES ('secret', 's3cret'); INSERT INTO requests (ts, project, method, route, grp, status, ms, principal) VALUES (1, 'p1', 'GET', '/x', 'api', 200, 1.5, 'anon');")
    const a = new AnalyticsStore(old)
    assert.equal(sideVersion(a.db), sideSteps(sideDir('analytics')).at(-1)!.level)
    assert.equal(a.getMeta('secret'), 's3cret')
    assert.equal((a.db.prepare('SELECT COUNT(*) AS n FROM requests').get() as { n: number }).n, 1)
    a.close()
    new AnalyticsStore(fresh).close()
    assert.deepEqual(schemaOf(old), schemaOf(fresh), 'an upgraded file has the schema of a new one')
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('TES-555 the firewall shared state of 0.102.0 keeps its bans across the upgrade', () => {
  const dir = temp()
  try {
    const old = join(dir, 'fw.db')
    legacy(old, 'firewall', "UPDATE meta SET v = 7 WHERE k = 'seq'; INSERT INTO bans (scope, ip, reason, auto, created_at, until, seq, origin) VALUES ('*', '203.0.113.9', 'manual', 0, 1, 9999999999999, 7, 'x');")
    const s = new SharedState(old)
    s.close()
    const db = new DatabaseSync(old)
    try {
      assert.equal(sideVersion(db), sideSteps(sideDir('firewall')).at(-1)!.level)
      assert.equal((db.prepare("SELECT v FROM meta WHERE k = 'seq'").get() as { v: number }).v, 7, 'the sequence is kept')
      assert.equal((db.prepare('SELECT reason FROM bans WHERE ip = ?').get('203.0.113.9') as { reason: string }).reason, 'manual')
    } finally { db.close() }
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('TES-555 a later step applies once and keeps the data; a failing step changes nothing', () => {
  const dir = temp()
  try {
    const steps = join(dir, 'steps'); const file = join(dir, 'a.db')
    mkdirSync(steps)
    copyFileSync(join(sideDir('analytics'), '001_baseline.sql'), join(steps, '001_baseline.sql'))
    const db = new DatabaseSync(file)
    assert.deepEqual(migrateSideDb(db, steps, 'test.db'), ['001_baseline.sql'])
    db.exec("INSERT INTO alert_state (project, rule, state, since, checked) VALUES ('p1', 'r1', 'ok', 1, 1)")

    writeFileSync(join(steps, '002_alert_note.sql'), 'ALTER TABLE alert_state ADD COLUMN note TEXT;\n')
    assert.deepEqual(migrateSideDb(db, steps, 'test.db'), ['002_alert_note.sql'])
    assert.deepEqual(migrateSideDb(db, steps, 'test.db'), [], 'nothing twice')
    assert.equal(sideVersion(db), 2)
    assert.deepEqual({ ...(db.prepare('SELECT rule, note FROM alert_state').get() as object) }, { rule: 'r1', note: null })

    // A second connection (another process) finds the file current.
    const other = new DatabaseSync(file)
    assert.deepEqual(migrateSideDb(other, steps, 'test.db'), [])
    other.close()

    writeFileSync(join(steps, '003_broken.sql'), 'CREATE TABLE half (x INTEGER);\nALTER TABLE no_such_table ADD COLUMN y TEXT;\n')
    assert.throws(() => migrateSideDb(db, steps, 'test.db'), (e: unknown) => e instanceof SepareError && e.code === 'migration_failed' && !!e.hint)
    assert.equal(sideVersion(db), 2, 'the version stays')
    assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'half'").get(), undefined, 'the step is rolled back whole')
    db.close()
  } finally { rmSync(dir, { recursive: true, force: true }) }
})

test('TES-555 a file of a newer Separe is refused', () => {
  const dir = temp()
  try {
    const file = join(dir, 'analytics.db')
    new AnalyticsStore(file).close()
    const db = new DatabaseSync(file)
    db.prepare("UPDATE meta SET v = '999' WHERE k = 'schema_version'").run()
    db.close()
    assert.throws(() => new AnalyticsStore(file), (e: unknown) => e instanceof SepareError && e.code === 'database_schema_unknown' && /999/.test(e.message) && !!e.hint)
  } finally { rmSync(dir, { recursive: true, force: true }) }
})
