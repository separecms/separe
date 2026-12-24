// TES-995: answers the reads of the analytics on Postgres, each in a transaction of its own that sees one state of the
// data. Two reports run at the same time; the small reads (NEAR_READS) never wait behind them. The rules are ../reading.ts,
// the same as for the worker of analytics.db.
import type { Approximation } from '../filters.ts'
import { Approx } from '../filters.ts'
import { READ_LIMITS, analyticsClosed, readFailed, readKey, readTimeout, tooMany, waitedTooLong, type ReadLimits } from '../reading.ts'
import { NEAR_READS, type ReadInput, type ReadName, type ReadOutput } from '../reads.ts'
import type { ReadOptions } from '../report.ts'
import { runRead } from '../run-read.ts'
import { ReportStore } from '../store.ts'
import { sqlState, type AnalyticsDb } from './db.ts'
import { pgQuery, readTiers } from './query.ts'
import { logSizes } from './upkeep.ts'

/** Reports that run at the same time. */
const REPORTS = 2
interface Answer { value: unknown; approximate: Approximation[] }
interface Job { key: string; name: ReadName; input: unknown; /** The writes there had been when it started; null while it waits. */ started: number | null; done: Promise<Answer>; settle: (a: Answer | Error) => void; since: number; timer?: NodeJS.Timeout; asked: number }

export class PgReader {
  readonly limits: ReadLimits
  #db: AnalyticsDb
  #opts: ReadOptions
  /** The connection failed (not a statement). */
  #lost: (e: unknown) => Error
  #running = new Set<Job>()
  #line: Job[] = []
  #writes = 0
  #closed = false

  constructor(db: AnalyticsDb, opts: ReadOptions, lost: (e: unknown) => Error, limits: Partial<ReadLimits> = {}) {
    this.#db = db; this.#opts = opts; this.#lost = lost
    this.limits = { ...READ_LIMITS, ...limits }
  }

  /** Something was written or removed: a read that runs already does not know it. */
  changed(): void { this.#writes++ }

  async read<K extends ReadName>(name: K, input: ReadInput<K>, approx?: Approx): Promise<ReadOutput<K>> {
    if (this.#closed) throw analyticsClosed()
    let answer: Answer, first = true
    if (NEAR_READS.has(name)) answer = await this.#run(name, input)
    else {
      const key = readKey(name, input)
      let job = this.#line.find((j) => j.key === key) ?? [...this.#running].find((j) => j.key === key && j.started === this.#writes)
      if (!job) {
        if (this.#line.length >= this.limits.queue) throw tooMany(this.#line.length)
        let settle!: Job['settle']
        const done = new Promise<Answer>((resolve, reject) => { settle = (a) => (a instanceof Error ? reject(a) : resolve(a)) })
        const mine: Job = (job = { key, name, input, started: null, done, settle, since: Date.now(), asked: 0 })
        mine.timer = setTimeout(() => { this.#line = this.#line.filter((j) => j !== mine); settle(waitedTooLong()) }, this.limits.waitMs)
        this.#line.push(mine)
        this.#next()
      }
      first = job.asked++ === 0
      answer = await job.done
    }
    for (const a of answer.approximate) approx?.add(a.filter, a.reason, a.section)
    return (first ? answer.value : structuredClone(answer.value)) as ReadOutput<K> // callers add to their answer
  }

  #next(): void {
    while (!this.#closed && this.#running.size < REPORTS && this.#line.length) {
      const job = this.#line.shift()!
      clearTimeout(job.timer)
      job.started = this.#writes
      this.#running.add(job)
      void this.#run(job.name, job.input).then(job.settle, job.settle).finally(() => { this.#running.delete(job); this.#next() })
    }
  }

  async #run(name: ReadName, input: unknown): Promise<Answer> {
    const { runMs } = this.limits, at = Date.now()
    try {
      return await this.#db.tx(async (c) => {
        const approx = new Approx()
        const store = new ReportStore(pgQuery(c, () => readTiers(c)))
        const value = await runRead({ store, opts: this.#opts, log: { sizes: () => logSizes(c), limitFrom: () => null } }, approx, name, input as never)
        return { value, approximate: approx.list }
      }, { mode: 'read', statementMs: runMs, deadlineMs: runMs }) // a statement of a read that is out of time ends by itself at most this much later
    } catch (e) {
      // 57014: Postgres ended the statement.
      if (sqlState(e) === '57014' || Date.now() - at >= runMs) throw readTimeout(runMs)
      if (!sqlState(e)) throw this.#lost(e)
      console.error(`[separe] the analytics report "${name}" failed: ${(e as Error).message}`)
      throw readFailed('Postgres refused the report; the server log has the reason. Try again, or ask for a shorter range')
    }
  }

  close(): void {
    this.#closed = true
    for (const j of this.#line.splice(0)) { clearTimeout(j.timer); j.settle(analyticsClosed()) }
  }
}
