// WS-W (TES-260): firewall settings (`project.settings.firewall` and the instance settings), defaults and validation.
import { SepareError } from '../lib/errors.ts'
import { FIREWALL_MODES, PRESETS, validateRule } from '../../sdk/firewall.js'
import type { FirewallRule, FirewallMode } from '../../sdk/firewall.js'

export type { FirewallRule, FirewallMode }

interface AutoBanSettings {
  enabled: boolean
  /** Responses with these statuses (anonymous requests only) count towards a ban. */
  statuses: number[]
  /** Counted responses within `windowSeconds` that trigger a ban. */
  threshold: number
  windowSeconds: number
  /** Ban length. */
  banSeconds: number
  /** Keep bans across restarts (stored in the database). */
  persist: boolean
}

export interface FirewallSettings {
  mode: FirewallMode
  /** Enabled preset ids (sdk/firewall-presets.js). */
  presets: string[]
  /** Custom rules, evaluated in order before the preset rules (allow rules first). */
  rules: FirewallRule[]
  autoBan: AutoBanSettings
  updatedAt?: string
  updatedBy?: string
}

const DEFAULT_AUTO_BAN: AutoBanSettings = { enabled: false, statuses: [401, 403, 429], threshold: 30, windowSeconds: 60, banSeconds: 600, persist: false }
export const DEFAULT_FIREWALL: FirewallSettings = { mode: 'off', presets: [], rules: [], autoBan: DEFAULT_AUTO_BAN }
const MAX_RULES = 200

const HINT = 'Example: { "mode": "monitor", "presets": ["ai-training"], "rules": [{ "id": "office", "action": "allow", "match": { "ip": ["203.0.113.0/24"] } }] }. See docs/self-hosting/firewall.md'

/** 400 invalid_firewall_settings with the failing paths in details.errors. */
const invalidSettings = (errors: { path: string; message: string }[]) =>
  new SepareError(400, 'invalid_firewall_settings', `Invalid firewall settings: ${errors[0].path} ${errors[0].message}${errors.length > 1 ? ` (and ${errors.length - 1} more)` : ''}`,
    { details: { errors: errors.slice(0, 50) }, hint: HINT })

/** Stored settings with defaults filled in (stored values were validated on write). */
export function withDefaults(m: Partial<FirewallSettings> | null | undefined): FirewallSettings {
  return { ...DEFAULT_FIREWALL, ...(m ?? {}), autoBan: { ...DEFAULT_AUTO_BAN, ...(m?.autoBan ?? {}) }, presets: m?.presets ?? [], rules: m?.rules ?? [] }
}

/**
 * Apply a PATCH to the current settings: `mode`, `presets` and `rules` replace, `autoBan` merges. Validates the result
 * and throws 400 invalid_firewall_settings (or firewall_geoip_unavailable) with a hint.
 */
export function applyFirewallPatch(current: FirewallSettings, patch: unknown, opts: { scope: 'instance' | 'project'; geoip: boolean }): FirewallSettings {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) throw invalidSettings([{ path: 'firewall', message: 'must be an object' }])
  const p = patch as Record<string, unknown>
  const errors: { path: string; message: string }[] = []
  const bad = (path: string, message: string) => errors.push({ path, message })
  // updatedAt / updatedBy are written by the server; a client sending the stored object back is fine.
  for (const k of Object.keys(p)) if (!['mode', 'presets', 'rules', 'autoBan', 'updatedAt', 'updatedBy'].includes(k)) bad(k, 'is not a firewall setting (mode, presets, rules, autoBan)')
  const next: FirewallSettings = { ...current, autoBan: { ...current.autoBan } }
  if (p.mode !== undefined) {
    if (!FIREWALL_MODES.includes(p.mode as FirewallMode)) bad('mode', `must be one of ${FIREWALL_MODES.join(', ')}`)
    else next.mode = p.mode as FirewallMode
  }
  if (p.presets !== undefined) {
    if (!Array.isArray(p.presets)) bad('presets', 'must be an array of preset ids')
    else {
      const ids = [...new Set(p.presets as unknown[])]
      ids.forEach((id, i) => {
        const preset = typeof id === 'string' ? (PRESETS as Record<string, { scopes: string[] }>)[id] : undefined
        if (!preset) bad(`presets[${i}]`, `is not a preset (${Object.keys(PRESETS).join(', ')})`)
        else if (!preset.scopes.includes(opts.scope)) bad(`presets[${i}]`, `"${id}" is only available at the ${preset.scopes.join(' and ')} level`)
      })
      next.presets = ids as string[]
    }
  }
  if (p.rules !== undefined) {
    if (!Array.isArray(p.rules)) bad('rules', 'must be an array of rules')
    else if (p.rules.length > MAX_RULES) bad('rules', `has more than ${MAX_RULES} rules; put long lists at your CDN or WAF`)
    else {
      const seen = new Set<string>()
      p.rules.forEach((r, i) => {
        for (const e of validateRule(r, `rules[${i}]`, { country: opts.geoip })) errors.push(e)
        const id = (r as FirewallRule)?.id
        if (typeof id === 'string') { if (seen.has(id)) bad(`rules[${i}].id`, `"${id}" is used twice`); seen.add(id) }
        if (opts.scope === 'instance' && (r as FirewallRule)?.layer && (r as FirewallRule).layer !== 'cms') bad(`rules[${i}].layer`, 'instance rules apply to the CMS only (website rules belong to a project)')
      })
      next.rules = (p.rules as FirewallRule[]).map(normalizeRule)
    }
  }
  if (p.autoBan !== undefined) {
    const a = p.autoBan as Record<string, unknown>
    if (!a || typeof a !== 'object' || Array.isArray(a)) bad('autoBan', 'must be an object')
    else {
      for (const k of Object.keys(a)) if (!['enabled', 'statuses', 'threshold', 'windowSeconds', 'banSeconds', 'persist'].includes(k)) bad(`autoBan.${k}`, 'is not an auto-ban setting (enabled, statuses, threshold, windowSeconds, banSeconds, persist)')
      const int = (k: 'threshold' | 'windowSeconds' | 'banSeconds', min: number, max: number) => {
        if (a[k] === undefined) return
        if (!Number.isInteger(a[k]) || (a[k] as number) < min || (a[k] as number) > max) bad(`autoBan.${k}`, `must be a whole number between ${min} and ${max}`)
        else next.autoBan[k] = a[k] as number
      }
      int('threshold', 3, 10_000); int('windowSeconds', 5, 3600); int('banSeconds', 30, 7 * 86_400)
      for (const k of ['enabled', 'persist'] as const) {
        if (a[k] === undefined) continue
        if (typeof a[k] !== 'boolean') bad(`autoBan.${k}`, 'must be true or false')
        else next.autoBan[k] = a[k] as boolean
      }
      if (a.statuses !== undefined) {
        if (!Array.isArray(a.statuses) || !a.statuses.length || a.statuses.some((s) => !Number.isInteger(s) || s < 400 || s > 499)) bad('autoBan.statuses', 'must be a non-empty array of 4xx status codes')
        else next.autoBan.statuses = [...new Set(a.statuses as number[])]
      }
    }
  }
  if (errors.length) {
    const geo = errors.find((e) => e.message.startsWith('needs GeoIP'))
    if (geo) throw new SepareError(400, 'firewall_geoip_unavailable', `${geo.path}: country matching needs a GeoIP database`, { details: { errors }, hint: 'Set SEPARE_GEOIP_DB to a local MaxMind GeoLite2/GeoIP2 Country .mmdb file and restart, or use the website layer (layer: "site"), which reads the platform country header' })
    throw invalidSettings(errors)
  }
  return next
}

function normalizeRule(r: FirewallRule): FirewallRule {
  const m = { ...r.match }
  if (m.method) m.method = [...new Set(m.method.map((x) => x.toUpperCase()))]
  if (m.country) m.country = [...new Set(m.country.map((x) => x.toUpperCase()))]
  if (m.ip) m.ip = [...new Set(m.ip.map((x) => x.trim()))]
  if (m.missingHeaders) m.missingHeaders = m.missingHeaders.map((x) => x.toLowerCase())
  const out: FirewallRule = { id: r.id, action: r.action, match: m }
  if (r.description) out.description = r.description
  if (r.enabled === false) out.enabled = false
  if (r.layer && r.layer !== 'cms') out.layer = r.layer
  if (r.rateLimit) out.rateLimit = { requests: r.rateLimit.requests, windowSeconds: r.rateLimit.windowSeconds, by: r.rateLimit.by ?? 'ip' }
  if (r.ban) out.ban = { hits: r.ban.hits, windowSeconds: r.ban.windowSeconds, banSeconds: r.ban.banSeconds } // TES-764
  return out
}
