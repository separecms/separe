// TES-485: the instance's logging limits, the ceiling of what projects and organizations may record in the activity
// log and the analytics request log. Instance admins set them in Server admin › Activity › Limits, `PUT /v1/instance/logging`
// or the MCP tool update_settings (scope "instance", section "logging"); they are stored in the meta table (`logging.limits`).
//
//   activity.maxRetentionDays    activity retention of every level (7–3650)
//   activity.requiredCategories  categories no level may turn off (security and access always)
//   activity.agentReads          whether projects may record agents' read tool calls (settings.activity.agentReads)
//   activity.exports             whether the activity log may be exported or its archives downloaded (instance admins
//                                always may)
//   analytics.maxRetentionDays   raw request log retention of every project (1–90)
//   analytics.maxLogGb           size of the request logs of all projects together, in GB (1–1000). Above it the oldest requests
//                                of the largest projects are deleted (src/analytics/sqlite/request-log.ts)
//   analytics.logParams          whether projects may store GROQ parameter values (settings.analytics.logParams)
//
// The defaults limit nothing but the size of the request log; the defaults of the settings themselves keep personal data to a minimum (no parameter
// values, no agent reads, 90 and 7 days). TES-823: IP addresses are not a logging setting: they follow the client
// details policy (src/client-details/settings.ts addressMode), the one IP setting of the server. A value above a limit is refused when it is written
// (400 logging_limit_exceeded) and clamped when it is read, so lowering a limit takes effect at once.
import type { DatabaseSync } from 'node:sqlite'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { instanceSettings } from '../store/settings.ts'
import { CATEGORIES, type Category } from './types.ts'

export type { IpMode } from '../lib/ip-privacy.ts'
/** Categories every level records, whatever its settings say. */
export const ALWAYS_RECORDED: Category[] = ['security', 'access']

export interface LoggingLimits {
  activity: { maxRetentionDays: number; requiredCategories: Category[]; agentReads: boolean; exports: boolean }
  analytics: { maxRetentionDays: number; maxLogGb: number; logParams: boolean }
}
export const LOGGING_LIMIT_DEFAULTS: LoggingLimits = {
  activity: { maxRetentionDays: 3650, requiredCategories: [...ALWAYS_RECORDED], agentReads: true, exports: true },
  analytics: { maxRetentionDays: 90, maxLogGb: 5, logParams: true },
}
export type LoggingLimitsInput = { activity?: Partial<LoggingLimits['activity']>; analytics?: Partial<LoggingLimits['analytics']> }

const HINT = 'Example: { "activity": { "maxRetentionDays": 365, "requiredCategories": ["security", "access", "settings"], "agentReads": false, "exports": true }, "analytics": { "maxRetentionDays": 30, "maxLogGb": 5, "logParams": false } }. See docs/guides/activity.md#what-is-recorded-settings-and-limits'
const invalid = (message: string) => new SepareError(400, 'invalid_logging_limits', message, { hint: HINT })

/** Validate the limits an instance admin sends (400 invalid_logging_limits). null resets them. */
export function normalizeLoggingLimits(v: unknown): LoggingLimitsInput | null {
  if (v === null || v === undefined) return null
  if (!isObj(v)) throw invalid('The logging limits must be an object')
  // TES-823: the IP limit went to the client details policy; say where instead of "unknown".
  if ('maxIp' in v) throw new SepareError(400, 'invalid_logging_limits', 'maxIp is not a logging limit: IP addresses follow the client details policy', { details: { field: 'maxIp' }, hint: 'IP addresses follow the client details policy: PATCH /v1/instance/client-details (or …/organizations/:oid/…, …/projects/:pid/client-details) { "ip": "truncated" | "hashed" | "none" }, MCP update_settings section clientDetails. See docs/guides/client-details.md' })
  const extra = Object.keys(v).filter((k) => !['activity', 'analytics'].includes(k))
  if (extra.length) throw invalid(`Unknown logging limit: ${extra.join(', ')} (allowed: activity, analytics)`)
  const out: LoggingLimitsInput = {}
  const int = (o: Record<string, unknown>, k: string, lo: number, hi: number, at: string) => {
    const n = o[k]
    if (typeof n !== 'number' || !Number.isInteger(n) || n < lo || n > hi) throw invalid(`${at}.${k} must be a whole number from ${lo} to ${hi}`)
    return n
  }
  const bool = (o: Record<string, unknown>, k: string, at: string) => { if (typeof o[k] !== 'boolean') throw invalid(`${at}.${k} must be true or false`); return o[k] as boolean }
  if (v.activity !== undefined && v.activity !== null) {
    if (!isObj(v.activity)) throw invalid('activity must be an object')
    const a = v.activity
    const extraA = Object.keys(a).filter((k) => !['maxRetentionDays', 'requiredCategories', 'agentReads', 'exports'].includes(k))
    if (extraA.length) throw invalid(`Unknown activity limit: ${extraA.join(', ')} (allowed: maxRetentionDays, requiredCategories, agentReads, exports)`)
    const o: Partial<LoggingLimits['activity']> = {}
    if (a.maxRetentionDays !== undefined) o.maxRetentionDays = int(a, 'maxRetentionDays', 7, 3650, 'activity')
    if (a.requiredCategories !== undefined) {
      if (!Array.isArray(a.requiredCategories) || a.requiredCategories.some((c) => !(CATEGORIES as readonly string[]).includes(c as string))) throw invalid(`activity.requiredCategories must be a list of ${CATEGORIES.join(', ')}`)
      o.requiredCategories = [...new Set([...ALWAYS_RECORDED, ...(a.requiredCategories as Category[])])]
    }
    if (a.agentReads !== undefined) o.agentReads = bool(a, 'agentReads', 'activity')
    if (a.exports !== undefined) o.exports = bool(a, 'exports', 'activity')
    out.activity = o
  }
  if (v.analytics !== undefined && v.analytics !== null) {
    if (!isObj(v.analytics)) throw invalid('analytics must be an object')
    const a = v.analytics
    const extraA = Object.keys(a).filter((k) => !['maxRetentionDays', 'maxLogGb', 'logParams'].includes(k))
    if (extraA.length) throw invalid(`Unknown analytics limit: ${extraA.join(', ')} (allowed: maxRetentionDays, maxLogGb, logParams)`)
    const o: Partial<LoggingLimits['analytics']> = {}
    if (a.maxRetentionDays !== undefined) o.maxRetentionDays = int(a, 'maxRetentionDays', 1, 90, 'analytics')
    if (a.maxLogGb !== undefined) o.maxLogGb = int(a, 'maxLogGb', 1, 1000, 'analytics')
    if (a.logParams !== undefined) o.logParams = bool(a, 'logParams', 'analytics')
    out.analytics = o
  }
  return out
}

const KEY = 'logging.limits'
/** The effective limits per stored value (the settings store hands out the same frozen object until `meta` changes). */
const resolved = new WeakMap<object, LoggingLimits>()
const NOTHING_STORED = {}

/** The effective limits (defaults for what is not set). */
export function loggingLimits(db: DatabaseSync | null | undefined): LoggingLimits {
  if (!db) return LOGGING_LIMIT_DEFAULTS
  const got = instanceSettings(db).get(KEY)
  const p: object = isObj(got) ? got : NOTHING_STORED
  const hit = resolved.get(p)
  if (hit) return hit
  const stored = p as LoggingLimitsInput
  const v: LoggingLimits = {
    activity: { ...LOGGING_LIMIT_DEFAULTS.activity, ...(stored.activity ?? {}) },
    analytics: { ...LOGGING_LIMIT_DEFAULTS.analytics, ...(stored.analytics ?? {}) },
  }
  v.activity.requiredCategories = [...new Set([...ALWAYS_RECORDED, ...v.activity.requiredCategories])]
  resolved.set(p, v)
  return v
}
/** The limits as stored (what the instance admin set), for the settings screen. */
export function storedLoggingLimits(db: DatabaseSync): LoggingLimitsInput {
  const p = instanceSettings(db).get(KEY)
  if (!isObj(p)) return {}
  const { maxIp: _dropped, ...rest } = structuredClone(p) as LoggingLimitsInput & { maxIp?: unknown } // TES-823: a value stored before is ignored
  return rest
}
/**
 * TES-994: did an admin choose the size of the request logs? The Limits page saves every field, so the default value among
 * them is no choice: changing another limit must not end the day an upgraded server waits before it deletes.
 */
export function logSizeChosen(db: DatabaseSync): boolean {
  const gb = storedLoggingLimits(db).analytics?.maxLogGb
  return gb !== undefined && gb !== LOGGING_LIMIT_DEFAULTS.analytics.maxLogGb
}
export function setLoggingLimits(db: DatabaseSync, v: LoggingLimitsInput | null) {
  instanceSettings(db).set(KEY, v && Object.keys(v).length ? v : null)
}


/** 400 logging_limit_exceeded: a setting above what the instance allows. */
export function limitExceeded(setting: string, message: string, limit: unknown): SepareError {
  return new SepareError(400, 'logging_limit_exceeded', message, {
    details: { setting, limit },
    hint: 'The instance administrator limits what projects may log (Server admin › Activity › Limits, GET /v1/instance/logging). Choose a value within the limit, or ask them to raise it',
  })
}
