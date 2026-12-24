// TES-429: the lifetime rules of Studio sessions (cookie sign-ins). Pure functions; the settings (environment, Server admin ›
// Sessions) live in src/identity/session-settings.ts, the rows in src/store/sqlite/admin-store.ts.
//
//   Not remembered (default)  a browser-session cookie; ends after `idleMinutes` without activity (default 12 hours).
//   Remembered                a persistent cookie; ends after `rememberDays` without activity (default 30 days, sliding).
//   Every session             ends `maxDays` after the sign-in, active or not (default 90 days).
//
// The limits apply when a session is used, so a changed setting applies to existing sessions at once. API tokens,
// OAuth grants and personal agent tokens are not sessions and are not affected.
import { SepareError } from '../lib/errors.ts'

/** Effective limits in milliseconds. */
export interface SessionLimits { idleMs: number; rememberMs: number; maxMs: number }
/** What a session row needs for its deadline. */
export interface SessionTimes { createdAt: string; lastSeenAt: string; remember: boolean }
/** Why a session ends: no activity for its idle window, or its absolute maximum. */
export type SessionEnd = 'idle' | 'max'

export const MINUTE = 60e3
export const DAY = 864e5

/**
 * The defaults (see docs/guides/access-control.md § Sessions for the comparison they come from). TES-693: stepUpMinutes
 * is how long "Don't ask again" in the step-up dialog lasts (0: the choice is not offered; src/auth/step-up.ts).
 */
export const SESSION_DEFAULTS = { idleMinutes: 720, rememberDays: 30, maxDays: 90, stepUpMinutes: 60 } as const
/** TES-693: the bounds of stepUpMinutes besides 0 (off): 5 minutes to 8 hours. */
export const STEP_UP_REMEMBER_MIN = 5
export const STEP_UP_REMEMBER_MAX = 480
export const DEFAULT_LIMITS: SessionLimits = limitsOf(SESSION_DEFAULTS)

export function limitsOf(s: { idleMinutes: number; rememberDays: number; maxDays: number }): SessionLimits {
  return { idleMs: s.idleMinutes * MINUTE, rememberMs: s.rememberDays * DAY, maxMs: s.maxDays * DAY }
}

/** The clock of the session rules; tests replace `now`. */
export const sessionClock = { now: () => Date.now() }

/** The idle window of a session: the idle timeout, or the Remember-me lifetime. */
export const idleWindow = (remember: boolean, l: SessionLimits) => (remember ? l.rememberMs : l.idleMs)

/** When the session ends without further activity, and which limit decides. */
export function sessionDeadline(s: SessionTimes, l: SessionLimits): { at: number; by: SessionEnd; absolute: number } {
  const idle = Date.parse(s.lastSeenAt) + idleWindow(s.remember, l)
  const absolute = Date.parse(s.createdAt) + l.maxMs
  return idle < absolute ? { at: idle, by: 'idle', absolute } : { at: absolute, by: 'max', absolute }
}

/**
 * How often activity moves `last_seen_at`: a twentieth of the idle window, between 5 seconds and an hour (a 12-hour
 * timeout is tracked to about 36 minutes, a 30-day Remember-me session to the hour).
 */
export const touchInterval = (remember: boolean, l: SessionLimits) => Math.min(3600e3, Math.max(5e3, idleWindow(remember, l) / 20))

/** Seconds a remembered session's cookie should live: until its deadline. Undefined: a browser-session cookie. */
export function cookieMaxAge(s: SessionTimes, l: SessionLimits, now = sessionClock.now()): number | undefined {
  if (!s.remember) return undefined
  return Math.max(0, Math.floor((sessionDeadline(s, l).at - now) / 1000))
}

/** The session as the Studio and agents see it (GET /v1/auth/session, GET /v1/auth/me). */
export function sessionView(s: SessionTimes & { id: string }, l: SessionLimits, now = sessionClock.now()) {
  const d = sessionDeadline(s, l)
  return {
    id: s.id, remember: s.remember, createdAt: s.createdAt, lastSeenAt: s.lastSeenAt,
    expiresAt: new Date(d.at).toISOString(), endsBy: d.by, absoluteExpiresAt: new Date(d.absolute).toISOString(),
    idleTimeoutMinutes: Math.round(idleWindow(s.remember, l) / MINUTE), maxDays: Math.round(l.maxMs / DAY),
    serverTime: new Date(now).toISOString(),
  }
}
export type SessionView = ReturnType<typeof sessionView>

/** "2 hours", "12 hours", "45 minutes", "30 days": a duration in minutes in words. */
export function durationWords(minutes: number): string {
  const unit = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`
  if (minutes % 1440 === 0) return unit(minutes / 1440, 'day')
  if (minutes % 60 === 0) return unit(minutes / 60, 'hour')
  return unit(minutes, 'minute')
}

/**
 * The 401 for a request whose session cookie no longer signs in (src/server/http.ts): `session_expired` with
 * details.reason `idle` or `max`, or `session_revoked` (signed out, revoked, user disabled, or unknown).
 */
export function sessionEndedError(e: { reason: SessionEnd | 'revoked' | 'sso'; remember: boolean }, l: SessionLimits): SepareError {
  const again = 'Sign in again (POST /v1/auth/login, or the Studio\'s sign-in page)'
  if (e.reason === 'idle') {
    const minutes = Math.round(idleWindow(e.remember, l) / MINUTE)
    return new SepareError(401, 'session_expired', `Your session ended after ${durationWords(minutes)} without activity`, {
      details: { reason: 'idle', idleTimeoutMinutes: minutes, remember: e.remember },
      hint: e.remember ? again : `${again}; "remember": true keeps a session for ${durationWords(Math.round(l.rememberMs / MINUTE))} without activity`,
    })
  }
  if (e.reason === 'max') {
    const days = Math.round(l.maxMs / DAY)
    return new SepareError(401, 'session_expired', `Your session reached its maximum of ${durationWords(days * 1440)}`, { details: { reason: 'max', maxDays: days, remember: e.remember }, hint: again })
  }
  // TES-582: the sign-in at the organization's provider no longer counts (too long ago, disconnected, or turned off).
  if (e.reason === 'sso') {
    return new SepareError(401, 'session_expired', 'Your organization asks you to sign in again', { details: { reason: 'sso', remember: e.remember }, hint: 'Sign in with your organization\'s single sign-on again (GET /v1/auth/sso/start, or the Studio\'s sign-in page)' })
  }
  return new SepareError(401, 'session_revoked', 'This session was signed out: from another tab or device, by "Sign out everywhere", a password change, or an administrator', {
    details: { reason: 'revoked' }, hint: again,
  })
}
