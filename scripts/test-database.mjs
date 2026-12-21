// A new SQLite database of a test starts as a copy of a migrated empty one, so that not every file runs the migrations
// again (about 90 ms for each new data directory, 0.5 s on a busy machine). Preloaded by scripts/run-tests.mjs
// (NODE_OPTIONS=--import) into every process of the run; nothing in src/ knows about it.
//
// The template is made once per run by openDatabase of src/store/sqlite/db.ts, as a server makes its database. When
// that same module opens a file that does not exist yet, the copy is put there first, and openDatabase goes on as with any
// existing database: it reads the applied migrations and finds nothing to do. Every other way to open a database is untouched.
//
// Test files about migrations and the database file itself always run the real migrations (REAL_DATABASE), and so do the
// processes they start: a new test of that kind needs no switch, naming one of these is enough.
import { constants, copyFileSync, existsSync, linkSync, readFileSync, rmSync } from 'node:fs'
import { resolve } from 'node:path'
import { isMainThread, threadId } from 'node:worker_threads'

export const REAL_DATABASE = /\bopenDatabase\b|\bDatabaseSync\b|\brunMigrations\b|\bmigrationsDir\b|_migrations_applied|store\/migrations|sqlite\/migrations|'database', 'status'/

// scripts/run-tests.mjs runs this file with a path to make the template there. With "warm" it loads the server too, which
// fills the run's compile cache: otherwise the first dozen test files all compile the whole server at the same time.
if (import.meta.main) {
  const { openDatabase } = await import('../src/store/sqlite/db.ts')
  openDatabase(process.argv[2]).close()
  if (process.argv[3] === 'warm') { await import('../src/server/context.ts'); await import('../src/server/http.ts') }
  process.exit(0)
}

const main = process.argv[1] ? resolve(process.argv[1]) : ''
if (process.env.SEPARE_TEST_DATABASE_TEMPLATE && isMainThread && /\.test\.[cm]?[jt]s$/.test(main)) {
  try { if (REAL_DATABASE.test(readFileSync(main, 'utf8'))) delete process.env.SEPARE_TEST_DATABASE_TEMPLATE } catch { /* not a file */ }
}
const template = process.env.SEPARE_TEST_DATABASE_TEMPLATE
if (template) {
  // Before the first import of node:sqlite: its named exports are fixed then.
  const sqlite = process.getBuiltinModule('node:sqlite')
  const Real = sqlite.DatabaseSync
  sqlite.DatabaseSync = class DatabaseSync extends Real {
    constructor(file, ...options) {
      if (!options.length && typeof file === 'string' && file !== ':memory:' && !existsSync(file) && /\/src\/store\/sqlite\/db\.ts:/.test(new Error().stack ?? '')) startFrom(file)
      super(file, ...options)
    }
  }
}

/** The copy appears at once and complete (a link): several processes may open the same new file, and one of them makes it. */
function startFrom(file) {
  const own = `${file}.template-${process.pid}-${threadId}`
  try {
    copyFileSync(template, own, constants.COPYFILE_FICLONE)
    linkSync(own, file)
  } catch { /* another process was first, or the copy failed: openDatabase works on what is there */ }
  rmSync(own, { force: true })
}
