// Run by test/test-runner.test.ts on Postgres, next to killed.test.ts.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, readFileSync } from 'node:fs'
import { loadConfig } from '../../../src/config.ts'
import { openMainDatabase } from '../../../src/store/backends.ts'
import type { PgDatabase } from '../../../src/store/postgres/db.ts'

// In two parts: a test file that names the table gets an empty database (REAL_SCHEMA in scripts/test-postgres.mjs).
const APPLIED = '_migrations' + '_applied'
const open = (name: string) => openMainDatabase(loadConfig({ dataDir: `${process.env.FIXTURE_DIR}/${name}` })).db as unknown as PgDatabase
const schemas = (db: PgDatabase) => db.native(`SELECT nspname AS s FROM pg_namespace WHERE nspname LIKE 'separe%' OR nspname LIKE 't\\_%' ORDER BY 1`).map((r) => r.s)

test('the first data directory takes the migrated schema over, a second one gets its own; the server is the same', () => {
  const first = open('first')
  assert.deepEqual(schemas(first), [first.schema])
  const made = first.native(`SELECT applied_at FROM ${APPLIED} LIMIT 1`)[0].applied_at as string
  assert.ok(Date.parse(made) < Date.now() - process.uptime() * 1000, 'migrated before this file started')
  const second = open('second')
  assert.equal(schemas(second).length, 2)
  assert.notEqual(second.schema, first.schema)
  second.close()
  first.close()
})

test('the database of a test file that was killed goes while the run goes on', async () => {
  const db = open('first'), name = `${process.env.FIXTURE_DIR}/killed.name`
  const there = () => db.native('SELECT 1 FROM pg_database WHERE datname = $1', [readFileSync(name, 'utf8')]).length > 0
  for (const end = Date.now() + 60_000; !existsSync(name) || there();) {
    assert.ok(Date.now() < end, 'still there after a minute')
    await new Promise((r) => setTimeout(r, 100))
  }
  db.close()
})
