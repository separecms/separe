// TES-555: versioned schema steps for the side SQLite files next to the admin database: analytics.db
// (src/analytics/sqlite/store.ts) and the firewall's shared state (src/firewall/shared.ts). They live outside the admin
// database's runner (src/store/migrations.ts) because they are their own files, opened by every process. The analytics
// can be kept in Postgres too: the same steps by name in src/analytics/postgres/migrations/, run by ../schema.ts there.
//
// Files: <area>/migrations/001_baseline.sql, then 002_<topic>.sql, 003_<topic>.sql, … Append-only like the admin
// migrations: a released file is never edited (scripts/check-migrations.mjs checks it against the release tags). The
// version a file has reached is the number of its last applied step, kept in its `meta` table as `schema_version`.
// Each baseline is idempotent (CREATE … IF NOT EXISTS), so a file made before the runner reaches version 1 unchanged.
//
// Each pending step runs in its own IMMEDIATE transaction that re-reads the version first, so processes that open the
// same file at once apply every step exactly once. A file of a newer Separe (a version above every step here) is
// refused: running older code on it would read tables it does not know.
import type { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { SepareError } from '../lib/errors.ts'
import { loadMigrations, type Migration } from './migrations.ts'

export const SIDE_VERSION_KEY = 'schema_version'

/** The steps of a side database, in order (`dir` holds 001_baseline.sql, …). */
export const sideSteps = (dir: string): Migration[] => loadMigrations(dir)

/** The schema version a side file has reached (0: none yet, or a file made before the runner). */
export function sideVersion(db: DatabaseSync): number {
  if (!db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'meta'").get()) return 0
  const row = db.prepare('SELECT v FROM meta WHERE k = ?').get(SIDE_VERSION_KEY) as { v: unknown } | undefined
  return row ? Number(row.v) : 0
}

/** A side database that a newer Separe wrote. */
export const newerSchema = (label: string, version: number, known: number, hint: string) =>
  new SepareError(500, 'database_schema_unknown', `${label} has schema version ${version}; this version of Separe knows up to ${known}`, { details: { file: label, version, known }, hint })

/**
 * Bring a side file to the newest step in `dir`; returns the names of the steps it applied. `label` names the file in
 * errors (analytics.db, the firewall's shared state). The baseline must create the `meta (k TEXT PRIMARY KEY, v …)` table.
 */
export function migrateSideDb(db: DatabaseSync, dir: string, label: string): string[] {
  const steps = sideSteps(dir)
  const top = steps.at(-1)?.level ?? 0
  const newer = (v: number) => newerSchema(label, v, top, 'The file was written by a newer Separe: upgrade Separe, do not downgrade. Or move the file away; Separe makes a new one on the next start')
  const at = sideVersion(db)
  if (at > top) throw newer(at)
  const applied: string[] = []
  for (const step of steps) {
    if (step.level <= at) continue
    db.exec('BEGIN IMMEDIATE')
    try {
      const now = sideVersion(db)
      if (now > top) throw newer(now)
      if (step.level > now) {
        db.exec(step.sql)
        db.prepare('INSERT INTO meta (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v').run(SIDE_VERSION_KEY, step.level)
        applied.push(step.name)
      }
      db.exec('COMMIT')
    } catch (e) {
      try { db.exec('ROLLBACK') } catch { /* not in a transaction */ }
      if (e instanceof SepareError) throw e
      throw new SepareError(500, 'migration_failed', `${label}: migration ${step.name} failed: ${(e as Error)?.message ?? e}`, {
        details: { file: label, migration: step.name },
        hint: 'Nothing of this step was applied. Fix the cause (disk space, file permissions) and restart; if the file is damaged, move it away and Separe makes a new one',
      })
    }
  }
  return applied
}

/** The migration folders of the side databases (scripts/check-migrations.mjs checks them too). */
export const SIDE_MIGRATION_DIRS = ['src/analytics/migrations', 'src/analytics/postgres/migrations', 'src/firewall/migrations'] as const
/** The folders of one side database on several engines: the same steps, by name. */
export const SIDE_ENGINE_DIRS = [['src/analytics/migrations', 'src/analytics/postgres/migrations']] as const
export const sideDir = (area: 'analytics' | 'analytics/postgres' | 'firewall'): string => join(import.meta.dirname, '..', area, 'migrations')
