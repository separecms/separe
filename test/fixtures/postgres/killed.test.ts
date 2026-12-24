// Run by test/test-runner.test.ts on Postgres: a test file that dies while its database is open.
import { test } from 'node:test'
import { writeFileSync } from 'node:fs'
import { loadConfig } from '../../../src/config.ts'
import { openMainDatabase } from '../../../src/store/backends.ts'
import type { PgDatabase } from '../../../src/store/postgres/db.ts'

test('is killed', () => {
  const db = openMainDatabase(loadConfig({ dataDir: `${process.env.FIXTURE_DIR}/killed` })).db as unknown as PgDatabase
  writeFileSync(`${process.env.FIXTURE_DIR}/killed.name`, String(db.native('SELECT current_database() AS d')[0].d))
  process.kill(process.pid, 'SIGKILL')
})
