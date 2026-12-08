// Tests and database engines (CONTRIBUTING § Running tests and checks).
//
//  1. Most tests do not care about the engine: they build an App with loadConfig() and run on whichever engine the run
//     selected (`npm test`: SQLite; `npm run test:pg`: Postgres, a schema per data directory).
//  2. Store contract tests run on both engines in one file: `for (const engine of engines()) test(…, { skip: engine.skip }, …)`.
//     The Postgres half needs a scratch database (SEPARE_TEST_PG_URL, set by `npm run test:pg`) and is skipped with a
//     clear message without one.
//  3. Tests of one engine live in *.sqlite.test.ts / *.postgres.test.ts (the runner picks them by engine); a single
//     such test inside a shared file is marked with `{ skip: SQLITE_ONLY('why') }` or `{ skip: POSTGRES_ONLY }`.
import type { DatabaseSync } from 'node:sqlite'
import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { randomBytes } from 'node:crypto'
import { openDatabase } from '../src/store/sqlite/db.ts'
import { openPostgres, PgDatabase } from '../src/store/postgres/db.ts'
import { loadSquashes, migrationsDir } from '../src/store/migrations.ts'

export type EngineName = 'sqlite' | 'postgres'

/** The engine the Apps of this run are on (loadConfig() reads SEPARE_DATABASE_URL). */
export const ENGINE: EngineName = /^postgres(ql)?:/i.test(process.env.SEPARE_DATABASE_URL ?? '') ? 'postgres' : 'sqlite'
/** A scratch Postgres database the tests may create schemas and roles in, when one is available. */
export const PG_URL: string | undefined = process.env.SEPARE_TEST_PG_URL || undefined
const NO_PG = 'needs Postgres: run `npm run test:pg`, or set SEPARE_TEST_PG_URL to a scratch database'

/** `{ skip: SQLITE_ONLY('reads the SQLite file') }`: skipped on a Postgres run, with the reason. */
export const SQLITE_ONLY = (why: string): string | false => (ENGINE === 'postgres' ? `SQLite only (${why})` : false)
/** `{ skip: POSTGRES_ONLY }`: skipped unless a scratch Postgres database is available. */
export const POSTGRES_ONLY: string | false = PG_URL ? false : NO_PG

export interface Engine {
  name: EngineName
  /** Pass to the test options: false, or why this engine cannot run here. */
  skip: string | false
  /** A fresh, migrated database: a SQLite file in a new temp folder, or a new Postgres schema. */
  open(): DatabaseSync
}

const opened: { db: PgDatabase; schema: string }[] = []

/** Both engines, for store contract tests. Call `closeEngines()` in `after()`. */
export function engines(): Engine[] {
  return [
    { name: 'sqlite', skip: false, open: () => openDatabase(join(mkdtempSync(join(tmpdir(), 'separe-engine-')), 'separe.db')) },
    {
      name: 'postgres', skip: POSTGRES_ONLY,
      open: () => {
        const schema = `eng_${process.pid}_${randomBytes(4).toString('hex')}`
        const db = openPostgres(PG_URL!, { schema })
        opened.push({ db, schema })
        return db as unknown as DatabaseSync
      },
    },
  ]
}

/** Drop the Postgres schemas `engines()` created and close their connections. */
export function closeEngines() {
  for (const { db, schema } of opened.splice(0)) {
    try { if (db.isOpen) { if (db.isTransaction) db.exec('ROLLBACK'); db.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); db.close() } else { const a = new PgDatabase(PG_URL!); a.exec(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); a.close() } } catch { /* best effort */ }
  }
}

/**
 * The path of a migration file of an engine by its name: in the migrations directory, or in the record of the squash
 * that folded it into the baseline (squashed/<version>/). Tests of one migration's data change read it from here.
 */
export function migrationFile(engine: EngineName, name: string): string {
  const dir = migrationsDir(engine)
  for (const d of [dir, ...loadSquashes(dir).map((s) => s.dir).reverse()]) if (existsSync(join(d, name))) return join(d, name)
  throw new Error(`No migration ${name} for ${engine}`)
}
/** The text of a migration file (migrationFile). */
export const migrationSql = (engine: EngineName, name: string): string => readFileSync(migrationFile(engine, name), 'utf8')
