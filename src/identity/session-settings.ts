// TES-429: the session limits of this server (Server admin › Sign-in methods › Sessions, GET|PUT|DELETE /v1/instance/sessions, MCP
// get_settings / update_settings with scope "instance", section "sessions"). Like the instance email setting: stored in the admin database
// (the setting `instance.sessions`), its only source (TES-517: no environment variables).
//
//   idleMinutes    idle timeout of a session without "Remember me" (default 720 = 12 hours)
//   rememberDays   idle window of a remembered session (default 30 days, sliding)
//   maxDays        absolute maximum of every session (default 90 days)
//   stepUpMinutes  TES-693: how long "Don't ask again" in the step-up dialog keeps a session confirmed (default 60;
//                  0 turns the choice off). Raising it or turning it on asks for a confirmation that a remembered one
//                  never replaces; lowering it shortens the windows already running, and 0 ends them (src/auth/step-up.ts).
//
// Precedence per value: the stored setting, then the default. The limits are read on every
// session check from an in-process copy; a save applies at once in this process and within a few seconds in others.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { SESSION_DEFAULTS, STEP_UP_REMEMBER_MAX, STEP_UP_REMEMBER_MIN, limitsOf } from '../auth/sessions.ts'
import { pruneMagicLinks } from '../auth/magic-link.ts' // TES-537
import { pruneSignInDevices } from '../auth/new-sign-in.ts' // 2026-12-01
import { limitRememberedConfirmations } from '../auth/step-up-remember.ts' // TES-693

export const META_KEY = 'instance.sessions'
export type SessionField = keyof typeof SESSION_DEFAULTS
export type SessionSettings = Record<SessionField, number>
export const SESSION_FIELDS = Object.keys(SESSION_DEFAULTS) as SessionField[]
/** Allowed ranges (whole numbers). */
export const SESSION_RANGES: Record<SessionField, { min: number; max: number; unit: string }> = {
  idleMinutes: { min: 5, max: 43_200, unit: 'minutes' }, // 5 minutes to 30 days
  rememberDays: { min: 1, max: 365, unit: 'days' },
  maxDays: { min: 1, max: 365, unit: 'days' },
  stepUpMinutes: { min: 0, max: STEP_UP_REMEMBER_MAX, unit: 'minutes' }, // TES-693: 0 (off) or 5 to 480 (8 hours)
}

function readStored(app: App): Partial<SessionSettings> {
  const v = app.admin.settings.get(META_KEY)
  if (!isObj(v)) return {}
  const out: Partial<SessionSettings> = {}
  for (const f of SESSION_FIELDS) if (validValue(f, v[f])) out[f] = v[f] as number
  return out
}
const writeStored = (app: App, v: Partial<SessionSettings> | null) => app.admin.settings.set(META_KEY, v && Object.keys(v).length ? v : null)
const validValue = (f: SessionField, v: unknown) => typeof v === 'number' && Number.isInteger(v) && v >= SESSION_RANGES[f].min && v <= SESSION_RANGES[f].max
  && !(f === 'stepUpMinutes' && v > 0 && v < STEP_UP_REMEMBER_MIN)

/** The settings in effect and where each value comes from. */
export function resolveSessionSettings(app: App) {
  const stored = readStored(app)
  const settings = {} as SessionSettings
  const source = {} as Record<SessionField, 'stored' | 'default'>
  for (const f of SESSION_FIELDS) {
    settings[f] = stored[f] ?? SESSION_DEFAULTS[f]
    source[f] = stored[f] === undefined ? 'default' : 'stored'
  }
  return { settings, source, stored }
}

/** Hook the session store up to the settings (called once by the App). The stored part is cached by the settings store. */
export function installSessionSettings(app: App) {
  app.admin.sessionLimits = () => limitsOf(resolveSessionSettings(app).settings)
}

/** GET /v1/instance/sessions */
export function sessionSettingsView(app: App) {
  const r = resolveSessionSettings(app)
  return {
    settings: r.settings, source: r.source, defaults: { ...SESSION_DEFAULTS }, ranges: SESSION_RANGES,
  }
}

/**
 * PATCH /v1/instance/sessions: change some values (null = back to the default). Invalid values fail with
 * 422 invalid_session_settings.
 */
export function putSessionSettings(app: App, patch: Record<string, unknown>, o: { dryRun?: boolean } = {}) {
  const unknown = Object.keys(patch).filter((k) => !(SESSION_FIELDS as string[]).includes(k))
  if (unknown.length) throw new SepareError(400, 'bad_request', `Unknown session setting: ${unknown.join(', ')}`, { details: { unknown }, hint: `Send any of ${SESSION_FIELDS.join(', ')}` })
  const r = resolveSessionSettings(app)
  const issues: { field: string; message: string }[] = []
  const next: Partial<SessionSettings> = { ...r.stored }
  for (const f of SESSION_FIELDS) {
    const v = patch[f]
    if (v === undefined) continue
    if (v === null) { delete next[f]; continue }
    if (!validValue(f, v)) { const g = SESSION_RANGES[f]; issues.push({ field: f, message: f === 'stepUpMinutes' ? `0 (off) or a whole number of minutes from ${STEP_UP_REMEMBER_MIN} to ${g.max}` : `A whole number of ${g.unit} from ${g.min} to ${g.max}` }); continue }
    next[f] = v as number
  }
  const effective = { ...SESSION_DEFAULTS, ...next } as SessionSettings
  if (!issues.length && effective.idleMinutes > effective.maxDays * 1440) issues.push({ field: 'idleMinutes', message: `The idle timeout (${effective.idleMinutes} minutes) is longer than the maximum of ${effective.maxDays} days` })
  if (!issues.length && effective.rememberDays > effective.maxDays) issues.push({ field: 'rememberDays', message: `Remember me (${effective.rememberDays} days) is longer than the maximum of ${effective.maxDays} days` })
  if (issues.length) throw new SepareError(422, 'invalid_session_settings', 'Invalid session settings', { details: issues, hint: `idleMinutes 5–43200, rememberDays and maxDays 1–365 (neither timeout may exceed maxDays), stepUpMinutes 0 (off) or ${STEP_UP_REMEMBER_MIN}–${STEP_UP_REMEMBER_MAX}` })
  const fields = SESSION_FIELDS.filter((f) => patch[f] !== undefined)
  if (!o.dryRun) { writeStored(app, next); limitRememberedConfirmations(app, effective.stepUpMinutes) }
  return { dryRun: !!o.dryRun, saved: !o.dryRun, fields, effective }
}

/** DELETE /v1/instance/sessions: forget the stored values (the defaults apply). */
export function resetSessionSettings(app: App) { writeStored(app, null); limitRememberedConfirmations(app, SESSION_DEFAULTS.stepUpMinutes) }

/**
 * Hourly: delete sessions that ended more than a day ago (and sign-in link rows older than a day) (ended sessions are kept that long so a request with an old
 * cookie is told why it ended). The first pass runs a minute after start. Returns the stop function.
 */
export function startSessionCleanup(app: App, intervalMs = 3600e3): () => void {
  // TES-537: and the sign-in link rows past the longest rate-limit window (a day).
  return app.jobs.every('session-cleanup', { intervalMs, firstMs: 60_000, run: () => { app.identity.store.pruneSessions(app.admin.sessionLimits()); pruneMagicLinks(app); pruneSignInDevices(app); app.sso.prune() } })
}
