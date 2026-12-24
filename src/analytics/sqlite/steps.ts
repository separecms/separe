// TES-994: work on a large SQLite file in short transactions. The retention job deletes and sums rows on the server's
// thread, which answers nobody meanwhile, so each piece of work is a generator: it handles a bounded number of rows in
// one transaction of its own, then yields and lets the caller give the event loop a turn. The number of rows follows
// the time the last step took, per kind of work.
import type { DatabaseSync } from 'node:sqlite'
import { performance } from 'node:perf_hooks'

/** What a step aims at (ms). A step that turns out slower (a cold page cache) makes the next ones smaller. */
export const STEP_MS = 8
const FIRST_ROWS = 100, MIN_ROWS = 10, MAX_ROWS = 20_000
/** The next table or project may be cold, however fast the last one was: it begins with at most this many rows. */
const START_ROWS = 1000

/** Stepwise work: every `next()` takes about STEP_MS and leaves the file in a state every reader and writer can use. */
export type Work<T = void> = Generator<void, T, void>

export class Steps {
  readonly db: DatabaseSync
  /** What a step aims at; 0 gives the smallest steps, each with a pause (tests). */
  ms = STEP_MS
  #rows = new Map<string, number>()
  #resumed = performance.now()

  constructor(db: DatabaseSync) { this.db = db }

  /** Run `fn` in one short write transaction. */
  tx<T>(fn: () => T): T {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (e) {
      try { this.db.exec('ROLLBACK') } catch { /* the statement rolled it back */ }
      throw e
    }
  }

  /** One transaction of a kind of work: `work` handles at most `n` rows and returns how many it did. False: nothing is left. */
  step(kind: string, work: (n: number) => number): boolean {
    const n = this.#rows.get(kind) ?? FIRST_ROWS
    const at = performance.now()
    const done = this.tx(() => work(n))
    const ms = Math.max(0.1, performance.now() - at)
    if (ms > this.ms || done >= n) this.#rows.set(kind, Math.round(Math.min(MAX_ROWS, Math.max(MIN_ROWS, n * Math.min(2, Math.max(0.1, this.ms / ms))))))
    return done >= n
  }

  /** Repeat a step until nothing is left. */
  *all(kind: string, work: (n: number) => number): Work {
    this.#rows.set(kind, Math.min(START_ROWS, this.#rows.get(kind) ?? FIRST_ROWS))
    for (let more = true; more;) { more = this.step(kind, work); yield* this.breathe() }
  }

  /** Yield when the work since the last pause is worth one: many small checks count together. */
  *breathe(): Work {
    if (performance.now() - this.#resumed < this.ms / 2) return
    yield
    this.#resumed = performance.now()
  }
}

/** Run stepwise work to its end without pauses (tests, tools without a server). */
export function drain<T>(work: Work<T>): T {
  for (;;) { const r = work.next(); if (r.done) return r.value }
}
