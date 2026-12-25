// TES-994: analytics on SQLite: the file analytics.db in the data directory. The contract is ../engine.ts.
//
//   writes, and reads of a few rows    on the server's thread (store.ts)
//   reports                            in a worker thread (reader.ts, worker.ts)
//   retention, day and month rows, erases   on the server's thread in steps of a few ms (retention.ts), with a pause as
//                                      long as the step in between, so requests are answered meanwhile
//
// There is one loop for the last kind: nothing runs twice or at the same time, and an erase a person asked for goes before
// the rest of a retention run.
import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { HEALTHY, type AnalyticsEngine, type ContentDay, type DayNames, type EngineHealth, type EngineOptions, type HourNames, type Known, type KnownRequest, type RetentionPolicy } from '../engine.ts'
import type { Batch } from '../batch.ts'
import { Approx } from '../filters.ts'
import { mediaNames } from '../media-store.ts'
import { NEAR_READS, type AlertEventRow, type AlertStateRow, type ReadInput, type ReadName, type ReadOutput } from '../reads.ts'
import { runRead } from '../run-read.ts'
import { AnalyticsStore } from './store.ts'
import { Reader, type ReaderLimits } from './reader.ts'
import type { Work } from './steps.ts'

/** Hours one roll-up range covers: long enough to sum an older file's history in one pass per project. */
const ROLL_HOURS = 31 * 24
/** The longest pause between two steps (ms). A retention run pauses as long as its last step took, an erase only for a turn. */
const MAX_PAUSE_MS = 25
/** Meta key of an erase that is not finished (a restart goes on with it). */
const ERASE = 'erase:'
/**
 * SQLite moves the write-ahead log into the file with a commit, every 1,000 pages, and a step of a large delete then takes
 * ten times as long. While steps run, the worker does it after this many of them; the server's connection only does it
 * when the log grows to LOG_PAGES (4 KB each), should the worker not come to it.
 */
const CHECKPOINT_STEPS = 12, LOG_PAGES = 50_000, SQLITE_LOG_PAGES = 1000

/** A promise and what resolves it. */
function settled<T>() { let resolve!: (v: T) => void; const promise = new Promise<T>((r) => { resolve = r }); return { promise, resolve } }

export class SqliteEngine implements AnalyticsEngine {
  readonly name = 'sqlite'
  readonly file: string
  get location(): string { return this.file }
  health(): EngineHealth { return HEALTHY }
  readonly reader: Reader
  #o: EngineOptions
  #store: AnalyticsStore | null = null
  #closed = false
  #loop: Promise<void> | null = null
  #upkeep: { work: Work; done: Promise<void>; finish: () => void } | null = null
  #erases = new Map<string, { work: Work; done: Promise<boolean>; finish: (complete: boolean) => void }>()

  constructor(o: EngineOptions, limits: Partial<ReaderLimits> = {}) {
    this.#o = o
    this.file = join(o.dataDir, 'analytics.db')
    this.reader = new Reader(this.file, o, limits)
  }

  /** The store, opened with the first use (a server that never records never creates the file). */
  store(): AnalyticsStore {
    if (this.#store) return this.#store
    if (this.#closed) throw new Error('The analytics database is closed')
    const store = (this.#store = new AnalyticsStore(this.file))
    this.#resume()
    return store
  }
  /** Erases that a restart or an error interrupted go on. */
  #resume(): void { for (const k of this.#store!.metaKeys(ERASE)) if (!this.#erases.has(k.slice(ERASE.length))) void this.#startErase(k.slice(ERASE.length)) }

  exists(): boolean { return this.#store !== null || existsSync(this.file) }
  active(): boolean { return this.#store !== null }

  // ---------------------------------------------------------------------------------------------- recording
  known(need: KnownRequest): Known {
    const store = this.store()
    return { hours: need.hours.map((x) => store.cubeValues(x.project, x.hour) as HourNames), days: need.days.map((x) => mediaNames(store.q, x.project, x.day) as DayNames), secret: need.secret ? store.secret() : null }
  }
  write(b: Batch): void { this.store().write(b); this.reader.changed() }
  claimAlert(from: Pick<AlertStateRow, 'state' | 'since'> | null, to: AlertStateRow, event: Omit<AlertEventRow, 'id'> | null): number | null { return this.store().claimAlert(from, to, event) }
  keepAlertStates(project: string, keep: string[]): void { this.store().pruneAlertStates(project, keep) }
  setAlertNotified(id: number, notified: string, was?: string): boolean { return this.store().setAlertNotified(id, notified, was) }
  setContentDay(project: string, day: string, rows: ContentDay[], now: number): void { this.store().setContentDay(project, day, rows, now); this.reader.changed() }
  mark(key: string): string | null { return this.exists() ? this.store().mark(key) : null }
  setMark(key: string, value: string): void { this.store().setMark(key, value) }

  // ---------------------------------------------------------------------------------------------- reading
  async read<K extends ReadName>(name: K, input: ReadInput<K>, approx: Approx = new Approx()): Promise<ReadOutput<K>> {
    const store = this.store() // creates the file, and brings an older one up to date, before the worker opens it
    return NEAR_READS.has(name) ? runRead({ store, opts: this.#o, log: store.retention.log }, approx, name, input) : this.reader.read(name, input, approx)
  }

  // ---------------------------------------------------------------------------------------------- keeping
  retain(p: RetentionPolicy): Promise<void> {
    if (this.#closed || this.#o.paused()) return this.#upkeep?.done ?? Promise.resolve()
    const store = this.store()
    this.#resume()
    if (!this.#upkeep) {
      const { promise, resolve } = settled<void>()
      this.#upkeep = { work: this.#maintain(store, p), done: promise, finish: resolve }
    }
    this.#run()
    return this.#upkeep.done
  }
  *#maintain(store: AnalyticsStore, p: RetentionPolicy): Work {
    try {
      yield* store.retention.compact({ now: p.now, minuteDays: p.minuteDays, hourDays: p.hourDays, minuteStatsHours: p.minuteStatsHours, rawDays: p.requestDays, logBytes: p.log.maxBytes, logLimitSet: p.log.chosen })
    } catch (e) { this.#warn('compaction', e) }
    // TES-508: the hours that have ended go into the day and month rows (long reports read those).
    try { while (!(yield* store.retention.rollUp(p.now, ROLL_HOURS))) yield } catch (e) { this.#warn('roll-up', e) }
  }

  erase(project: string): Promise<boolean> {
    const running = this.#erases.get(project)
    if (running) return running.done
    this.store().setMark(ERASE + project, String(Date.now()))
    return this.#startErase(project)
  }
  erasing(project: string): boolean { return this.#erases.has(project) }
  #startErase(project: string): Promise<boolean> {
    const store = this.#store!
    const { promise, resolve } = settled<boolean>()
    this.#erases.set(project, { done: promise, finish: resolve, work: (function* () { yield* store.retention.erase(project); store.dropMeta(ERASE + project) })() })
    this.#run()
    return promise
  }

  #run(): void {
    this.#loop ??= this.#work().finally(() => {
      this.#loop = null
      if (!this.#closed && (this.#erases.size || this.#upkeep)) this.#run() // came while the last one was finishing
    })
  }
  async #work(): Promise<void> {
    await null // the caller goes on first
    let steps = 0, away = 0
    try {
      while (!this.#closed) {
        const [project, erase] = this.#erases.entries().next().value ?? []
        const work = erase?.work ?? this.#upkeep?.work
        if (!work) break
        // TES-460: heavy maintenance holds analytics.db: a retention run goes on in the next one, an erase waits.
        if (this.#o.paused()) {
          if (!erase) { this.#endUpkeep(); continue }
          await new Promise((r) => setTimeout(r, 500))
          continue
        }
        if (!steps++) this.#logPages(LOG_PAGES)
        const at = performance.now()
        let done = true
        try { done = work.next().done ?? false } catch (e) { this.#warn(erase ? 'erase' : 'compaction', e) }
        const ms = performance.now() - at
        if (erase) this.reader.changed()
        if (done && erase) { this.#erases.delete(project!); erase.finish(!this.#store?.mark(ERASE + project)) } else if (done) this.#endUpkeep()
        if (steps - away >= CHECKPOINT_STEPS) { away = steps; await this.#checkpoint() }
        await new Promise((r) => setTimeout(r, erase ? 1 : Math.min(MAX_PAUSE_MS, Math.max(1, ms))))
      }
    } finally {
      // A short run leaves its few pages to the next flush; a long one leaves nothing.
      if (steps > away && steps >= CHECKPOINT_STEPS) await this.#checkpoint()
      if (steps) this.#logPages(SQLITE_LOG_PAGES)
    }
  }
  #endUpkeep(): void { const u = this.#upkeep; this.#upkeep = null; u?.finish() }
  #logPages(n: number): void { if (!this.#closed) try { this.#store?.db.exec(`PRAGMA wal_autocheckpoint = ${n}`) } catch { /* closed */ } }
  async #checkpoint(): Promise<void> {
    if (this.#closed) return
    // No worker (it cannot start, or a report keeps it): SQLite does it with the commits, as always.
    try { await this.reader.checkpoint(); this.#logPages(LOG_PAGES) } catch { this.#logPages(SQLITE_LOG_PAGES) }
  }

  /** One message per kind of failure: a run that fails every time must not fill the log, nor hide another kind. */
  #warned = new Set<string>()
  #warn(what: string, e: unknown): void {
    if (this.#warned.has(what)) return
    this.#warned.add(what)
    console.error(`[separe] analytics ${what} failed (further errors are not logged):`, (e as Error).message)
  }

  close(): void {
    this.#closed = true
    this.#endUpkeep()
    for (const e of this.#erases.values()) e.finish(false)
    this.#erases.clear()
    this.reader.close()
    this.#store?.close()
    this.#store = null
  }
}
