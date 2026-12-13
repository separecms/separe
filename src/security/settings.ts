// TES-767: the settings of the security log, an instance setting (never an environment variable: it has a home in the
// Studio, Server admin › Live traffic › Sign-ins › Settings). Stored with app.admin.settings under `security.log`.
//
//   retentionDays  1–90, default 7: how long events with full client addresses are kept (deleted every hour)
//   reverseDns     default true: look up the host name of a client address (cached for an hour; an outbound DNS
//                  query per new address); false never asks
//   traffic        default true: with the firewall module on, record security-related traffic (firewall decisions,
//                  probes, refused requests, bans) for Live traffic; false records sign-in events only
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'

export interface SecuritySettings { retentionDays: number; reverseDns: boolean; traffic: boolean }
export const SECURITY_DEFAULTS: SecuritySettings = { retentionDays: 7, reverseDns: true, traffic: true }
export const MAX_RETENTION_DAYS = 90
const KEY = 'security.log'

export function securitySettings(app: App): SecuritySettings {
  let v: Partial<SecuritySettings> | null = null
  try { v = app.admin.settings.get<Partial<SecuritySettings>>(KEY) ?? null } catch { v = null }
  return { ...SECURITY_DEFAULTS, ...(v && typeof v === 'object' ? v : {}) }
}

const invalid = (message: string, field: string) => new SepareError(400, 'invalid_security_settings', message, { details: { field },
  hint: `Send { retentionDays: 1–${MAX_RETENTION_DAYS}, reverseDns: true | false, traffic: true | false }; null puts a value back to its default (7, true, true)` })

/** Apply a patch (null resets a key). Returns the settings to store and what changed. */
export function patchSecuritySettings(cur: SecuritySettings, patch: unknown): { next: SecuritySettings; changed: string[] } {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw invalid('The settings must be an object', '')
  const next = { ...cur }
  for (const [k, v] of Object.entries(patch as Record<string, unknown>)) {
    if (k === 'dryRun') continue
    if (k === 'retentionDays') {
      if (v === null) { next.retentionDays = SECURITY_DEFAULTS.retentionDays; continue }
      if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > MAX_RETENTION_DAYS) throw invalid(`retentionDays must be a whole number of days from 1 to ${MAX_RETENTION_DAYS}`, k)
      next.retentionDays = v as number
    } else if (k === 'reverseDns' || k === 'traffic') {
      if (v === null) { next[k] = SECURITY_DEFAULTS[k]; continue }
      if (typeof v !== 'boolean') throw invalid(`${k} must be true or false`, k)
      next[k] = v
    } else throw invalid(`Unknown setting ${k}`, k)
  }
  const changed = (Object.keys(next) as (keyof SecuritySettings)[]).filter((k) => next[k] !== cur[k])
  return { next, changed }
}

export function saveSecuritySettings(app: App, s: SecuritySettings) { app.admin.settings.set(KEY, s) }
