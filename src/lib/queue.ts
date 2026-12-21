// C16 (TES-517): the one helper for durable queues: rows in a table that wait for a worker (webhook deliveries,
// the email outbox, file moves). Every queue gets the same rules:
//
//  - Due rows: waiting (the queue's own condition, e.g. status = 'pending'), next_attempt_at reached, nobody holds them.
//  - Claim with a lease: one conditional UPDATE sets lease_until (epoch ms). Only the process whose UPDATE changed the
//    row works on it, so several server processes on one database (SQLite or Postgres) never send a row twice. A
//    process that dies leaves its lease, which runs out after leaseMs; then another process takes the row.
//  - Backoff: after failure n the next try waits backoffMs[n - 1]; after the last delay the queue gives up (the row is
//    failed and waits for a person).
//  - Prune: finished rows older than the retention are deleted.
//
// The rows need three columns: attempts, next_attempt_at (ISO text) and lease_until (epoch ms). Each store keeps its
// own SQL for what a row means; this file only owns the scheduling. Automations keep their own engine (runs with a
// lease holder and heartbeat), see src/automations/engine.ts.
import type { DatabaseSync } from 'node:sqlite'
import { stmt } from '../store/sqlite/db.ts'

export interface QueueSpec {
  /** The table, e.g. webhook_deliveries. */
  table: string
  /** SQL condition of rows that wait for a worker, without the schedule and the lease (e.g. status = 'pending'). */
  waiting: string
  /** Delay after failure n (index n - 1); after the last one the queue gives up. */
  backoffMs: readonly number[]
  /** How long a claim holds a row. A worker that takes longer may see another process start the same row. */
  leaseMs: number
  /** Rows with no next_attempt_at are due at once (file moves); otherwise they wait until one is set (the email outbox). */
  dueWithoutTime?: boolean
  /**
   * TES-925: SQL condition that a row does not belong to a project in the trash (src/store/live-projects.ts); `a` is the
   * table's alias with its dot. Such rows are neither due nor pruned until the project is restored.
   */
  live: (a: string) => string
  /** Prune: the condition of finished rows and the column that holds when they finished (ISO text). */
  finished?: { where: string; at: string }
}

export interface Failure {
  /** The attempts after this one. */
  attempts: number
  /** When the next try is due; null when the queue gave up. */
  nextAttemptAt: string | null
  gaveUp: boolean
}

export class DurableQueue {
  readonly spec: QueueSpec
  #db: () => DatabaseSync
  constructor(db: () => DatabaseSync, spec: QueueSpec) { this.#db = db; this.spec = spec }

  /** Tries before the queue gives up: the first one plus one per backoff delay. */
  get maxAttempts(): number { return this.spec.backoffMs.length + 1 }

  /** The due condition (for a store's own SELECT; `alias` is the table's alias with its dot, e.g. "d."). */
  due(nowMs: number, alias = ''): { sql: string; params: unknown[] } {
    const a = alias
    const time = this.spec.dueWithoutTime ? `(${a}next_attempt_at IS NULL OR ${a}next_attempt_at <= ?)` : `${a}next_attempt_at IS NOT NULL AND ${a}next_attempt_at <= ?`
    return { sql: `${time} AND (${a}lease_until IS NULL OR ${a}lease_until < ?) AND ${this.spec.live(a)}`, params: [new Date(nowMs).toISOString(), nowMs] }
  }

  /** The due rows, oldest due first (`where` narrows them further). */
  dueRows<T = Record<string, unknown>>(nowMs: number, opts: { limit?: number; where?: string; params?: unknown[] } = {}): T[] {
    const d = this.due(nowMs)
    const sql = `SELECT * FROM ${this.spec.table} WHERE (${this.spec.waiting}) AND ${d.sql}${opts.where ? ` AND (${opts.where})` : ''} ORDER BY next_attempt_at, created_at LIMIT ?`
    return stmt(this.#db(), sql).all(...([...d.params, ...(opts.params ?? []), opts.limit ?? 20] as never[])) as T[]
  }

  /** Take the lease on a row; true when this process may work on it (it still waits and nobody else holds it). */
  claim(id: string, nowMs: number): boolean {
    const r = stmt(this.#db(), `UPDATE ${this.spec.table} SET lease_until = ? WHERE id = ? AND (${this.spec.waiting}) AND (lease_until IS NULL OR lease_until < ?)`)
      .run(nowMs + this.spec.leaseMs, id, nowMs)
    return Number(r.changes) === 1
  }

  /** Give a row back without counting an attempt (the worker could not start it). */
  release(id: string): void {
    stmt(this.#db(), `UPDATE ${this.spec.table} SET lease_until = NULL WHERE id = ?`).run(id)
  }

  /** The schedule after a failed try: `attempts` is the count before it. `permanent` gives up at once. */
  failure(attempts: number, nowMs: number, permanent = false): Failure {
    const n = attempts + 1
    const gaveUp = permanent || n >= this.maxAttempts
    return { attempts: n, gaveUp, nextAttemptAt: gaveUp ? null : new Date(nowMs + this.spec.backoffMs[n - 1]).toISOString() }
  }

  /** Delete finished rows that finished before `beforeIso`; returns how many. */
  prune(beforeIso: string): number {
    const f = this.spec.finished
    if (!f) return 0
    return Number(stmt(this.#db(), `DELETE FROM ${this.spec.table} WHERE (${f.where}) AND ${f.at} < ? AND ${this.spec.live('')}`).run(beforeIso).changes)
  }
}

/** Seconds to milliseconds, for backoff tables written in seconds. */
export const seconds = (list: readonly number[]): number[] => list.map((s) => s * 1000)
