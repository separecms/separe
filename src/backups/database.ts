// TES-430: consistent copies of the server's databases while it runs.
//
// SQLite: node:sqlite's online backup() on a separate read-only connection with every page in one step. That is one
// read transaction (WAL: writers carry on), so the copy is a consistent point in time; with the default 100 pages per
// step a busy database (analytics.db) restarts the backup after every write and never finishes. It runs off the main thread.
//
// Postgres: a logical copy into an SQLite file of the same schema (db/postgres.sqlite in the archive), read in one
// REPEATABLE READ READ ONLY transaction through a cursor. No pg_dump needed. Restore copies it back with the code of
// `separe instance move` (migrateDatabase with replace: true) in one transaction.
import { DatabaseSync, backup } from 'node:sqlite'
import { existsSync, rmSync } from 'node:fs'
import { setImmediate as tick } from 'node:timers/promises'
import { openDatabase } from '../store/sqlite/db.ts'
import { PgDatabase } from '../store/postgres/db.ts'
import { pgTables, migrateDatabase } from '../store/migrate.ts'
import { isDerivedTable } from '../store/derived-tables.ts' // TES-432
import { SepareError } from '../lib/errors.ts'
import { quoteIdent } from '../store/sql.ts'

export const ALL_PAGES = 2_147_483_647

/** Copy a live SQLite database to `dest` and check the copy. Returns the number of pages. */
export async function copySqlite(src: string, dest: string): Promise<number> {
  for (const f of [dest, `${dest}-wal`, `${dest}-shm`]) rmSync(f, { force: true })
  const db = new DatabaseSync(src, { readOnly: true })
  let pages: number
  // Every page in one step. Not `rate: -1`: Node 24.22 (the Docker image) refuses it ("must be a positive integer"),
  // which made every server backup fail in Docker; the largest int32 means the same and works on every Node 24.
  try { pages = await backup(db, dest, { rate: ALL_PAGES }) } finally { db.close() }
  const problem = sqliteProblem(dest)
  if (problem) throw new SepareError(500, 'backup_copy_failed', `The copy of ${src} fails PRAGMA quick_check: ${problem}`, { hint: 'Run `separe doctor`; the source database may be damaged' })
  return pages
}

/** null when the file is a healthy SQLite database, else what is wrong. */
export function sqliteProblem(file: string): string | null {
  let db: DatabaseSync | null = null
  try {
    db = new DatabaseSync(file, { readOnly: true })
    const rows = db.prepare('PRAGMA quick_check').all() as Record<string, unknown>[]
    const msg = rows.map((r) => String(Object.values(r)[0])).join('; ')
    return msg === 'ok' ? null : msg.slice(0, 500)
  } catch (e) { return (e as Error).message } finally { db?.close() }
}

/** Table names and row counts of an SQLite file (verify reports them). */
export function sqliteTables(file: string): { tables: number; rows: number } {
  const db = new DatabaseSync(file, { readOnly: true })
  try {
    const names = (db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%'").all() as { name: string }[]).map((r) => r.name)
    let rows = 0
    for (const n of names) rows += Number((db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(n)}`).get() as { n: number }).n)
    return { tables: names.length, rows }
  } finally { db.close() }
}

const toSqlite = (v: unknown): unknown => {
  if (v === null || v === undefined) return null
  if (typeof v === 'boolean') return v ? 1 : 0
  if (typeof v === 'bigint') return v
  if (v instanceof Date) return v.toISOString()
  if (Buffer.isBuffer(v) || v instanceof Uint8Array) return v
  if (typeof v === 'object') return JSON.stringify(v)
  return v
}

/**
 * Copy every table of a Postgres schema into a new SQLite file with this version's schema. Consistent: one
 * REPEATABLE READ READ ONLY transaction. Yields to the event loop between batches.
 */
export async function dumpPostgres(url: string, schema: string | undefined, dest: string, onRows?: (n: number) => void): Promise<{ tables: number; rows: number }> {
  for (const f of [dest, `${dest}-wal`, `${dest}-shm`]) rmSync(f, { force: true })
  const out = openDatabase(dest) // this version's SQLite schema
  const pg = new PgDatabase(url, { schema, pipeline: false, timeoutMs: 300_000, timeouts: { statementMs: 0, lockMs: 0, idleInTxMs: 0 } })
  let tables = 0, rows = 0
  try {
    const sqliteTablesSet = new Set((out.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name))
    out.exec('PRAGMA foreign_keys = OFF')
    out.exec('BEGIN')
    // The SQLite migrations seed a few rows (default organization, meta flags): the copy replaces them.
    // TES-432: the search index (FTS5 tables included) is left alone: it is never copied between engines.
    for (const t of sqliteTablesSet) if (!['_migrations', '_migrations_applied', 'sqlite_sequence'].includes(t) && !isDerivedTable(t)) out.exec(`DELETE FROM ${quoteIdent(t)}`)
    pg.worker.call('exec', ['BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY'])
    try {
      for (const table of pgTables(pg)) {
        if (!sqliteTablesSet.has(table) || isDerivedTable(table)) continue
        const sqliteCols = new Set((out.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]).map((c) => c.name))
        const cols = (pg.native(`SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = $1 ORDER BY ordinal_position`, [table]) as { name: string }[])
          .map((c) => c.name).filter((c) => sqliteCols.has(c))
        if (!cols.length) continue
        tables++
        const ins = out.prepare(`INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES (${cols.map(() => '?').join(', ')})`)
        pg.worker.call('exec', [`DECLARE separe_backup NO SCROLL CURSOR FOR SELECT ${cols.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)}`])
        for (;;) {
          const batch = pg.native('FETCH 1000 FROM separe_backup')
          for (const r of batch) ins.run(...(cols.map((c) => toSqlite(r[c])) as never[]))
          rows += batch.length
          onRows?.(rows)
          if (batch.length < 1000) break
          await tick()
        }
        pg.worker.call('exec', ['CLOSE separe_backup'])
      }
    } finally { try { pg.worker.call('exec', ['COMMIT']) } catch { /* lost */ } }
    out.exec('COMMIT')
    out.exec('PRAGMA foreign_keys = ON')
  } catch (e) {
    try { out.exec('ROLLBACK') } catch { /* not in a transaction */ }
    throw e
  } finally {
    pg.close()
    out.exec('PRAGMA wal_checkpoint(TRUNCATE)')
    out.close()
  }
  return { tables, rows }
}

/** Replace the contents of a Postgres schema with an SQLite copy (restore). All or nothing. */
export function restorePostgres(url: string, schema: string | undefined, sqliteFile: string, log?: (l: string) => void) {
  if (!existsSync(sqliteFile)) throw new SepareError(422, 'invalid_backup', 'The archive has no Postgres copy (db/postgres.sqlite)')
  return migrateDatabase({ from: sqliteFile, to: url, schema, replace: true, log })
}
