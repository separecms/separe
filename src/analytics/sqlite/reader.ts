// TES-994: runs the reads of analytics.db in one worker thread, so a report of a second costs the server nothing but the
// wait of the one who asked. The worker starts with the first read, answers one at a time, and stops when nobody asked for
// a while.
//
//   - The same read asked again while the first waits, or while nothing was written since it started, gets its answer.
//   - A read that takes too long ends with 504 analytics_timeout. SQLite cannot be stopped inside a statement, so the
//     thread is left to finish it and a new one takes over (at most two such threads; then reads wait for one to end).
//   - Too many reads in line, or a wait too long, answer 503 analytics_busy. A worker that crashes answers the read it had
//     with 503 analytics_read_failed; the ones in line go to a new one.
import { performance } from 'node:perf_hooks'
import { Worker } from 'node:worker_threads'
import { SepareError } from '../../lib/errors.ts'
import { workerUrl } from '../../lib/sync-worker.ts'
import type { Approx } from '../filters.ts'
import { READ_LIMITS, analyticsClosed, readFailed, readKey, readTimeout, tooMany, waitedTooLong, type ReadLimits } from '../reading.ts'
import type { ReadInput, ReadName, ReadOutput } from '../reads.ts'
import type { ReadOptions } from '../report.ts'
import type { Answer, Ask, WorkerData } from './worker.ts'

export interface ReaderLimits extends ReadLimits {
  /** An unused worker stops after this time (ms). */
  idleMs: number
  /** Another worker module (tests). */
  worker?: URL
}
export const READER_LIMITS: ReaderLimits = { ...READ_LIMITS, idleMs: 5 * 60_000 }

interface Waiter { resolve: (v: any) => void; reject: (e: Error) => void; approx?: Approx }
interface Job extends Ask { key: string; /** The writes there had been when it started; null while it waits. */ started: number | null; waiters: Waiter[]; since: number }

export class Reader {
  readonly limits: ReaderLimits
  #data: WorkerData
  #worker: Worker | null = null
  /** Workers told to stop that are still inside a statement. */
  #ending = 0
  #running: Job | null = null
  #line: Job[] = []
  #ids = 0
  #writes = 0
  #timer: NodeJS.Timeout | null = null
  #idle: NodeJS.Timeout | null = null
  #closed = false

  constructor(file: string, opts: ReadOptions, limits: Partial<ReaderLimits> = {}) {
    this.#data = { file, opts: { minuteDays: opts.minuteDays, minuteStatsHours: opts.minuteStatsHours } }
    this.limits = { ...READER_LIMITS, ...limits }
  }

  /** Something was written or removed: a read that runs already does not know it. */
  changed(): void { this.#writes++ }

  read<K extends ReadName>(name: K, input: ReadInput<K>, approx?: Approx): Promise<ReadOutput<K>> {
    return this.#ask({ name, input, key: readKey(name, input), approx })
  }
  /** Move the write-ahead log into the file. Goes before the reads in line. */
  checkpoint(): Promise<void> { return this.#ask({ name: 'checkpoint', input: null, key: 'checkpoint', first: true }) }

  /** For tests and the benchmark: whether a worker runs, and the reads in line. */
  state() { return { worker: this.#worker !== null, running: this.#running?.name ?? null, line: this.#line.length } }

  #ask<T>(o: { name: Ask['name']; input: unknown; key: string; approx?: Approx; first?: boolean }): Promise<T> {
    if (this.#closed) return Promise.reject(analyticsClosed())
    return new Promise<T>((resolve, reject) => {
      const waiter: Waiter = { resolve, reject, approx: o.approx }
      const same = this.#line.find((j) => j.key === o.key) ?? (this.#running?.key === o.key && this.#running.started === this.#writes ? this.#running : null)
      if (same) { same.waiters.push(waiter); return }
      if (!o.first && this.#line.length >= this.limits.queue) { reject(tooMany(this.#line.length)); return }
      const job: Job = { id: ++this.#ids, name: o.name, input: o.input, key: o.key, started: null, waiters: [waiter], since: performance.now() }
      if (o.first) this.#line.unshift(job); else this.#line.push(job)
      this.#next()
    })
  }

  #next(): void {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    if (this.#idle) { clearTimeout(this.#idle); this.#idle = null }
    if (this.#closed) return
    if (!this.#running && this.#line.length) {
      const worker = this.#worker ?? this.#start()
      if (worker) {
        const job = (this.#running = this.#line.shift()!)
        job.started = this.#writes
        job.since = performance.now()
        worker.ref() // the process stays for an answer somebody waits for
        try { worker.postMessage({ id: job.id, name: job.name, input: job.input } satisfies Ask) } catch (e) { this.#settle(job, { id: job.id, error: { message: (e as Error).message } }); return }
      }
    }
    // One timer for whoever is out of time first: the running read, or the first in line.
    const at = [...(this.#running ? [this.#running.since + this.limits.runMs] : []), ...this.#line.map((j) => j.since + this.limits.waitMs)]
    if (at.length) { this.#timer = setTimeout(() => this.#late(), Math.max(1, Math.min(...at) - performance.now())); return }
    this.#worker?.unref()
    this.#idle = setTimeout(() => this.#stop(), this.limits.idleMs)
    this.#idle.unref()
  }

  #start(): Worker | null {
    if (this.#ending > 1) return null
    const worker = new Worker(this.limits.worker ?? workerUrl('./worker.ts', import.meta.url), { workerData: this.#data, name: 'separe-analytics' })
    this.#worker = worker
    let why = 'the worker stopped'
    worker.on('message', (m: Answer) => { if (this.#running?.id === m.id && this.#worker === worker) this.#settle(this.#running, m) })
    worker.on('error', (e) => { why = (e as Error).message })
    worker.on('exit', () => {
      if (this.#worker !== worker) { this.#ending--; this.#next(); return } // told to stop
      this.#worker = null
      const job = this.#running
      if (!job) return
      this.#running = null
      if (job.name !== 'checkpoint') console.error(`[separe] the analytics reader stopped while it answered "${job.name}": ${why}`)
      const e = readFailed('The reader of the analytics database stopped and has been started again. Try again; the server log has the reason')
      for (const w of job.waiters) w.reject(e)
      this.#next()
    })
    return worker
  }

  /** Let go of the worker: it ends now, or after the statement it is in. */
  #stop(): void {
    const w = this.#worker
    if (!w) return
    this.#worker = null
    this.#ending++
    w.unref()
    void w.terminate()
  }

  #settle(job: Job, m: Answer): void {
    this.#running = null
    if ('error' in m) {
      const { status, code, message, details, hint, stack } = m.error
      const e = status && code ? new SepareError(status, code, message, { details, hint }) : Object.assign(new Error(message), stack ? { stack } : {})
      for (const w of job.waiters) w.reject(e)
    } else {
      job.waiters.forEach((w, i) => {
        for (const a of m.approximate) w.approx?.add(a.filter, a.reason, a.section)
        w.resolve(i === 0 ? m.value : structuredClone(m.value)) // callers add to their answer
      })
    }
    this.#next()
  }

  #late(): void {
    this.#timer = null
    const now = performance.now(), run = this.#running
    if (run && now - run.since >= this.limits.runMs - 1) {
      this.#running = null
      this.#stop()
      const e = readTimeout(this.limits.runMs)
      for (const w of run.waiters) w.reject(e)
    }
    const late = this.#line.filter((j) => now - j.since >= this.limits.waitMs - 1)
    this.#line = this.#line.filter((j) => !late.includes(j))
    for (const j of late) for (const w of j.waiters) w.reject(waitedTooLong())
    this.#next()
  }

  close(): void {
    this.#closed = true
    for (const t of [this.#timer, this.#idle]) if (t) clearTimeout(t)
    const jobs = [...(this.#running ? [this.#running] : []), ...this.#line]
    this.#running = null; this.#line = []
    for (const j of jobs) for (const w of j.waiters) w.reject(analyticsClosed())
    this.#stop()
  }
}
