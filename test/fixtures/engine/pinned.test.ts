// Run by test/test-runner.test.ts through scripts/run-tests.mjs: what the runner hands a test file on a SQLite run.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadConfig } from '../../../src/config.ts'
import { ENGINE } from '../../engines.ts'

test('a SQLite run never sees a development Postgres URL', () => {
  assert.equal(process.env.SEPARE_TEST_DB, 'sqlite')
  assert.equal(process.env.SEPARE_DATABASE_URL, 'sqlite:')
  assert.equal(process.env.SEPARE_DATABASE_SCHEMA, undefined)
  assert.equal(loadConfig().databaseUrl, undefined)
  assert.equal(ENGINE, 'sqlite')
})
