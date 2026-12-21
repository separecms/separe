// Fake programs (docker, curl, uname, …) that tests put first in PATH.
//
// macOS checks every executable file it has not run before: 130-280 ms for the first run of each new stub, 3 ms after
// that, and all test processes wait for the same service. So a stub's text is written once per run (the runner gives
// each run its own temporary folder) and every place that needs it gets a hard link to that file. Keep a stub's text the same
// for every use: no path or option in it, read those from a file beside it (`${0%/*}` is the folder it was called in).
import { createHash } from 'node:crypto'
import { linkSync, mkdirSync, renameSync, rmSync, writeFileSync, existsSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

/** An executable file with this text. Never write to the file again, except with writeStub: its other links share it. */
export function writeStub(file: string, text: string): void {
  const store = join(tmpdir(), 'separe-test-stubs')
  const shared = join(store, createHash('sha256').update(text).digest('hex').slice(0, 32))
  if (!existsSync(shared)) {
    mkdirSync(store, { recursive: true })
    const own = `${shared}.${process.pid}`
    writeFileSync(own, text, { mode: 0o755 })
    renameSync(own, shared)
  }
  mkdirSync(dirname(file), { recursive: true })
  rmSync(file, { force: true })
  linkSync(shared, file)
}
