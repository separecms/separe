// Ends a unit test file that does not finish. Preloaded by scripts/run-tests.mjs (NODE_OPTIONS=--import) into every
// process; only a test file's own process acts on it. `node --test` waits for a file for as long as its process lives,
// and --test-timeout only fails the test: a server left listening kept one run going for four hours (2026-12-21).
// The timer does not keep the process alive. A file blocked in synchronous code never gets here: the time limit of
// the whole run in scripts/run-tests.mjs ends that one.
import { resolve } from 'node:path'
import { writeSync } from 'node:fs'
import { isMainThread } from 'node:worker_threads'

const limit = Number(process.env.SEPARE_TEST_FILE_TIMEOUT)
const file = process.argv[1] ? resolve(process.argv[1]) : ''
if (limit > 0 && isMainThread && String(process.env.NODE_TEST_CONTEXT ?? '').startsWith('child') && /\.test\.[cm]?[jt]s$/.test(file)) {
  setTimeout(() => {
    const open = Object.entries(Object.groupBy(process.getActiveResourcesInfo(), (r) => r)).map(([r, all]) => `${all.length} ${r}`).join(', ')
    writeSync(2, `\ntest file timed out: ${file} still runs after ${limit}s; what keeps it open: ${open || 'nothing (a promise that never settles)'}\n`)
    process.exit(1)
  }, limit * 1000).unref()
}
