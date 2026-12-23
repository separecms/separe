// TES-767: the settings of the security log, an instance setting (never an environment variable: it has a home in the
// Studio, Server admin › Live traffic › Sign-ins › Settings). Stored with app.admin.settings under `security.log`.
//
//   retentionDays  1–90, default 7: how long events with full client addresses are kept (deleted every hour)
//   reverseDns     default true: look up the host name of a client address (cached for an hour; an outbound DNS
//                  query per new address); false never asks
//   traffic        default true: with the firewall module on, record security-related traffic (firewall decisions,
//                  probes, refused requests, bans) for Live traffic; false records sign-in events only
//   alerts         default true: tell the administrators about a spike of failed sign-ins (src/security/alerts.ts)
//   alertMinutes   5–60, default 10: the window the failures are counted in
//   alertServerFailures   5–10000, default 30: failed sign-ins on the whole server in the window
//   alertAccountFailures  3–1000, default 15: failed sign-ins against one account in the window. An account is locked
//                  for one network at the tenth wrong password, so a person who locks themselves out and tries a few
//                  more times stays below it; refused attempts count, so an attack that goes on does not
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'

export interface SecuritySettings {
  retentionDays: number; reverseDns: boolean; traffic: boolean
  alerts: boolean; alertMinutes: number; alertServerFailures: number; alertAccountFailures: number
}
export const SECURITY_DEFAULTS: SecuritySettings = { retentionDays: 7, reverseDns: true, traffic: true, alerts: true, alertMinutes: 10, alertServerFailures: 30, alertAccountFailures: 15 }
export const MAX_RETENTION_DAYS = 90
/** The whole numbers and their ranges; the other settings are switches. */
const NUMBERS = { retentionDays: [1, MAX_RETENTION_DAYS], alertMinutes: [5, 60], alertServerFailures: [5, 10_000], alertAccountFailures: [3, 1000] } as const
type NumberKey = keyof typeof NUMBERS
const isNumberKey = (k: string): k is NumberKey => Object.hasOwn(NUMBERS, k)
const SWITCHES = ['reverseDns', 'traffic', 'alerts'] as const
const KEY = 'security.log'

export function securitySettings(app: App): SecuritySettings {
  let v: Partial<SecuritySettings> | null = null
  try { v = app.admin.settings.get<Partial<SecuritySettings>>(KEY) ?? null } catch { v = null }
  return { ...SECURITY_DEFAULTS, ...(v && typeof v === 'object' ? v : {}) }
}

const invalid = (message: string, field: string) => new SepareError(400, 'invalid_security_settings', message, { details: { field },
  hint: `Send ${[...Object.entries(NUMBERS).map(([k, [min, max]]) => `${k}: ${min}–${max}`), ...SWITCHES.map((k) => `${k}: true | false`)].join(', ')}; null puts a value back to its default (${Object.entries(SECURITY_DEFAULTS).map(([k, v]) => `${k} ${v}`).join(', ')})` })

/** Apply a patch (null resets a key). Returns the settings to store and what changed. */
export function patchSecuritySettings(cur: SecuritySettings, patch: unknown): { next: SecuritySettings; changed: string[] } {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('The settings must be an object', '')
  const next = { ...cur }
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (k === 'dryRun') continue
    if (isNumberKey(k)) {
      const [min, max] = NUMBERS[k]
      if (v === null) { next[k] = SECURITY_DEFAULTS[k]; continue }
      if (!Number.isInteger(v) || (v as number) < min || (v as number) > max) throw invalid(`${k} must be a whole number from ${min} to ${max}`, k)
      next[k] = v as number
    } else if ((SWITCHES as readonly string[]).includes(k)) {
      const key = k as typeof SWITCHES[number]
      if (v === null) { next[key] = SECURITY_DEFAULTS[key]; continue }
      if (typeof v !== 'boolean') throw invalid(`${k} must be true or false`, k)
      next[key] = v
    } else throw invalid(`Unknown setting ${k}`, k)
  }
  const changed = (Object.keys(next) as (keyof SecuritySettings)[]).filter((k) => next[k] !== cur[k])
  return { next, changed }
}

export function saveSecuritySettings(app: App, s: SecuritySettings) { app.admin.settings.set(KEY, s) }
