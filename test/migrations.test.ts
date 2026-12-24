// The migration runner (src/store/migrations.ts) on SQLite and on Postgres (the Postgres half needs a scratch database:
// `npm run test:pg` or SEPARE_TEST_PG_URL): a sample migration on top of the real baseline, a failing one, what the
// runner refuses, and the squash path of scripts/squash-migrations.mjs (0.84, W-H): a database made before a squash is
// stamped to the new baseline (after running the squashed files it lacks), and one with an unknown schema is refused.
// The upgrade from the latest release is test/upgrade.test.ts.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { copyFileSync, cpSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { openPostgres, PgDatabase } from '../src/store/postgres/db.ts'
import { BASELINE_SCHEMA, describeApplied, stampLine, loadSquashes, migrationNames, migrationStatus, migrationsDir, type MigrationEngine } from '../src/store/migrations.ts'
import { schemaChecksum, schemaDiff, schemaDump } from '../src/store/schema-dump.ts'
import { SepareError } from '../src/lib/errors.ts'
import { postgresScratch, sqliteScratch, squashMigrations, type Scratch } from '../scripts/squash-migrations.mjs'
import { PG_URL, POSTGRES_ONLY } from './engines.ts'
import { flat } from './cli-helpers.ts'

interface Target {
  engine: MigrationEngine; skip: string | false
  /** A new, empty database; `open(dir)` opens it with the migration files of `dir` (default: the real ones). */
  create(): ((dir?: string) => DatabaseSync) & { /** The same database without the runner (no migration, no check). */ raw(): DatabaseSync }
  /** A scratch database for the squash script. */
  scratch(): Promise<Scratch>
}

const schemas: string[] = []
after(() => {
  if (!PG_URL || !schemas.length) return
  const admin = new PgDatabase(PG_URL)
  for (const s of schemas) { try { admin.exec(`DROP SCHEMA IF EXISTS "${s}" CASCADE`) } catch { /* best effort */ } }
  admin.close()
})

const targets: Target[] = [
  {
    engine: 'sqlite', skip: false,
    create: () => { const file = join(mkdtempSync(join(tmpdir(), 'separe-migrations-')), 'separe.db'); return Object.assign((dir?: string) => openDatabase(file, { migrationsDir: dir ?? baselineOnly('sqlite') }), { raw: () => new DatabaseSync(file) }) },
    scratch: async () => sqliteScratch(),
  },
  {
    engine: 'postgres', skip: POSTGRES_ONLY,
    create: () => {
      const schema = `mig_${process.pid}_${randomBytes(4).toString('hex')}`
      schemas.push(schema)
      return Object.assign((dir?: string) => openPostgres(PG_URL!, { schema, migrationsDir: dir ?? baselineOnly('postgres') }) as unknown as DatabaseSync, { raw: () => new PgDatabase(PG_URL!, { schema }) as unknown as DatabaseSync })
    },
    scratch: () => postgresScratch(PG_URL!),
  },
]

/**
 * The frozen baseline of 0.140.0 (BASELINE_SCHEMA): the baseline file of the first squash record, or the real one in a
 * checkout that was never squashed. The runner tests build on it, so a squash of the real files does not change them.
 */
const frozenBaseline = (engine: MigrationEngine) => join(loadSquashes(migrationsDir(engine))[0]?.dir ?? migrationsDir(engine), '000_baseline.sql')
/** What a new database on the real files records: the files, and the stamp of each squash. */
const realApplied = (engine: MigrationEngine) => [...realFiles(engine), ...loadSquashes(migrationsDir(engine)).map((s) => `squash:${s.version}`)].sort()

/** A migrations directory: the frozen baseline of the engine plus the given files. */
function directory(engine: MigrationEngine, files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), `separe-migrations-${engine}-`))
  copyFileSync(frozenBaseline(engine), join(dir, '000_baseline.sql'))
  for (const [name, sql] of Object.entries(files)) writeFileSync(join(dir, name), sql)
  return dir
}
/**
 * The runner tests work on the frozen baseline alone (`open()` without a directory), so they keep their meaning as
 * real migrations are added; the real files are checked by test/upgrade.test.ts and the tests below that name them.
 */
const baselineDirs: Partial<Record<MigrationEngine, string>> = {}
const baselineOnly = (engine: MigrationEngine) => (baselineDirs[engine] ??= directory(engine, {}))
/** The real migration files of an engine. */
const realFiles = (engine: MigrationEngine) => migrationNames(migrationsDir(engine))
const applied = (db: DatabaseSync) => (db.prepare('SELECT name FROM _migrations_applied ORDER BY name').all() as { name: string }[]).map((r) => r.name)
const now = '2026-11-19T10:00:00.000Z'

// What a first released migration will look like: a new table, a new column on a table with rows, an index.
const SAMPLE = `
CREATE TABLE sample_notes (id TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE, body TEXT NOT NULL DEFAULT '');
ALTER TABLE users ADD COLUMN sample_flag INTEGER NOT NULL DEFAULT 0;
CREATE INDEX sample_notes_user ON sample_notes(user_id);
`

test('each engine starts with the baseline, and both engines have the same files', () => {
  assert.equal(realFiles('sqlite')[0], '000_baseline.sql')
  assert.deepEqual(realFiles('postgres'), realFiles('sqlite'))
})

for (const t of targets) {
  test(`${t.engine}: a sample migration applies on top of the baseline, once, and keeps the rows`, { skip: t.skip }, () => {
    const open = t.create()
    let db = open()
    assert.deepEqual(applied(db), ['000_baseline.sql'])
    db.prepare("INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES ('usr_m', 'm@example.com', 'M', 'active', ?, ?)").run(now, now)
    db.close()

    const dir = directory(t.engine, { '001_sample.sql': SAMPLE })
    db = open(dir)
    assert.deepEqual(applied(db), ['000_baseline.sql', '001_sample.sql'])
    assert.equal(Number((db.prepare("SELECT sample_flag FROM users WHERE id = 'usr_m'").get() as { sample_flag: number }).sample_flag), 0)
    db.prepare("INSERT INTO sample_notes (id, user_id) VALUES ('n1', 'usr_m')").run()
    db.close()

    db = open(dir) // a second start: nothing to do, nothing fails
    assert.deepEqual(applied(db), ['000_baseline.sql', '001_sample.sql'])
    assert.deepEqual({ ...(db.prepare("SELECT id, body FROM sample_notes").get() as object) }, { id: 'n1', body: '' })
    db.close()
  })

  test(`${t.engine}: files apply in numeric order, and a failing one is rolled back and not recorded`, { skip: t.skip }, () => {
    const open = t.create()
    const dir = directory(t.engine, {
      '001_sample.sql': SAMPLE,
      '002_broken.sql': 'CREATE TABLE sample_half (id TEXT PRIMARY KEY);\nALTER TABLE no_such_table ADD COLUMN x TEXT;',
      '010_after.sql': 'CREATE TABLE sample_after (id TEXT PRIMARY KEY);',
    })
    assert.throws(() => open(dir), /002_broken\.sql failed/)
    writeFileSync(join(dir, '002_broken.sql'), 'CREATE TABLE sample_half (id TEXT PRIMARY KEY);') // the fixed file, as a developer would retry it
    const db = open(dir)
    assert.deepEqual(applied(db), ['000_baseline.sql', '001_sample.sql', '002_broken.sql', '010_after.sql'])
    assert.equal(Number((db.prepare('SELECT COUNT(*) AS n FROM sample_half').get() as { n: number }).n), 0)
    db.close()
  })

  test(`${t.engine}: a database with migrations this version does not have is refused (database_schema_unknown)`, { skip: t.skip }, () => {
    const open = t.create()
    const db = open()
    // As Separe 0.68 and older recorded their numbered files.
    db.prepare("INSERT INTO _migrations_applied (name, applied_at) VALUES ('2200_releases.sql', ?), ('7805_meta_change_notice.sql', ?)").run(now, now)
    db.close()
    const dir = directory(t.engine, { '001_sample.sql': SAMPLE })
    assert.throws(() => open(dir), (e: unknown) => {
      assert.ok(e instanceof SepareError)
      assert.equal(e.code, 'database_schema_unknown')
      assert.match(e.message, /2200_releases\.sql, 7805_meta_change_notice\.sql/)
      assert.match(String(e.hint), /0\.68 or older cannot be upgraded/)
      return true
    })
  })
}

test('the two baselines describe the same schema: tables, columns in the same order, indexes', { skip: POSTGRES_ONLY }, () => {
  const lite = targets[0].create()()
  const pg = targets[1].create()() as unknown as PgDatabase
  const rows = (sql: string) => pg.worker.call<{ rows: Record<string, string>[] }>('query', [sql, []]).rows
  // TES-432: the search index is the one engine-specific part: SQLite keeps its text in FTS5 tables (search_fts,
  // search_grams and their shadow tables), Postgres in columns of search_docs (config, grams, tsv).
  const FTS = /^search_(fts|grams)(_|$)/
  const PG_ONLY: Record<string, string[]> = { search_docs: ['config', 'grams', 'tsv'] }
  const tables = (lite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[]).map((r) => r.name).filter((t) => !FTS.test(t))
  assert.deepEqual(rows("SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' ORDER BY table_name COLLATE \"C\"").map((r) => r.name), tables)
  assert.ok(tables.length >= 50, 'the tables were read') // a sanity check, not a count: workstreams remove tables
  for (const t of tables) {
    const a = (lite.prepare(`PRAGMA table_info("${t}")`).all() as { name: string }[]).map((c) => c.name)
    // Postgres adds a BIGSERIAL rowid where the stores read a table in insertion order.
    const b = rows(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${t}' ORDER BY ordinal_position`).map((c) => c.name).filter((c) => c !== 'rowid' && !PG_ONLY[t]?.includes(c))
    assert.deepEqual(b, a, `columns of ${t}`)
  }
  const indexes = (lite.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND sql IS NOT NULL").all() as { name: string }[]).map((r) => r.name)
  const pgIndexes = new Set(rows('SELECT indexname AS name FROM pg_indexes WHERE schemaname = current_schema()').map((r) => r.name))
  assert.deepEqual(indexes.filter((i) => !pgIndexes.has(i)), [], 'indexes of the SQLite baseline that the Postgres baseline lacks')
  lite.close()
  pg.close()
})

// ------------------------------------------------------------------------------------------------ failures and squashes

const dump = (db: DatabaseSync) => schemaDump(db as never)
const rows = (db: DatabaseSync, sql: string) => (db.prepare(sql).all() as Record<string, unknown>[]).map((r) => ({ ...r }))
/** A copy of `dir` (its top-level files) in a new directory: the squash moves files, the original stays as it was. */
function copyDir(engine: MigrationEngine, dir: string): string {
  const out = mkdtempSync(join(tmpdir(), `separe-squash-${engine}-`))
  for (const f of migrationNames(dir)) copyFileSync(join(dir, f), join(out, f))
  return out
}
const squash = (t: Target, dir: string) => squashMigrations({ allowed: true, version: '0.90.0', date: '2026-11-22', dirs: { [t.engine]: dir }, scratch: { [t.engine]: t.scratch } })

for (const t of targets) {
  test(`${t.engine}: a failing migration stops with migration_failed and a hint, and records nothing of it`, { skip: t.skip }, () => {
    const open = t.create()
    open().close()
    const dir = directory(t.engine, { '001_broken.sql': 'CREATE TABLE sample_half (id TEXT PRIMARY KEY);\nALTER TABLE no_such_table ADD COLUMN x TEXT;' })
    assert.throws(() => open(dir), (e: unknown) => {
      assert.ok(e instanceof SepareError)
      assert.equal(e.code, 'migration_failed')
      assert.match(e.message, /migration 001_broken\.sql failed/)
      assert.match(String(e.hint), /rolled back/)
      assert.deepEqual((e.details as { applied: string[] }).applied, ['000_baseline.sql'])
      return true
    })
    const db = open()
    assert.deepEqual(applied(db), ['000_baseline.sql'])
    assert.throws(() => db.prepare('SELECT 1 FROM sample_half').get(), 'the half of the failed migration was rolled back')
    db.close()
  })

  test(`${t.engine}: the baseline → a sample migration → a squash → start: stamped, data intact, schema of a fresh install`, { skip: t.skip }, async () => {
    const open = t.create()
    let db = open() // the baseline
    db.prepare("INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES ('usr_m', 'm@example.com', 'M', 'active', ?, ?)").run(now, now)
    db.close()
    const dir = directory(t.engine, { '001_sample.sql': SAMPLE }) // 0.84 with its first migration
    db = open(dir)
    db.prepare("INSERT INTO sample_notes (id, user_id, body) VALUES ('n1', 'usr_m', 'kept')").run()
    db.prepare("UPDATE users SET sample_flag = 1 WHERE id = 'usr_m'").run()
    const data = (d: DatabaseSync) => ({ users: rows(d, "SELECT id, email, sample_flag FROM users WHERE id = 'usr_m'"), notes: rows(d, 'SELECT id, user_id, body FROM sample_notes') })
    const before = data(db)
    const schemaBefore = dump(db)
    const appliedBefore = applied(db)
    db.close()

    const squashed = copyDir(t.engine, dir)
    const [result] = await squash(t, squashed)
    assert.deepEqual(result.squashed, ['000_baseline.sql', '001_sample.sql'])
    assert.deepEqual(migrationNames(squashed), ['000_baseline.sql'], 'the squashed files moved into the record')
    const [record] = loadSquashes(squashed)
    assert.equal(record.version, '0.90.0')
    assert.equal(record.schema, schemaChecksum(schemaBefore), 'the record has the schema the migrations built')
    assert.equal(readFileSync(join(squashed, 'squashed', '0.90.0', '001_sample.sql'), 'utf8'), SAMPLE)
    assert.equal(migrationStatus(appliedBefore.map((name) => ({ name })), squashed, t.engine).state, 'pending')

    const said: string[] = []
    const log = console.log
    console.log = (l: unknown) => { said.push(String(l)) }
    try { db = open(squashed) } finally { console.log = log } // the first start after the squash: stamped, nothing re-run
    assert.deepEqual(applied(db), ['000_baseline.sql', 'squash:0.90.0'])
    // TES-745: the server says it in one line (the installer repeats it), and doctor and `database status` agree.
    assert.deepEqual(said.filter((l) => l.includes('stamped')).map((l) => l.replace(/^\[separe\] (The database|The Postgres schema) \S+: /, '')),
      ['recognized the database of an earlier release (latest migration 001_sample.sql) and stamped it to the baseline of 0.90.0; nothing changed in the data'])
    assert.equal(describeApplied(applied(db)), 'the baseline of 0.90.0')
    assert.deepEqual(data(db), before)
    assert.deepEqual(schemaDiff(dump(db), schemaBefore), [])
    db.close()
    db = open(squashed) // and again: nothing to do
    assert.deepEqual(applied(db), ['000_baseline.sql', 'squash:0.90.0'])
    assert.equal(migrationStatus(rows(db, 'SELECT name FROM _migrations_applied') as { name: string }[], squashed, t.engine).state, 'current')
    db.close()

    const fresh = t.create()(squashed) // a new database on the squashed baseline: the same schema, stamped at once
    assert.deepEqual(applied(fresh), ['000_baseline.sql', 'squash:0.90.0'])
    assert.deepEqual(schemaDiff(dump(fresh), schemaBefore), [])
    fresh.close()

    // A migration after the squash applies as on any release.
    writeFileSync(join(squashed, '002_after.sql'), 'CREATE TABLE sample_after (id TEXT PRIMARY KEY);')
    db = open(squashed)
    assert.deepEqual(applied(db), ['000_baseline.sql', '002_after.sql', 'squash:0.90.0'])
    assert.equal(describeApplied(applied(db)), 'the baseline of 0.90.0 and 1 migration after it (latest 002_after.sql)')
    db.close()
  })

  test(`${t.engine}: a database behind the squash runs the squashed migrations it lacks first, then is stamped`, { skip: t.skip }, async () => {
    const open = t.create()
    let db = open() // made before 001_sample existed
    db.prepare("INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES ('usr_b', 'b@example.com', 'B', 'active', ?, ?)").run(now, now)
    db.close()
    const squashed = directory(t.engine, { '001_sample.sql': SAMPLE })
    await squash(t, squashed)
    assert.deepEqual(migrationStatus([{ name: '000_baseline.sql' }], squashed, t.engine).squashes, [{ version: '0.90.0', run: ['001_sample.sql'], schema: 'unchecked' }])

    db = open(squashed)
    assert.deepEqual(applied(db), ['000_baseline.sql', 'squash:0.90.0'])
    assert.equal(Number((db.prepare("SELECT sample_flag FROM users WHERE id = 'usr_b'").get() as { sample_flag: number }).sample_flag), 0)
    db.prepare("INSERT INTO sample_notes (id, user_id) VALUES ('n2', 'usr_b')").run()
    const fresh = t.create()(squashed)
    assert.deepEqual(schemaDiff(dump(db), dump(fresh)), [])
    fresh.close()
    db.close()
    assert.equal(stampLine('The database x.db', { version: '0.90.0' }, '000_baseline.sql', 1),
      'The database x.db: recognized the database of an earlier release (latest migration 000_baseline.sql), applied the 1 migration it lacked and stamped it to the baseline of 0.90.0')
    assert.equal(describeApplied(['000_baseline.sql', '001_a.sql', '002_b.sql']), '3 migrations (latest 002_b.sql)', 'a database never squashed')
  })

  test(`${t.engine}: a table or an index added to a stamped database does not stop the next start`, { skip: t.skip }, async () => {
    const dir = directory(t.engine, { '001_sample.sql': SAMPLE })
    await squash(t, dir)
    const open = t.create()
    let db = open(dir) // a new database: the squashed baseline and its stamp
    db.exec('CREATE INDEX own_index ON users (name)')
    db.exec('CREATE TABLE own_table (id TEXT PRIMARY KEY)')
    const status = migrationStatus(applied(db).map((name) => ({ name })), dir, t.engine, () => schemaChecksum(dump(db)))
    assert.deepEqual([status.state, status.baseline], ['current', null])
    db.close()
    db = open(dir)
    assert.deepEqual(applied(db), ['000_baseline.sql', 'squash:0.90.0'])
    db.close()
  })

  test(`${t.engine}: a later squash whose record starts from an earlier squashed baseline replaces its stamp, without its record`, { skip: t.skip }, async () => {
    const first = directory(t.engine, { '001_sample.sql': SAMPLE })
    await squash(t, first) // a release with the squash 0.90.0, and a migration after it
    writeFileSync(join(first, '002_after.sql'), 'CREATE TABLE sample_after (id TEXT PRIMARY KEY);')
    const behind = t.create(), current = t.create()
    const early = copyDir(t.engine, first)
    cpSync(join(first, 'squashed'), join(early, 'squashed'), { recursive: true })
    rmSync(join(early, '002_after.sql'))
    for (const [open, dir] of [[behind, early], [current, first]] as const) {
      const db = open(dir)
      db.prepare("INSERT INTO users (id, email, name, status, created_at, updated_at) VALUES ('usr_l', 'l@example.com', 'L', 'active', ?, ?)").run(now, now)
      db.close()
    }
    const second = copyDir(t.engine, first) // the next squash, without the record of the first
    await squashMigrations({ allowed: true, version: '0.95.0', date: '2026-11-22', dirs: { [t.engine]: second }, scratch: { [t.engine]: t.scratch } })
    for (const [open, run] of [[behind, ['002_after.sql']], [current, []]] as const) {
      const raw = open.raw()
      const status = migrationStatus(applied(raw).map((name) => ({ name })), second, t.engine)
      raw.close()
      assert.deepEqual([status.state, status.unknown, status.squashes.map((s) => s.run)], ['pending', [], [run]])
      for (let start = 0; start < 2; start++) { // the second start has nothing to do
        const db = open(second)
        assert.deepEqual(applied(db), ['000_baseline.sql', 'squash:0.95.0'])
        assert.equal((db.prepare("SELECT name FROM users WHERE id = 'usr_l'").get() as { name: string }).name, 'L')
        db.prepare('SELECT COUNT(*) FROM sample_after').get()
        db.close()
      }
    }
  })

  test(`${t.engine}: a database whose schema matches no step of the squash is refused and left unchanged`, { skip: t.skip }, async () => {
    const open = t.create()
    let db = open()
    db.exec('CREATE TABLE rogue_table (id TEXT PRIMARY KEY)') // a change outside the migrations
    db.close()
    const squashed = directory(t.engine, { '001_sample.sql': SAMPLE })
    await squash(t, squashed)
    assert.throws(() => open(squashed), (e: unknown) => {
      assert.ok(e instanceof SepareError)
      assert.equal(e.code, 'database_schema_unknown')
      assert.match(e.message, /squashed baseline of 0\.90\.0: its schema is not the schema of 000_baseline\.sql in the squash record\. Nothing was changed/)
      assert.match(String(e.hint), /database status/)
      return true
    })
    db = open.raw() // the database is as it was
    assert.deepEqual(applied(db), ['000_baseline.sql'])
    assert.throws(() => db.prepare('SELECT 1 FROM sample_notes').get())
    db.close()
    // Without a squash it is refused too: its schema is not the baseline's.
    assert.throws(() => open(), (e: unknown) => e instanceof SepareError && e.code === 'database_schema_unknown' && /records only 000_baseline\.sql, but its schema is not that baseline's/.test(e.message))

    // Migrations the record does not list (a build that is not a release) are refused too.
    const other = t.create()
    other(directory(t.engine, { '001_other.sql': 'CREATE TABLE sample_other (id TEXT PRIMARY KEY);' })).close()
    assert.throws(() => other(squashed), (e: unknown) => e instanceof SepareError && e.code === 'database_schema_unknown' && /001_other\.sql, which the squash record does not list/.test(e.message))
  })
}

test('separe-server database status: no database, up to date, and a database the server would refuse (exit 1)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-migrate-status-'))
  const cli = (...args: string[]) => {
    const r = spawnSync(process.execPath, ['--disable-warning=ExperimentalWarning', join(import.meta.dirname, '..', 'src', 'cli.ts'), 'database', ...args], { encoding: 'utf8', env: { ...process.env, SEPARE_DATA_DIR: dir, SEPARE_DATABASE_URL: 'sqlite:', SEPARE_DATABASE_SCHEMA: '' } })
    return { code: r.status, out: r.stdout, err: r.stderr }
  }
  let r = cli('status')
  assert.equal(r.code, 0, r.err)
  assert.match(flat(r.out), new RegExp(`No database yet: the server creates it on the first start, with ${realFiles('sqlite').length} migrations? \\(${realFiles('sqlite').join(', ').replace(/\./g, '\\.')}`))
  const db = openDatabase(join(dir, 'separe.db'))
  r = cli('status', '--json')
  assert.equal(r.code, 0, r.err)
  const s = JSON.parse(r.out).migrations
  assert.equal(s.state, 'current')
  assert.deepEqual(s.applied.map((a: { name: string }) => a.name).sort(), realApplied('sqlite'))
  assert.deepEqual(s.pending, [])
  db.prepare("INSERT INTO _migrations_applied (name, applied_at) VALUES ('099_from_a_newer_release.sql', ?)").run(now)
  db.close()
  r = cli('status')
  assert.equal(r.code, 1)
  assert.match(r.out, /Unknown to this version \(1\): 099_from_a_newer_release\.sql/)
  assert.match(r.out, /The server will not start on this database/)
  assert.equal(cli('frobnicate').code, 1)
})

test('doctor: pending migrations are a warning ("Restart the server to apply N migrations"), in the CLI and in Health; an unknown one fails', async () => {
  const { runDoctor } = await import('../src/setup/doctor.ts')
  const dir = mkdtempSync(join(tmpdir(), 'separe-doctor-migrations-'))
  const env = { SEPARE_DATA_DIR: dir, SEPARE_DATABASE_URL: '', SEPARE_DATABASE_SCHEMA: '', SEPARE_SECRET_KEY: 'test-secret-key-for-doctor-migrations-0123456789' }
  const check = async (where: 'cli' | 'server') => (await runDoctor({ env, where, offline: true, only: ['migrations'] })).checks.find((c) => c.id === 'migrations')!
  // The database of an older release (0.140.0): the frozen baseline alone. Every later file of this version is pending:
  // the files after the baseline, and the squashed ones the database runs before it is stamped.
  const db = openDatabase(join(dir, 'separe.db'), { migrationsDir: baselineOnly('sqlite') })
  const pending = realFiles('sqlite').slice(1)
  const squashes = loadSquashes(migrationsDir('sqlite'))
  const stamp = squashes.map((s) => s.version).join(', ')
  assert.ok(pending.length || squashes.length, 'this version has something the 0.140.0 database lacks')
  for (const where of ['cli', 'server'] as const) {
    const c = await check(where)
    assert.equal(c.status, 'warn', `${where}: ${JSON.stringify(c)}`)
    assert.equal(c.message, pending.length
      ? `Restart the server to apply ${pending.length} migration${pending.length === 1 ? '' : 's'}: ${pending.slice(0, 5).join(', ')}${pending.length > 5 ? ', …' : ''}${stamp ? `; stamped to the squashed baseline of ${stamp} on the next start` : ''}`
      : `Restart the server to stamp the database to the squashed baseline of ${stamp}`)
    assert.match(String(c.hint), /run automatically when the server starts/)
    const details = c.details as { pending: string[]; squashes: { version: string; run: string[] }[] }
    assert.deepEqual(details.pending, pending)
    assert.deepEqual(details.squashes.map((s) => [s.version, s.run]), squashes.map((s) => [s.version, s.squashed.slice(1)]))
  }
  // A database of a newer release: the server would refuse it, so the check fails.
  db.prepare("INSERT INTO _migrations_applied (name, applied_at) VALUES ('099_from_a_newer_release.sql', ?)").run(now)
  db.close()
  for (const where of ['cli', 'server'] as const) {
    const c = await check(where)
    assert.equal(c.status, 'fail', where)
    assert.match(c.message, /099_from_a_newer_release\.sql/)
    assert.match(String(c.hint), /database_schema_unknown/)
  }
})

test('squash-migrations refuses what is not a squash, and a dry run writes nothing', async () => {
  const scratch = { sqlite: async () => sqliteScratch() }
  await assert.rejects(squashMigrations({ allowed: true, version: '0.90.0', dirs: { sqlite: directory('sqlite', {}) }, scratch }), /nothing to squash/)
  await assert.rejects(squashMigrations({ allowed: true, version: 'next', dirs: { sqlite: directory('sqlite', { '001_sample.sql': SAMPLE }) }, scratch }), /not a version/)
  await assert.rejects(squashMigrations({ version: '0.90.0', allowed: false, dirs: { sqlite: directory('sqlite', { '001_sample.sql': SAMPLE }) }, scratch }), /Squashing is closed/)
  await assert.rejects(squashMigrations({ allowed: true, version: '0.90.0', dirs: { sqlite: directory('sqlite', { '001_sample.sql': 'ALTER TABLE no_such_table ADD COLUMN x TEXT;' }) }, scratch }), /001_sample\.sql does not apply/)
  const dir = directory('sqlite', { '001_sample.sql': SAMPLE })
  await squashMigrations({ allowed: true, version: '0.90.0', dirs: { sqlite: dir }, scratch })
  writeFileSync(join(dir, '002_after.sql'), 'CREATE TABLE sample_after (id TEXT PRIMARY KEY);')
  await assert.rejects(squashMigrations({ allowed: true, version: '0.89.0', dirs: { sqlite: dir }, scratch }), /the last squash is 0\.90\.0/)
  const dry = await squashMigrations({ allowed: true, version: '0.95.0', dryRun: true, dirs: { sqlite: dir }, scratch })
  assert.deepEqual(dry[0].squashed, ['000_baseline.sql', '002_after.sql'])
  assert.ok(!existsSync(join(dir, 'squashed', '0.95.0')), 'a dry run writes nothing')
})

// ------------------------------------------------------------------------------------------------ review fixes (0.84)

for (const t of targets) {
  test(`${t.engine}: BASELINE_SCHEMA is the checksum of a fresh install of the frozen baseline`, { skip: t.skip }, () => {
    const db = t.create()()
    assert.equal(schemaChecksum(dump(db)), BASELINE_SCHEMA[t.engine], 'the baseline changed (it is frozen), or the schema dump did (CONTRIBUTING § Database migrations)')
    db.close()
  })
}

/** The baseline of an engine as a release tag has it, in a new directory; null without git or the tag. */
function releasedBaseline(engine: MigrationEngine, tag: string): string | null {
  const r = spawnSync('git', ['show', `${tag}:src/store/${engine}/migrations/000_baseline.sql`], { cwd: join(import.meta.dirname, '..'), encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })
  if (r.status !== 0) return null
  const dir = mkdtempSync(join(tmpdir(), `separe-migrations-${tag}-`))
  writeFileSync(join(dir, '000_baseline.sql'), r.stdout)
  return dir
}

for (const t of targets) {
  test(`${t.engine}: a database made by 0.82 (the same baseline name, another schema) is refused and left unchanged`, { skip: t.skip || (releasedBaseline(t.engine, 'v0.82.0') ? false : 'needs the v0.82.0 tag: git fetch --tags') }, () => {
    const open = t.create()
    open(releasedBaseline(t.engine, 'v0.82.0')!).close()
    let db = open.raw()
    const before = schemaChecksum(dump(db))
    const rows = db.prepare('SELECT name, applied_at FROM _migrations_applied').all() as { name: string; applied_at: string }[]
    const status = migrationStatus(rows, baselineOnly(t.engine), t.engine, () => schemaChecksum(dump(db)))
    assert.equal(status.baseline, 'differs')
    assert.equal(status.state, 'unknown')
    // On the real files (a squashed baseline) it matches no step of the squash record: refused too.
    assert.equal(migrationStatus(rows, migrationsDir(t.engine), t.engine, () => schemaChecksum(dump(db))).state, 'unknown')
    db.close()
    assert.throws(() => open(), (e: unknown) => {
      assert.ok(e instanceof SepareError)
      assert.equal(e.code, 'database_schema_unknown')
      assert.match(e.message, /records only 000_baseline\.sql, but its schema is not that baseline's: it was made by a release older than 0\.140\.0/)
      assert.match(String(e.hint), /start Separe 0\.250\.0 on it once, then this version/)
      return true
    })
    db = open.raw()
    assert.equal(schemaChecksum(dump(db)), before, 'nothing was changed')
    db.close()
  })

  test(`${t.engine}: processes that start at once on a new database all start, and the baseline runs once`, { skip: t.skip }, async () => {
    const target = t.engine === 'sqlite' ? join(mkdtempSync(join(tmpdir(), 'separe-race-')), 'separe.db') : `race_${process.pid}_${randomBytes(4).toString('hex')}`
    if (t.engine === 'postgres') schemas.push(target)
    const mod = join(import.meta.dirname, '..', 'src', 'store', t.engine === 'postgres' ? 'postgres' : 'sqlite', 'db.ts')
    const code = `const m = await import(${JSON.stringify(mod)}); const target = ${JSON.stringify(target)}
      try { const db = ${t.engine === 'postgres' ? 'm.openPostgres(process.env.SEPARE_TEST_PG_URL, { schema: target })' : 'm.openDatabase(target)'}; console.log('ok', db.prepare('SELECT COUNT(*) AS n FROM _migrations_applied').get().n); db.close() }
      catch (e) { console.log('FAIL', e.code ?? '', e.message.slice(0, 200)) }`
    const script = join(mkdtempSync(join(tmpdir(), 'separe-race-script-')), 'start.ts') // a file, not -e: the Postgres worker thread needs a module URL
    writeFileSync(script, code)
    const runs = await Promise.all(Array.from({ length: 5 }, () => new Promise<string>((done) => {
      const c = spawn(process.execPath, ['--disable-warning=ExperimentalWarning', script], { stdio: ['ignore', 'pipe', 'inherit'] })
      let out = ''
      c.stdout.on('data', (d) => { out += d })
      c.on('close', () => done(out.trim()))
    })))
    assert.deepEqual(runs, Array(5).fill(`ok ${realApplied(t.engine).length}`), runs.join('\n'))
  })
}

test('postgres: a database in the public schema with pg_trgm there is stamped to a squash (extension objects are not its schema)', { skip: POSTGRES_ONLY }, async (ctx) => {
  const admin = new PgDatabase(PG_URL!)
  const name = `separe_trgm_${process.pid}_${randomBytes(3).toString('hex')}`
  try { admin.exec(`CREATE DATABASE ${name}`) } catch (e) { admin.close(); ctx.skip(`CREATE DATABASE is not allowed here: ${(e as Error).message}`); return }
  const url = new URL(PG_URL!)
  url.pathname = `/${name}`
  try {
    const dir = directory('postgres', { '001_sample.sql': SAMPLE })
    let db = openPostgres(url.toString(), { migrationsDir: dir }) // a release with 001_sample, in the public schema
    db.exec('CREATE EXTENSION IF NOT EXISTS pg_trgm SCHEMA public') // as the search does on its first start
    db.close()
    await squashMigrations({ allowed: true, version: '0.90.0', date: '2026-11-22', dirs: { postgres: dir }, scratch: { postgres: () => postgresScratch(PG_URL!) } })
    db = openPostgres(url.toString(), { migrationsDir: dir })
    assert.deepEqual(applied(db as unknown as DatabaseSync), ['000_baseline.sql', 'squash:0.90.0'])
    db.close()
    openPostgres(url.toString(), { migrationsDir: dir }).close() // the baseline check accepts it afterwards
  } finally {
    try { admin.exec(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`) } catch { /* best effort */ }
    admin.close()
  }
})
