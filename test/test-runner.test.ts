// TES-507: the unit test runner and database engines (scripts/run-tests.mjs, test/engines.ts; CONTRIBUTING § Tests and
// database engines). `npm test` is SQLite whatever the environment says, files of the other engine are refused, and
// the engine name is checked. The Postgres side needs Docker and is covered by running the suite with `npm run test:pg`.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { join, resolve } from 'node:path'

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
