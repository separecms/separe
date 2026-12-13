// P (TES-013): move a hosted instance to Postgres and S3.
//   migrateDatabase: SQLite file → Postgres (every table of the admin/content database, in foreign-key order, one transaction)
//   migrateMedia:    local blob directory → S3 bucket (content-addressed keys, missing or different-size objects only)
// Both have a dry run and verify row/object counts afterwards. CLI: `separe instance move` (src/cli/instance.ts).
import { DatabaseSync } from 'node:sqlite'
import { existsSync, readdirSync, statSync, readFileSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import { openDatabase } from './sqlite/db.ts'
import { openPostgres, redactUrl, type PgDatabase } from './postgres/db.ts'
import { SepareError } from '../lib/errors.ts'
import { S3BlobStorage, contentTypeOf } from '../media/s3-blobs.ts'

/** TES-389 follow-up (0.43): rows the Postgres migrations seed into an empty database (since 0.18), per table. */
const MIGRATION_SEED_ROWS: Record<string, string> = {
  organizations: `id = 'org_default' AND NOT EXISTS (SELECT 1 FROM projects WHERE organization_id = 'org_default')`,
  meta: `key = 'organizations.default_name'`,
}
import type { S3BlobConfig } from './backend-config.ts'
import { migrationNames, migrationsDir } from './migrations.ts'
import { isDerivedTable } from './derived-tables.ts' // TES-432
import { quoteIdent } from './sql.ts'

interface TableReport { table: string; source: number; target: number; copied: number }
interface DatabaseMigration {
  from: string
  to: string
  dryRun: boolean
  tables: TableReport[]
  /** Tables of the SQLite database that Postgres does not have (not copied). */
  skipped: string[]
  ok: boolean
  warnings: string[]
}

const SQLITE_ONLY = new Set(['_migrations', '_migrations_applied', 'sqlite_sequence'])

/** `sqlite:path`, `sqlite://path` or a plain path → the file path. */
function sqlitePath(from: string): string {
  return from.replace(/^sqlite:(\/\/)?/i, '')
}

/** Postgres tables of the current schema in foreign-key order (referenced tables first). */
export function pgTables(pg: PgDatabase): string[] {
  const tables = (pg.prepare(`SELECT table_name AS name FROM information_schema.tables WHERE table_schema = current_schema() AND table_type = 'BASE TABLE' AND table_name <> '_migrations_applied'`).all() as { name: string }[]).map((r) => r.name)
  const deps = new Map<string, Set<string>>(tables.map((t) => [t, new Set<string>()]))
  for (const r of pg.prepare(`SELECT c.conrelid::regclass::text AS child, c.confrelid::regclass::text AS parent FROM pg_constraint c
    JOIN pg_namespace n ON n.oid = c.connamespace WHERE c.contype = 'f' AND n.nspname = current_schema()`).all() as { child: string; parent: string }[]) {
    const child = r.child.replace(/^.*\./, '').replace(/"/g, ''), parent = r.parent.replace(/^.*\./, '').replace(/"/g, '')
    if (child !== parent) deps.get(child)?.add(parent)
  }
  const out: string[] = []
  const seen = new Set<string>()
  const visit = (t: string) => { if (seen.has(t)) return; seen.add(t); for (const d of deps.get(t) ?? []) visit(d); out.push(t) }
  for (const t of [...tables].sort()) visit(t)
  return out
}

function pgColumns(pg: PgDatabase, table: string): { name: string; serial: boolean }[] {
  return (pg.prepare(`SELECT column_name AS name, column_default AS def FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = ? ORDER BY ordinal_position`).all(table) as { name: string; def: string | null }[])
    .map((c) => ({ name: c.name, serial: /^nextval\(/.test(c.def ?? '') }))
}

/**
 * `replace` (TES-430, server backup restore): empty every table inside the copy's transaction instead of refusing a
 * database that has data, so the restore is all or nothing.
 */
export function migrateDatabase(opts: { from: string; to: string; schema?: string; dryRun?: boolean; replace?: boolean; log?: (line: string) => void }): DatabaseMigration {
  const log = opts.log ?? (() => {})
  const file = sqlitePath(opts.from)
  if (!existsSync(file)) throw new SepareError(400, 'not_found', `SQLite database ${file} not found`, { hint: 'Pass --from sqlite:<path to separe.db> (default: SEPARE_DATA_DIR/separe.db)' })
  if (!/^postgres(ql)?:\/\//i.test(opts.to)) throw new SepareError(400, 'bad_request', 'The target must be a postgres:// URL', { hint: 'separe-server instance move --from sqlite:data/separe.db --to postgres://user:pass@host/db' })
  // A dry run must not change the source: read-only, and pending SQLite migrations are reported instead of applied.
  let src: DatabaseSync
  if (opts.dryRun) {
    src = new DatabaseSync(file, { readOnly: true })
  } else {
    src = openDatabase(file) // applies pending SQLite migrations, as starting this Separe version would
  }
  const pg = openPostgres(opts.to, { schema: opts.schema })
  const report: DatabaseMigration = { from: file, to: redactUrl(opts.to) + (pg.schema ? ` (schema ${pg.schema})` : ''), dryRun: !!opts.dryRun, tables: [], skipped: [], ok: true, warnings: [] }
  try {
    const srcTables = new Set((src.prepare(`SELECT name FROM sqlite_master WHERE type = 'table'`).all() as { name: string }[]).map((r) => r.name))
    const order = pgTables(pg)
    report.skipped = [...srcTables].filter((t) => !SQLITE_ONLY.has(t) && !isDerivedTable(t) && !order.includes(t)).sort()
    if (report.skipped.length) report.warnings.push(`Not in the Postgres schema, not copied: ${report.skipped.join(', ')} (is this Separe version older than the database?)`)
    if (opts.dryRun) {
      const applied = srcTables.has('_migrations_applied') ? new Set((src.prepare('SELECT name FROM _migrations_applied').all() as { name: string }[]).map((r) => r.name)) : new Set<string>()
      const pending = migrationNames(migrationsDir('sqlite')).filter((f) => !applied.has(f))
      if (pending.length) report.warnings.push(`The SQLite database has ${pending.length} pending migration(s) (${pending.join(', ')}); a real run applies them first`)
    }
    // Rows the Postgres baseline itself writes into an empty database (the default
    // organization and its naming flag) do not make it non-empty; they are replaced by the source's rows below.
    const seeded = (t: string) => MIGRATION_SEED_ROWS[t] ? ` WHERE NOT (${MIGRATION_SEED_ROWS[t]})` : ''
    const nonEmpty = order.filter((t) => Number((pg.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(t)}${seeded(t)}`).get() as { n: number }).n) > 0)
    if (nonEmpty.length && !opts.replace) {
      report.ok = false
      throw new SepareError(409, 'target_not_empty', `The Postgres database already has data (${nonEmpty.slice(0, 5).join(', ')}${nonEmpty.length > 5 ? ', …' : ''})`, {
        hint: 'Migrate into an empty database or schema (SEPARE_DATABASE_SCHEMA / --schema)', details: { tables: nonEmpty },
      })
    }

    if (!opts.dryRun) pg.exec('BEGIN')
    try {
      if (!opts.dryRun && opts.replace) for (const t of [...order].reverse()) pg.exec(`DELETE FROM ${quoteIdent(t)}`) // exec: sends the held-back BEGIN first
      else if (!opts.dryRun) for (const t of ['meta', 'organizations']) if (order.includes(t)) pg.exec(`DELETE FROM ${quoteIdent(t)} WHERE ${MIGRATION_SEED_ROWS[t]}`)
      for (const table of order) {
        if (isDerivedTable(table)) continue // TES-432: the search index is rebuilt on the target (emptied above with replace)
        if (!srcTables.has(table)) { report.tables.push({ table, source: 0, target: 0, copied: 0 }); continue }
        const srcCols = new Set((src.prepare(`PRAGMA table_info(${quoteIdent(table)})`).all() as { name: string }[]).map((c) => c.name))
        const cols = pgColumns(pg, table).filter((c) => !c.serial && srcCols.has(c.name)).map((c) => c.name)
        const missing = pgColumns(pg, table).filter((c) => !c.serial && !srcCols.has(c.name)).map((c) => c.name)
        if (missing.length) report.warnings.push(`${table}: columns ${missing.join(', ')} are not in SQLite (Postgres defaults apply)`)
        const total = Number((src.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(table)}`).get() as { n: number }).n)
        let copied = 0
        if (!opts.dryRun && total && cols.length) {
          // rowid order keeps insertion order for tables whose BIGSERIAL rowid mirrors SQLite's.
          const rows = src.prepare(`SELECT ${cols.map(quoteIdent).join(', ')} FROM ${quoteIdent(table)} ORDER BY rowid`).iterate() as Iterable<Record<string, unknown>>
          const batch = Math.max(1, Math.min(500, Math.floor(30_000 / cols.length)))
          let buf: unknown[][] = []
          const flush = () => {
            if (!buf.length) return
            const values = buf.map((_, i) => `(${cols.map((__, j) => `$${i * cols.length + j + 1}`).join(', ')})`).join(', ')
            pg.worker.call('query', [`INSERT INTO ${quoteIdent(table)} (${cols.map(quoteIdent).join(', ')}) VALUES ${values}`, buf.flat()])
            copied += buf.length
            buf = []
          }
          for (const r of rows) {
            buf.push(cols.map((c) => { const v = r[c]; return typeof v === 'bigint' ? v.toString() : v instanceof Uint8Array ? Buffer.from(v) : v }))
            if (buf.length >= batch) flush()
          }
          flush()
        }
        report.tables.push({ table, source: total, target: opts.dryRun ? 0 : copied, copied })
        log(`${opts.dryRun ? 'would copy' : 'copied'} ${table}: ${opts.dryRun ? total : copied} row(s)`)
      }
      if (!opts.dryRun) {
        // Verification inside the transaction: every table has exactly the source's row count.
        for (const t of report.tables) {
          t.target = Number((pg.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdent(t.table)}`).get() as { n: number }).n)
          if (t.target !== t.source) { report.ok = false; report.warnings.push(`${t.table}: ${t.source} row(s) in SQLite, ${t.target} in Postgres`) }
        }
        if (!report.ok) throw new SepareError(500, 'migration_mismatch', 'Row counts differ after the copy; nothing was committed', { details: { tables: report.tables } })
        pg.exec('COMMIT')
      }
    } catch (e) {
      if (!opts.dryRun) { try { pg.exec('ROLLBACK') } catch { /* lost */ } }
      throw e
    }
    return report
  } finally {
    src.close()
    pg.close()
  }
}

// ---------------------------------------------------------------- media

interface MediaMigration { from: string; to: string; dryRun: boolean; files: number; bytes: number; uploaded: number; existing: number; verified: number | null; ok: boolean; missing: string[] }

function walk(dir: string, out: string[] = []): string[] {
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (e.isFile() && !e.name.endsWith('.tmp')) out.push(p)
  }
  return out
}

/** Upload every file of a local blob directory to S3 under the same key; verify by listing the bucket afterwards. */
export async function migrateMedia(opts: { from: string; s3: S3BlobConfig; cacheDir: string; dryRun?: boolean; concurrency?: number; log?: (line: string) => void }): Promise<MediaMigration> {
  const log = opts.log ?? (() => {})
  const dir = opts.from.replace(/^local:(\/\/)?/i, '')
  if (!existsSync(dir)) throw new SepareError(400, 'not_found', `Blob directory ${dir} not found`, { hint: 'Pass --from local:<SEPARE_DATA_DIR>/blobs' })
  const storage = new S3BlobStorage(opts.s3, opts.cacheDir)
  const files = walk(dir).map((p) => ({ path: p, key: relative(dir, p).split(sep).join('/'), size: statSync(p).size }))
  const remote = new Map((await storage.list('')).map((o) => [o.key, o.size]))
  const todo = files.filter((f) => remote.get(f.key) !== f.size)
  const report: MediaMigration = {
    from: dir, to: `s3://${opts.s3.bucket}/${opts.s3.prefix ?? ''}`, dryRun: !!opts.dryRun, files: files.length, bytes: files.reduce((n, f) => n + f.size, 0),
    uploaded: 0, existing: files.length - todo.length, verified: null, ok: true, missing: [],
  }
  if (opts.dryRun) { log(`would upload ${todo.length} of ${files.length} file(s)`); return report }
  let next = 0
  const worker = async () => {
    while (next < todo.length) {
      const f = todo[next++]
      await storage.s3.put(f.key, readFileSync(f.path), { contentType: contentTypeOf(f.key) })
      report.uploaded++
      if (report.uploaded % 100 === 0) log(`uploaded ${report.uploaded}/${todo.length}`)
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, opts.concurrency ?? 4) }, worker))
  const after = new Map((await storage.list('')).map((o) => [o.key, o.size]))
  report.missing = files.filter((f) => after.get(f.key) !== f.size).map((f) => f.key)
  report.verified = files.length - report.missing.length
  report.ok = report.missing.length === 0
  storage.close()
  return report
}
