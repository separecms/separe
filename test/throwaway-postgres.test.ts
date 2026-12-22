// Two checkouts run their Postgres gates at once: the start of one must not remove the database of the other
// (scripts/throwaway-postgres.mjs). A fake `docker` keeps its containers in a file, so no Docker is needed.
import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { delimiter, join, resolve } from 'node:path'

const root = resolve(import.meta.dirname, '..')
const dir = mkdtempSync(join(tmpdir(), 'separe-fake-docker-'))
const state = join(dir, 'containers')
after(() => rmSync(dir, { recursive: true, force: true }))

writeFileSync(state, '')
writeFileSync(join(dir, 'docker'), `#!/bin/sh
case "$1" in
  run) while [ "$1" != --name ]; do shift; done; echo "$2" >> "${state}" ;;
  ps) cat "${state}" ;;
  port) echo 127.0.0.1:5999 ;;
  rm) for n; do :; done; grep -vx "$n" "${state}" > "${state}.new"; mv "${state}.new" "${state}" ;;
esac
exit 0
`, { mode: 0o755 })

const run = (...args: string[]) => spawnSync(process.execPath, [join(root, 'scripts/throwaway-postgres.mjs'), ...args], {
  encoding: 'utf8', env: { ...process.env, PATH: `${dir}${delimiter}${process.env.PATH}` },
})
const containers = () => readFileSync(state, 'utf8').split('\n').filter(Boolean)
const start = (pid: number) => {
  const r = run('start', 'gates', String(pid))
  assert.equal(r.status, 0, r.stderr)
  return r.stdout.split(' ')[0]
}

test('a throwaway Postgres lives as long as the process that uses it, not the command that started it', () => {
  const gone = spawnSync(process.execPath, ['-e', '']).pid
  const mine = start(process.pid)
  const stale = start(gone)
  assert.deepEqual(containers(), [mine, stale])
  const other = start(process.pid)
  assert.deepEqual(containers(), [mine, other], 'the next start removes only the container whose process is gone')
  assert.equal(run('stop', mine).status, 0)
  assert.deepEqual(containers(), [other])
})

test('start says which process the database is for', () => {
  assert.equal(run('start', 'gates').status, 2)
  assert.match(readFileSync(join(root, 'scripts/gates.sh'), 'utf8'), /throwaway-postgres\.mjs start gates \$\$\)/)
})
