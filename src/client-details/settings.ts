// TES-700: the client details settings, at three levels (TES-888: the areas are the switches; there is no module).
//
//   instance      app.admin.settings key `clientDetails` (Server admin › Client details, PATCH /v1/instance/client-details)
//   organization  organization.settings.clientDetails      (PATCH /v1/organizations/:oid/client-details)
//   project       project.settings.clientDetails           (PATCH /v1/projects/:pid/client-details)
//
// One shape at every level, each key optional (nothing set: the level above decides):
//   forms          record the client of form submissions (off by default: the instance turns it on)
//   security       record the client of activity entries, sessions and token use (off by default: the instance turns it on)
//   ip             how the IP address is kept: "truncated" (default; the last IPv4 octet and the last 80 IPv6 bits
//                  dropped), "hashed" (a keyed hash: repeat senders match, the address cannot be read back) or "none"
//                  (not kept). The full address is never stored. TES-823: this is the server's one IP policy: the
//                  activity log, the analytics request log, sessions and token use keep addresses the same way
//                  (addressMode below), whether or not the areas record anything else.
//   retentionDays  days after which the details are deleted (1–3650, default 90)
//
// The rules, top down (like the module switch, src/lib/switches.ts):
//   - An area is on where the instance turns it on and no level below turns it off: the organization and the project
//     each can say false. Neither can turn on an area the instance keeps off.
//   - ip: the project's choice, else the organization's, else the instance's. The instance's value is the cap:
//     "hashed" there means hashed everywhere, and a level that asks for more is refused (400 invalid_client_details).
//   - retentionDays: the project's, else the organization's, else the instance's; the instance's value is the most any
//     level keeps (a longer one is refused when written and shortened when read).
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import type { IpMode } from '../lib/ip-privacy.ts'

export const CLIENT_IP_MODES = ['none', 'hashed', 'truncated'] as const
export type ClientIpMode = (typeof CLIENT_IP_MODES)[number]
export const CLIENT_AREAS = ['forms', 'security'] as const
export type ClientArea = (typeof CLIENT_AREAS)[number]
export type ClientLevel = 'instance' | 'organization' | 'project'

export interface ClientDetailsSettings { forms?: boolean; security?: boolean; ip?: ClientIpMode; retentionDays?: number }
export interface EffectiveClientDetails { forms: boolean; security: boolean; ip: ClientIpMode; retentionDays: number }

export const CLIENT_DETAILS_DEFAULTS: EffectiveClientDetails = { forms: false, security: false, ip: 'truncated', retentionDays: 90 }
export const RETENTION_RANGE = [1, 3650] as const
const RANK: Record<ClientIpMode, number> = { none: 0, hashed: 1, truncated: 2 }
const KEYS = ['forms', 'security', 'ip', 'retentionDays'] as const
const INSTANCE_KEY = 'clientDetails'

const HINT = 'Send { "forms": true | false, "security": true | false, "ip": "truncated" | "hashed" | "none", "retentionDays": 1–3650 }; null takes the level above again. ' +
  'The instance\'s ip and retentionDays are the most an organization or project may choose. See docs/guides/client-details.md'
const invalid = (message: string, details?: unknown) => new SepareError(400, 'invalid_client_details', message, { details, hint: HINT })

/** A stored value as settings (unknown or malformed keys are dropped: a hand-edited row never breaks a request). */
export function readClientDetails(v: unknown): ClientDetailsSettings {
  if (!isObj(v)) return {}
  const out: ClientDetailsSettings = {}
  if (typeof v.forms === 'boolean') out.forms = v.forms
  if (typeof v.security === 'boolean') out.security = v.security
  if (CLIENT_IP_MODES.includes(v.ip as ClientIpMode)) out.ip = v.ip as ClientIpMode
  if (typeof v.retentionDays === 'number' && Number.isInteger(v.retentionDays) && v.retentionDays >= RETENTION_RANGE[0] && v.retentionDays <= RETENTION_RANGE[1]) out.retentionDays = v.retentionDays
  return out
}

/**
 * Apply a change (`{ key: value | null }`, null removes the level's value) to a level's stored settings, validated
 * against the instance's cap (400 invalid_client_details). Returns the new stored settings.
 */
export function mergeClientDetails(current: ClientDetailsSettings, change: unknown, level: ClientLevel, cap: EffectiveClientDetails | null): ClientDetailsSettings {
  if (!isObj(change)) throw invalid('Client details settings must be an object')
  const unknown = Object.keys(change).filter((k) => !(KEYS as readonly string[]).includes(k))
  if (unknown.length) throw invalid(`Unknown client details setting: ${unknown.join(', ')} (settings: ${KEYS.join(', ')})`, { allowed: [...KEYS] })
  const next: Record<string, unknown> = { ...current }
  for (const [k, v] of Object.entries(change)) {
    if (v === null) { delete next[k]; continue }
    if ((k === 'forms' || k === 'security') && typeof v !== 'boolean') throw invalid(`${k} must be true or false`, { field: k })
    if (k === 'ip' && !CLIENT_IP_MODES.includes(v as ClientIpMode)) throw invalid(`ip must be "truncated", "hashed" or "none"; the full address is never stored`, { field: 'ip', allowed: [...CLIENT_IP_MODES] })
    if (k === 'retentionDays' && !(typeof v === 'number' && Number.isInteger(v) && v >= RETENTION_RANGE[0] && v <= RETENTION_RANGE[1])) throw invalid(`retentionDays must be a whole number from ${RETENTION_RANGE[0]} to ${RETENTION_RANGE[1]}`, { field: 'retentionDays' })
    next[k] = v
  }
  const out = readClientDetails(next)
  if (level !== 'instance' && cap) {
    // TES-888: an organization or a project turns an area off for itself; it cannot turn on one the server keeps off.
    for (const area of CLIENT_AREAS) if (change[area] === true && !cap[area]) throw invalid(`This server does not record the client of ${area === 'forms' ? 'form submissions' : 'activity, sessions and token use'}: an instance admin turns ${area} on in Server admin › Client details`, { field: area, max: false })
    if (out.ip && RANK[out.ip] > RANK[cap.ip]) throw invalid(`This server keeps IP addresses ${cap.ip} at most`, { field: 'ip', max: cap.ip })
    if (out.retentionDays && out.retentionDays > cap.retentionDays) throw invalid(`This server keeps client details for at most ${cap.retentionDays} days`, { field: 'retentionDays', max: cap.retentionDays })
  }
  return out
}

// ---------------------------------------------------------------------------------------------------------- levels

export const instanceClientDetails = (app: App): ClientDetailsSettings => readClientDetails(app.admin.settings.get(INSTANCE_KEY))
export function setInstanceClientDetails(app: App, s: ClientDetailsSettings) { app.admin.settings.set(INSTANCE_KEY, Object.keys(s).length ? s : null) }

export const organizationClientDetails = (app: App, organizationId: string | null | undefined): ClientDetailsSettings =>
  organizationId ? readClientDetails((app.identity?.orgs.get(organizationId)?.settings as Record<string, unknown> | undefined)?.clientDetails) : {}
export function setOrganizationClientDetails(app: App, organizationId: string, s: ClientDetailsSettings) {
  const org = app.identity.orgs.get(organizationId)
  if (!org) return
  const { clientDetails: _old, ...rest } = org.settings as Record<string, unknown>
  app.identity.orgs.update(organizationId, { settings: (Object.keys(s).length ? { ...rest, clientDetails: s } : rest) as never })
}

export const projectClientDetails = (app: App, projectId: string): ClientDetailsSettings =>
  readClientDetails((app.admin.project(projectId)?.settings as Record<string, unknown> | undefined)?.clientDetails)
export function setProjectClientDetails(app: App, projectId: string, s: ClientDetailsSettings) {
  app.admin.updateProject(projectId, { settings: { clientDetails: Object.keys(s).length ? s : null } as never })
}

/** The instance's settings in effect: its own values over the defaults. They cap every other level. */
export function instanceEffective(app: App, own: ClientDetailsSettings = instanceClientDetails(app)): EffectiveClientDetails {
  return { ...CLIENT_DETAILS_DEFAULTS, ...own }
}

/**
 * The settings in effect for an organization (`organizationId`) or a project (`projectId`), or the instance.
 * `instead` replaces what one level stored (a dry run of a change).
 */
export function effectiveClientDetails(app: App, scope: { projectId?: string | null; organizationId?: string | null } = {}, instead?: { level: ClientLevel; settings: ClientDetailsSettings }): EffectiveClientDetails {
  const pick = (level: ClientLevel, read: () => ClientDetailsSettings) => (instead?.level === level ? instead.settings : read())
  const inst = instanceEffective(app, pick('instance', () => instanceClientDetails(app)))
  const oid = scope.organizationId ?? (scope.projectId ? app.identity?.orgs.ofProject(scope.projectId) ?? null : null)
  const org = pick('organization', () => organizationClientDetails(app, oid))
  const proj = scope.projectId ? pick('project', () => projectClientDetails(app, scope.projectId!)) : {}
  const ip = proj.ip ?? org.ip ?? inst.ip
  return {
    forms: inst.forms && org.forms !== false && proj.forms !== false,
    security: inst.security && org.security !== false && proj.security !== false,
    ip: RANK[ip] > RANK[inst.ip] ? inst.ip : ip,
    retentionDays: Math.min(proj.retentionDays ?? org.retentionDays ?? inst.retentionDays, inst.retentionDays),
  }
}

/**
 * What to record for one area at a level, or null when nothing is: the area is off there. A project record asks with
 * `projectId`, an organization record with `organizationId`, an account or instance record with neither.
 */
export function clientDetailsFor(app: App, area: ClientArea, scope: { projectId?: string | null; organizationId?: string | null } = {}): EffectiveClientDetails | null {
  try {
    const s = effectiveClientDetails(app, scope)
    return s[area] ? s : null
  } catch { return null }
}

/**
 * TES-823: how an address is kept in the activity log, the analytics request log, sessions and token use at this
 * level: the client details policy (`ip`) in the words of src/lib/ip-privacy.ts. The one IP setting of the server.
 */
export function addressMode(app: App, scope: { projectId?: string | null; organizationId?: string | null } = {}): IpMode {
  const ip = effectiveClientDetails(app, scope).ip
  return ip === 'none' ? 'none' : ip === 'hashed' ? 'hash' : 'truncate'
}
