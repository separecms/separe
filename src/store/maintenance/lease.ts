// TES-460 (0.79): the one-at-a-time lock of database maintenance: a row `database.maintenance` in scheduler_leases of
// the main database, so every process of the server and the CLI see it. Kept free of heavy imports: server backups and
// the Studio restore (src/backups/) ask it whether maintenance runs.
//
// The holder is the lease holder id of ../leases.ts (`<host>:<pid>:<run id>:…`). A holder on this host whose process is
// gone has no lease, however long its expiry; a holder on this host whose process lives keeps it, even past its expiry
// (a VACUUM of the main SQLite file cannot renew while it holds the write lock), up to MAX_OVERRUN. Holders on other
// hosts (a shared Postgres) count until their expiry, which the holder renews from a timer.
import type { App } from '../../server/context.ts'
import { acquireLease as takeLease, holderAlive, parseHolder, readLease, releaseLease as giveUpLease, renewLease as pushLease, type LeaseRow } from '../leases.ts'

export { holderAlive, holderId, parseHolder, pidCheck, processStart } from '../leases.ts'

export const LEASE = 'database.maintenance'

export interface Lease { holder: string; expiresAt: number; expired: boolean }

/**
 * How far past its expiry a live holder on this host keeps the lease, as a multiple of the lease it took (expiry minus
 * the time it was taken): a single VACUUM gets a lease sized from its estimate and cannot renew it, but a holder that
 * hangs (or a pid the system reused without a start time to tell) never keeps it for ever. `separe-server database
 * unlock` clears it before that.
 */
export const MAX_OVERRUN = 1

type Row = LeaseRow
const live = (r: Row | undefined, now: number): Lease | null => {
  if (!r) return null
  const alive = holderAlive(r.holder)
  const expiresAt = Number(r.expires_at)
  const expired = expiresAt <= now
  if (alive === false) return null
  if (alive === null && expired) return null
  if (expired) {
    const since = parseHolder(r.holder)?.since
    if (since && now - expiresAt > MAX_OVERRUN * Math.max(0, expiresAt - since)) return null
  }
  return { holder: r.holder, expiresAt, expired }
}

/** The stored lease row as it is, live or not (`separe-server database unlock`). */
export function leaseRow(app: App): Row | null {
  try { return readLease(app.admin.db, LEASE) ?? null } catch { return null }
}

/** The live lease, or null. */
export function leaseOf(app: App, now = Date.now()): Lease | null {
  try { return live(readLease(app.admin.db, LEASE), now) } catch { return null }
}

/** Is a maintenance action running anywhere on this server (server backups and restores wait for it)? */
export const maintenanceHeld = (app: App): boolean => !!leaseOf(app)

/** Take the lease for `holder` unless another live holder has it. */
export function acquireLease(app: App, holder: string, ttlMs: number, now = Date.now()): boolean {
  return takeLease(app.admin.db, LEASE, holder, ttlMs, now, (r, at) => !!live(r, at))
}

export function renewLease(app: App, holder: string, ttlMs: number) {
  try { pushLease(app.admin.db, LEASE, holder, ttlMs) } catch { /* busy: the next renewal tries again */ }
}

export function releaseLease(app: App, holder: string): boolean {
  try { giveUpLease(app.admin.db, LEASE, holder); return true } catch (e) {
    console.error('[separe] database maintenance: releasing the lock failed', (e as Error).message)
    return false
  }
}

/** Server start: a lease this host left behind (its process is gone) is removed. Returns the holder it removed. */
export function clearStaleLease(app: App): string | null {
  try {
    const r = readLease(app.admin.db, LEASE)
    if (!r || holderAlive(r.holder) !== false) return null
    giveUpLease(app.admin.db, LEASE, r.holder)
    return r.holder
  } catch { return null }
}
