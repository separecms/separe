// WS-N (TES-250): per-project analytics settings (`settings.analytics`) and instance limits from the environment.
import { SepareError } from '../lib/errors.ts'
import { isEmail } from '../email/mailer.ts'
import { DATASET_NAME } from '../lib/names.ts'
import { LOGGING_LIMIT_DEFAULTS, limitExceeded, type LoggingLimits } from '../activity/limits.ts'


export interface AnalyticsSettings {
  /** Record this project's requests at all (default true). Off: nothing is stored, existing data ages out. */
  enabled?: boolean
  /** Share of requests written to the raw request log, 0–1 (default 1). Rollups and query stats always count every request. */
  sampleRate?: number
  /** Days the raw request log is kept, 1–90 (default 7). Rollups keep 30 days per minute and 13 months per hour. */
  retentionDays?: number
  /** Store GROQ parameter values with the request log and query samples (default false: names only). */
  logParams?: boolean
  /** TES-485: write reads (GET, HEAD, OPTIONS and GROQ queries) to the raw request log (default true). Off: only writes are logged; rollups still count every request. */
  logReads?: boolean
  /** TES-485: write agents' requests (MCP and agent credentials) to the raw request log (default true). Rollups and the Agents view still count them. */
  logAgents?: boolean
  /** Queries slower than this (ms, p95) are flagged as slow in overviews (default 200). */
  slowQueryMs?: number
  /** WS-A (TES-253): alert rules and where notifications go. Replaced as a whole by PATCH. */
  alerts?: AlertSettings
}

/** WS-A (TES-253): what an alert rule watches over its window (from the minute rollups). */
export type AlertMetric = 'error_rate' | 'p95' | 'server_errors'
const ALERT_METRICS: AlertMetric[] = ['error_rate', 'p95', 'server_errors']
export interface AlertRule {
  /** Stable id within the project ([a-z0-9_-], up to 40 characters). */
  id: string
  /** error_rate: share of 4xx + 5xx (threshold 0–1); p95: latency in ms; server_errors: number of 5xx responses. */
  metric: AlertMetric
  /** Fires when the value is at or above this. */
  threshold: number
  /** Minutes the value is computed over (1–1440, default 5). */
  windowMinutes?: number
  /** error_rate and p95 only: ignore windows with fewer requests (default 20), so one failed request at night is not an alert. */
  minRequests?: number
  /** Minutes between two notifications of the same rule (0–10080, default 60). A rule that keeps firing is not repeated. */
  cooldownMinutes?: number
  /** Only one route group (query, documents, assets, …) or one dataset. */
  group?: string
  dataset?: string
  /** Shown in notifications and the Studio. */
  label?: string
  enabled?: boolean
}
export interface AlertSettings {
  rules?: AlertRule[]
  /** Email addresses notified through the project's email pipeline (WS-N; the instance transport unless the project has its own). */
  email?: string[]
  /** Ids of this project's webhooks; alerts are delivered (signed, with retries) like document events, operation alert.fired / alert.resolved. */
  webhooks?: string[]
}
export const ALERT_DEFAULTS = { windowMinutes: 5, minRequests: 20, cooldownMinutes: 60 }
const ALERT_GROUPS = ['query', 'documents', 'mutations', 'assets', 'mcp', 'forms', 'routing', 'schema', 'admin', 'auth', 'other']

export type EffectiveAnalytics = Required<Omit<AnalyticsSettings, 'alerts'>> & { alerts: Required<AlertSettings> }
export const ANALYTICS_DEFAULTS: EffectiveAnalytics = { enabled: true, sampleRate: 1, retentionDays: 7, logParams: false, logReads: true, logAgents: true, slowQueryMs: 200, alerts: { rules: [], email: [], webhooks: [] } }

/** The settings in effect: defaults for what is not set, bounded by the instance's logging limits (TES-485). */
export function effectiveAnalytics(s: AnalyticsSettings | undefined | null, limits: LoggingLimits = LOGGING_LIMIT_DEFAULTS): EffectiveAnalytics {
  const a = s?.alerts
  const v = { ...ANALYTICS_DEFAULTS, ...withoutIp(s), alerts: { rules: a?.rules ?? [], email: a?.email ?? [], webhooks: a?.webhooks ?? [] } }
  return { ...v, retentionDays: Math.min(v.retentionDays, limits.analytics.maxRetentionDays), logParams: v.logParams && limits.analytics.logParams }
}

/** TES-823: an IP mode stored before is ignored: the request log keeps addresses as the client details policy says. */
export function withoutIp<T extends object>(s: T | null | undefined): Omit<T, 'ip'> {
  if (!s) return {} as Omit<T, 'ip'>
  const { ip: _dropped, ...rest } = s as T & { ip?: unknown }
  return rest
}

/** TES-485: 400 logging_limit_exceeded for a settings patch above the instance's logging limits. */
export function checkAnalyticsLimits(patch: AnalyticsSettings, limits: LoggingLimits) {
  if (patch.retentionDays !== undefined && patch.retentionDays > limits.analytics.maxRetentionDays) throw limitExceeded('analytics.retentionDays', `This server keeps the request log for at most ${limits.analytics.maxRetentionDays} days`, limits.analytics.maxRetentionDays)
  if (patch.logParams && !limits.analytics.logParams) throw limitExceeded('analytics.logParams', 'This server does not store GROQ parameter values', false)
}

const HINT = 'Example: { "enabled": true, "sampleRate": 1, "retentionDays": 7, "logParams": false, "logReads": true, "logAgents": true, "slowQueryMs": 200, "alerts": { "rules": [{ "id": "errors", "metric": "error_rate", "threshold": 0.05, "windowMinutes": 5 }], "email": ["ops@example.com"] } }. See docs/self-hosting/analytics.md'
const bad = (message: string) => new SepareError(400, 'invalid_analytics_settings', message, { hint: HINT })
const KEYS = Object.keys(ANALYTICS_DEFAULTS)

/** Validate `settings.analytics` (400 invalid_analytics_settings). `null` resets to the defaults. */
export function normalizeAnalyticsSettings(v: unknown): AnalyticsSettings {
  if (v === null || v === undefined) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw bad('settings.analytics must be an object')
  const o = v as Record<string, unknown>
  // TES-823: IP addresses follow the client details policy; a client that still sends ip learns where it went.
  if ('ip' in o) throw new SepareError(400, 'invalid_analytics_settings', 'settings.analytics.ip is not a setting: IP addresses follow the client details policy', { details: { field: 'ip' }, hint: 'PATCH /v1/projects/:pid/client-details { "ip": "truncated" | "hashed" | "none" } (MCP update_settings section clientDetails). See docs/guides/client-details.md' })
  const unknown = Object.keys(o).filter((k) => !KEYS.includes(k))
  if (unknown.length) throw bad(`Unknown settings.analytics field: ${unknown.join(', ')} (allowed: ${KEYS.join(', ')})`)
  const out: AnalyticsSettings = {}
  if (o.enabled !== undefined) { if (typeof o.enabled !== 'boolean') throw bad('settings.analytics.enabled must be true or false'); out.enabled = o.enabled }
  if (o.sampleRate !== undefined) {
    if (typeof o.sampleRate !== 'number' || !(o.sampleRate >= 0 && o.sampleRate <= 1)) throw bad('settings.analytics.sampleRate must be a number from 0 to 1 (1 = every request)')
    out.sampleRate = o.sampleRate
  }
  if (o.retentionDays !== undefined) {
    if (!Number.isInteger(o.retentionDays) || (o.retentionDays as number) < 1 || (o.retentionDays as number) > 90) throw bad('settings.analytics.retentionDays must be a whole number of days from 1 to 90')
    out.retentionDays = o.retentionDays as number
  }
  if (o.logParams !== undefined) { if (typeof o.logParams !== 'boolean') throw bad('settings.analytics.logParams must be true or false'); out.logParams = o.logParams }
  for (const k of ['logReads', 'logAgents'] as const) if (o[k] !== undefined) { if (typeof o[k] !== 'boolean') throw bad(`settings.analytics.${k} must be true or false`); out[k] = o[k] as boolean }
  if (o.slowQueryMs !== undefined) {
    if (typeof o.slowQueryMs !== 'number' || !(o.slowQueryMs >= 1 && o.slowQueryMs <= 60_000)) throw bad('settings.analytics.slowQueryMs must be a number of milliseconds from 1 to 60000')
    out.slowQueryMs = o.slowQueryMs
  }
  if (o.alerts !== undefined) out.alerts = normalizeAlerts(o.alerts)
  return out
}

const ALERT_KEYS = ['rules', 'email', 'webhooks']
const RULE_KEYS = ['id', 'metric', 'threshold', 'windowMinutes', 'minRequests', 'cooldownMinutes', 'group', 'dataset', 'label', 'enabled']
const intIn = (v: unknown, min: number, max: number) => Number.isInteger(v) && (v as number) >= min && (v as number) <= max

/** WS-A (TES-253): validate `settings.analytics.alerts` (400 invalid_analytics_settings). Webhook ids are checked by the route. */
function normalizeAlerts(v: unknown): AlertSettings {
  if (v === null) return {}
  if (typeof v !== 'object' || Array.isArray(v)) throw bad('settings.analytics.alerts must be an object: { rules, email, webhooks }')
  const o = v as Record<string, unknown>
  const unknown = Object.keys(o).filter((k) => !ALERT_KEYS.includes(k))
  if (unknown.length) throw bad(`Unknown settings.analytics.alerts field: ${unknown.join(', ')} (allowed: ${ALERT_KEYS.join(', ')})`)
  const out: AlertSettings = {}
  if (o.rules !== undefined) {
    if (!Array.isArray(o.rules) || o.rules.length > 20) throw bad('settings.analytics.alerts.rules must be a list of at most 20 rules')
    const ids = new Set<string>()
    out.rules = o.rules.map((r, i) => {
      const at = `settings.analytics.alerts.rules[${i}]`
      if (!r || typeof r !== 'object' || Array.isArray(r)) throw bad(`${at} must be an object`)
      const x = r as Record<string, unknown>
      const extra = Object.keys(x).filter((k) => !RULE_KEYS.includes(k))
      if (extra.length) throw bad(`Unknown field in ${at}: ${extra.join(', ')} (allowed: ${RULE_KEYS.join(', ')})`)
      if (typeof x.id !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(x.id)) throw bad(`${at}.id must be 1–40 characters of a-z, 0-9, _ and -`)
      if (ids.has(x.id)) throw bad(`${at}.id "${x.id}" is used twice`)
      ids.add(x.id)
      if (!ALERT_METRICS.includes(x.metric as AlertMetric)) throw bad(`${at}.metric must be one of ${ALERT_METRICS.join(', ')}`)
      const metric = x.metric as AlertMetric
      const t = x.threshold
      if (metric === 'error_rate' && !(typeof t === 'number' && t > 0 && t <= 1)) throw bad(`${at}.threshold is a share for error_rate: a number above 0 and at most 1 (0.05 = 5%)`)
      if (metric === 'p95' && !(typeof t === 'number' && t >= 1 && t <= 600_000)) throw bad(`${at}.threshold is milliseconds for p95: 1 to 600000`)
      if (metric === 'server_errors' && !intIn(t, 1, 1_000_000_000)) throw bad(`${at}.threshold is a count for server_errors: a whole number of at least 1`)
      const rule: AlertRule = { id: x.id, metric, threshold: t as number }
      if (x.windowMinutes !== undefined) { if (!intIn(x.windowMinutes, 1, 1440)) throw bad(`${at}.windowMinutes must be a whole number from 1 to 1440`); rule.windowMinutes = x.windowMinutes as number }
      if (x.minRequests !== undefined) { if (!intIn(x.minRequests, 0, 1_000_000)) throw bad(`${at}.minRequests must be a whole number from 0`); rule.minRequests = x.minRequests as number }
      if (x.cooldownMinutes !== undefined) { if (!intIn(x.cooldownMinutes, 0, 10080)) throw bad(`${at}.cooldownMinutes must be a whole number from 0 to 10080 (a week)`); rule.cooldownMinutes = x.cooldownMinutes as number }
      if (x.group !== undefined && x.group !== null && x.group !== '') { if (!ALERT_GROUPS.includes(x.group as string)) throw bad(`${at}.group must be one of ${ALERT_GROUPS.join(', ')}`); rule.group = x.group as string }
      if (x.dataset !== undefined && x.dataset !== null && x.dataset !== '') { if (typeof x.dataset !== 'string' || !DATASET_NAME.test(x.dataset)) throw bad(`${at}.dataset must be a dataset name`); rule.dataset = x.dataset }
      if (x.label !== undefined && x.label !== null && x.label !== '') { if (typeof x.label !== 'string' || x.label.length > 120 || /[\r\n]/.test(x.label)) throw bad(`${at}.label must be one line of at most 120 characters`); rule.label = x.label }
      if (x.enabled !== undefined) { if (typeof x.enabled !== 'boolean') throw bad(`${at}.enabled must be true or false`); rule.enabled = x.enabled }
      return rule
    })
  }
  if (o.email !== undefined) {
    if (!Array.isArray(o.email) || o.email.length > 10) throw bad('settings.analytics.alerts.email must be a list of at most 10 email addresses')
    for (const e of o.email) if (!isEmail(e)) throw bad(`settings.analytics.alerts.email: "${String(e)}" is not an email address`)
    out.email = [...new Set((o.email as string[]).map((e) => e.trim()))]
  }
  if (o.webhooks !== undefined) {
    if (!Array.isArray(o.webhooks) || o.webhooks.length > 5 || o.webhooks.some((w) => typeof w !== 'string' || !w)) throw bad('settings.analytics.alerts.webhooks must be a list of at most 5 webhook ids of this project')
    out.webhooks = [...new Set(o.webhooks as string[])]
  }
  return out
}

/**
 * Instance tuning (0.17: constants, not environment variables; tests may change them before the collector starts).
 * Whether analytics runs at all is the `analytics` module (src/modules.ts).
 */
export const ANALYTICS_TUNING = {
  /** Flush interval of the in-memory buffer, ms. */
  flushMs: 1000,
  /** Distinct counters (minute × project × dataset × caller × route) held between flushes. */
  maxBuffer: 50_000,
  /** Raw log rows written per project per second at most; rollups still count everything. */
  maxLogRate: 500,
  /** Minute rollups are kept this many days. */
  minuteDays: 30,
  /** Hour rollups (and query / MCP stats) are kept this many days (about 13 months). */
  hourDays: 400,
  /** WS-A (TES-255): per-minute route and query statistics are kept this many hours. */
  minuteStatsHours: 48,
  /** WS-A (TES-253): alert rules are evaluated at most this often, in ms. */
  alertMs: 30_000,
  /** How long the answer to "Erase analytics" waits for all of it to be gone; a larger erase goes on after it (ms). */
  eraseWaitMs: 15_000,
}

/** Instance settings (a copy, read on every collector start). */
export function instanceAnalytics() {
  return { enabled: true, ...ANALYTICS_TUNING }
}
export type InstanceAnalytics = ReturnType<typeof instanceAnalytics>
