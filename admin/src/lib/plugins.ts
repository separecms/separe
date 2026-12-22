// 0.18 (TES-323): the plugin catalog and the instance switches in the Studio (server: src/plugins/catalog.ts,
// src/server/routes/plugins.ts). Server admin › Modules & plugins reads GET /v1/plugins/catalog and writes PATCH /v1/instance/plugins.
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useAuth } from './auth'

/** A plugin that failed to load (GET /v1/plugins/catalog and /v1/projects/:pid/plugins, admins only). */
export interface PluginLoadError {
  source: string
  message: string
  code: 'plugin_load_failed' | 'plugin_incompatible' | 'plugin_manifest_invalid' | string
  name?: string
  hint?: string
  at: string
}

export interface PluginNetwork { outbound: boolean; hosts: string[]; optionHosts: string[]; /** 0.33: the project's own site URLs (Settings › Websites) */ siteHosts?: boolean; /** 0.21: what each host (or URL option) is for */ purposes?: Record<string, string> }
export interface PluginAuthor { name: string; url?: string; email?: string }

/** What a plugin adds. The catalog merges the manifest's `provides` (lists) with the runtime's (booleans for routes and MCP tools). */
export interface PluginProvides {
  hooks?: string[]
  includePrivate?: boolean
  routes?: boolean | string[]
  mcpTools?: boolean | string[]
  validators?: string[]
  schemaTypes?: string[]
  studio?: boolean
  sitemap?: boolean
  automationSteps?: string[]
  fieldTypes?: string[]
  skills?: string[]
}

export interface PluginPartEntry { name: string; title: string; description: string; defaultEnabled: boolean; instance: { enabled: boolean } }

export interface CatalogEntry {
  name: string
  title: string
  description: string
  version: string | null
  /** A lucide icon name from the plugin icon set, the path of a custom SVG icon ("./icon.svg"), or null. */
  icon: string | null
  /** 0.31: a custom icon, sanitized by the server, as a data:image/svg+xml URL (painted as a mask, never inlined). */
  iconUrl?: string | null
  category: string | null
  /** TES-518: extension (extends the system), widgets (adds dashboard widgets); a plugin may be both. */
  kinds?: ('extension' | 'widgets')[]
  author: PluginAuthor | null
  license: string | null
  keywords: string[]
  homepage: string | null
  docs: string | null
  /** `builtin:<name>`, `bundled:<name>`, a package, a path relative to the config, or `inline:<name>` (never absolute). */
  source: string
  /** 0.21: builtin, config (separe.config), admin (installed in Server admin › Modules & plugins) or bundled (ships, not installed). */
  origin?: 'builtin' | 'config' | 'admin' | 'bundled'
  sourceLabel?: string
  firstParty?: boolean
  install?: { installed: boolean; installable: boolean; uninstallable: boolean; reason: string | null; restartNeeded: string | null }
  tools?: { name: string; title: string; description: string | null }[]
  llm?: 'required' | 'optional' | null
  test?: { title: string; description: string | null } | null
  instanceOnlyOptions?: string[]
  readme?: boolean
  /** TES-419: the plugin ships a CHANGELOG.md (its entries are in the plugin's details). */
  changelog?: boolean
  /** 2026-11-17: its settings screens: instance pages (Server admin › Modules & plugins) and project pages (each project's Settings), shown while it is on. */
  settings?: PluginSettingsSummary[]
  builtin: boolean
  /** loaded: running; available: a bundled plugin that is not installed; error: failed to load. */
  status: 'loaded' | 'available' | 'error'
  apiVersion: number | null
  compatibility: Record<string, unknown> | null
  manifest: boolean
  permissions: string[]
  network: PluginNetwork
  extensionPoints: string[]
  provides: PluginProvides
  skills: string[]
  instance: { enabled: boolean; source: 'default' | 'instance' }
  /** TES-892: its parts with their own switch (`<plugin>.<part>`) and whether the server has each on. */
  parts?: PluginPartEntry[]
  /** Instance admins only. */
  projects?: { id: string; name: string; dataset?: string; enabled: boolean; source: string; organization?: { id: string; name: string } | null }[]
  enabledProjects?: number
  warnings: string[]
  error?: { code: string; message: string; hint?: string }
  health?: { calls: number; failures: number }
}

/** 2026-11-17: one settings screen of a plugin, as the catalog lists it. */
export interface PluginSettingsSummary { id: string; title: string; description: string | null; scope: 'instance' | 'project'; icon: string | null; component: boolean; generated: boolean }

export interface PluginCatalog {
  apiVersion: number
  version: number
  plugins: CatalogEntry[]
  loadErrors?: PluginLoadError[]
  /** 0.21: plugins unloaded without a clean cleanup; a restart finishes the job. */
  restartNeeded?: { name: string; reason: string }[]
}

export interface InstancePluginsView {
  stored: Record<string, boolean>
  plugins: { name: string; title: string; enabled: boolean; source: string }[]
  loadErrors: PluginLoadError[]
}

export const pluginCatalogKey = ['plugin-catalog'] as const

/** The plugin catalog (any signed-in person; instance admins also get projects and load errors). */
export function usePluginCatalog() {
  const { me } = useAuth()
  return useQuery({ queryKey: pluginCatalogKey, queryFn: () => api<PluginCatalog>('/v1/plugins/catalog'), enabled: !!me, staleTime: 30_000 })
}

/** Manifest permissions may be a list or a `{ read: 'content:read' }` map; the Studio shows a flat list. */
export function permissionList(p: unknown): string[] {
  const values = Array.isArray(p) ? p : p && typeof p === 'object' ? Object.values(p) : []
  return [...new Set(values.filter((x): x is string => typeof x === 'string'))]
}

/** Names from a `provides` entry that is either a list or a flag. */
export const listOf = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

// ------------------------------------------------------------------------------------------------ 0.21 (WS-W): Server admin › Modules & plugins › <plugin>

export interface SecretState { set: boolean; hint: string | null; updatedAt: string | null; source?: 'instance' | 'config' | null }
export interface InstanceOptionsView {
  values: Record<string, unknown>
  secrets: Record<string, SecretState>
  defaults: Record<string, unknown>
  lockedByConfig: string[]
  instanceOnly: string[]
  projectOverridable: string[]
  problems: string[]
  updatedAt: string | null
  updatedBy: string | null
}
export interface LlmStatus { available: boolean; provider: string | null; model: string | null; source: 'stored' | 'default'; problem: { code: string; message: string; hint: string } | null; configurePath: string }
export interface HealthError { at: string; where: string; projectId?: string; message: string; count?: number }
/** TES-419: one version of a plugin's CHANGELOG.md ("Unreleased" for entries above the newest version). */
export interface PluginChangelogEntry { version: string; date: string | null; markdown: string }
export interface PluginChangelog { latest: string | null; intro: string; entries: PluginChangelogEntry[] }
export interface PluginDetails {
  plugin: CatalogEntry
  readme: string | null
  /** TES-419: newest first; null when the plugin ships no changelog. */
  changelog: PluginChangelog | null
  optionsSchema: import('./types').FieldDef[]
  options: InstanceOptionsView | null
  llm: LlmStatus | null
  installedAt: string | null
  installedBy: string | null
  health: { calls: number; failures: number; errors: HealthError[] } | null
  loadError: PluginLoadError | null
  loadedAt: string | null
  /** 2026-11-17: where its settings are (the pages live apart from this page). */
  settings?: PluginSettingsSummary[]
}
export interface PluginTestResult { ok: boolean; status: number; ms: number; project: { id: string; name: string }; title: string; summary: string; hint: string | null; result: unknown }

export const pluginDetailsKey = (name: string) => ['plugin-details', name] as const

/** GET /v1/instance/plugins/:name (instance admins). */
export function usePluginDetails(name: string) {
  return useQuery({ queryKey: pluginDetailsKey(name), queryFn: () => api<PluginDetails>(`/v1/instance/plugins/${encodeURIComponent(name)}`), staleTime: 10_000 })
}

/** The README of a plugin, for project admins (GET /v1/plugins/:name/readme; null when it ships none). */
export function usePluginReadme(name: string, enabled = true) {
  return useQuery({
    queryKey: ['plugin-readme', name], enabled, staleTime: 5 * 60_000,
    queryFn: () => api<{ markdown: string }>(`/v1/plugins/${encodeURIComponent(name)}/readme`).then((r) => r.markdown.replace(/^\uFEFF?#\s[^\n]*\n+/, '')).catch(() => null),
  })
}

export const instancePluginApi = {
  install: (name: string, dryRun = false) => api<{ installed: boolean; changed: boolean; plugin: CatalogEntry }>(`/v1/instance/plugins/${encodeURIComponent(name)}/install`, { method: 'POST', body: { dryRun } }),
  uninstall: (name: string, force = false) => api<{ uninstalled: boolean; clean: boolean; restartRecommended: boolean; reasons: string[] }>(`/v1/instance/plugins/${encodeURIComponent(name)}/uninstall`, { method: 'POST', body: { force } }),
  setEnabled: (name: string, on: boolean) => api<InstancePluginsView>('/v1/instance/plugins', { method: 'PATCH', body: { plugins: { [name]: on } } }),
  test: (name: string, project?: string) => api<PluginTestResult>(`/v1/instance/plugins/${encodeURIComponent(name)}/test`, { method: 'POST', body: project ? { project } : {} }),
}

/** Plain-language meaning of each permission a plugin may use. */
export const PERMISSION_TEXT: Record<string, string> = {
  'content:read': 'Read content, including drafts',
  'content:write': 'Create and change drafts',
  'content:create': 'Create new documents',
  'content:private-fields': 'Read and write private fields and form submissions', // TES-858, TES-865
  'content:publish': 'Publish, unpublish and delete documents',
  'assets:write': 'Upload and change media',
  'schema:write': 'Change the content model',
  admin: 'Change project settings, members and tokens',
  'analytics:read': 'Read traffic analytics',
  'firewall:write': 'Change firewall rules',
  'automations:read': 'See automations and their runs',
  'automations:write': 'Create and change automations',
  'automations:run': 'Run automations',
  'email:read': 'Read the email log',
  'email:manage': 'Change email settings and send email',
  'files:manage': 'Manage comment attachments, form uploads and other files outside the library', // TES-587
  'dictionary:register': 'Add words to the shared dictionary',
}

/** What a Studio slot means for an editor. */
export const STUDIO_SLOT_TEXT: Record<string, string> = {
  documentPanels: 'A panel beside documents in the editor',
  tools: 'A page of its own in the Studio menu',
  fieldTypes: 'A custom input for fields',
  fieldComponents: 'Custom inputs for fields',
  documentActions: 'Actions in the document menu',
  dashboardWidgets: 'Widgets for the dashboards',
  assistActions: 'Actions in the ✨ AI menu of fields and documents',
  portableTextBlocks: 'Previews of its blocks in rich text, and entries in the insert menu',
  arrayItemPreviews: 'Previews of its sections in page builders and lists',
  mediaActions: 'Buttons in the media library',
  assetPanels: 'A section on the details of a media file',
  assetAiActions: 'AI actions in the ✨ menus of a media file',
  assetSources: 'A tab in the image and file picker',
  documentBadges: 'A badge next to the document title',
  documentViews: 'A full-width tab next to the editor form',
  stylesheets: 'Its own styles in the Studio',
}
