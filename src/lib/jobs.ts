// TES-517 (B5): the one registry for periodic jobs of a server process (`app.jobs`).
//
//   const stop = app.jobs.every('form-retention', { intervalMs: DAY, firstMs: 60_000, run: () => runRetention(app) })
//
// Every job gets the same rules: timers never keep the process alive (unref), a run that is still going is not
// started again (the overlap guard), a failure is logged as `[separe] job <name> failed: <message>` and never stops
// the timer, a job tied to a module is skipped while the module is off (checked on every tick: modules are switched at
// runtime), and `stopAll()` ends them all at shutdown. `list()` says what runs and how the last run went.

export interface JobSpec {
  intervalMs: number
  /** Delay of the first run; without it the first run is one interval after the start. 0 = right after the start. */
  firstMs?: number
  /** Skip the run while this module is off (the registry's `moduleEnabled`). */
  module?: string
  run: () => unknown
  /** Called once when the job is stopped (leases to release, other timers of the job). */
  stop?: () => void
}

export interface JobState {
  name: string
  intervalMs: number
  module: string | null
  running: boolean
  /** Finished runs (skipped ticks do not count). */
  runs: number
  lastRunAt: string | null
  lastMs: number | null
  /** The message of the last run's failure; null after a run that worked. */
  lastError: string | null
}

interface Job { spec: JobSpec; state: JobState; timer: NodeJS.Timeout; first?: NodeJS.Timeout; firstNow?: NodeJS.Immediate; stopped: boolean }

export class Jobs {
  #jobs = new Map<string, Job>()
  #moduleEnabled: (name: string) => boolean
  #paused: (name: string) => boolean
  #log: (message: string) => void

  /** `paused`: TES-460, skip a job's ticks while heavy database maintenance holds the file it writes to. */
  constructor(o: { moduleEnabled?: (name: string) => boolean; paused?: (name: string) => boolean; log?: (message: string) => void } = {}) {
    this.#moduleEnabled = o.moduleEnabled ?? (() => true)
    this.#paused = o.paused ?? (() => false)
    this.#log = o.log ?? ((m) => console.error(m))
  }

  /** Start a job; a job of the same name is stopped first. Returns its stop function. */
  every(name: string, spec: JobSpec): () => void {
    this.stop(name)
    const state: JobState = { name, intervalMs: spec.intervalMs, module: spec.module ?? null, running: false, runs: 0, lastRunAt: null, lastMs: null, lastError: null }
    const tick = () => { void this.#run(job) }
    const timer = setInterval(tick, spec.intervalMs)
    timer.unref()
    const job: Job = { spec, state, timer, stopped: false }
    if (spec.firstMs === 0) job.firstNow = setImmediate(tick)
    else if (spec.firstMs !== undefined) { const t = setTimeout(tick, spec.firstMs); t.unref(); job.first = t }
    this.#jobs.set(name, job)
    return () => { if (this.#jobs.get(name) === job) this.stop(name) }
  }

  async #run(job: Job): Promise<void> {
    const { spec, state } = job
    if (job.stopped || state.running) return // the overlap guard
    if (spec.module) { try { if (!this.#moduleEnabled(spec.module)) return } catch { return } }
    try { if (this.#paused(state.name)) return } catch { /* run */ }
    state.running = true
    const started = Date.now()
    try {
      await spec.run()
      state.lastError = null
    } catch (e) {
      state.lastError = (e as Error)?.message ?? String(e)
      this.#log(`[separe] job ${state.name} failed: ${state.lastError}`)
    } finally {
      state.running = false
      state.runs++
      state.lastRunAt = new Date(started).toISOString()
      state.lastMs = Date.now() - started
    }
  }

  /** Run a job now, with the same guard, module check and logging as a tick (tests, "run now" buttons). */
  async runNow(name: string): Promise<void> {
    const job = this.#jobs.get(name)
    if (job) await this.#run(job)
  }

  stop(name: string) {
    const job = this.#jobs.get(name)
    if (!job) return
    this.#jobs.delete(name)
    job.stopped = true
    clearInterval(job.timer)
    if (job.first) clearTimeout(job.first)
    if (job.firstNow) clearImmediate(job.firstNow)
    try { job.spec.stop?.() } catch (e) { this.#log(`[separe] job ${name} failed to stop: ${(e as Error)?.message ?? e}`) }
  }

  /** Stop every job (server shutdown), in the order they were started. */
  stopAll() { for (const name of [...this.#jobs.keys()]) this.stop(name) }

  list(): JobState[] { return [...this.#jobs.values()].map((j) => ({ ...j.state })) }
}
