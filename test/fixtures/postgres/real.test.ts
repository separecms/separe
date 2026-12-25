// Run by test/test-runner.test.ts on Postgres. It names _migrations_applied, so its database starts empty.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../../../src/config.ts'
import { openMainDatabase } from '../../../src/store/backends.ts'
import type { PgDatabase } from '../../../src/store/postgres/db.ts'

test('a test file about migrations runs them itself', () => {
  const db = openMainDatabase(loadConfig({ dataDir: `${process.env.FIXTURE_DIR}/real` })).db as unknown as PgDatabase
  const made = db.native('SELECT applied_at FROM _migrations_applied LIMIT 1')[0].applied_at as string
  assert.ok(Date.parse(made) > Date.now() - process.uptime() * 1000)
  db.close()
})
