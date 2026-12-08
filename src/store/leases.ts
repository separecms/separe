// The named leases of scheduler_leases (main database): one row per name with a holder and an expiry (epoch ms), so
// every process of the server and the CLI sees who runs a job. The release and automation schedulers take theirs on
// every pass (taking it again renews it); database maintenance (./maintenance/lease.ts) adds its own liveness rules.
//
// A holder is `<host>:<pid>:<run>:<process start>:<taken at>` (holderId). A holder on this host whose process is gone
// (process.kill(pid, 0) answers ESRCH, the pid was given to another process, or it is this process's pid but not one of
// its own holders: a container restarted with pid 1 again) is dead: it holds nothing, however long its expiry. Holders
// on other hosts (a shared Postgres), and holder strings of another form, count until their expiry.
import { hostname } from 'node:os'
import { readFileSync } from 'node:fs'
import type { DatabaseSync } from 'node:sqlite'
import { stmt, tx } from './sqlite/db.ts'

export interface LeaseRow { holder: string; expires_at: number }

/** The holders this process took and has not released. */
const own = new Set<string>()

/**
 * `<host>:<pid>:<run>:<process start>:<taken at>`. The process start (Linux: /proc/<pid>/stat, field 22; empty
 * elsewhere) tells a reused pid from the holder; the time it was taken caps how long a live maintenance holder keeps
 * an expired lease (./maintenance/lease.ts MAX_OVERRUN).
 */
export function holderId(runId: string, now = Date.now()): string { return `${hostname()}:${process.pid}:${runId}:${processStart(process.pid) ?? ''}:${now}` }

export function parseHolder(holder: string): { host: string; pid: number; run: string; start: string | null; since: number | null } | null {
  const m = /^([^:]*):(\d+):([^:]+)(?::([^:]*):(\d+))?$/.exec(holder)
  return m ? { host: m[1], pid: Number(m[2]), run: m[3], start: m[4] || null, since: m[5] ? Number(m[5]) : null } : null
}

/** Linux: when a process started (clock ticks since boot, /proc/<pid>/stat field 22); null elsewhere or when gone. */
export function processStart(pid: number): string | null {
  if (process.platform !== 'linux') return null
  try {
    const stat = readFileSync(`/proc/${pid}/stat`, 'utf8')
    return stat.slice(stat.lastIndexOf(')') + 2).split(' ')[19] ?? null // the fields after "(comm)" start at field 3
  } catch { return null }
}

/** Test hook: whether a pid is alive (null = the real check). */
export const pidCheck = { alive: null as null | ((pid: number) => boolean) }

function pidAlive(pid: number): boolean {
  if (pidCheck.alive) return pidCheck.alive(pid)
  try { process.kill(pid, 0); return true } catch (e) { return (e as NodeJS.ErrnoException).code === 'EPERM' }
}

/** true: the holder's process runs on this host; false: it is gone; null: another host or form (only the expiry tells). */
export function holderAlive(holder: string): boolean | null {
  const h = parseHolder(holder)
  if (!h || h.host !== hostname()) return null
  if (h.pid === process.pid) return own.has(holder)
  if (!pidAlive(h.pid)) return false
  // The pid lives, but is it the same process? A different start time is a pid the system gave again.
  if (h.start && !pidCheck.alive) { const now = processStart(h.pid); if (now && now !== h.start) return false }
  return true
}

/** The default rule: another holder's row holds the lease until its expiry, unless its process is known to be gone. */
export const heldUntilExpiry = (r: LeaseRow, now: number): boolean => Number(r.expires_at) > now && holderAlive(r.holder) !== false

const inTx = <T>(db: DatabaseSync, fn: () => T): T => (db.isTransaction ? fn() : tx(db, fn))

/** The stored row of a lease, live or not. */
export function readLease(db: DatabaseSync, name: string): LeaseRow | undefined {
  return stmt(db, 'SELECT holder, expires_at FROM scheduler_leases WHERE name = ?').get(name) as LeaseRow | undefined
}

/**
 * Take or renew the lease `name` for `holder` until `now + ttlMs`, unless another holder's row still holds it (`held`).
 * True when `holder` owns it afterwards.
 */
export function acquireLease(db: DatabaseSync, name: string, holder: string, ttlMs: number, now = Date.now(), held: (r: LeaseRow, now: number) => boolean = heldUntilExpiry): boolean {
  const ok = inTx(db, () => {
    const r = readLease(db, name)
    if (r && r.holder !== holder && held(r, now)) return false
    stmt(db, 'INSERT INTO scheduler_leases (name, holder, expires_at) VALUES (?,?,?) ON CONFLICT (name) DO UPDATE SET holder = excluded.holder, expires_at = excluded.expires_at').run(name, holder, now + ttlMs)
    return true
  })
  if (ok && parseHolder(holder)?.pid === process.pid) own.add(holder)
  return ok
}

/** Push the expiry of a lease `holder` owns to `now + ttlMs` (nothing when another holder has it). */
export function renewLease(db: DatabaseSync, name: string, holder: string, ttlMs: number, now = Date.now()): void {
  stmt(db, 'UPDATE scheduler_leases SET expires_at = ? WHERE name = ? AND holder = ?').run(now + ttlMs, name, holder)
}

/** Give a lease up (nothing when another holder has it). */
export function releaseLease(db: DatabaseSync, name: string, holder: string): void {
  own.delete(holder)
  stmt(db, 'DELETE FROM scheduler_leases WHERE name = ? AND holder = ?').run(name, holder)
}
