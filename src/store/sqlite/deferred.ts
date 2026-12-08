// TES-460 (review of the write pause): the queue of deferred writes that found an SQLite file locked. Heavy maintenance
// (a full VACUUM, REINDEX) holds the write lock of the whole file, and the server's busy_timeout is 0 then; a write
// whose result nobody needs (runDeferred: last-used stamps, session touches, audit entries, usage counters) waits here
// and is retried in order, every second, and after the run.
//
//   - Stamps (`UPDATE t SET a = ?, b = ? WHERE id = ?`) are coalesced per statement and row: the last value wins, in
//     the place of the first. A GET that notes "last used" again and again (its cached row never changes while writes
//     wait) never grows the queue.
//   - Counters (`INSERT … ON CONFLICT (…) DO UPDATE SET n = t.n + excluded.n`, the count last) are summed per row.
//   - Everything else is a record (an audit entry, a proposal): kept in order and never pushed out by stamps. Only past
//     DEFERRED_LIMITS.records would the oldest go, and that is logged.
//
// A crash while writes wait loses what is queued (docs/self-hosting/database.md#maintenance).
import type { DatabaseSync, SQLInputValue, StatementSync } from 'node:sqlite'

interface Deferred { sql: string; params: unknown[]; key: string | null; kind: 'stamp' | 'count' | 'record' }
interface Queue { items: Deferred[]; byKey: Map<string, Deferred>; timer: NodeJS.Timeout | null; dropped: { stamps: number; records: number } }

const QUEUES = new WeakMap<DatabaseSync, Queue>()
/** Stamps kept at most (distinct rows; the oldest goes first), and records (only ever dropped past this). */
export const DEFERRED_LIMITS = { stamps: 20_000, records: 100_000 }
const RETRY_MS = 1000

const STAMP = /^\s*UPDATE\s+\w+\s+SET\s+(?:\w+\s*=\s*\?\s*,\s*)*\w+\s*=\s*\?\s+WHERE\s+\w+\s*=\s*\?\s*$/i
const COUNT = /ON\s+CONFLICT\s*\([^)]*\)\s*DO\s+UPDATE\s+SET\s+(\w+)\s*=\s*\w+\.\1\s*\+\s*excluded\.\1\s*$/i

export function deferredKey(sql: string, params: unknown[]): { key: string; kind: 'stamp' | 'count' } | null {
  if (STAMP.test(sql)) return { key: `s\u0000${sql}\u0000${String(params[params.length - 1])}`, kind: 'stamp' }
  if (COUNT.test(sql) && typeof params[params.length - 1] === 'number') return { key: `c\u0000${sql}\u0000${JSON.stringify(params.slice(0, -1))}`, kind: 'count' }
  return null
}

/** Something waits in the queue of this connection. */
export const hasDeferred = (db: DatabaseSync) => !!QUEUES.get(db)?.items.length
/** A write for this row already waits (a write inside a transaction then joins it instead of overtaking it). */
export function deferredWaits(db: DatabaseSync, sql: string, params: unknown[]): boolean {
  const k = deferredKey(sql, params)
  return !!k && !!QUEUES.get(db)?.byKey.has(k.key)
}

export function enqueueDeferred(db: DatabaseSync, sql: string, params: unknown[], run: (sql: string) => StatementSync) {
  let q = QUEUES.get(db)
  if (!q) QUEUES.set(db, (q = { items: [], byKey: new Map(), timer: null, dropped: { stamps: 0, records: 0 } }))
  const k = deferredKey(sql, params)
  const same = k ? q.byKey.get(k.key) : undefined
  if (same) {
    same.params = same.kind === 'count' ? [...params.slice(0, -1), Number(same.params[same.params.length - 1]) + Number(params[params.length - 1])] : params
  } else {
    const e: Deferred = { sql, params, key: k?.key ?? null, kind: k?.kind ?? 'record' }
    q.items.push(e)
    if (e.key) q.byKey.set(e.key, e)
    trim(q)
  }
  schedule(db, q, run)
}

function schedule(db: DatabaseSync, q: Queue, run: (sql: string) => StatementSync) {
  if (q.timer || !q.items.length) return
  q.timer = setTimeout(() => { q.timer = null; flushDeferredWith(db, run, busyLike, { noWait: true }) }, RETRY_MS)
  q.timer.unref()
}

/** Over a limit: the oldest stamp goes (a "last seen" a moment older); records only past their own, much higher limit. */
function trim(q: Queue) {
  let stamps = 0, records = 0
  for (const e of q.items) { if (e.kind === 'stamp') stamps++; else records++ }
  while (stamps > DEFERRED_LIMITS.stamps) {
    const [e] = q.items.splice(q.items.findIndex((x) => x.kind === 'stamp'), 1)
    q.byKey.delete(e.key!)
    stamps--; q.dropped.stamps++
  }
  while (records > DEFERRED_LIMITS.records) {
    const [e] = q.items.splice(q.items.findIndex((x) => x.kind !== 'stamp'), 1)
    if (e.key) q.byKey.delete(e.key)
    records--; q.dropped.records++
    if (q.dropped.records === 1 || q.dropped.records % 1000 === 0) console.error(`[separe] ${q.dropped.records} deferred write(s) (audit entries or counters) were dropped: the database stayed locked too long`)
  }
}

/** Retry the queued writes now, in order; stops at the first that still finds the file locked. Returns how many are left. */
export function flushDeferredWith(db: DatabaseSync, run: (sql: string) => StatementSync, isBusy: (e: unknown) => boolean = busyLike, o: { noWait?: boolean } = {}): number {
  const q = QUEUES.get(db)
  if (!q || !q.items.length || db.isTransaction) return q?.items.length ?? 0
  // The timer's retry never waits for the lock (the event loop would): a locked file waits for the next second.
  let restore: number | null = null
  if (o.noWait) {
    try { restore = Number(Object.values((db.prepare('PRAGMA busy_timeout').get() ?? {}) as Record<string, unknown>)[0]) || 0; if (restore) db.exec('PRAGMA busy_timeout = 0') } catch { restore = null }
  }
  try { drain(db, q, run, isBusy) } finally { if (restore) { try { db.exec(`PRAGMA busy_timeout = ${restore}`) } catch { /* closed */ } } }
  schedule(db, q, run)
  return q.items.length
}

function drain(db: DatabaseSync, q: Queue, run: (sql: string) => StatementSync, isBusy: (e: unknown) => boolean) {
  while (q.items.length) {
    const e = q.items[0]
    try { run(e.sql).run(...(e.params as SQLInputValue[])) } catch (err) {
      if (isBusy(err)) break
      console.error('[separe] a deferred write failed:', (err as Error).message)
    }
    q.items.shift()
    if (e.key) q.byKey.delete(e.key)
  }
}
const busyLike = (e: unknown) => /SQLITE_BUSY|database is locked/i.test(String((e as Error)?.message ?? e))

/** What waits in the queue (tests). */
export function deferredStats(db: DatabaseSync): { items: number; stamps: number; records: number; dropped: { stamps: number; records: number } } {
  const q = QUEUES.get(db)
  if (!q) return { items: 0, stamps: 0, records: 0, dropped: { stamps: 0, records: 0 } }
  const stamps = q.items.filter((e) => e.kind === 'stamp').length
  return { items: q.items.length, stamps, records: q.items.length - stamps, dropped: { ...q.dropped } }
}
