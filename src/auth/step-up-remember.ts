// TES-693: a remembered confirmation. "Don't ask again for 1 hour on this device" in the step-up
// dialog ("Confirm it's you", src/auth/step-up.ts): after the person confirms with the password or a two-factor code and
// ticks it, later step-up checks of the SAME session pass without a new proof until the time is up.
//
//   POST   /v1/auth/step-up/remember   { currentPassword? | code? | recoveryCode? } → the state; starts the window
//   DELETE /v1/auth/step-up/remember   "Ask me again": ends it now
//
// The Studio confirms through POST …/remember first and then sends the change without a proof, so every route that
// calls requireStepUp() takes part without knowing about it (and a two-factor code is used once). Only a password or a
// code starts a window: never a confirmation link (changes of the server's email take no link, and a window must not
// carry one there), a recent sign-in, or a running window (a window never extends itself).
//
// Where it lives: sessions.step_up_until (migration 031), the end of the window. It belongs to the session row, never
// to the account, a device cookie or another session, so it is exactly as strong as the session cookie: a new sign-in
// (a new row) starts without one, and it ends with the session (sign-out, expiry, revocation, the account disabled).
// The server also ends it on a password change or reset, a change of two-factor authentication (on, off, new recovery
// codes, an administrator's reset), "Sign out everywhere", an administrator changing the account's address, password
// or sessions, "Ask me again", and when the instance admin turns the choice off (a shorter length shortens it).
//
// What it never does (src/auth/step-up.ts `always`): replace the confirmation of a change that hands over the account
// or the whole server for longer than this session lasts. Those always ask, window or not: your own password, two-factor
// authentication and email address, the sign-in methods, another account's address, password, reset link or two-factor
// reset, instance admin rights, an instance token or an instance-wide agent credential or OAuth app, the server's secret
// key leaving the server (a restore, the download of an archive with it, the backup settings and targets that send it),
// and raising this setting itself.
//
// Never for tokens, agents or MCP (they hold no session and never confirm), and never while the session sees Separe as
// another user (the step-up is refused there before any window counts).
//
// Length: Server admin › Sign-in methods › Sessions, stepUpMinutes (src/identity/session-settings.ts): default 60, 5 to 480, 0 = off.
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { resolveSessionSettings } from '../identity/session-settings.ts'

/** How long a remembered confirmation lasts now, in minutes (0: the choice is off). */
export const rememberMinutes = (app: App): number => resolveSessionSettings(app).settings.stepUpMinutes

/** The end of this session's remembered confirmation (ms), if it still counts. */
export function rememberedUntil(app: App, sessionHash: string, now = Date.now()): number | null {
  if (!rememberMinutes(app)) return null
  try {
    const r = app.admin.db.prepare('SELECT step_up_until FROM sessions WHERE id_hash = ?').get(sessionHash) as { step_up_until: string | null } | undefined
    const until = r?.step_up_until ? Date.parse(r.step_up_until) : NaN
    return until > now ? until : null
  } catch { return null }
}

/** Start (or restart) the window of this session; returns its end. Recorded as auth.step_up_remembered. */
export function startRemembered(app: App, me: User, sessionHash: string, method: 'password' | 'code'): number {
  const minutes = rememberMinutes(app)
  const until = Date.now() + minutes * 60e3
  app.admin.db.prepare('UPDATE sessions SET step_up_until = ? WHERE id_hash = ? AND user_id = ?').run(new Date(until).toISOString(), sessionHash, me.id)
  app.activity.record({ action: 'auth.step_up_remembered', actor: { kind: 'user', id: me.id, label: me.email }, target: { type: 'user', id: me.id },
    details: { minutes, until: new Date(until).toISOString(), method } })
  return until
}

/** Why a remembered confirmation ended early (the activity log's details.reason). */
export type RememberEnd = 'asked' | 'password_changed' | 'two_factor_changed' | 'signed_out_everywhere' | 'email_changed' | 'admin_changed_account'

/**
 * End remembered confirmations: of one session (`sessionHash`) or of every session of the account. Recorded as
 * auth.step_up_remember_ended when one was running. Returns how many ended.
 */
export function endRemembered(app: App, user: { id: string; email: string }, reason: RememberEnd, o: { sessionHash?: string; actor?: { kind: 'user'; id: string; label: string } } = {}): number {
  const now = new Date().toISOString()
  const n = Number((o.sessionHash
    ? app.admin.db.prepare('UPDATE sessions SET step_up_until = NULL WHERE id_hash = ? AND user_id = ? AND step_up_until IS NOT NULL AND step_up_until > ?').run(o.sessionHash, user.id, now)
    : app.admin.db.prepare('UPDATE sessions SET step_up_until = NULL WHERE user_id = ? AND step_up_until IS NOT NULL AND step_up_until > ?').run(user.id, now)).changes)
  if (n) app.activity.record({ action: 'auth.step_up_remember_ended', actor: o.actor ?? { kind: 'user', id: user.id, label: user.email }, target: { type: 'user', id: user.id }, details: { reason, sessions: n } })
  return n
}

/** The setting changed (src/identity/session-settings.ts): 0 ends every window; a shorter length shortens them. */
export function limitRememberedConfirmations(app: App, minutes: number): void {
  if (!minutes) { app.admin.db.prepare('UPDATE sessions SET step_up_until = NULL WHERE step_up_until IS NOT NULL').run(); return }
  const cap = new Date(Date.now() + minutes * 60e3).toISOString()
  app.admin.db.prepare('UPDATE sessions SET step_up_until = ? WHERE step_up_until > ?').run(cap, cap)
}
