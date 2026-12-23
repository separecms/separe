#!/usr/bin/env node
// Squash the schema migrations into a new baseline (0.84, W-H). Squashing is closed since the squash of 0.251.0:
// SQUASHES_ALLOWED is false (CONTRIBUTING § Database migrations › The squashed baseline).
//
//   node scripts/squash-migrations.mjs <version> [--dry-run] [--pg-url <scratch postgres url>] [--date YYYY-MM-DD]
//     [--baseline-sqlite <file> --baseline-postgres <file>]
//
// For both engines it folds 000_baseline.sql and every NNN_*.sql into a new 000_baseline.sql, and moves the old files
// into src/store/<engine>/migrations/squashed/<version>/ with a record.json: the squashed names and the schema checksum
// (src/store/schema-dump.ts) after each one. The runner uses the record to stamp a database made before the squash
// to the new baseline on its next start, after running the squashed files it still lacks (src/store/migrations.ts).
//
// The checksums are measured, not guessed: each file is applied to a scratch database of its engine, SQLite in memory
// and Postgres in a throwaway schema (--pg-url, or a throwaway Postgres 17 in Docker, scripts/throwaway-postgres.mjs).
// The new baseline is applied to another scratch database and must give the last checksum. Nothing is written when a
// check fails. A new database must have the same rows on both (the default organization, search settings). By default
// the new baseline is the old files one after another; --baseline-<engine> takes one written cleanly instead.
// Afterwards: `git add -A src/store/*/migrations`, run the gates, commit `chore(db): squash migrations into the
// <version> baseline`.
import { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { randomBytes } from 'node:crypto'
import { pathToFileURL } from 'node:url'
import { BASELINE, SQUASHES_ALLOWED, loadSquashes, migrationNames, migrationsDir } from '../src/store/migrations.ts'
import { schemaChecksum, schemaDiff, schemaDump } from '../src/store/schema-dump.ts'
import { compareVersions, normalizeVersion } from '../src/lib/semver.ts'

/** The rows of a new database, by table (times left out: each database has its own). */
function rowsOf(tables, read) {
  const plain = (v) => (v instanceof Uint8Array ? Buffer.from(v).toString('hex') : typeof v === 'string' && /^\d{4}-\d\d-\d\dT[\d:.]+Z$/.test(v) ? '<time>' : String(v))
  const out = {}
  for (const t of [...tables].sort()) {
    const rows = read(t).map((r) => JSON.stringify(Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? null : plain(v)])))).sort()
    if (rows.length) out[t] = rows
  }
  return out
}

/** A scratch SQLite database in memory. */
export function sqliteScratch() {
  const db = new DatabaseSync(':memory:')
  // Shadow tables of a full-text index too: its settings (`rank`, `automerge`) are rows.
  const tables = () => db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND sql NOT LIKE 'CREATE VIRTUAL%'").all().map((r) => r.name)
  return { exec: (sql) => db.exec(sql), checksum: () => schemaChecksum(schemaDump(db)), dump: () => schemaDump(db), rows: () => rowsOf(tables(), (t) => db.prepare(`SELECT * FROM "${t}"`).all()), close: () => db.close() }
}

/** A scratch Postgres schema, dropped on close. */
export async function postgresScratch(url) {
  const { PgDatabase } = await import('../src/store/postgres/db.ts')
  const schema = `squash_${randomBytes(5).toString('hex')}`
  const db = new PgDatabase(url, { schema })
  return {
    exec: (sql) => { db.worker.call('exec', [sql]) },
    checksum: () => schemaChecksum(schemaDump(db)),
    dump: () => schemaDump(db),
    rows: () => rowsOf(db.native('SELECT table_name AS t FROM information_schema.tables WHERE table_schema = current_schema()').map((r) => String(r.t)), (t) => db.native(`SELECT * FROM "${t}"`)),
    close: () => { try { db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`) } finally { db.close() } },
  }
}

const ENGINE_TITLE = { sqlite: 'SQLite', postgres: 'Postgres' }

/** The text of the squashed baseline: the old files in order, each under a banner. */
export function squashedBaseline(engine, version, date, files) {
  const head = [
    `-- The schema of the admin database on ${ENGINE_TITLE[engine]}: the migrations up to ${version}, squashed on ${date}`,
    `-- by scripts/squash-migrations.mjs. The files it folds in, with the schema checksum after each, are in`,
    `-- squashed/${version}/. Frozen once released: never edit this file. A schema change is the next free NNN_<topic>.sql`,
    `-- with the same name in both directories (AGENTS.md hard rule 6, CONTRIBUTING § Database migrations).`,
    '',
  ].join('\n')
  return head + files.map((f) => `\n-- ${'='.repeat(116)}\n-- ${f.name}\n-- ${'='.repeat(116)}\n\n${f.sql.trimEnd()}\n`).join('')
}

/**
 * Plan and (unless dryRun) write a squash. `dirs` maps each engine to its migrations directory; `scratch` maps it to
 * an async function that returns a scratch database ({ exec, checksum, close }). Throws with a message when a check
 * fails; nothing is written then. `baselines` maps an engine to the text of a baseline written by hand (the final
 * schema without the steps that led to it); without one the old files are joined.
 */
export async function squashMigrations({ version, dirs, scratch, date = new Date().toISOString().slice(0, 10), dryRun = false, allowed = SQUASHES_ALLOWED, baselines = {} }) {
  const v = normalizeVersion(version)
  if (!v) throw new Error(`"${version}" is not a version (0.90.0)`)
  if (!allowed) throw new Error('Squashing is closed: SQUASHES_ALLOWED is false in src/store/migrations.ts. Migrations are append-only for good')
  const engines = Object.keys(dirs)
  const plans = []
  for (const engine of engines) {
    const dir = dirs[engine]
    const names = migrationNames(dir)
    if (names[0] !== BASELINE) throw new Error(`${dir} has no ${BASELINE}`)
    if (names.length < 2) throw new Error(`${ENGINE_TITLE[engine]}: nothing to squash, ${dir} has only ${BASELINE}`)
    const previous = loadSquashes(dir).at(-1)
    if (previous && compareVersions(v, previous.version) <= 0) throw new Error(`${ENGINE_TITLE[engine]}: the last squash is ${previous.version}; a new one needs a later version than that`)
    if (existsSync(join(dir, 'squashed', v))) throw new Error(`${join(dir, 'squashed', v)} exists already`)
    const files = names.map((name) => ({ name, sql: readFileSync(join(dir, name), 'utf8') }))
    const steps = []
    const db = await scratch[engine]()
    let dump, rows
    try {
      for (const f of files) {
        try { db.exec(f.sql) } catch (e) { throw new Error(`${ENGINE_TITLE[engine]}: ${f.name} does not apply after the files before it: ${e.message}`) }
        steps.push({ name: f.name, schema: db.checksum() })
      }
      dump = db.dump()
      rows = db.rows()
    } finally { db.close() }
    const baseline = baselines[engine] ?? squashedBaseline(engine, v, date, files)
    const check = await scratch[engine]()
    try {
      check.exec(baseline)
      const got = check.checksum()
      if (got !== steps.at(-1).schema) throw new Error(`${ENGINE_TITLE[engine]}: the squashed baseline gives schema ${got}, the migrations ${steps.at(-1).schema}:\n${schemaDiff(check.dump(), dump).slice(0, 20).join('\n')}`)
      const now = check.rows()
      const differ = [...new Set([...Object.keys(rows), ...Object.keys(now)])].filter((t) => JSON.stringify(rows[t]) !== JSON.stringify(now[t]))
      if (differ.length) throw new Error(`${ENGINE_TITLE[engine]}: a new database has other rows on the squashed baseline than on the migrations, in ${differ.join(', ')}`)
    } finally { check.close() }
    plans.push({ engine, dir, files, baseline, record: { version: v, squashedAt: date, squashed: names, steps, schema: steps.at(-1).schema } })
  }
  const lists = plans.map((p) => p.record.squashed.join(','))
  if (new Set(lists).size > 1) throw new Error(`The engines have different migration files: ${plans.map((p) => `${p.engine}: ${p.record.squashed.join(', ')}`).join('; ')}`)
  if (!dryRun) {
    for (const p of plans) {
      const into = join(p.dir, 'squashed', v)
      mkdirSync(into, { recursive: true })
      for (const f of p.files) renameSync(join(p.dir, f.name), join(into, f.name))
      writeFileSync(join(into, 'record.json'), `${JSON.stringify(p.record, null, 2)}\n`)
      writeFileSync(join(p.dir, BASELINE), p.baseline)
    }
  }
  return plans.map((p) => ({ engine: p.engine, dir: p.dir, squashed: p.record.squashed, schema: p.record.schema }))
}

async function main(argv) {
  const args = [...argv]
  const flag = (name) => { const i = args.indexOf(name); if (i < 0) return undefined; const val = args[i + 1]; args.splice(i, 2); return val }
  const dryRun = args.includes('--dry-run')
  if (dryRun) args.splice(args.indexOf('--dry-run'), 1)
  const pgUrl = flag('--pg-url'), date = flag('--date')
  const written = { sqlite: flag('--baseline-sqlite'), postgres: flag('--baseline-postgres') }
  const version = args[0]
  if (!version || args.length > 1 || version.startsWith('-')) {
    console.error('Usage: node scripts/squash-migrations.mjs <version> [--dry-run] [--pg-url <scratch postgres url>] [--date YYYY-MM-DD]\nSquashing is closed (CONTRIBUTING § Database migrations).')
    return 2
  }
  let container = null
  let url = pgUrl
  try {
    if (!url) {
      const { startPostgres } = await import('./throwaway-postgres.mjs')
      container = startPostgres({ label: 'squash' })
      url = container.url
    }
    const result = await squashMigrations({
      version, date, dryRun,
      baselines: Object.fromEntries(Object.entries(written).filter(([, f]) => f).map(([e, f]) => [e, readFileSync(f, 'utf8')])),
      dirs: { sqlite: migrationsDir('sqlite'), postgres: migrationsDir('postgres') },
      scratch: { sqlite: async () => sqliteScratch(), postgres: () => postgresScratch(url) },
    })
    for (const r of result) console.log(`${dryRun ? 'would squash' : 'squashed'} ${r.engine}: ${r.squashed.join(', ')} → ${BASELINE} (${r.schema})`)
    if (!dryRun) console.log(`\nNext: git add -A src/store/sqlite/migrations src/store/postgres/migrations, run scripts/gates.sh and scripts/gates.sh --postgres, commit.`)
    return 0
  } catch (e) {
    console.error(`squash-migrations: ${e.message}`)
    return 1
  } finally {
    if (container) { const { stopPostgres } = await import('./throwaway-postgres.mjs'); stopPostgres(container.name) }
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) process.exit(await main(process.argv.slice(2)))
