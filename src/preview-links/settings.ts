// TES-561: the project's preview link settings (project.settings.previewLinks; Settings › Preview links,
// PATCH /v1/projects/:pid/preview-links/settings, MCP update_settings { section: "previewLinks" }).
//
//   share              who may create links (TES-888): "nobody" (no new links, and existing ones do not open), "editors"
//                      (default: everyone with the preview:share permission, which editors, developers and admins have)
//                      or "admins" (only project admins)
//   defaultExpiryDays  how long a new link is valid when its creator names no expiry (default 7)
//   maxExpiryDays      the longest a link may be valid, counted from the moment it is made or changed (default 30, at most 365)
//   releases           whether a content release can be shared, next to single documents (default true)
//   retentionDays      days an expired or revoked link stays in the lists before it is deleted (default 30)
//
// Each key is optional in the stored value: a key left out follows its default. The default expiry never exceeds the
// maximum: a maximum below the stored default lowers the default in effect.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'

export const PREVIEW_SHARE = ['nobody', 'editors', 'admins'] as const
export type PreviewShare = (typeof PREVIEW_SHARE)[number]
export interface PreviewLinkSettings { share?: PreviewShare; defaultExpiryDays?: number; maxExpiryDays?: number; releases?: boolean; retentionDays?: number }
export interface EffectivePreviewLinkSettings { share: PreviewShare; defaultExpiryDays: number; maxExpiryDays: number; releases: boolean; retentionDays: number }

export const PREVIEW_LINK_DEFAULTS: EffectivePreviewLinkSettings = { share: 'editors', defaultExpiryDays: 7, maxExpiryDays: 30, releases: true, retentionDays: 30 }
/** The bounds of each number: no link is valid for more than a year. */
export const PREVIEW_LINK_RANGES = { defaultExpiryDays: [1, 365], maxExpiryDays: [1, 365], retentionDays: [1, 365] } as const
const KEYS = ['share', 'defaultExpiryDays', 'maxExpiryDays', 'releases', 'retentionDays'] as const
type NumberKey = keyof typeof PREVIEW_LINK_RANGES

const HINT = 'Send { "share": "nobody" | "editors" | "admins", "defaultExpiryDays": 1–365, "maxExpiryDays": 1–365, "releases": true | false, "retentionDays": 1–365 }; null takes the default again. ' +
  'defaultExpiryDays cannot exceed maxExpiryDays. See docs/guides/preview-links.md#settings'
const invalid = (message: string, details?: unknown) => new SepareError(400, 'invalid_preview_link_settings', message, { details, hint: HINT })

const inRange = (k: NumberKey, v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= PREVIEW_LINK_RANGES[k][0] && v <= PREVIEW_LINK_RANGES[k][1]

/** A stored value as settings (unknown or malformed keys are dropped: a hand-edited row never breaks a request). */
export function readPreviewLinkSettings(v: unknown): PreviewLinkSettings {
  if (!isObj(v)) return {}
  const out: PreviewLinkSettings = {}
  for (const k of ['defaultExpiryDays', 'maxExpiryDays', 'retentionDays'] as const) if (inRange(k, v[k])) out[k] = v[k] as number
  if (typeof v.releases === 'boolean') out.releases = v.releases
  if (PREVIEW_SHARE.includes(v.share as PreviewShare)) out.share = v.share as PreviewShare
  return out
}

/** The settings in effect: the stored values over the defaults, the default expiry within the maximum. */
export function effectivePreviewLinkSettings(stored: PreviewLinkSettings): EffectivePreviewLinkSettings {
  const s = { ...PREVIEW_LINK_DEFAULTS, ...stored }
  return { ...s, defaultExpiryDays: Math.min(s.defaultExpiryDays, s.maxExpiryDays) }
}

/** Apply a change (`{ key: value | null }`, null removes the stored value) to the stored settings (400 invalid_preview_link_settings). */
export function mergePreviewLinkSettings(current: PreviewLinkSettings, change: unknown): PreviewLinkSettings {
  if (!isObj(change)) throw invalid('Preview link settings must be an object')
  const unknown = Object.keys(change).filter((k) => !(KEYS as readonly string[]).includes(k))
  if (unknown.length) throw invalid(`Unknown preview link setting: ${unknown.join(', ')} (settings: ${KEYS.join(', ')})`, { allowed: [...KEYS] })
  const next: Record<string, unknown> = { ...current }
  for (const [k, v] of Object.entries(change)) {
    if (v === null) { delete next[k]; continue }
    if (k === 'releases') { if (typeof v !== 'boolean') throw invalid('releases must be true or false', { field: k }) }
    else if (k === 'share') { if (!PREVIEW_SHARE.includes(v as PreviewShare)) throw invalid('share must be "nobody", "editors" or "admins"', { field: k, allowed: [...PREVIEW_SHARE] }) }
    else if (!inRange(k as NumberKey, v)) { const [min, max] = PREVIEW_LINK_RANGES[k as NumberKey]; throw invalid(`${k} must be a whole number from ${min} to ${max}`, { field: k, min, max }) }
    next[k] = v
  }
  const out = readPreviewLinkSettings(next)
  // Only a default the caller stored is checked: an untouched default follows a lower maximum (effectivePreviewLinkSettings).
  if (out.defaultExpiryDays !== undefined && out.defaultExpiryDays > (out.maxExpiryDays ?? PREVIEW_LINK_DEFAULTS.maxExpiryDays)) {
    throw invalid(`defaultExpiryDays (${out.defaultExpiryDays}) cannot exceed maxExpiryDays (${out.maxExpiryDays ?? PREVIEW_LINK_DEFAULTS.maxExpiryDays})`, { field: 'defaultExpiryDays', max: out.maxExpiryDays ?? PREVIEW_LINK_DEFAULTS.maxExpiryDays })
  }
  return out
}

export const projectPreviewLinkSettings = (app: App, projectId: string): PreviewLinkSettings =>
  readPreviewLinkSettings((app.admin.project(projectId)?.settings as Record<string, unknown> | undefined)?.previewLinks)

export function setProjectPreviewLinkSettings(app: App, projectId: string, s: PreviewLinkSettings) {
  app.admin.updateProject(projectId, { settings: { previewLinks: Object.keys(s).length ? s : null } as never })
}

/** The settings in effect in a project. */
export const previewLinkSettings = (app: App, projectId: string): EffectivePreviewLinkSettings => effectivePreviewLinkSettings(projectPreviewLinkSettings(app, projectId))
