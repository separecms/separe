// TES-995: what waits to be written to an analytics database behind a connection. While it does not answer, the flushes of
// the server add up here: counters of the same key become one row, so hours of an outage take little, and the rows of the
// request log are kept as long as there is room. Above the limits the oldest log rows go first, then new counters; both
// are counted, never forgotten in silence.
//
// What is being sent is a parcel with a number. It does not change until it is stored, so sending it again after a
// connection was lost in the middle never counts anything twice (the database keeps the last number of each server).
import type { RawRow } from './batch.ts'
import { RowSet } from './tables.ts'

export interface OutboxLimits { /** Characters of the log rows. */ logSize: number; /** Rows of the counters. */ rows: number; /** Log rows of one parcel. */ parcel: number }
export const OUTBOX_LIMITS: OutboxLimits = { logSize: 32 * 1024 * 1024, rows: 200_000, parcel: 5000 }

export interface Parcel { seq: number; rows: RowSet; raw: RawRow[]; requests: number }
export interface Lost { requests: number; logRows: number }

/** About the memory and the disk a row of the request log takes: the characters of its texts. */
export function textSize(r: RawRow): number {
  let n = 0
  for (const v of Object.values(r)) if (typeof v === 'string') n += v.length
  return n
}
const requestsOf = (rows: RowSet): number => { let n = 0; for (const r of rows.tables.get('rollup_hour')?.values() ?? []) n += r[5] as number; return n } // its first value after five key columns

export class Outbox {
  readonly limits: OutboxLimits
  /** Given up since the start: requests that are in no count, and rows missing in the request log. */
  readonly lost: Lost = { requests: 0, logRows: 0 }
  #seq = 0
  #sending: Parcel | null = null
  #rows = new RowSet()
  #raw: RawRow[] = []
  #size = 0
  #requests = 0

  constructor(limits: Partial<OutboxLimits> = {}) { this.limits = { ...OUTBOX_LIMITS, ...limits } }

  add(rows: RowSet, raw: RawRow[]): void {
    const n = requestsOf(rows)
    if (this.#rows.size && this.#rows.size + rows.size > this.limits.rows) { this.lost.requests += n; this.lost.logRows += raw.length; return }
    if (this.#rows.size) this.#rows.merge(rows); else this.#rows = rows
    this.#requests += n
    for (const r of raw) { this.#raw.push(r); this.#size += textSize(r) }
    let old = 0
    while (this.#size > this.limits.logSize && old < this.#raw.length) this.#size -= textSize(this.#raw[old++])
    if (old) { this.#raw.splice(0, old); this.lost.logRows += old }
  }

  /** The parcel to send: the one that is not stored yet, or a new one with what waits; null when nothing does. */
  next(): Parcel | null {
    if (this.#sending) return this.#sending
    if (!this.#rows.size && !this.#raw.length) return null
    const raw = this.#raw.splice(0, this.limits.parcel)
    for (const r of raw) this.#size -= textSize(r)
    this.#sending = { seq: ++this.#seq, rows: this.#rows, raw, requests: this.#requests }
    this.#rows = new RowSet(); this.#requests = 0
    return this.#sending
  }
  /** The parcel is stored. */
  stored(): void { this.#sending = null }
  /** The database refuses what is in the parcel, however often it is sent. */
  giveUp(): void { const p = this.#sending; if (p) { this.lost.requests += p.requests; this.lost.logRows += p.raw.length; this.#sending = null } }

  /** What waits, with the parcel that is on its way. */
  waiting(): Lost { return { requests: this.#requests + (this.#sending?.requests ?? 0), logRows: this.#raw.length + (this.#sending?.raw.length ?? 0) } }
}
