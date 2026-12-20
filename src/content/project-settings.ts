// WS-S (TES-240, audit R-05): one validator for project settings, used by `PATCH /v1/projects/:pid` and by every
// path that writes settings from a file (archive import, snapshot restore), so a crafted archive cannot store
// settings the API would refuse.
import { storedBrand } from '../branding/brand.ts' // TES-830
import { normalizeCacheSettings } from '../cache/settings.ts' // WS-M
import { normalizeAnalyticsSettings } from '../analytics/settings.ts' // WS-N
import { applyLanguagePatch } from './i18n.ts' // WS-C
import { normalizeHistorySettings } from './retention.ts' // WS-R (TES-014)
import { badRequest, SepareError } from '../lib/errors.ts'
import { isObj, UNSAFE_KEYS } from '../lib/json.ts'
import type { ProjectSettings } from '../store/types.ts'
import { checkPreviewSettings } from '../preview/preview.ts' // TES-009
import { checkModuleSettings, withoutFormerModules } from '../modules.ts' // 0.17 (WS-C)
import { normalizeMediaSettings } from '../media/settings.ts' // QQ
import { normalizeActivitySettings } from '../activity/settings.ts' // 0.34 (TES-365)
import { checkMapSettings } from '../maps/settings.ts' // TES-385
import { normalizeFeedSettings } from '../feeds/config.ts' // 0.99 (TES-557)
import { checkStoredDashboard } from '../dashboards/definition.ts' // TES-725
import { normalizeTypeLocks } from './type-lock.ts' // TES-684
import { checkMemberSettings } from '../identity/member-view.ts' // TES-865

/**
 * Validate and normalize a settings patch against the current settings: cache (400 invalid_cache_settings),
 * analytics (400 invalid_analytics_settings), media (400 invalid_media_settings), history (400 invalid_history_settings), map (400 invalid_map_settings), members (400 invalid_member_settings), feeds (400 invalid_feed_settings), sites and i18n (422 invalid_settings).
 * The API writes languages with their own route (PATCH …/i18n, `updateI18n`); here `i18n` comes from an archive or a snapshot.
 * `settings.firewall` is not handled here (it has its own store and lockout check); callers remove it first.
 * Returns the patch to store and whether sites or languages changed (documents need revalidation).
 */
export function prepareSettingsPatch(prev: ProjectSettings, settings: Partial<ProjectSettings> | undefined): { patch: Partial<ProjectSettings> | undefined; changed: boolean } {
  if (settings === undefined || settings === null) return { patch: undefined, changed: false }
  if (!isObj(settings)) throw badRequest('settings must be an object')
  const s: Record<string, unknown> = withoutFormerModules({ ...settings }) // TES-888: a file from before the former modules left
  // TES-551: the house rules are instructions now (src/ai/instructions/); a client that still sends them learns where.
  if ('agentInstructions' in s) {
    throw new SepareError(400, 'bad_request', 'settings.agentInstructions is not a setting any more: house rules are instructions', {
      hint: 'POST /v1/projects/<project>/ai/instructions { "slug": "house-rules", "title": "House rules", "body": "…" } (a person in the Studio: Settings › AI › Instructions); every AI surface and MCP agent gets them',
    })
  }
  if ('cache' in s) s.cache = normalizeCacheSettings(s.cache)
  if ('analytics' in s) s.analytics = normalizeAnalyticsSettings(s.analytics)
  if ('media' in s && s.media !== null) s.media = normalizeMediaSettings(s.media) // QQ: 400 invalid_media_settings
  if ('history' in s) s.history = normalizeHistorySettings(s.history) // WS-R (TES-014): 400 invalid_history_settings
  if ('activity' in s) s.activity = normalizeActivitySettings(s.activity) // 0.34 (TES-365): 400 invalid_activity_settings
  if ('preview' in s) s.preview = checkPreviewSettings(s.preview) // TES-009: URL template, secret, extra preview origins
  if ('modules' in s && s.modules !== null) s.modules = checkModuleSettings(s.modules) // 0.17: per-project module off-switches
  if ('map' in s) s.map = checkMapSettings(s.map) // TES-385: 400 invalid_map_settings
  if ('feeds' in s) s.feeds = normalizeFeedSettings(s.feeds) // 0.99 (TES-557): 400 invalid_feed_settings (the shape; the feeds route also checks the schema)
  if ('dashboard' in s) s.dashboard = checkStoredDashboard(s.dashboard) // TES-725: an archive's or snapshot's dashboard definition (400 invalid_dashboard); the API has its own route
  if ('brand' in s && s.brand !== null) { const b = storedBrand(s.brand); s.brand = Object.keys(b).length ? b : null } // TES-830: the checked shape (the routes decide what may change)
  if ('typeLocks' in s) s.typeLocks = normalizeTypeLocks(s.typeLocks) // TES-684: from a snapshot or an archive (the API changes them on their own route)
  if ('members' in s) s.members = checkMemberSettings(s.members) // TES-865: 400 invalid_member_settings
  return applyLanguagePatch(prev, s as Partial<ProjectSettings>)
}

// ---------------------------------------------------------------------------------------------------------- TES-016

/** Top-level keys every project needs; PATCH cannot clear them with null. */
const REQUIRED_KEYS = ['defaultDataset', 'i18n']

/** Deep-merge `patch` into `prev`: objects merge key by key, `null` removes a key, arrays and scalars replace. */
function deepMergeValue(prev: unknown, patch: unknown, depth = 0): unknown {
  if (!isObj(patch)) return patch
  // WS-Y: a body nested thousands of levels deep must give a 400, not a stack overflow (500).
  if (depth > 32) throw new SepareError(400, 'bad_request', 'settings are nested too deeply (max 32 levels)')
  const out: Record<string, unknown> = isObj(prev) ? { ...prev } : {}
  for (const [k, v] of Object.entries(patch)) {
    if (UNSAFE_KEYS.has(k)) continue
    if (v === null) delete out[k]
    else if (isObj(v)) out[k] = deepMergeValue(out[k], v, depth + 1)
    else out[k] = v
  }
  return out
}

/**
 * TES-016: `PATCH /v1/projects/:pid` settings are deep-merged into the current settings. Nested objects merge key by
 * key, an explicit `null` clears a key (at any depth), arrays replace. Returns a top-level patch for the settings
 * pipeline: each touched key carries its fully merged value, or `null` when it was cleared (the store drops it).
 */
export function deepMergeSettingsPatch(prev: ProjectSettings, settings: unknown): Partial<ProjectSettings> | undefined {
  if (settings === undefined || settings === null) return undefined
  if (!isObj(settings)) throw badRequest('settings must be an object')
  const out: Record<string, unknown> = {}
  for (const [k, v] of Object.entries(settings)) {
    if (UNSAFE_KEYS.has(k)) continue
    if (v === null && REQUIRED_KEYS.includes(k)) {
      throw new SepareError(400, 'bad_request', `settings.${k} cannot be cleared`, { details: { key: k }, hint: `Send a new value for settings.${k}, or null for one of its nested keys` })
    }
    out[k] = v === null ? null : isObj(v) ? deepMergeValue((prev as unknown as Record<string, unknown>)[k], v) : v
  }
  return out as Partial<ProjectSettings>
}

/** An environment reference ("env:NAME") anywhere in settings. */
const ENV_VALUE = /^env:[A-Za-z_][A-Za-z0-9_]*$/

/**
 * Review of 0.76: the env: references in `next` that `prev` does not have at the same place. Only instance admins may
 * add or change them (a project's settings send their values to URLs the project chooses).
 */
export function addedEnvRefs(prev: unknown, next: unknown, path = 'settings'): string[] {
  if (typeof next === 'string') return ENV_VALUE.test(next) && prev !== next ? [path] : []
  if (Array.isArray(next)) return next.flatMap((v, i) => addedEnvRefs(Array.isArray(prev) ? prev[i] : undefined, v, `${path}[${i}]`))
  if (isObj(next)) return Object.entries(next).flatMap(([k, v]) => addedEnvRefs(isObj(prev) ? prev[k] : undefined, v, `${path}.${k}`))
  return []
}

/** The same settings without the env: references `prev` does not have (imports and restores never bring new ones). */
export function withoutAddedEnvRefs(prev: unknown, next: unknown): unknown {
  if (typeof next === 'string') return ENV_VALUE.test(next) && prev !== next ? undefined : next
  if (Array.isArray(next)) return next.map((v, i) => withoutAddedEnvRefs(Array.isArray(prev) ? prev[i] : undefined, v))
  if (isObj(next)) return Object.fromEntries(Object.entries(next).map(([k, v]) => [k, withoutAddedEnvRefs(isObj(prev) ? prev[k] : undefined, v)]).filter(([, v]) => v !== undefined))
  return next
}

export const envReferenceForbidden = (paths: string[]) => new SepareError(403, 'env_reference_forbidden', `Only an instance admin may set environment references (${paths.slice(0, 5).join(', ')})`, {
  details: { paths }, hint: 'Ask an instance admin to set them (they name variables of the server, whose values the project then sends out). Leave them as they are, or out of the change, to save the rest',
})

/** Is this principal an instance admin, signed in as themselves? */
export const isInstanceAdminPrincipal = (p: { kind: string; user?: { isInstanceAdmin?: boolean }; seeAs?: unknown; agent?: unknown }): boolean =>
  p.kind === 'user' && !!p.user?.isInstanceAdmin && !p.seeAs
