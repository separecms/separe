// TES-894: every key of a project's settings, described once: how a value is checked, whether the settings file carries it
// (src/setup/settings-file.ts) and which route changes it. An optional module describes its own keys in its definition
// (src/modules/). The agent tier of a section is in src/auth/agent-boundaries.ts, with every other boundary.
import { storedBrand } from '../branding/brand.ts'
import { normalizeCacheSettings } from '../cache/settings.ts'
import { normalizeHistorySettings } from './retention.ts'
import { normalizeTypeLocks } from './type-lock.ts'
import { checkPreviewSettings } from '../preview/preview.ts'
import { checkModuleSettings } from '../modules.ts'
import { normalizeMediaSettings } from '../media/settings.ts'
import { normalizeActivitySettings } from '../activity/settings.ts'
import { checkMapSettings } from '../maps/settings.ts'
import { checkStoredDashboard } from '../dashboards/definition.ts'
import { checkMemberSettings } from '../identity/member-view.ts'
import { checkContentSettings } from '../structure/pins.ts'

export interface SettingsKey {
  /** The top-level key of project.settings. */
  key: string
  /** Checks and normalizes a value, whoever writes it (400 when it is not valid). */
  normalize?(value: unknown): unknown
  /** null reaches the store as it is (it clears the key) instead of `normalize`. */
  keepsNull?: boolean
  /** The settings file carries it under "settings". */
  inFile?: boolean
  /** The settings file never carries it: where it is changed instead. */
  notInFile?: string
  /** It has a route of its own (validation, dry run, audit entry): PATCH /v1/projects/:pid refuses it with this hint. */
  ownRoute?: string
}

const keys: SettingsKey[] = []
/** Add keys (once per key; they are process-wide). */
export function registerSettingsKeys(list: readonly SettingsKey[]): void {
  for (const k of list) if (!keys.some((x) => x.key === k.key)) keys.push(k)
}
/** Every key. An empty list would let values through unchecked, so it is an error (an App registers them). */
export function settingsKeys(): readonly SettingsKey[] {
  if (!keys.length) throw new Error('No project settings keys are registered: create an App first')
  return keys
}
export const settingsKey = (key: string): SettingsKey | undefined => settingsKeys().find((k) => k.key === key)

export const coreSettingsKeys = (): SettingsKey[] => [
  { key: 'exposeSchema', inFile: true },
  { key: 'timeZone', inFile: true },
  // TES-009: URL template, secret, extra preview origins
  { key: 'preview',
    normalize: checkPreviewSettings,
    inFile: true },
  { key: 'sites',
    inFile: true,
    ownRoute: 'PUT /v1/projects/<project>/sites { "sites": [{ "id": "main", "name": "Main site", "url": "https://example.com" }], "dryRun": true } (the whole list; "force": true removes a site that is in use; MCP update_settings { section: "sites" })' },
  { key: 'i18n',
    inFile: true,
    ownRoute: 'PATCH /v1/projects/<project>/i18n { "i18n": { "languages": [{ "id": "en", "title": "English" }, { "id": "sk", "title": "Slovak" }], "defaultLanguage": "en", "fallbacks": { "sk": ["en"] } }, "dryRun": true } (MCP update_settings { section: "i18n" })' },
  { key: 'modules',
    normalize: checkModuleSettings,
    keepsNull: true,
    inFile: true,
    ownRoute: 'PATCH /v1/projects/<project>/modules { "modules": { "<module>": false } } (true turns it on where the server and the organization allow it, null takes the default again; MCP update_settings { section: "modules" })' },
  // QQ: 400 invalid_media_settings
  { key: 'media',
    normalize: normalizeMediaSettings,
    keepsNull: true,
    inFile: true },
  // WS-M
  { key: 'cache',
    normalize: normalizeCacheSettings,
    inFile: true },
  { key: 'redirects', inFile: true },
  // TES-014: 400 invalid_history_settings; retention values are set on PATCH …/retention
  { key: 'history',
    normalize: normalizeHistorySettings,
    inFile: true },
  // TES-365: 400 invalid_activity_settings
  { key: 'activity',
    normalize: normalizeActivitySettings,
    inFile: true },
  // TES-385: 400 invalid_map_settings
  { key: 'map',
    normalize: checkMapSettings,
    inFile: true },
  // TES-865: 400 invalid_member_settings
  { key: 'members',
    normalize: checkMemberSettings,
    inFile: true },
  // TES-883: 400 invalid_content_settings
  { key: 'content',
    normalize: checkContentSettings,
    inFile: true },
  // TES-725: the definition an archive or snapshot brings (400 invalid_dashboard)
  { key: 'dashboard',
    normalize: checkStoredDashboard,
    ownRoute: 'PUT /v1/dashboards/project/<project>/definition { "sections": [{ "title"?: "…", "widgets": [{ "widget": "recently-edited", "width": 6 }] }], "dryRun": true } replaces the dashboard; DELETE …/definition returns to the default (MCP update_settings { section: "dashboard" })' },
  // TES-684
  { key: 'typeLocks',
    normalize: normalizeTypeLocks,
    notInFile: 'type locks are the project\'s state (who locked a type and when): PUT /v1/projects/<project>/type-locks/<type>; to lock a type in code, set options.locked: true in the schema',
    ownRoute: 'Lock or unlock a document type with PUT /v1/projects/<project>/type-locks/<type> { "locked": true | false, "until"?: "<ISO time>", "note"?: "…", "dryRun": true }; DELETE …/type-locks/<type> returns to the schema\'s options.locked (MCP set_type_locked)' },
  // TES-830: the checked shape; PATCH /v1/projects/:pid changes the name only
  { key: 'brand',
    keepsNull: true, normalize: (v) => { const b = storedBrand(v); return Object.keys(b).length ? b : null },
    notInFile: 'the brand is the project\'s identity, its images files of this server: PATCH /v1/projects/<project> { "settings": { "brand": { "name": … } } } and PUT /v1/projects/<project>/brand/<slot> (Studio only for agents)' },
  { key: 'defaultDataset',
    notInFile: 'the default dataset depends on the project\'s datasets: PATCH /v1/projects/<project>/datasets/<name> { "default": true }' },
  { key: 'plugins',
    notInFile: 'plugin options are the top-level "plugins" section of the file',
    ownRoute: 'Switch plugins with PATCH /v1/projects/<project>/plugins { "plugins": { "<plugin>": true | false } } (MCP update_settings { section: "plugins" }); change their options with PUT /v1/projects/<project>/plugins/<plugin>/settings/<page> { "values": { … } } (MCP update_plugin_settings)' },
  { key: 'schemaOwner',
    notInFile: 'the schema owner: PUT /v1/projects/<project>/schema/owner',
    ownRoute: 'PUT /v1/projects/<project>/schema/owner { "owner": "live" | "code", "dryRun": true } (CLI `separe api PUT schema/owner`, MCP set_schema_owner)' },
  { key: 'approvals',
    notInFile: 'approval rules have their own route: PUT /v1/projects/<project>/approval-rules (MCP update_settings section "approvals")',
    ownRoute: 'PUT /v1/projects/<project>/approval-rules { "rules": [{ "id": "two-for-publish", "actions": ["publish", "schema"], "count": 2 }], "remindAfterHours": 24, "dryRun": true } (the whole list; MCP update_settings { section: "approvals" })' },
  { key: 'clientDetails',
    ownRoute: 'PATCH /v1/projects/<project>/client-details { "forms"?: false, "security"?: false, "ip"?: "truncated" | "hashed" | "none" } (false turns an area off for the project, null takes the organization\'s or the server\'s value; MCP update_settings { section: "clientDetails" }); the days: PATCH /v1/projects/<project>/retention { "clientDetails": <days> }' },
  { key: 'previewLinks',
    ownRoute: 'PATCH /v1/projects/<project>/preview-links/settings { "share"?: "nobody" | "editors" | "admins", "defaultExpiryDays"?: 1–365, "maxExpiryDays"?: 1–365, "releases"?: true | false, "retentionDays"?: 1–365, "dryRun": true } (null takes the default again; MCP update_settings { section: "previewLinks" })' },
  { key: 'twoFactor',
    ownRoute: 'PATCH /v1/projects/<project>/two-factor { "required": true, "roles": ["admin", "editor"], "graceDays": 7, "dryRun": true } (MCP update_settings { section: "twoFactor" })' },
]
