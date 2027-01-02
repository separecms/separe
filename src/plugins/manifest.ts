// 0.18 (TES-323): plugin manifests (manifestVersion 1). A manifest is the listing a catalog or marketplace reads without
// running code: identity, compatibility, extension points, permissions, network hosts and the options schema.
//
// Where the runtime finds it (first hit wins):
//   1. `manifest` on the plugin definition (an object, or a URL / path of a JSON file),
//   2. `separe.manifest` in the nearest package.json above the plugin module,
//   3. `manifest.json` next to the plugin module.
// The compatibility block is checked before the plugin's code is imported (src/plugins/config.ts); the rest is checked
// against the definition at load (src/plugins/runtime.ts). Errors refuse the plugin; warnings are shown with it.
// Reference: docs/reference/plugin-catalog.md.
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { PERMISSIONS } from '../store/types.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { VERSION } from '../version.ts'
import { PLUGIN_API_VERSION, SUPPORTED_PLUGIN_API_VERSIONS } from '../../sdk/schema.js'
import { rangeProblem, satisfies } from '../lib/semver.ts'
import { checkOptionsSchema } from './options.ts'
import { checkAbout, checkFieldHints, checkSettings, type PluginAbout, type SettingsPage } from './settings.ts'
import { checkPartListing, type PartListing } from './parts.ts' // TES-892
import type { FieldDef } from '../schema/types.ts'

export const MANIFEST_VERSION = 1

export const PLUGIN_CATEGORIES = ['ai', 'seo', 'content', 'media', 'editing', 'integrations', 'automation', 'analytics', 'commerce', 'developer', 'localization', 'security', 'widgets', 'other'] as const

/** Extension points a manifest may list (server keys of definePlugin, and the Studio slots of defineStudioPlugin). */
export const EXTENSION_POINTS = [
  'options', 'schemaTypes', 'fieldTypes', 'validators', 'hooks', 'hooks.beforeWrite', 'hooks.onPublish', 'hooks.onAssetUpload', // TES-549
  'sitemap', 'routes', 'mcpTools', 'setup', 'automationSteps', 'skills', 'typeOptions', 'jobs', 'dashboardWidgets', // TES-518
  'fileSources', // TES-587
  'studio', 'studio.fieldComponents', 'studio.fieldTypes', 'studio.documentActions', 'studio.documentPanels', 'studio.tools', 'studio.dashboardWidgets', 'studio.stylesheets', 'studio.assistActions', 'studio.portableTextBlocks',
  'studio.mediaActions', 'studio.assetPanels', 'studio.assetSources', 'studio.documentBadges', 'studio.documentViews', // 0.30
  'studio.arrayItemPreviews', // 2026-11-22
  'studio.assetAiActions', // TES-837
] as const

const KNOWN_KEYS = new Set(['$schema', 'manifestVersion', 'name', 'version', 'title', 'description', 'author', 'license', 'keywords', 'icon', 'category', 'homepage', 'repository', 'docs',
  'builtin', 'defaultEnabled', 'firstParty', 'entry', 'studio', 'compatibility', 'extensionPoints', 'provides', 'network', 'permissions', 'options', 'screenshots',
  // 0.21 (WS-W): listing detail for Server admin › Modules & plugins › <plugin> (all optional)
  'tools', 'instanceOnlyOptions', 'llm', 'test',
  // 0.30 (TES-327): the plugins whose routes it calls (ctx.plugins.call)
  'calls',
  // 2026-11-17: settings screens (src/plugins/settings.ts) and what they say first
  'settings', 'about',
  // TES-892: parts with their own switch (src/plugins/parts.ts)
  'parts'])

export interface PluginManifest {
  manifestVersion: 1
  name: string
  version: string
  title: string
  description: string
  author?: string | { name: string; url?: string; email?: string }
  license?: string
  keywords?: string[]
  /** A lucide icon name ("Search") or a relative path to an SVG file in the plugin ("./icon.svg"). */
  icon?: string
  category?: string
  homepage?: string
  repository?: string
  docs?: string
  builtin?: boolean
  defaultEnabled?: boolean
  compatibility: { separe: string; pluginApi: number | number[]; node?: string }
  extensionPoints?: string[]
  provides?: Obj
  network?: { outbound?: boolean; hosts?: string[]; optionHosts?: string[]; /** 0.33: the hosts of the project's own site URLs (Settings › Websites) */ siteHosts?: boolean; /** TES-563: any public host, only while this boolean option is on */ anyHostWith?: string; note?: string; /** 0.21: what each host (or URL option) is for. */ purposes?: Record<string, string> }
  permissions?: string[] | Record<string, string>
  options?: FieldDef[]
  /** 0.21: human titles and descriptions of the MCP tools, by tool name (the catalog lists these instead of raw names). */
  tools?: Record<string, { title: string; description?: string }>
  /** 0.21: options only an instance admin sets (Server admin › Modules & plugins); projects cannot override them. */
  instanceOnlyOptions?: string[]
  /** 0.21: the plugin needs the server's LLM (Server admin › AI): required = does nothing without it, optional = some features. */
  llm?: 'required' | 'optional'
  /** 0.21: a read-only check Server admin › Modules & plugins offers as "Test": a GET route of the plugin under /plugins/<name>/:pid/…. */
  test?: { route: string; title?: string; description?: string }
  /** 0.30 (TES-327): the plugins whose routes this plugin calls with ctx.plugins.call; other calls are refused. */
  calls?: string[]
  /** 2026-11-17: the plugin's settings screens (Server admin › Plugin settings, each project's Settings); src/plugins/settings.ts. */
  settings?: SettingsPage[]
  /** 2026-11-17: what the settings screens say first (what the plugin does, where its results show, the guide). */
  about?: PluginAbout
  /** TES-892: the parts of the plugin that have their own switch (`<plugin>.<part>`); src/plugins/parts.ts. */
  parts?: PartListing[]
  [extra: string]: unknown
}

// 0.31 (TES-356): the form of `icon` (the file itself is read and sanitized at load, src/plugins/icon.ts; kept here
// so the client package can validate manifests without server code).
const LUCIDE_NAME = /^[A-Za-z][A-Za-z0-9-]{0,63}$/

/** Does an `icon` value name a file (rather than a lucide icon)? */
export const isIconPath = (v: string): boolean => /[\\/]/.test(v) || /\.svg$/i.test(v)

/**
 * The form of a manifest `icon` (no file access): an error for paths that are not a relative `.svg` file inside the
 * plugin (absolute, `..`, URLs), a warning for names that cannot be lucide icon names.
 */
export function iconFormProblem(v: string): { error?: string; warning?: string } {
  if (!isIconPath(v)) return LUCIDE_NAME.test(v) ? {} : { warning: `icon "${v}" is not a lucide icon name (e.g. "Search"); the default icon is shown` }
  const bad = { error: 'icon must be a lucide icon name ("Search") or a relative path to an .svg file inside the plugin ("./icon.svg")' }
  if (/^[a-z][a-z0-9+.-]*:/i.test(v) || v.startsWith('/') || v.includes('\\')) return bad
  if (!/\.svg$/i.test(v) || v.split('/').some((s) => s === '..')) return bad
  return {}
}

export interface ManifestCheck { errors: string[]; warnings: string[] }

const NAME = /^[a-z][a-z0-9-]{0,47}$/
/** 0.21: `GET /plugins/<name>/:pid/<path>` (the project comes from :pid). */
const TEST_ROUTE = /^GET \/plugins\/[a-z][a-z0-9-]{0,47}\/:pid(\/[A-Za-z0-9._~-]+)+$/
const SEMVER = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?(?:\+[0-9A-Za-z.-]+)?$/
/** `example.com`, `*.example.com` or `*` (any public host; the SSRF guard still applies). */
export const HOST_PATTERN = /^(\*|(\*\.)?[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+|localhost)$/

const toPath = (v: string | URL, base?: string) => (v instanceof URL ? fileURLToPath(v) : v.startsWith('file:') ? fileURLToPath(v) : resolve(base ?? process.cwd(), v))

/** Read a manifest JSON file; throws with the file name on bad JSON. */
export function readManifestFile(file: string): Obj {
  let raw: unknown
  try { raw = JSON.parse(readFileSync(file, 'utf8')) } catch (e) { throw new Error(`${file}: ${(e as Error).message}`) }
  if (!isObj(raw)) throw new Error(`${file}: a manifest must be a JSON object`)
  return raw
}

/** The manifest for a plugin module on disk (package.json `separe.manifest`, else `manifest.json` next to it), or null. */
export function findManifestFor(modulePath: string): { manifest: Obj; file: string } | null {
  let dir = dirname(modulePath)
  for (let i = 0; i < 4; i++) {
    const pkg = join(dir, 'package.json')
    if (existsSync(pkg)) {
      try {
        const j = JSON.parse(readFileSync(pkg, 'utf8')) as { separe?: { manifest?: unknown } }
        const rel = j?.separe?.manifest
        if (typeof rel === 'string') { const file = resolve(dir, rel); return { manifest: readManifestFile(file), file } }
      } catch (e) { if ((e as Error).message.includes('manifest')) throw e }
      break // the package root ends the search
    }
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  const local = join(dirname(modulePath), 'manifest.json')
  return existsSync(local) ? { manifest: readManifestFile(local), file: local } : null
}

/** The manifest a definition carries (`manifest: {...}` or a URL / path), or null. */
export function manifestFromDefinition(v: unknown, baseDir?: string): { manifest: Obj; file?: string } | null {
  if (v === undefined || v === null) return null
  if (isObj(v) && !(v instanceof URL)) return { manifest: v }
  if (typeof v === 'string' || v instanceof URL) { const file = toPath(v, baseDir); return { manifest: readManifestFile(file), file } }
  throw new Error('manifest must be an object or a URL of a JSON file')
}

const apiVersions = (v: unknown): number[] => (Array.isArray(v) ? v : [v]).filter((x): x is number => Number.isInteger(x))

/**
 * The compatibility block alone: the running Separe version, the plugin API and Node. Run before the plugin's code is
 * imported, so an incompatible plugin never executes. Returns the reasons it is incompatible (empty = compatible).
 */
export function compatibilityProblems(m: Obj, env: { separe?: string; node?: string } = {}): string[] {
  const out: string[] = []
  const c = m.compatibility
  if (!isObj(c)) return ['compatibility is required: { "separe": ">=0.18.0 <1.0.0", "pluginApi": 2 }']
  const separe = env.separe ?? VERSION
  const node = env.node ?? process.versions.node
  if (typeof c.separe !== 'string' || rangeProblem(c.separe)) out.push(`compatibility.separe ${rangeProblem(c.separe) ?? 'is required'}`)
  else if (!satisfies(separe, c.separe)) out.push(`needs Separe ${c.separe}; this server is ${separe}`)
  const apis = apiVersions(c.pluginApi)
  if (!apis.length) out.push('compatibility.pluginApi must be the plugin API version: 2')
  else if (!apis.some((a) => SUPPORTED_PLUGIN_API_VERSIONS.includes(a))) out.push(`needs plugin API ${apis.join(' or ')}; this server supports ${SUPPORTED_PLUGIN_API_VERSIONS.join(' and ')}`)
  if (c.node !== undefined) {
    if (typeof c.node !== 'string' || rangeProblem(c.node)) out.push(`compatibility.node ${rangeProblem(c.node) ?? 'must be a semver range'}`)
    else if (!satisfies(node, c.node)) out.push(`needs Node.js ${c.node}; this server runs ${node}`)
  }
  return out
}

/** Which extension points a definition uses (for the cross-check with `extensionPoints`). */
export function definitionExtensionPoints(def: Obj): string[] {
  const out: string[] = []
  for (const k of ['options', 'schemaTypes', 'fieldTypes', 'validators', 'sitemap', 'routes', 'mcpTools', 'setup', 'automationSteps', 'skills', 'typeOptions', 'jobs', 'dashboardWidgets', 'fileSources']) {
    const v = def[k]
    if (v === undefined || v === null || (Array.isArray(v) && !v.length) || (isObj(v) && !(v instanceof URL) && !Object.keys(v).length)) continue
    out.push(k)
  }
  if (isObj(def.hooks)) for (const h of Object.keys(def.hooks)) out.push(`hooks.${h}`)
  if (def.studio) out.push('studio')
  return out
}

/**
 * Validate a manifest (and, with `def`, its agreement with the plugin definition). Errors refuse the plugin at load;
 * warnings are listed with it in Server admin › Modules & plugins. `def` may be omitted (catalog listings of plugins not loaded).
 */
export function checkManifest(m: unknown, def?: Obj, env?: { separe?: string; node?: string }): ManifestCheck {
  const errors: string[] = []
  const warnings: string[] = []
  if (!isObj(m)) return { errors: ['the manifest must be a JSON object'], warnings }
  if (m.manifestVersion !== MANIFEST_VERSION) errors.push(`manifestVersion must be ${MANIFEST_VERSION}`)
  if (typeof m.name !== 'string' || !NAME.test(m.name)) errors.push(`name must match ${NAME} (lowercase, digits, "-")`)
  if (typeof m.version !== 'string' || !SEMVER.test(m.version)) errors.push('version must be semver, e.g. "1.0.0"')
  for (const k of ['title', 'description'] as const) if (typeof m[k] !== 'string' || !(m[k] as string).trim()) errors.push(`${k} is required`)
  if (typeof m.description === 'string' && m.description.length > 500) warnings.push('description is longer than 500 characters; catalogs cut it')
  // Listing data
  if (m.author !== undefined && typeof m.author !== 'string' && !(isObj(m.author) && typeof m.author.name === 'string')) errors.push('author must be a string or { name, url?, email? }')
  // 0.21: an author link is shown only when it is https (first-party plugins show a "First-party" badge instead).
  if (isObj(m.author) && m.author.url !== undefined && (typeof m.author.url !== 'string' || !/^https:\/\//.test(m.author.url))) warnings.push('author.url should be an https URL; it is not shown otherwise')
  if (m.keywords !== undefined && (!Array.isArray(m.keywords) || m.keywords.some((k) => typeof k !== 'string'))) errors.push('keywords must be an array of strings')
  for (const k of ['license', 'icon', 'homepage', 'repository', 'docs'] as const) if (m[k] !== undefined && typeof m[k] !== 'string') errors.push(`${k} must be a string`)
  for (const k of ['homepage', 'repository', 'docs'] as const) if (typeof m[k] === 'string' && !/^https?:\/\//.test(m[k] as string)) warnings.push(`${k} should be an http(s) URL`)
  // 0.31 (TES-356): a lucide name or a relative .svg path inside the plugin (the file itself is checked at load).
  if (typeof m.icon === 'string') { const p = iconFormProblem(m.icon); if (p.error) errors.push(p.error); if (p.warning) warnings.push(p.warning) }
  if (m.category !== undefined) {
    if (typeof m.category !== 'string') errors.push('category must be a string')
    else if (!(PLUGIN_CATEGORIES as readonly string[]).includes(m.category)) warnings.push(`category "${m.category}" is not one of ${PLUGIN_CATEGORIES.join(', ')}`)
  }
  for (const k of ['builtin', 'defaultEnabled', 'firstParty'] as const) if (m[k] !== undefined && typeof m[k] !== 'boolean') errors.push(`${k} must be true or false`)
  // Compatibility (also checked before import; repeated here for listings and inline plugins)
  errors.push(...compatibilityProblems(m, env))
  if (def && isObj(m.compatibility)) {
    const declared = apiVersions(m.compatibility.pluginApi)
    const api = Number(def.apiVersion ?? PLUGIN_API_VERSION)
    // definePlugin() fills in the newest apiVersion when a plugin does not set one, so a mismatch is only a hint.
    if (declared.length && !declared.includes(api)) warnings.push(`compatibility.pluginApi (${declared.join(', ')}) does not include the definition's apiVersion ${api}`)
  }
  // Extension points
  if (m.extensionPoints !== undefined) {
    if (!Array.isArray(m.extensionPoints) || m.extensionPoints.some((x) => typeof x !== 'string')) errors.push('extensionPoints must be an array of strings')
    else {
      const unknown = m.extensionPoints.filter((x) => !(EXTENSION_POINTS as readonly string[]).includes(x as string))
      if (unknown.length) warnings.push(`unknown extension point(s): ${unknown.join(', ')}`)
      if (def) {
        const listed = new Set(m.extensionPoints as string[])
        const has = (p: string) => listed.has(p) || (p.startsWith('hooks.') && listed.has('hooks')) || (p === 'studio' && [...listed].some((x) => x.startsWith('studio')))
        const missing = definitionExtensionPoints(def).filter((p) => !has(p))
        if (missing.length) warnings.push(`the plugin uses ${missing.join(', ')} but extensionPoints does not list ${missing.length > 1 ? 'them' : 'it'}`)
      }
    }
  }
  if (m.provides !== undefined && !isObj(m.provides)) errors.push('provides must be an object')
  // Network
  if (m.network !== undefined) {
    const n = m.network
    if (!isObj(n)) errors.push('network must be an object { outbound, hosts, optionHosts, siteHosts }')
    else {
      if (n.outbound !== undefined && typeof n.outbound !== 'boolean') errors.push('network.outbound must be true or false')
      if (n.siteHosts !== undefined && typeof n.siteHosts !== 'boolean') errors.push('network.siteHosts must be true or false')
      if (n.anyHostWith !== undefined && !(Array.isArray(m.options) && (m.options as { name?: unknown; type?: unknown; initialValue?: unknown }[]).some((o) => o?.name === n.anyHostWith && o.type === 'boolean' && o.initialValue !== true))) errors.push('network.anyHostWith must name a boolean option of the plugin that is off by default')
      if (n.hosts !== undefined) {
        if (!Array.isArray(n.hosts) || n.hosts.some((h) => typeof h !== 'string')) errors.push('network.hosts must be an array of host names')
        else {
          const bad = (n.hosts as string[]).filter((h) => !HOST_PATTERN.test(h))
          if (bad.length) errors.push(`network.hosts: ${bad.join(', ')} ${bad.length > 1 ? 'are not host names' : 'is not a host name'} ("api.example.com", "*.example.com" or "*")`)
          if ((n.hosts as string[]).includes('*')) warnings.push('network.hosts "*" lets the plugin call any public host')
        }
      }
      if (n.optionHosts !== undefined) {
        if (!Array.isArray(n.optionHosts) || n.optionHosts.some((h) => typeof h !== 'string')) errors.push('network.optionHosts must be an array of option names')
        else {
          const opts = (Array.isArray(m.options) ? m.options : Array.isArray(def?.options) ? def!.options : []) as FieldDef[]
          const names = new Set(opts.map((f) => f.name))
          const missing = (n.optionHosts as string[]).filter((h) => !names.has(h))
          if (missing.length) errors.push(`network.optionHosts names unknown option(s): ${missing.join(', ')}`)
        }
      }
      if (n.purposes !== undefined) {
        if (!isObj(n.purposes) || Object.values(n.purposes).some((v) => typeof v !== 'string' || !v.trim() || v.length > 200)) errors.push('network.purposes must map hosts (or URL option names) to a short text (up to 200 characters)')
        else {
          const known = new Set([...(Array.isArray(n.hosts) ? n.hosts as string[] : []), ...(Array.isArray(n.optionHosts) ? n.optionHosts as string[] : []), ...(n.siteHosts === true ? ['siteHosts'] : []), ...(typeof n.anyHostWith === 'string' ? [n.anyHostWith] : [])])
          const extra = Object.keys(n.purposes).filter((k) => !known.has(k))
          if (extra.length) warnings.push(`network.purposes names ${extra.join(', ')}, which ${extra.length > 1 ? 'are' : 'is'} not in network.hosts or network.optionHosts`)
        }
      }
      if (n.outbound === true && !(Array.isArray(n.hosts) && n.hosts.length) && !(Array.isArray(n.optionHosts) && n.optionHosts.length) && n.siteHosts !== true && !n.anyHostWith) warnings.push('network.outbound is true but no hosts are declared, so ctx.fetch refuses every URL')
    }
  }
  // Permissions
  if (m.permissions !== undefined) {
    const list = Array.isArray(m.permissions) ? m.permissions : isObj(m.permissions) ? Object.values(m.permissions) : null
    if (!list) errors.push('permissions must be a list of permissions or { purpose: permission }')
    else {
      const bad = list.filter((p) => typeof p !== 'string' || !(PERMISSIONS as readonly string[]).includes(p))
      if (bad.length) errors.push(`permissions: unknown permission(s) ${bad.map(String).join(', ')} (known: ${PERMISSIONS.join(', ')})`)
    }
  }
  // Options
  if (m.options !== undefined) {
    if (!Array.isArray(m.options)) errors.push('options must be an array of fields')
    else {
      const issues = checkOptionsSchema(m.options as FieldDef[])
      if (issues.length) errors.push(`invalid options schema: ${issues.slice(0, 3).join('; ')}`)
      if (def && Array.isArray(def.options) && JSON.stringify(def.options) !== JSON.stringify(m.options)) {
        warnings.push('the options schema differs from the plugin definition\'s options; the definition wins (take both from the manifest)')
      }
    }
  }
  // 0.21 (WS-W): listing detail
  if (m.tools !== undefined) {
    if (!isObj(m.tools) || Object.entries(m.tools).some(([k, v]) => !/^[a-z][a-z0-9_]{0,63}$/.test(k) || !isObj(v) || typeof v.title !== 'string' || !v.title.trim() || (v.description !== undefined && typeof v.description !== 'string'))) {
      errors.push('tools must map MCP tool names to { "title": "…", "description"?: "…" }')
    } else if (isObj(m.provides) && Array.isArray(m.provides.mcpTools)) {
      const listed = new Set(m.provides.mcpTools as string[])
      const extra = Object.keys(m.tools).filter((t) => !listed.has(t))
      if (extra.length) warnings.push(`tools describes ${extra.join(', ')}, which provides.mcpTools does not list`)
    }
  }
  if (m.instanceOnlyOptions !== undefined) {
    if (!Array.isArray(m.instanceOnlyOptions) || m.instanceOnlyOptions.some((x) => typeof x !== 'string')) errors.push('instanceOnlyOptions must be an array of option names')
    else {
      const opts = (Array.isArray(m.options) ? m.options : Array.isArray(def?.options) ? def!.options : []) as FieldDef[]
      const names = new Set(opts.map((f) => f.name))
      const missing = (m.instanceOnlyOptions as string[]).filter((x) => !names.has(x))
      if (missing.length) errors.push(`instanceOnlyOptions names unknown option(s): ${missing.join(', ')}`)
    }
  }
  errors.push(...checkPartListing(m.parts))
  if (m.llm !== undefined && m.llm !== 'required' && m.llm !== 'optional') errors.push('llm must be "required" or "optional"')
  if (m.test !== undefined) {
    const t = m.test
    if (!isObj(t) || typeof t.route !== 'string' || !TEST_ROUTE.test(t.route)) errors.push(`test.route must be a GET route of the plugin, e.g. "GET /plugins/${typeof m.name === 'string' ? m.name : '<name>'}/:pid/status"`)
    else if (typeof m.name === 'string' && !t.route.startsWith(`GET /plugins/${m.name}/`)) errors.push(`test.route must be under /plugins/${m.name}/`)
    if (isObj(t) && ((t.title !== undefined && typeof t.title !== 'string') || (t.description !== undefined && typeof t.description !== 'string'))) errors.push('test.title and test.description must be strings')
  }
  // 0.30 (TES-327): plugin-to-plugin calls
  if (m.calls !== undefined) {
    if (!Array.isArray(m.calls) || m.calls.some((x) => typeof x !== 'string' || !NAME.test(x) || x === m.name)) errors.push('calls must be a list of other plugins\' names, e.g. ["seo"]')
    else if (def && Array.isArray(def.calls) && JSON.stringify([...def.calls].sort()) !== JSON.stringify([...m.calls].sort())) warnings.push('calls differs from the plugin definition\'s calls; the definition wins (take both from the manifest)')
  }
  // 2026-11-17: settings screens. Field names are checked against the options schema (the definition's wins).
  if (m.settings !== undefined) {
    const opts = Array.isArray(def?.options) ? def!.options as FieldDef[] : Array.isArray(m.options) ? m.options as FieldDef[] : null
    const only = Array.isArray(m.instanceOnlyOptions) ? (m.instanceOnlyOptions as unknown[]).filter((x): x is string => typeof x === 'string') : []
    const r = checkSettings(m.settings, opts, only, Array.isArray(m.parts) ? (m.parts as { name?: unknown }[]).map((p) => String(p?.name)) : [])
    errors.push(...r.errors)
    warnings.push(...r.warnings)
    if (def && def.settings !== undefined && JSON.stringify(def.settings) !== JSON.stringify(m.settings)) warnings.push('settings differs from the plugin definition\'s settings; the definition wins (take both from the manifest)')
  }
  // 2026-11-17 (owner): what the settings screens say first, and the options' presentation hints (warnings only).
  if (m.about !== undefined) {
    const r = checkAbout(m.about)
    errors.push(...r.errors)
    warnings.push(...r.warnings)
  }
  warnings.push(...checkFieldHints((Array.isArray(def?.options) ? def!.options : Array.isArray(m.options) ? m.options : null) as FieldDef[] | null))
  // Identity vs definition
  if (def) {
    if (typeof m.name === 'string' && m.name !== def.name) errors.push(`name "${m.name}" does not match the plugin definition ("${String(def.name)}")`)
    if (typeof m.version === 'string' && m.version !== def.version) errors.push(`version ${m.version} does not match the plugin definition (${String(def.version)})`)
  }
  const extra = Object.keys(m).filter((k) => !KNOWN_KEYS.has(k) && !k.startsWith('x-'))
  if (extra.length) warnings.push(`unknown key(s) ${extra.join(', ')} (prefix plugin-specific listing data with "x-")`)
  return { errors, warnings }
}

/**
 * Hosts a plugin may call with ctx.fetch: manifest `network.hosts` plus the hosts of URL options in `optionHosts`,
 * and (0.33, `network.siteHosts`) the hosts of the project's own site URLs, passed as `siteUrls`. Any public host while the
 * option that `network.anyHostWith` names is on.
 */
export function allowedHosts(m: PluginManifest | null | undefined, options: Obj, siteUrls: unknown[] = []): string[] {
  const out = new Set<string>()
  if (m?.network?.anyHostWith && options[m.network.anyHostWith] === true) out.add('*')
  for (const h of m?.network?.hosts ?? []) out.add(h.toLowerCase())
  if (m?.network?.siteHosts === true) {
    for (const u of siteUrls) {
      if (typeof u !== 'string' || !u) continue
      try { out.add(new URL(u).hostname.toLowerCase()) } catch { /* not a URL */ }
    }
  }
  for (const k of m?.network?.optionHosts ?? []) {
    const v = options[k]
    if (typeof v !== 'string' || !v) continue
    try { out.add(new URL(v).hostname.toLowerCase()) } catch { /* not a URL: nothing allowed */ }
  }
  return [...out]
}

/** Is `host` allowed by a list of exact hosts, "*.suffix" wildcards and "*"? */
export function hostAllowed(host: string, allowed: string[]): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '')
  return allowed.some((a) => a === '*' || (a.startsWith('*.') ? h.endsWith(a.slice(1)) && h.length > a.length - 1 : h === a))
}
