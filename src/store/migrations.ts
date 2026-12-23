// The schema migrations of the admin database, and the runner both engines share (0.84, W-H).
//
// Files: src/store/<engine>/migrations/000_baseline.sql, then 001_<topic>.sql, 002_<topic>.sql, … with the same names
// for both engines. They are append-only from 0.84.0: a file that a release shipped is never edited, the baseline
// included. scripts/check-migrations.mjs enforces it against the release tags since FROZEN_SINCE, the oldest release
// whose databases upgrade (test/upgrade.test.ts checks the upgrade from the latest release against a fresh install).
//
// Squashes (closed; the record of 0.251.0 stays): scripts/squash-migrations.mjs folds the baseline and every migration
// into a new 000_baseline.sql and moves the old files into a squash record,
// src/store/<engine>/migrations/squashed/<version>/ (the files and record.json: their names and the schema checksum after
// each one). A database made before the squash is brought to the new baseline on its next start (resolveSquash below):
// it runs the squashed migrations it lacks, checks that its schema equals the record's, and is stamped, with no data
// lost. A database whose schema matches no step of the record is refused, and nothing is changed.
//
// The runner (runMigrations) applies the files a database has not recorded in _migrations_applied, in numeric order,
// each in its own transaction under the engine's migration lock (sqlite/db.ts, postgres/db.ts are the adapters). A
// failing migration is rolled back and stops the start with `migration_failed`: the server never starts half-migrated.
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { SepareError } from '../lib/errors.ts'
import { compareVersions, parseVersion } from '../lib/semver.ts'

export interface Migration { level: number; name: string; sql: string }
export type MigrationEngine = 'sqlite' | 'postgres'

/** The first release whose migration files are frozen: its files and every later release's. */
export const FROZEN_SINCE = '0.140.0'
/**
 * Squashing the migrations into a new baseline is closed: scripts/squash-migrations.mjs refuses to run, and
 * scripts/check-migrations.mjs refuses every record newer than LAST_SQUASH. Migrations are append-only for good. The
 * record of LAST_SQUASH stays, so a database of FROZEN_SINCE or later still upgrades.
 */
export const SQUASHES_ALLOWED = false
export const LAST_SQUASH = '0.251.0'
export const BASELINE = '000_baseline.sql'
/**
 * The schema checksum (./schema-dump.ts) of the 000_baseline.sql of FROZEN_SINCE for each engine, the same on Postgres
 * 14 to 18. A database whose only migration is the baseline must have it: an older one records the same file name for
 * another schema, and is refused instead of being taken as current. test/migrations.test.ts checks these against a
 * fresh install. After a squash, the record's schema is the reference.
 */
export const BASELINE_SCHEMA: Record<MigrationEngine, string> = {
  sqlite: 'sha256:a7d0f7d72cb220af0818e61673f92b08074db58ed9b1b7c7bc03e1d36ac6f2d2',
  postgres: 'sha256:9a42b0b42488d9555b38cc13db6c3d8863594bd4e7a5bd5b2943db10bee41a00',
}

/** The schema a database whose only applied file is the baseline must have: the frozen one, or the last squash's. */
export function baselineSchema(engine: MigrationEngine, squashes: SquashRecord[]): string {
  return squashes.at(-1)?.schema ?? BASELINE_SCHEMA[engine]
}

const FILE = /^\d{3,4}_.+\.sql$/
const MARKER = 'squash:'

/** The directory with the migration files of an engine. */
export const migrationsDir = (engine: MigrationEngine): string => join(import.meta.dirname, engine, 'migrations')

const byLevel = (a: string, b: string) => Number(a.split('_')[0]) - Number(b.split('_')[0]) || a.localeCompare(b)

/** The names of the migration files in a directory, in the order they are applied. */
export function migrationNames(dir: string): string[] {
  return readdirSync(dir).filter((f) => FILE.test(f)).sort(byLevel)
}

/** The migration files in a directory, in the order they are applied. */
export function loadMigrations(dir: string): Migration[] {
  return migrationNames(dir).map((name) => ({ level: Number(name.split('_')[0]), name, sql: readFileSync(join(dir, name), 'utf8') }))
}

// ------------------------------------------------------------------------------------------------ squash records

export interface SquashRecord {
  /** The release that ships the squashed baseline. */
  version: string
  /** When the squash was made (ISO date). */
  squashedAt: string
  /** The files folded into the new baseline, in the order they were applied (the old baseline first). */
  squashed: string[]
  /** The schema checksum (./schema-dump.ts) after each squashed file. */
  steps: { name: string; schema: string }[]
  /** The schema of the new baseline: the checksum after the last step. */
  schema: string
}
export interface LoadedSquash extends SquashRecord { dir: string }

/** The row a stamped database records for a squash. */
export const squashMarker = (version: string) => `${MARKER}${version}`
export const isSquashMarker = (name: string) => name.startsWith(MARKER)

/** The squash records next to the migration files, oldest first. */
export function loadSquashes(dir: string): LoadedSquash[] {
  const root = join(dir, 'squashed')
  if (!existsSync(root)) return []
  const out: LoadedSquash[] = []
  for (const v of readdirSync(root)) {
    const file = join(root, v, 'record.json')
    if (!parseVersion(v) || !existsSync(file)) continue
    const r = JSON.parse(readFileSync(file, 'utf8')) as SquashRecord
    out.push({ ...r, version: v, dir: join(root, v) })
  }
  return out.sort((a, b) => compareVersions(a.version, b.version))
}

// ------------------------------------------------------------------------------------------------ status

/** What a database's _migrations_applied says against the files of this version (no database access of its own). */
export interface MigrationStatus {
  /** The rows of _migrations_applied, in the order they apply (squash markers last). */
  applied: { name: string; appliedAt: string | null }[]
  /** Files of this version the database has not applied (after any squash stamp). */
  pending: string[]
  /** Squash records the database is not stamped with yet: the squashed files it still runs first, and whether its schema matches. */
  squashes: { version: string; run: string[]; schema: 'matches' | 'differs' | 'unchecked' }[]
  /** Names this version does not know: the server refuses the database (`database_schema_unknown`). */
  unknown: string[]
  /**
   * A database whose only migration is the baseline: whether its schema is the baseline's (`differs`: made before FROZEN_SINCE,
   * or changed outside the migrations; the server refuses it). `unchecked` without a checksum, null when not asked.
   */
  baseline: 'matches' | 'differs' | 'unchecked' | null
  /** current: nothing to do; pending: the next start migrates; unknown: the next start refuses; empty: a new database. */
  state: 'current' | 'pending' | 'unknown' | 'empty'
}

/**
 * The migration status of a database from its _migrations_applied rows. `checksum` (optional) is the checksum of the
 * database's schema (./schema-dump.ts), to say whether a pending squash stamp will be accepted.
 */
export function migrationStatus(rows: { name: string; applied_at?: string | null }[], dir: string, engine: MigrationEngine, checksum?: () => string): MigrationStatus {
  const files = migrationNames(dir)
  const squashes = loadSquashes(dir)
  const applied = rows.map((r) => ({ name: r.name, appliedAt: r.applied_at ?? null }))
    .sort((a, b) => Number(isSquashMarker(a.name)) - Number(isSquashMarker(b.name)) || (isSquashMarker(a.name) ? compareVersions(a.name.slice(MARKER.length), b.name.slice(MARKER.length)) : byLevel(a.name, b.name)))
  if (!applied.length) return { applied, pending: files, squashes: [], unknown: [], baseline: null, state: 'empty' }
  let names = applied.map((a) => a.name)
  const out: MigrationStatus['squashes'] = []
  const unknown: string[] = []
  for (const s of squashes) {
    if (names.includes(squashMarker(s.version))) continue
    const era = names.filter((n) => !isSquashMarker(n))
    const k = coveredSteps(era, s)
    if (k < 0) { unknown.push(...era.filter((n) => !s.squashed.includes(n))); break }
    let schema: 'matches' | 'differs' | 'unchecked' = 'unchecked'
    if (checksum && !out.length) schema = checksum() === s.steps[k - 1]?.schema ? 'matches' : 'differs' // only the first stamp can be checked now
    out.push({ version: s.version, run: s.squashed.slice(k), schema })
    const gone = droppedMarkers(names, s, squashes)
    names = [...names.filter((n) => isSquashMarker(n) && !gone.includes(n)), BASELINE, squashMarker(s.version)]
  }
  const known = new Set([...files, ...squashes.map((s) => squashMarker(s.version))])
  if (!unknown.length) unknown.push(...names.filter((n) => !known.has(n)))
  const pending = files.filter((f) => !names.includes(f))
  // Only a baseline without a stamp, and no squash to resolve first: the runner checks the schema against the baseline's.
  let baseline: MigrationStatus['baseline'] = null
  if (!out.length && !unknown.length && unprovenBaseline(names, squashes)) baseline = checksum ? (checksum() === baselineSchema(engine, squashes) ? 'matches' : 'differs') : 'unchecked'
  const state = unknown.length || baseline === 'differs' || out.some((s) => s.schema === 'differs') ? 'unknown' : pending.length || out.length ? 'pending' : 'current'
  return { applied, pending, squashes: out, unknown: [...new Set(unknown)].sort(), baseline, state }
}

/**
 * The applied files are the baseline alone, and nothing says which baseline that is. The stamp of the last squash says
 * it: only this baseline, or a schema that was compared with it, gets one. A table or an index added later is fine then.
 */
const unprovenBaseline = (names: string[], squashes: SquashRecord[]) => {
  const files = names.filter((n) => !isSquashMarker(n))
  const last = squashes.at(-1)
  return files.length === 1 && files[0] === BASELINE && !(last && names.includes(squashMarker(last.version)))
}

/**
 * The stamps of earlier squashes whose record this version does not carry: the stamp of the later squash `s` replaces
 * them, because its files start with their baseline.
 */
const droppedMarkers = (applied: string[], s: SquashRecord, squashes: SquashRecord[]): string[] =>
  applied.filter((n) => isSquashMarker(n) && compareVersions(n.slice(MARKER.length), s.version) < 0 && !squashes.some((x) => squashMarker(x.version) === n))

/** How many of a record's squashed files `era` covers (it must be their first k), or -1 when it is not such a prefix. */
function coveredSteps(era: string[], s: SquashRecord): number {
  const k = era.length
  if (!k || k > s.squashed.length) return -1
  const head = new Set(s.squashed.slice(0, k))
  return era.every((n) => head.has(n)) ? k : -1
}

// ------------------------------------------------------------------------------------------------ the runner

/** What the runner needs from an engine. */
export interface MigrationTarget {
  engine: MigrationEngine
  /** "The database /path/separe.db", "The Postgres schema x": the subject of error messages. */
  label: string
  /** Create _migrations_applied when it is missing. */
  ensureTable(): void
  /** The names in _migrations_applied. */
  applied(): string[]
  /** Run fn in one transaction that holds the engine's migration lock; commit, or roll back and rethrow. */
  transaction(fn: () => void): void
  /** Run a migration's SQL inside the transaction. */
  exec(sql: string): void
  record(names: string[]): void
  forget(names: string[]): void
  /** The checksum of the current schema (inside the transaction). */
  checksum(): string
  /** A check before commit (SQLite: foreign_key_check); throws to roll back. */
  verify?(): void
}

const failed = (t: MigrationTarget, name: string, e: unknown, applied: string[]) => {
  const msg = (e as Error).message
  return new SepareError(500, 'migration_failed', `${t.label}: migration ${name} failed: ${msg}`, {
    details: { migration: name, engine: t.engine, applied },
    hint: `${name} ran in one transaction and was rolled back; the migrations before it stay applied. The server does not start until every migration applies: fix the cause above (disk space, locks, permissions, data the migration does not expect) and start again, or restore the backup taken before the upgrade and run the previous version. \`separe-server database status\` lists what is applied and pending`,
  })
}

/** TES-745: the server's one line when it stamps a database of an earlier release (the installer repeats it). */
export function stampLine(label: string, s: { version: string }, latest: string, ran: number): string {
  const what = `${label}: recognized the database of an earlier release (latest migration ${latest})`
  return ran ? `${what}, applied the ${ran} migration${ran === 1 ? '' : 's'} it lacked and stamped it to the baseline of ${s.version}`
    : `${what} and stamped it to the baseline of ${s.version}; nothing changed in the data`
}

/**
 * Bring a database to this version's schema: stamp it to squashed baselines it predates, refuse it when it records
 * migrations this version does not know, then apply the pending files. Returns the names applied in this run.
 * `log` gets one line for each squash stamp (the server prints it with the [separe] prefix).
 */
export function runMigrations(t: MigrationTarget, dir: string, log: (line: string) => void = (l) => console.log(`[separe] ${l}`)): string[] {
  t.ensureTable()
  const migrations = loadMigrations(dir)
  const squashes = loadSquashes(dir)
  const done: string[] = []
  let applied = t.applied()
  const fresh = applied.length === 0
  if (!fresh) {
    for (const s of squashes) {
      if (applied.includes(squashMarker(s.version))) continue
      const stamped = resolveSquash(t, s, squashes)
      if (stamped) log(stampLine(t.label, s, stamped.latest, stamped.ran))
      done.push(squashMarker(s.version))
      applied = t.applied()
    }
  }
  assertKnownMigrations(applied, [...migrations, ...squashes.map((s) => ({ level: 0, name: squashMarker(s.version), sql: '' }))], t.label)
  // A database that records a baseline alone, without the stamp of a squash, must have its schema. An older
  // database records the same name for another schema: refused before anything runs on it.
  // Another process may commit a migration between the read of `applied` and the checksum (several processes starting
  // on a new database): a migration and its record commit together, so a second read tells such a schema apart.
  if (!fresh && unprovenBaseline(applied, squashes) && t.checksum() !== baselineSchema(t.engine, squashes) && unprovenBaseline(t.applied(), squashes)) {
    throw new SepareError(500, 'database_schema_unknown', `${t.label} records only ${BASELINE}, but its schema is not that baseline's: it was made by a release older than ${FROZEN_SINCE}, or changed outside the migrations. Nothing was changed`, {
      details: { applied, expected: baselineSchema(t.engine, squashes) },
      hint: `This version upgrades databases of ${FROZEN_SINCE} or later. For a database of 0.83.0 or later, start Separe 0.250.0 on it once, then this version. For an older one, keep it as it is, start this version on a new database (another data directory or Postgres schema), and import your content into it: export each dataset with the version that made the database (\`separe-server dataset export\`), or restore a server backup of 0.83.0 or later. \`separe-server database status\` shows what the database records`,
    })
  }
  for (const m of migrations) {
    if (applied.includes(m.name)) continue
    try {
      t.transaction(() => {
        // Checked again under the lock: another process may have applied it while this one waited.
        if (t.applied().includes(m.name)) return
        t.exec(m.sql)
        t.verify?.()
        // A new database gets the squashed baseline: it is stamped with every squash at once.
        t.record([m.name, ...(fresh && m.name === BASELINE ? squashes.map((s) => squashMarker(s.version)) : [])])
        done.push(m.name)
      })
    } catch (e) {
      if (e instanceof SepareError) throw e
      throw failed(t, m.name, e, applied)
    }
  }
  return done
}

/**
 * A database made before squash `s`: run the squashed files it lacks, check its schema against the record, and stamp
 * it (its squashed rows become the new baseline and the marker). One transaction: all of it, or nothing.
 */
function resolveSquash(t: MigrationTarget, s: LoadedSquash, squashes: SquashRecord[]): { latest: string; ran: number } | null {
  let current = ''
  let stamped: { latest: string; ran: number } | null = null
  try {
    t.transaction(() => {
      const applied = t.applied()
      if (applied.includes(squashMarker(s.version))) return // another process did it while this one waited
      const era = applied.filter((n) => !isSquashMarker(n))
      const k = coveredSteps(era, s)
      if (k < 0) throw unknownSchema(t, s, `it records ${era.filter((n) => !s.squashed.includes(n)).slice(0, 3).join(', ') || 'migrations in another order'}, which the squash record does not list`, { applied: era })
      if (t.checksum() !== s.steps[k - 1].schema) throw unknownSchema(t, s, `its schema is not the schema of ${era[era.length - 1]} in the squash record`, { applied: era })
      for (const name of s.squashed.slice(k)) {
        current = name
        t.exec(readFileSync(join(s.dir, name), 'utf8'))
        t.verify?.()
      }
      current = ''
      if (t.checksum() !== s.schema) throw unknownSchema(t, s, 'its schema after the squashed migrations is not the schema of the squashed baseline', { applied: era })
      t.forget([...era, ...droppedMarkers(applied, s, squashes)])
      t.record([BASELINE, squashMarker(s.version)])
      stamped = { latest: era[era.length - 1], ran: s.squashed.length - k }
    })
  } catch (e) {
    if (e instanceof SepareError) throw e
    throw failed(t, `${current} (squash ${s.version})`, e, [])
  }
  return stamped
}

/**
 * TES-745: what a database has applied, in words: "the baseline of 0.251.0", "the baseline of 0.251.0 and 2 later
 * migrations (latest 002_x.sql)", or the files without a squash ("12 migrations (latest 011_x.sql)"). Doctor and
 * `separe-server database status` say it the same way.
 */
export function describeApplied(applied: string[]): string {
  const markers = applied.filter(isSquashMarker).map((n) => n.slice(MARKER.length)).sort(compareVersions)
  const files = applied.filter((n) => !isSquashMarker(n)).sort(byLevel)
  const later = files.filter((n) => n !== BASELINE)
  const latest = later.at(-1)
  const plural = (n: number) => `${n} migration${n === 1 ? '' : 's'}`
  if (markers.length && files.includes(BASELINE)) {
    const base = `the baseline of ${markers.at(-1)}`
    return later.length ? `${base} and ${plural(later.length)} after it (latest ${latest})` : base
  }
  return files.length ? `${plural(files.length)} (latest ${files.at(-1)})` : 'no migrations'
}

function unknownSchema(t: MigrationTarget, s: LoadedSquash, why: string, details: Record<string, unknown>) {
  return new SepareError(500, 'database_schema_unknown', `${t.label} cannot be brought to the squashed baseline of ${s.version}: ${why}. Nothing was changed`, {
    details: { ...details, squash: s.version, squashed: s.squashed },
    hint: `The database was made by a release older than ${FROZEN_SINCE}, changed outside the migrations, or made by a build that is not a release. For an older release: start Separe 0.250.0 on it once, then this version. Otherwise restore a backup made by a release, or start this version on a new database and import your content from an export. \`separe-server database status\` shows what the database records`,
  })
}

/**
 * A database that records migrations this version does not have was not made by it: by Separe 0.68 or older (the
 * numbered files before the single baseline), or by a newer release. Applying the pending files to it would leave a
 * schema no version has, so the server does not start on it.
 */
export function assertKnownMigrations(applied: Iterable<string>, known: Migration[], database: string): void {
  const names = new Set(known.map((m) => m.name))
  const unknown = [...applied].filter((n) => !names.has(n)).sort()
  if (!unknown.length) return
  throw new SepareError(500, 'database_schema_unknown', `${database} records ${unknown.length} migration(s) this version of Separe does not have (${unknown.slice(0, 3).join(', ')}${unknown.length > 3 ? ', …' : ''})`, {
    details: { unknown },
    hint: 'A database of a newer Separe needs that release: upgrade Separe, do not downgrade a database. A database made by Separe 0.68 or older cannot be upgraded: move it away (or drop the Postgres schema) and start again, then `separe-server demo` or import your content from an export',
  })
}
