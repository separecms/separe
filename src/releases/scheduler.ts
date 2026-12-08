// TES-010: in-process scheduler for scheduled releases and single-document schedules.
//  - Catch-up: the first tick runs right away on start, so schedules missed while the server was down publish then.
//  - A timer ticks every 15 s, plus a precise timer for the next due item.
//  - A lease row (scheduler_leases) lets one process at a time publish when several share the database; a crashed
//    holder's lease expires. Publishing itself is idempotent (state guards inside the commit transaction).
import { randomUUID } from 'node:crypto'
import { holderId } from '../store/leases.ts'
import type { App } from '../server/context.ts'
import { releases } from './service.ts'

export const LEASE = 'releases'

interface SchedulerOptions { intervalMs?: number; leaseMs?: number; holder?: string }

export class ReleaseScheduler {
  app: App
  holder: string
  intervalMs: number
  leaseMs: number
  #started = false
  #next?: ReturnType<typeof setTimeout>
  #running = false

  constructor(app: App, opts: SchedulerOptions = {}) {
    this.app = app
    this.holder = opts.holder ?? holderId(`release-${randomUUID().slice(0, 8)}`) // host, pid and process start: a holder that died is noticed
    this.intervalMs = opts.intervalMs ?? 15_000
    this.leaseMs = opts.leaseMs ?? Math.max(60_000, this.intervalMs * 4)
  }

  /** One pass: take the lease, then publish everything due. Returns null when another process holds the lease. */
  tick(now = new Date()) {
    if (this.#running) return null
    const svc = releases(this.app)
    if (!svc.store.acquireLease(LEASE, this.holder, this.leaseMs, now.getTime())) return null
    this.#running = true
    try {
      const r = svc.runDue(now)
      for (const x of [...r.releases, ...r.schedules]) if (!x.ok) console.error(`[separe] scheduled publish ${x.id} failed: ${x.error}`)
      return r
    } finally {
      this.#running = false
      this.#arm()
    }
  }

  /** Precise timer for the next due item when it falls before the next interval tick. */
  #arm() {
    if (!this.#started) return
    clearTimeout(this.#next)
    const next = releases(this.app).store.nextDue()
    if (!next) return
    const wait = Date.parse(next) - Date.now()
    // WS-Y (Y-05): an item that is already due but was not published (its project is archived, its dataset is gone,
    // another process holds the lease) is left to the interval tick; re-arming at once spun a 50 ms loop forever.
    if (wait <= 0 || wait >= this.intervalMs) return
    this.#next = setTimeout(() => this.#safeTick(), Math.max(0, wait) + 50)
    this.#next.unref?.()
  }

  #safeTick() {
    try { this.tick() } catch (e) { console.error('[separe] release scheduler', e) }
  }

  start(): () => void {
    this.#started = true
    releases(this.app).onScheduleChange = () => this.#arm()
    // firstMs 0: catch-up for schedules missed while no process was running.
    return this.app.jobs.every('release-schedules', { intervalMs: this.intervalMs, firstMs: 0, run: () => { this.tick() }, stop: () => this.#stopped() })
  }

  #stopped() {
    this.#started = false
    clearTimeout(this.#next)
    try { releases(this.app).store.releaseLease(LEASE, this.holder) } catch { /* database closed */ }
  }
}

export function startReleaseScheduler(app: App, opts: SchedulerOptions = {}): () => void {
  return new ReleaseScheduler(app, opts).start()
}
