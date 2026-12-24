// TES-507: the unit test runner and database engines (scripts/run-tests.mjs, test/engines.ts; CONTRIBUTING § Tests and
// database engines). `npm test` is SQLite whatever the environment says, files of the other engine are refused, and
// the engine name is checked. On Postgres each file has a database of its own (scripts/test-postgres.mjs).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readdirSync, readFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { PG_URL, POSTGRES_ONLY } from './engines.ts'
import { PgDatabase } from '../src/store/postgres/db.ts'
import { REAL_SCHEMA } from '../scripts/test-postgres.mjs'

const ROOT = resolve(import.meta.dirname, '..')
const run = (args: string[], env: Record<string, string | undefined> = {}) => {
  const r = spawnSync(process.execPath, ['scripts/run-tests.mjs', ...args], { cwd: ROOT, encoding: 'utf8', env: { ...process.env, NODE_TEST_CONTEXT: undefined, SEPARE_TEST_DB: undefined, ...env } as NodeJS.ProcessEnv, timeout: 60_000 })
  return { code: r.status, out: r.stdout + r.stderr }
}

test('a SQLite run pins the database: a Postgres URL in the environment (or .env) is not used', () => {
  const r = run(['test/fixtures/engine/pinned.test.ts'], { SEPARE_DATABASE_URL: 'postgres://dev:secret@127.0.0.1:1/dev', SEPARE_DATABASE_SCHEMA: 'dev' })
  assert.equal(r.code, 0, r.out)
  assert.match(r.out, /pass 1/)
})

test('files of the other engine are refused, and so is an unknown engine', () => {
  const pg = readdirSync(join(ROOT, 'test')).filter((f) => f.endsWith('.postgres.test.ts'))
  assert.ok(pg.length >= 2, 'the Postgres-only files exist')
  const r = run([`test/${pg[0]}`])
  assert.equal(r.code, 2)
  assert.match(r.out, /postgres only; run with SEPARE_TEST_DB=postgres/)
  const bad = run([], { SEPARE_TEST_DB: 'mysql' })
  assert.equal(bad.code, 2)
  assert.match(bad.out, /SEPARE_TEST_DB must be sqlite or postgres/)
})

test('on Postgres each file has a database of its own from the migrated template, dropped when the file is gone', { skip: POSTGRES_ONLY }, () => {
  const dir = mkdtempSync(join(tmpdir(), 'separe-own-database-'))
  const files = ['own', 'killed', 'real'].map((f) => `test/fixtures/postgres/${f}.test.ts`)
  const r = run(files, { SEPARE_TEST_DB: 'postgres', SEPARE_TEST_PG_URL: PG_URL, FIXTURE_DIR: dir })
  assert.equal(r.code, 1, r.out) // killed.test.ts
  assert.match(r.out, /pass 3\n/, r.out)
  assert.match(r.out, /fail 1\n/, r.out)
  const template = /^separe_t_\d+_[0-9a-f]{6}/.exec(readFileSync(join(dir, 'killed.name'), 'utf8'))?.[0]
  const db = new PgDatabase(PG_URL!)
  try { assert.deepEqual(db.native('SELECT datname FROM pg_database WHERE starts_with(datname, $1)', [template]), []) } finally { db.close() }
})

test('the test files about migrations start from an empty Postgres database', () => {
  for (const f of ['migrations', 'upgrade', 'storage-backends', 'security.postgres']) assert.match(readFileSync(join(ROOT, `test/${f}.test.ts`), 'utf8'), REAL_SCHEMA, f)
})
