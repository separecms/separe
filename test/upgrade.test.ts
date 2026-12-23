// The upgrade from the latest release (0.84, W-H), on SQLite and on Postgres (the Postgres half needs a scratch
// database: `npm run test:pg` or SEPARE_TEST_PG_URL).
//
//  1. A database is made from the migration files of the latest release tag (`git describe`, read with `git show`, no
//     network; SEPARE_UPGRADE_FROM=v0.83.0 picks another tag).
//  2. It is filled with the demo: the current seed's rows (test/demo-seed.ts), copied into the old schema's tables and
//     columns. Running the old release's own seed would need that release's whole tree and dependencies, so the
//     fixture is this version's demo projected onto the old schema: every table and column the old schema has, with
//     the content, users, projects, revisions and activity of the demo.
//  3. This version's migrations run on it, as the first start after an upgrade does.
//  4. Every row is still there with the same values, and the normalized schema (src/store/schema-dump.ts) equals a
//     fresh install's.
//
// It compares against whatever the latest release is, so it catches a baseline edit without a migration, a migration
// that loses data, and a migration that leaves the schema different from the baseline plus migrations of a new
// install. A migration that rewrites rows on purpose names its tables in REWRITES.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { randomBytes } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { openPostgres, PgDatabase } from '../src/store/postgres/db.ts'
import { pgTables } from '../src/store/migrate.ts'
import { isDerivedTable } from '../src/store/derived-tables.ts'
import { migrationNames, migrationsDir, migrationStatus, type MigrationEngine } from '../src/store/migrations.ts'
import { schemaDiff, schemaDump } from '../src/store/schema-dump.ts'
import { seededDemo } from './demo-seed.ts'
import { missingReleaseTags } from '../scripts/check-migrations.mjs'
import { ENGINE, PG_URL, POSTGRES_ONLY } from './engines.ts'

/** Migration name → tables whose rows it changes on purpose (their comparison is skipped when it runs). */
const REWRITES: Record<string, string[]> = {
  '020_fixed_dashboards.sql': ['dashboard_layouts'], // TES-640: dashboards are fixed, the layouts table is gone
  // TES-856: the old "Ask me before admin changes" of the demo's Ops assistant connection becomes the preset as it is now
  '096_removed_agent_tools.sql': ['personal_tokens'],
  // TES-888: the six former module switches move to the settings that own them (and leave the stored switch maps)
  '101_modules_trim.sql': ['meta', 'projects', 'organizations'],
  // TES-763: the knowledge build is removed: its tables go, entries get their type in the schema (and a list where
  // restricted documents exist), the knowledge settings, switches, widgets and open issue tasks go
  '102_knowledge_build_removed.sql': ['knowledge_builds', 'knowledge_issues', 'schema_versions', 'projects', 'organizations', 'meta', 'restricted_documents', 'inbox_state', 'task_approvals'],
  // TES-889: the switches of notifications, digests and chat become one switch
  '113_one_notifications_module.sql': ['meta', 'projects', 'organizations'],
  // TES-955: a Google Chat link names the connection it holds for; one without a connection goes, with its threads
  '133_google_chat_links.sql': ['chat_links', 'chat_threads'],
  // TES-959: the name in emails moves to the project's brand
  '143_one_brand.sql': ['projects', 'email_settings'],
}

const ROOT = join(import.meta.dirname, '..')
const git = (...args: string[]) => spawnSync('git', args, { cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 })

/** The release to upgrade from: SEPARE_UPGRADE_FROM, or the latest v* tag reachable from HEAD. */
function releaseTag(): { tag: string | null; skip: string | false } {
  const wanted = process.env.SEPARE_UPGRADE_FROM
  const r = wanted ? git('rev-parse', '--verify', '--quiet', `${wanted}^{commit}`) : git('describe', '--tags', '--abbrev=0', '--match', 'v[0-9]*.[0-9]*.[0-9]*', 'HEAD')
  if (r.status !== 0) return { tag: null, skip: `no release tag to upgrade from (${wanted ? `${wanted} not found` : 'not a git checkout with tags: git fetch --tags'})` }
  return { tag: wanted ?? r.stdout.trim(), skip: false }
}
const found = releaseTag()
// A checkout without the tags of its releases fails here instead of skipping (scripts/check-migrations.mjs explains;
// SEPARE_MIGRATIONS_WITHOUT_TAGS=1 is the one escape hatch).
const tagProblem = missingReleaseTags()
const tag = found.tag
const skip = tagProblem ? false : found.skip

/** The migration files of an engine as the release tag has them, in a new directory. */
function releasedMigrations(engine: MigrationEngine): string {
  const out = mkdtempSync(join(tmpdir(), `separe-upgrade-${engine}-`))
  const base = `src/store/${engine}/migrations`
  const list = git('ls-tree', '-r', '--name-only', tag!, '--', base)
  assert.equal(list.status, 0, list.stderr)
  for (const path of list.stdout.split('\n').filter(Boolean)) {
    const file = git('show', `${tag}:${path}`)
    assert.equal(file.status, 0, file.stderr)
    const dest = join(out, path.slice(base.length + 1))
    mkdirSync(dirname(dest), { recursive: true })
    writeFileSync(dest, file.stdout)
  }
  assert.ok(migrationNames(out).length, `${tag} has migration files for ${engine}`)
  return out
}

// ------------------------------------------------------------------------------------------------ engines

type Row = Record<string, unknown>
interface Column { name: string; notnull: boolean; hasDefault: boolean; type: string; serial: boolean }
interface Side {
  engine: MigrationEngine
  skip: string | false
  /** A new, empty database; `open(dir)` opens it with the migration files of `dir` (default: this version's). */
  create(): (dir?: string) => DatabaseSync
  /** The data tables, referenced tables first (the bookkeeping table and the derived search index left out). */
  tables(db: DatabaseSync): string[]
  columns(db: DatabaseSync, table: string): Column[]
  /** Replace the rows of every table with `data` (only the columns the table has). */
  load(db: DatabaseSync, data: Map<string, Row[]>): number
  all(db: DatabaseSync, sql: string): Row[]
}

const ident = (s: string) => `"${s.replace(/"/g, '""')}"`
const schemas: string[] = []
after(() => {
  if (!PG_URL || !schemas.length) return
  const admin = new PgDatabase(PG_URL)
  for (const s of schemas) { try { admin.exec(`DROP SCHEMA IF EXISTS "${s}" CASCADE`) } catch { /* best effort */ } }
  admin.close()
})

/** A value for a NOT NULL column without a default that the demo's rows do not have (a column the old schema has and this one dropped). */
const filler = (c: Column) => (/int|real|num|double|float|bool/i.test(c.type) ? 0 : '')

const sqlite: Side = {
  engine: 'sqlite', skip: false,
  create: () => { const file = join(mkdtempSync(join(tmpdir(), 'separe-upgrade-')), 'separe.db'); return (dir) => openDatabase(file, { migrationsDir: dir }) },
  tables: (db) => (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name <> '_migrations_applied' ORDER BY name").all() as { name: string }[]).map((r) => r.name).filter((t) => !isDerivedTable(t)),
  columns: (db, t) => (db.prepare(`PRAGMA table_info(${ident(t)})`).all() as { name: string; notnull: number; dflt_value: unknown; type: string; pk: number }[])
    .map((c) => ({ name: c.name, notnull: !!c.notnull || c.pk > 0, /* SQLite lets a TEXT PRIMARY KEY be NULL; never leave one out */ hasDefault: c.dflt_value !== null, type: c.type, serial: false })),
  load(db, data) {
    let n = 0
    db.exec('PRAGMA foreign_keys = OFF')
    db.exec('BEGIN')
    for (const t of sqlite.tables(db)) {
      db.exec(`DELETE FROM ${ident(t)}`) // the rows the baseline itself writes (default organization, flags) come from the demo too
      const rows = data.get(t)
      if (!rows?.length) continue
      const cols = sqlite.columns(db, t).filter((c) => c.name in rows[0] || (c.notnull && !c.hasDefault))
      const ins = db.prepare(`INSERT INTO ${ident(t)} (${cols.map((c) => ident(c.name)).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
      for (const r of rows) { ins.run(...(cols.map((c) => toSqlite(c.name in r ? r[c.name] : filler(c))) as never[])); n++ }
    }
    db.exec('COMMIT')
    db.exec('PRAGMA foreign_keys = ON')
    return n
  },
  all: (db, sql) => db.prepare(sql).all() as Row[],
}

const toSqlite = (v: unknown) => (typeof v === 'boolean' ? (v ? 1 : 0) : v === undefined ? null : v)
const toPg = (v: unknown) => (typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array && !Buffer.isBuffer(v) ? Buffer.from(v) : v === undefined ? null : v)
const pgOf = (db: DatabaseSync) => db as unknown as PgDatabase
const pgQuery = (db: DatabaseSync, sql: string, params: unknown[] = []) => pgOf(db).worker.call<{ rows: Row[] }>('query', [sql, params]).rows

const postgres: Side = {
  engine: 'postgres', skip: POSTGRES_ONLY,
  create: () => {
    const schema = `upg_${process.pid}_${randomBytes(4).toString('hex')}`
    schemas.push(schema)
    return (dir) => openPostgres(PG_URL!, { schema, migrationsDir: dir }) as unknown as DatabaseSync
  },
  tables: (db) => pgTables(pgOf(db)).filter((t) => !isDerivedTable(t)),
  columns: (db, t) => pgQuery(db, `SELECT column_name AS name, is_nullable AS nullable, column_default AS def, data_type AS type FROM information_schema.columns
      WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, [t])
    .map((c) => ({ name: String(c.name), notnull: c.nullable === 'NO', hasDefault: c.def !== null, type: String(c.type), serial: /^nextval\(/.test(String(c.def ?? '')) })),
  load(db, data) {
    let n = 0
    const tables = postgres.tables(db)
    const pg = pgOf(db)
    pg.worker.call('exec', ['BEGIN'])
    try {
      for (const t of [...tables].reverse()) pg.worker.call('exec', [`DELETE FROM ${ident(t)}`])
      for (const t of tables) {
        const rows = data.get(t)
        if (!rows?.length) continue
        // The rowid of a table read in insertion order is generated again, in the demo's order.
        const cols = postgres.columns(db, t).filter((c) => !c.serial && (c.name in rows[0] || (c.notnull && !c.hasDefault)))
        const per = Math.max(1, Math.floor(20_000 / cols.length))
        for (let i = 0; i < rows.length; i += per) {
          const chunk = rows.slice(i, i + per)
          const values = chunk.map((_, j) => `(${cols.map((__, k) => `$${j * cols.length + k + 1}`).join(', ')})`).join(', ')
          pg.worker.call('query', [`INSERT INTO ${ident(t)} (${cols.map((c) => ident(c.name)).join(', ')}) VALUES ${values}`, chunk.flatMap((r) => cols.map((c) => toPg(c.name in r ? r[c.name] : filler(c))))])
          n += chunk.length
        }
      }
      pg.worker.call('exec', ['COMMIT'])
    } catch (e) { pg.worker.call('exec', ['ROLLBACK']); throw e }
    return n
  },
  all: (db, sql) => pgQuery(db, sql),
}

// ------------------------------------------------------------------------------------------------ synthetic rows

interface Fk { from: string[]; table: string; to: string[] }

/** The foreign keys of a table (referenced columns resolved to the parent's primary key when the schema omits them). */
function foreignKeys(side: Side, db: DatabaseSync, t: string): Fk[] {
  if (side.engine === 'sqlite') {
    const rows = db.prepare(`PRAGMA foreign_key_list(${ident(t)})`).all() as { id: number; table: string; from: string; to: string | null }[]
    const byId = new Map<number, Fk>()
    for (const r of rows) {
      const fk = byId.get(r.id) ?? { from: [], table: r.table, to: [] }
      fk.from.push(r.from)
      fk.to.push(r.to ?? '')
      byId.set(r.id, fk)
    }
    for (const fk of byId.values()) if (fk.to.some((c) => !c)) fk.to = (db.prepare(`PRAGMA table_info(${ident(fk.table)})`).all() as { name: string; pk: number }[]).filter((c) => c.pk).sort((a, b) => a.pk - b.pk).map((c) => c.name)
    return [...byId.values()]
  }
  return pgQuery(db, `SELECT pc.relname AS parent, (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(co.conkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = co.conrelid AND a.attnum = k.n) AS from_cols,
      (SELECT array_agg(a.attname::text ORDER BY k.i) FROM unnest(co.confkey) WITH ORDINALITY k(n, i) JOIN pg_attribute a ON a.attrelid = co.confrelid AND a.attnum = k.n) AS to_cols
      FROM pg_constraint co JOIN pg_class cl ON cl.oid = co.conrelid JOIN pg_class pc ON pc.oid = co.confrelid
      WHERE co.contype = 'f' AND cl.relname = $1 AND cl.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())`, [t])
    .map((r) => ({ table: String(r.parent), from: r.from_cols as string[], to: r.to_cols as string[] }))
}

/** The text of a table's CHECK constraints (for the allowed values of a column). */
function checkText(side: Side, db: DatabaseSync, t: string): string {
  if (side.engine === 'sqlite') return String((db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = ?").get(t) as { sql?: string } | undefined)?.sql ?? '')
  return pgQuery(db, `SELECT pg_get_constraintdef(co.oid) AS def FROM pg_constraint co JOIN pg_class cl ON cl.oid = co.conrelid
      WHERE co.contype = 'c' AND cl.relname = $1 AND cl.relnamespace = (SELECT oid FROM pg_namespace WHERE nspname = current_schema())`, [t]).map((r) => String(r.def)).join('\n')
}

/** A value for a column: the first literal a CHECK names for it (an IN list, `= 'x'`), else one of its type. */
function synthetic(c: Column, checks: string, n: number): unknown {
  const lit = new RegExp(`\\b${c.name}\\b[^'\\n]{0,60}?'([^']*)'`).exec(checks)?.[1]
  if (lit !== undefined && !/[[\]*?^$]/.test(lit)) return lit
  if (/int|serial/i.test(c.type)) return 1
  if (/real|double|float|numeric|decimal/i.test(c.type)) return 1.5
  if (/blob|bytea/i.test(c.type)) return Buffer.from('synthetic')
  return `syn${n}`
}

/**
 * One row in every table the demo left empty, so the upgrade test compares every table: built from the schema alone
 * (types, NOT NULL, CHECK lists, foreign keys to rows that exist, parents first), so a new table is covered without a
 * list here. A row that a constraint refuses is tried again with fewer columns: all of them, then the required ones,
 * then the required ones and one optional column at a time (a CHECK that wants exactly one of two). Returns the
 * tables no row could be made for.
 */
function fillEmptyTables(side: Side, db: DatabaseSync): string[] {
  const tables = side.tables(db)
  const fks = new Map(tables.map((t) => [t, foreignKeys(side, db, t)]))
  const order: string[] = []
  const seen = new Set<string>()
  const visit = (t: string) => { if (seen.has(t)) return; seen.add(t); for (const fk of fks.get(t) ?? []) if (fk.table !== t && tables.includes(fk.table)) visit(fk.table); order.push(t) }
  for (const t of tables) visit(t)
  const failed: string[] = []
  let n = 0
  for (const t of order) {
    if (Number(side.all(db, `SELECT COUNT(*) AS n FROM ${ident(t)}`)[0].n) > 0) continue
    const cols = side.columns(db, t).filter((c) => !c.serial)
    const checks = checkText(side, db, t)
    const row: Row = {}
    for (const c of cols) row[c.name] = synthetic(c, checks, ++n)
    let parentMissing = false
    for (const fk of fks.get(t) ?? []) {
      if (fk.table === t) { fk.from.forEach((f, i) => { row[f] = row[fk.to[i]] }); continue } // a row that references itself
      const parent = side.all(db, `SELECT ${fk.to.map(ident).join(', ')} FROM ${ident(fk.table)} LIMIT 1`)[0]
      if (parent) fk.from.forEach((f, i) => { row[f] = parent[fk.to[i]] })
      else if (fk.from.every((f) => !cols.find((c) => c.name === f)?.notnull)) fk.from.forEach((f) => { row[f] = null })
      else parentMissing = true
    }
    const required = cols.filter((c) => c.notnull && !c.hasDefault).map((c) => c.name)
    const optional = cols.map((c) => c.name).filter((c) => !required.includes(c))
    const attempts = [cols.map((c) => c.name), required, ...optional.map((c) => [...required, c])]
    const done = !parentMissing && attempts.some((names) => {
      const use = names.filter((c) => row[c] !== undefined)
      try {
        if (side.engine === 'sqlite') db.prepare(`INSERT INTO ${ident(t)} (${use.map(ident).join(', ')}) VALUES (${use.map(() => '?').join(', ')})`).run(...(use.map((c) => toSqlite(row[c])) as never[]))
        else pgQuery(db, `INSERT INTO ${ident(t)} (${use.map(ident).join(', ')}) VALUES (${use.map((_, i) => `$${i + 1}`).join(', ')})`, use.map((c) => toPg(row[c])))
        return true
      } catch { return false }
    })
    if (!done) failed.push(t)
  }
  return failed
}

/**
 * TES-585: the demo rows the old schema can hold. A row of a newer feature that the old schema cannot store (a column it
 * declares NOT NULL without a default is null: a discussion post has no dataset) never existed in that release: it is
 * left out, with every row that references it (its reactions, notifications and files). Parents come first, so one
 * pass sees every dropped parent before its children.
 */
function fitting(side: Side, db: DatabaseSync, data: Map<string, Row[]>): Map<string, Row[]> {
  const all = side.tables(db)
  const fks = new Map(all.map((t) => [t, foreignKeys(side, db, t).filter((fk) => fk.table !== t)]))
  const tables: string[] = []
  const seen = new Set<string>()
  const visit = (t: string) => { if (seen.has(t)) return; seen.add(t); for (const fk of fks.get(t) ?? []) if (all.includes(fk.table)) visit(fk.table); tables.push(t) }
  for (const t of all) visit(t)
  const referenced = new Map<string, string[][]>()
  for (const list of fks.values()) for (const fk of list) referenced.set(fk.table, [...(referenced.get(fk.table) ?? []), fk.to])
  const dropped = new Map<string, Set<string>>() // "<table>:<columns>" -> the keys of its rows left out
  const key = (r: Row, cols: string[]) => JSON.stringify(cols.map((c) => r[c]))
  const out = new Map(data)
  for (const t of tables) {
    const rows = data.get(t)
    if (!rows?.length) continue
    const required = side.columns(db, t).filter((c) => c.notnull && !c.hasDefault && !c.serial).map((c) => c.name)
    const keep: Row[] = [], gone: Row[] = []
    for (const r of rows) {
      const unfit = required.some((c) => c in r && (r[c] === null || r[c] === undefined))
      const orphan = (fks.get(t) ?? []).some((fk) => fk.from.every((f) => r[f] !== null && r[f] !== undefined) && !!dropped.get(`${fk.table}:${fk.to.join(',')}`)?.has(key(r, fk.from)))
      ;(unfit || orphan ? gone : keep).push(r)
    }
    out.set(t, keep)
    for (const cols of referenced.get(t) ?? []) {
      const set = dropped.get(`${t}:${cols.join(',')}`) ?? new Set<string>()
      for (const r of gone) set.add(key(r, cols))
      dropped.set(`${t}:${cols.join(',')}`, set)
    }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ the fixture

/** The demo's rows per table, read from the database the seeded demo runs on (the engine of this test run). */
async function demoRows(): Promise<Map<string, Row[]>> {
  const { app } = await seededDemo({ dataDir: mkdtempSync(join(tmpdir(), 'separe-upgrade-demo-')) })
  const db = app.admin.db as unknown as DatabaseSync
  ;(db as unknown as { flush?: () => void }).flush?.()
  const side = ENGINE === 'postgres' ? postgres : sqlite
  const data = new Map<string, Row[]>()
  for (const t of side.tables(db)) {
    const cols = side.columns(db, t).filter((c) => !c.serial).map((c) => ident(c.name))
    // Insertion order (SQLite rowid, the Postgres rowid where a table has one), as a copy keeps it.
    const order = ENGINE === 'postgres' ? (side.columns(db, t).some((c) => c.name === 'rowid') ? ' ORDER BY rowid' : '') : ' ORDER BY rowid'
    data.set(t, side.all(db, `SELECT ${cols.join(', ')} FROM ${ident(t)}${order}`).map((r) => ({ ...r })))
  }
  return data
}
let demo: Promise<Map<string, Row[]>> | null = null
const fixture = () => (demo ??= demoRows())

/** Rows as sorted JSON lines of the given columns (the comparison of "the data is intact"). */
const lines = (rows: Row[], cols: string[]) => rows.map((r) => JSON.stringify(cols.map((c) => { const v = r[c]; return typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v).toString('base64') : v }))).sort()

for (const side of [sqlite, postgres]) {
  test(`${side.engine}: upgrading a database of ${tag ?? 'the latest release'} with the demo keeps every row, and its schema equals a fresh install`, { skip: skip || side.skip, timeout: 300_000 }, async () => {
    assert.equal(tagProblem, null)
    const released = releasedMigrations(side.engine)
    const open = side.create()
    let db = open(released)
    const rows = side.load(db, fitting(side, db, await fixture()))
    assert.ok(rows > 500, `the demo filled the ${tag} schema (${rows} rows)`)
    assert.ok(side.all(db, 'SELECT COUNT(*) AS n FROM documents')[0].n as number > 10, 'with documents')
    assert.deepEqual(fillEmptyTables(side, db), [], 'every table of the old schema has a row (the demo, or a synthetic one)')
    const empty = side.tables(db).filter((t) => Number(side.all(db, `SELECT COUNT(*) AS n FROM ${ident(t)}`)[0].n) === 0)
    assert.deepEqual(empty, [], 'no table is left out of the comparison')
    const old = new Map(side.tables(db).map((t) => [t, { columns: side.columns(db, t).map((c) => c.name), rows: side.all(db, `SELECT * FROM ${ident(t)}`) }]))
    const appliedBefore = side.all(db, 'SELECT name FROM _migrations_applied').map((r) => String(r.name))
    db.close()

    db = open() // the first start of this version
    // What it ran: the files of a squash record the old database lacked, and the files after the baseline.
    const status = migrationStatus(appliedBefore.map((name) => ({ name })), migrationsDir(side.engine), side.engine)
    const pending = [...status.squashes.flatMap((s) => s.run), ...status.pending]
    const skipped = new Set(pending.flatMap((n) => REWRITES[n] ?? []))
    const tablesNow = new Set(side.tables(db))
    for (const [t, { columns, rows: was }] of old) {
      if (skipped.has(t)) continue
      assert.ok(tablesNow.has(t), `${t} still exists after the upgrade from ${tag} (a migration that drops a table lists it in REWRITES)`)
      // The columns both versions have: a migration may drop or rename a column, but every row keeps its values.
      const now = new Set(side.columns(db, t).map((c) => c.name))
      const cols = columns.filter((c) => now.has(c))
      const is = side.all(db, `SELECT ${cols.map(ident).join(', ')} FROM ${ident(t)}`)
      const want = lines(was, cols), got = new Set(lines(is, cols))
      const missing = want.filter((l) => !got.has(l))
      assert.ok(!missing.length && got.size === new Set(want).size, `${t} after the upgrade from ${tag}: ${missing.length} of ${want.length} row(s) missing or changed, ${is.length} row(s) now; the first: ${missing[0]?.slice(0, 300) ?? '(none)'}`)
    }

    const fresh = side.create()()
    assert.deepEqual(schemaDiff(schemaDump(db as never), schemaDump(fresh as never)), [], `the schema after the upgrade from ${tag} equals a fresh install (a baseline edited without a migration, or a migration the baseline does not match)`)
    fresh.close()
    db.close()
  })
}
