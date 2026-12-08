// TES-684: type locks in the Studio (server: src/content/type-lock.ts, routes src/server/routes/type-locks.ts; the
// type_locks module). ProjectLayout loads the project's locks while the module is on; `useProject().typeLock(type)` is
// the lock in effect now, and `canWriteType` is false for a locked type, so every screen that writes is read-only for it.
import { api } from './api'
import { DATE_LOCALE } from '@/lib/time'

export interface TypeLockOverride { locked: boolean; until?: string; at: string; by?: { kind: string; id: string; label: string }; note?: string }
/** A lock as GET /v1/projects/:pid/type-locks returns it. */
export interface TypeLockView {
  type: string
  title: string
  /** In effect when the server answered (see lockedNow for later). */
  locked: boolean
  /** What decides: the schema's options.locked, an admin in the Studio, or nothing. */
  source: 'schema' | 'studio' | null
  /** The schema's options.locked. */
  schema: boolean
  /** A temporary unlock: locked again at this time. */
  unlockedUntil?: string
  override: TypeLockOverride | null
}

export const typeLocksKey = (pid: string) => ['type-locks', pid] as const

export const typeLocksApi = (pid: string) => {
  const base = `/v1/projects/${pid}/type-locks`
  return {
    list: () => api<{ types: TypeLockView[]; now: string }>(base),
    set: (type: string, body: { locked: boolean; until?: string; note?: string }) =>
      api<{ changed: boolean; lock: TypeLockView }>(`${base}/${encodeURIComponent(type)}`, { method: 'PUT', body }),
    reset: (type: string) => api<{ changed: boolean; lock: TypeLockView }>(`${base}/${encodeURIComponent(type)}`, { method: 'DELETE' }),
  }
}

/** The lock in effect at `now`: a temporary unlock that has run out is a lock again (the server decides the same way). */
export function lockedNow(l: TypeLockView | undefined | null, now = Date.now()): boolean {
  if (!l) return false
  if (l.unlockedUntil) return Date.parse(l.unlockedUntil) <= now
  return l.locked
}

/** The time a temporary unlock ends, or null. */
export const unlockEndsAt = (l: TypeLockView | undefined | null, now = Date.now()): string | null =>
  l?.unlockedUntil && Date.parse(l.unlockedUntil) > now ? l.unlockedUntil : null

/** "Locked in the schema", "Locked by Jane Doe (why)". */
export function lockSourceText(l: TypeLockView): string {
  if (l.schema && (l.source === 'schema' || !l.override?.locked)) return 'Locked in the schema'
  if (l.override && !l.override.locked && l.override.until) return 'Locked again after a temporary unlock'
  const who = l.override?.by?.label
  return `Locked${who ? ` by ${who}` : ' by an admin'}${l.override?.note ? ` (${l.override.note})` : ''}`
}

/** The presets of a temporary unlock (the notice's Unlock… menu). */
export const UNLOCK_PRESETS = [
  { label: 'For 1 hour', ms: 3_600_000 },
  { label: 'For 8 hours', ms: 8 * 3_600_000 },
  { label: 'For 24 hours', ms: 24 * 3_600_000 },
] as const

/** "15:00" today, "Dec 1, 15:00" another day. */
export function untilText(iso: string): string {
  const d = new Date(iso)
  const today = new Date().toDateString() === d.toDateString()
  return today ? d.toLocaleTimeString(DATE_LOCALE, { hour: 'numeric', minute: '2-digit' }) : d.toLocaleString(DATE_LOCALE, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })
}
