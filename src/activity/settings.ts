// 0.34 (N1, TES-365): retention and archive settings of the activity log, per project (`settings.activity`), per
// organization (its settings, for organization events) and for the instance (instance events; Server admin › Activity).
//   retentionDays   days events stay in the database (default 90, 7–3650); older ones move to monthly archive files
//   archiveMonths   months archive files are kept (default 60; 0 keeps them forever)
//   archiveEnabled  move older events to the archive (default true); false deletes them at retention time instead
//                   (TES-370). Archive files written earlier stay until archiveMonths removes them.
//   (TES-823: client IPs are not an activity setting: every level follows the client details policy.)
//   categories      TES-485: the categories this level records (default all). Security and access events, and the
//                   instance's required categories (src/activity/limits.ts), are always recorded.
//   agentReads      TES-485, projects only: also record agents' read tool calls over MCP as `mcp.read` events (default
//                   false: reads are in analytics). Needs the instance limit activity.agentReads.
// Every value is bounded by the instance's logging limits (src/activity/limits.ts).
import type { DatabaseSync } from 'node:sqlite'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { instanceSettings } from '../store/settings.ts'
import { CATEGORIES, type Category } from './types.ts'
import { ALWAYS_RECORDED, LOGGING_LIMIT_DEFAULTS, limitExceeded, type LoggingLimits } from './limits.ts'

export interface ActivitySettings { retentionDays?: number; archiveMonths?: number; archiveEnabled?: boolean; categories?: Category[] | null; agentReads?: boolean }
export type InstanceActivitySettings = ActivitySettings
export interface EffectiveActivitySettings { retentionDays: number; archiveMonths: number; archiveEnabled: boolean; categories: Category[]; agentReads: boolean }
export const ACTIVITY_DEFAULTS: EffectiveActivitySettings = { retentionDays: 90, archiveMonths: 60, archiveEnabled: true, categories: [...CATEGORIES], agentReads: false }
export const INSTANCE_ACTIVITY_DEFAULTS = ACTIVITY_DEFAULTS
export type ActivityLevel = 'project' | 'organization' | 'instance'
const LIMITS = { retentionDays: [7, 3650], archiveMonths: [0, 1200] } as const

const invalid = (message: string) => new SepareError(400, 'invalid_activity_settings', message, {
  hint: 'activity settings: { "retentionDays": 90, "archiveMonths": 60, "archiveEnabled": true, "categories": ["content", "security", …], "agentReads": false } (retentionDays 7–3650; archiveMonths 0 = keep archives forever; archiveEnabled false deletes older events instead of archiving them; categories null = all; agentReads projects only). See docs/guides/activity.md',
})

/**
 * Validate activity settings (400 invalid_activity_settings). null/undefined resets to the defaults. With `limits`,
 * values above the instance's logging limits are refused (400 logging_limit_exceeded); without them (settings read
 * from a file) they are kept and clamped when read.
 */
export function normalizeActivitySettings(v: unknown, opts: { instance?: boolean; level?: ActivityLevel; limits?: LoggingLimits } = {}): InstanceActivitySettings | null {
  if (v === null || v === undefined) return null
  if (!isObj(v)) throw invalid('activity settings must be an object')
  const level: ActivityLevel = opts.level ?? (opts.instance ? 'instance' : 'project')
  // TES-823: IP addresses follow the client details policy; a client that still sends ip learns where it went.
  if ('ip' in v) throw new SepareError(400, 'invalid_activity_settings', 'activity.ip is not a setting: IP addresses follow the client details policy', { details: { field: 'ip' }, hint: 'IP addresses follow the client details policy: PATCH /v1/instance/client-details (or …/organizations/:oid/…, …/projects/:pid/client-details) { "ip": "truncated" | "hashed" | "none" }, MCP update_settings section clientDetails. See docs/guides/client-details.md' })
  const keys = ['retentionDays', 'archiveMonths', 'archiveEnabled', 'categories', ...(level === 'project' ? ['agentReads'] : [])]
  const unknown = Object.keys(v).filter((k) => !keys.includes(k))
  if (unknown.length) throw invalid(`Unknown activity setting: ${unknown.join(', ')} (allowed: ${keys.join(', ')})`)
  const out: InstanceActivitySettings = {}
  for (const k of ['retentionDays', 'archiveMonths'] as const) {
    if (v[k] === undefined || v[k] === null) continue
    const n = v[k], [lo, hi] = LIMITS[k]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < lo || n > hi) throw invalid(`activity.${k} must be a whole number between ${lo} and ${hi}`)
    out[k] = n
  }
  if (v.archiveEnabled !== undefined && v.archiveEnabled !== null) {
    if (typeof v.archiveEnabled !== 'boolean') throw invalid('activity.archiveEnabled must be true or false')
    out.archiveEnabled = v.archiveEnabled
  }
  if (v.categories !== undefined && v.categories !== null) {
    if (!Array.isArray(v.categories) || v.categories.some((c) => !(CATEGORIES as readonly string[]).includes(c as string))) throw invalid(`activity.categories must be a list of ${CATEGORIES.join(', ')} (or null for all)`)
    out.categories = [...new Set([...ALWAYS_RECORDED, ...(v.categories as Category[])])].sort((a, b) => CATEGORIES.indexOf(a) - CATEGORIES.indexOf(b))
  }
  if (level === 'project' && v.agentReads !== undefined && v.agentReads !== null) {
    if (typeof v.agentReads !== 'boolean') throw invalid('activity.agentReads must be true or false')
    out.agentReads = v.agentReads
  }
  const lim = opts.limits
  if (lim) {
    if (out.retentionDays !== undefined && out.retentionDays > lim.activity.maxRetentionDays) throw limitExceeded('activity.retentionDays', `This server keeps activity for at most ${lim.activity.maxRetentionDays} days`, lim.activity.maxRetentionDays)
    const missing = out.categories ? lim.activity.requiredCategories.filter((c) => !out.categories!.includes(c)) : []
    if (missing.length) throw limitExceeded('activity.categories', `This server always records ${missing.join(', ')} events`, lim.activity.requiredCategories)
    if (out.agentReads && !lim.activity.agentReads) throw limitExceeded('activity.agentReads', 'This server does not record agents\' reads in the activity log', false)
  }
  return out
}

/** The settings in effect: defaults for what is not set, bounded by the instance's logging limits. */
export function effectiveActivity(s: ActivitySettings | null | undefined, limits: LoggingLimits = LOGGING_LIMIT_DEFAULTS): EffectiveActivitySettings {
  const v = { ...ACTIVITY_DEFAULTS, ...Object.fromEntries(Object.entries(s ?? {}).filter(([, x]) => x !== undefined && x !== null)) } as EffectiveActivitySettings
  return {
    retentionDays: Math.min(v.retentionDays, limits.activity.maxRetentionDays), archiveMonths: v.archiveMonths, archiveEnabled: v.archiveEnabled,
    categories: CATEGORIES.filter((c) => v.categories.includes(c) || limits.activity.requiredCategories.includes(c)),
    agentReads: !!v.agentReads && limits.activity.agentReads,
  }
}

const META_KEY = 'activity.settings'
/** Instance activity settings (the meta table). */
export function instanceActivitySettings(db: DatabaseSync, limits: LoggingLimits = LOGGING_LIMIT_DEFAULTS): EffectiveActivitySettings {
  return { ...effectiveActivity(storedInstanceActivitySettings(db), limits), agentReads: false }
}
/** The instance activity settings as stored (no defaults). */
export function storedInstanceActivitySettings(db: DatabaseSync): InstanceActivitySettings {
  const v = instanceSettings(db).get(META_KEY)
  if (!isObj(v)) return {}
  const { ip: _dropped, ...rest } = v // TES-823: an IP mode stored before is ignored (the client details policy decides)
  return rest as InstanceActivitySettings
}
export function setInstanceActivitySettings(db: DatabaseSync, s: InstanceActivitySettings | null) {
  instanceSettings(db).set(META_KEY, s && Object.keys(s).length ? s : null)
}
