import { DatabaseSync, type StatementSync, type SQLInputValue } from 'node:sqlite'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { migrationsDir, runMigrations, type MigrationTarget } from '../migrations.ts'
import { schemaChecksum, schemaDump } from '../schema-dump.ts'
import { isSqliteBusy } from '../../lib/errors.ts'
import { deferredWaits, enqueueDeferred, flushDeferredWith, hasDeferred } from './deferred.ts' // TES-460

// The schema is ./migrations/000_baseline.sql and the numbered files after it; the runner is ../migrations.ts.

/** Open a SQLite database and apply pending migrations. `migrationsDir` is for tests (a sample migration on top of the baseline). */
export function openDatabase(file: string, opts: { migrationsDir?: string } = {}): DatabaseSync {
  if (file !== ':memory:') mkdirSync(dirname(file), { recursive: true })
  // Several processes opening a new file at once: SQLite answers "database is locked" at once, without waiting, where
  // waiting could deadlock (the WAL switch and the recovery of a WAL another process is creating). Every step below is
  // safe to repeat (the runner re-reads what is applied, each migration commits with its record), so the open is
  // retried with a short pause until a minute has passed.
  const until = Date.now() + 60_000
  for (let pause = 50; ; pause = Math.min(pause * 2, 1000)) {
    try { return openOnce(file, opts) } catch (e) {
      if (!isSqliteBusy(e) || Date.now() + pause > until) throw e
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, pause)
    }
  }
}

function openOnce(file: string, opts: { migrationsDir?: string }): DatabaseSync {
  const db = new DatabaseSync(file)
  try { return prepare(db, file, opts) } catch (e) { try { db.close() } catch { /* already closed */ } throw e }
}

function prepare(db: DatabaseSync, file: string, opts: { migrationsDir?: string }): DatabaseSync {
  // First, so that every statement below waits for another process that is creating or migrating the same file. As
  // long as migrate() waits: on a busy machine the baseline of a new file takes longer than a request's 5 s, and the
  // auto_vacuum check and the WAL switch below would give up with "database is locked" (reset to 5 s after migrate).
  db.exec('PRAGMA busy_timeout = 60000')
  // 0.34 (TES-365): new databases use incremental auto-vacuum, so the activity archive job can return the pages of a
  // large purge to the disk (PRAGMA incremental_vacuum). It must be set before the first table exists.
  if (!(db.prepare("SELECT 1 AS one FROM sqlite_master LIMIT 1").get())) db.exec('PRAGMA auto_vacuum = INCREMENTAL')
  db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON; PRAGMA synchronous = NORMAL;')
  migrate(db, opts.migrationsDir ?? migrationsDir('sqlite'), file)
  return db
}

function migrate(db: DatabaseSync, dir: string, file: string) {
  // Another process may be migrating the same file: wait for it longer than a request would (reset below).
  db.exec('PRAGMA busy_timeout = 60000')
  // Foreign keys are off while migrations run. That is SQLite's procedure for rebuilding a table: with them on,
  // dropping the old table deletes (ON DELETE CASCADE) or blocks the rows that reference it. Each migration ends with
  // foreign_key_check instead (verify below). The pragma does nothing inside a transaction, so it is set around them.
  db.exec('PRAGMA foreign_keys = OFF')
  try {
    runMigrations(sqliteTarget(db, file === ':memory:' ? 'The database' : `The database ${file}`), dir)
  } finally {
    db.exec('PRAGMA foreign_keys = ON')
    db.exec('PRAGMA busy_timeout = 5000')
  }
}

/** The migration runner's view of a SQLite database (../migrations.ts). */
export function sqliteTarget(db: DatabaseSync, label: string): MigrationTarget {
  return {
    engine: 'sqlite', label,
    ensureTable: () => db.exec('CREATE TABLE IF NOT EXISTS _migrations_applied (name TEXT PRIMARY KEY, applied_at TEXT NOT NULL)'),
    applied: () => (db.prepare('SELECT name FROM _migrations_applied').all() as { name: string }[]).map((r) => r.name),
    transaction: (fn) => {
      // The write lock first (IMMEDIATE), then the runner checks again: two processes that start on the same file at
      // once (a server and a CLI command, several server processes) must not both run a migration. The second waits
      // here (busy_timeout), finds it applied and goes on; with a deferred BEGIN it failed with "table … already exists".
      db.exec('BEGIN IMMEDIATE')
      try { fn(); db.exec('COMMIT') } catch (e) { try { db.exec('ROLLBACK') } catch { /* not in a transaction */ } throw e }
    },
    exec: (sql) => db.exec(sql),
    record: (names) => { const at = new Date().toISOString(); for (const n of names) db.prepare('INSERT INTO _migrations_applied (name, applied_at) VALUES (?, ?)').run(n, at) },
    forget: (names) => { for (const n of names) db.prepare('DELETE FROM _migrations_applied WHERE name = ?').run(n) },
    checksum: () => schemaChecksum(schemaDump(db)),
    verify: () => {
      const bad = db.prepare('PRAGMA foreign_key_check').all() as { table: string; parent: string }[]
      if (bad.length) throw new Error(`${bad.length} row(s) break a foreign key (first: ${bad[0].table} → ${bad[0].parent}); delete or fix them in the migration`)
    },
  }
}

/** Run fn inside a transaction (node:sqlite is synchronous, so this is atomic in-process). */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec('BEGIN IMMEDIATE')
  try {
    const r = fn()
    db.exec('COMMIT')
    return r
  } catch (e) {
    db.exec('ROLLBACK')
    throw e
  }
}

/**
 * WS-X: run several write statements in order. On Postgres they go to the server in one round trip instead of one
 * each (src/store/postgres/db.ts batch); on SQLite they run one by one.
 */
export function runBatch(db: DatabaseSync, items: [string, unknown[]][]): number[] {
  const pg = db as unknown as { batch?: (items: [string, unknown[]][]) => { changes: number }[] }
  if (typeof pg.batch === 'function') return items.length ? pg.batch(items).map((r) => r.changes) : []
  return items.map(([sql, params]) => Number(stmt(db, sql).run(...(params as SQLInputValue[])).changes))
}

/**
 * TES-285: write statements inside a transaction whose row counts nobody needs. Postgres holds them back and sends
 * them with the transaction's next round trip (usually COMMIT: BEGIN, the writes and COMMIT become one round trip;
 * src/store/postgres/db.ts queue); a failure surfaces there and fails the transaction. SQLite runs them now.
 */
export function runQueued(db: DatabaseSync, items: [string, unknown[]][]): void {
  const pg = db as unknown as { queue?: (items: [string, unknown[]][]) => void }
  if (typeof pg.queue === 'function') { if (items.length) pg.queue(items) }
  else for (const [sql, params] of items) stmt(db, sql).run(...(params as SQLInputValue[]))
}

/**
 * WS-X: a write whose result nobody needs and that may land a moment later (audit log, activity, last-used stamps).
 * Postgres: write-behind, the event loop does not wait for the round trip (src/store/postgres/db.ts defer).
 * SQLite: runs now. TES-460: a write that finds the file locked (heavy maintenance holds its write lock) waits in the
 * queue of ./deferred.ts and is retried in order; while something waits there, new deferred writes join it, and a write
 * inside a transaction whose row already waits joins it too, so it never overtakes it.
 */
export function runDeferred(db: DatabaseSync, sql: string, ...params: unknown[]): void {
  const pg = db as unknown as { defer?: (sql: string, params: unknown[]) => void }
  if (typeof pg.defer === 'function') { pg.defer(sql, params); return }
  if (hasDeferred(db) && (!db.isTransaction || deferredWaits(db, sql, params))) { enqueueDeferred(db, sql, params, (q) => stmt(db, q)); return }
  try { stmt(db, sql).run(...(params as SQLInputValue[])) } catch (e) {
    if (!isSqliteBusy(e) || db.isTransaction) throw e
    enqueueDeferred(db, sql, params, (q) => stmt(db, q))
  }
}

/** Retry the queued deferred writes now; stops at the first that still finds the file locked. Returns how many are left. */
export const flushDeferred = (db: DatabaseSync): number => flushDeferredWith(db, (q) => stmt(db, q), isSqliteBusy)
export { deferredStats, DEFERRED_LIMITS } from './deferred.ts'

/**
 * TES-850: `col [NOT] IN` a list of strings sent as one JSON parameter (`JSON.stringify(list)`), on both engines. A
 * list of `?` hits SQLite's parameter cap (32,766) at a few thousand ids and makes a new statement for every length;
 * one parameter has neither limit. The caller pushes `JSON.stringify(values)` for the `?`.
 */
export function inJson(db: unknown, col: string, not = false): string {
  const pg = (db as { dialect?: string } | null)?.dialect === 'postgres'
  return `${col} ${not ? 'NOT IN' : 'IN'} (${pg ? 'SELECT jsonb_array_elements_text(?::jsonb)' : 'SELECT value FROM json_each(?)'})`
}

// TES-191: prepared statements are cached per database (compiling SQL on every call showed up in request profiles).
const STMTS = new WeakMap<DatabaseSync, Map<string, StatementSync>>()
export function stmt(db: DatabaseSync, sql: string): StatementSync {
  let m = STMTS.get(db)
  if (!m) STMTS.set(db, (m = new Map()))
  let st = m.get(sql)
  if (!st) {
    if (m.size >= 1000) m.clear() // dynamic SQL (IN lists) must not grow the cache without bound
    m.set(sql, (st = db.prepare(sql)))
  }
  return st
}
