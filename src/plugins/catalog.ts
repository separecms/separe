// 0.18 (TES-323): the plugin catalog. One entry per installed plugin (loaded, or failed to load), per built-in plugin
// the instance does not load and per bundled plugin an instance admin can install, built from the manifest: what a
// marketplace and Server admin › Modules & plugins show before anyone enables a plugin (title, icon, author, permissions, network hosts)
// and where it is on. Format: docs/reference/plugin-catalog.md.
// 0.21 (WS-W): where each plugin comes from (origin, sourceLabel; never an absolute path), whether Server admin › Modules & plugins can
// install or uninstall it, tool titles, host purposes, the LLM requirement and the "Test" check from the manifest.
import { existsSync } from 'node:fs'
import { basename, dirname, join, relative, isAbsolute, sep } from 'node:path'
import type { App } from '../server/context.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { BUILTIN_PLUGINS, BUILTIN_PREFIX, OPTIONAL_FIRST_PARTY, isBundledModule } from './builtin.ts'
import { PLUGIN_API_VERSION } from '../../sdk/schema.js'
import { findManifestFor, checkManifest, compatibilityProblems, type PluginManifest } from './manifest.ts'
import { instancePluginState, pluginState } from './enablement.ts'
import { readPluginStore } from './instance.ts'
import type { LoadedPlugin } from './runtime.ts'
import { pluginFolder, resolvePluginIcon } from './icon.ts'
import { settingsPagesOf, type ResolvedSettingsPage, type SettingsPage } from './settings.ts' // 2026-11-17
import type { FieldDef } from '../schema/types.ts'
import type { PartListing } from './parts.ts'

export const CATALOG_VERSION = 1

/** builtin: ships and loads by default; config: separe.config.*; admin: installed in Server admin › Modules & plugins; bundled: ships, not installed. */
export type CatalogOrigin = 'builtin' | 'config' | 'admin' | 'bundled'

export interface CatalogEntry {
  name: string
  title: string
  description: string
  version: string | null
  /** A lucide icon name, or the relative path of a custom SVG icon ("./icon.svg"). */
  icon: string | null
  /** 0.31 (TES-356): a custom icon, sanitized, as a `data:image/svg+xml;base64,…` URL (null for lucide names and refused files). */
  iconUrl: string | null
  category: string | null
  /** The author; `url` only when it is https. */
  author: { name: string; url?: string; email?: string } | null
  license: string | null
  keywords: string[]
  homepage: string | null
  docs: string | null
  /** Where the code comes from: `builtin:<name>`, `bundled:<name>`, a package name, a path relative to the config file, or `inline:<name>`. Never an absolute path. */
  source: string
  /** 0.21: builtin, config, admin (installed in Server admin › Modules & plugins) or bundled (ships with the server, not installed). */
  origin: CatalogOrigin
  /** 0.21: "Built in", "Bundled with Separe", "Installed in Server admin", "From separe.config". */
  sourceLabel: string
  /** 0.21: ships with Separe (manifest `firstParty`, or a built-in). */
  firstParty: boolean
  builtin: boolean
  /** loaded: running; available: not loaded (a bundled plugin that is not installed); error: failed to load. */
  status: 'loaded' | 'available' | 'error'
  /** 0.21: what Server admin › Modules & plugins can do: install a bundled plugin, uninstall one it installed. */
  install: { installed: boolean; installable: boolean; uninstallable: boolean; reason: string | null; restartNeeded: string | null }
  apiVersion: number | null
  compatibility: Obj | null
  /** Whether the plugin ships a manifest (plugins without one are listed from their definition). */
  manifest: boolean
  permissions: string[]
  network: { outbound: boolean; hosts: string[]; optionHosts: string[]; /** 0.33 */ siteHosts: boolean; /** The option that lets it call any public host while it is on. */ anyHostWith?: string; purposes: Record<string, string> }
  extensionPoints: string[]
  provides: Obj
  /** 0.21: MCP tools with their human titles (manifest `tools`), in the order `provides.mcpTools` lists them. */
  tools: { name: string; title: string; description: string | null }[]
  skills: string[]
  /** 0.21: the plugin needs the server LLM (Server admin › AI). */
  llm: 'required' | 'optional' | null
  /** 0.21: the read-only check Server admin › Modules & plugins offers (POST /v1/instance/plugins/:name/test). */
  test: { title: string; description: string | null } | null
  /** 0.21: options projects cannot override. */
  instanceOnlyOptions: string[]
  /** 0.21: the plugin ships a README (GET /v1/plugins/:name/readme). */
  readme: boolean
  /** TES-419: the plugin ships a CHANGELOG.md (GET /v1/plugins/:name/changelog). */
  changelog: boolean
  /** 2026-11-17: its settings screens (instance: Server admin › Plugin settings; project: each project's Settings), shown while it is on. */
  settings: SettingsSummary[]
  /** The instance switch (Server admin › Modules & plugins). A plugin that is not loaded (status available or error) has none to turn. */
  instance: { enabled: boolean; source: 'default' | 'instance' }
  /** TES-892: its parts with their own switch (`<plugin>.<part>`), and whether the instance has each on. */
  parts: { name: string; title: string; description: string; defaultEnabled: boolean; instance: { enabled: boolean } }[]
  /** Projects where the plugin is on (instance admins only). */
  projects?: { id: string; name: string; dataset: string; enabled: boolean; source: string; organization: { id: string; name: string } | null }[]
  enabledProjects?: number
  warnings: string[]
  error?: { code: string; message: string; hint?: string }
  health?: { calls: number; failures: number }
  /**
   * TES-518: what the plugin is for, by what it adds: `extension` (it extends the system: hooks, routes, tools, fields,
   * Studio panels, …) and `widgets` (it adds dashboard widgets, or its category is "widgets"). A plugin may be both.
   */
  kinds?: PluginKind[]
}

export type PluginKind = 'extension' | 'widgets'
const NOT_EXTENDING = new Set(['dashboardWidgets', 'studio.dashboardWidgets', 'options', 'skills', 'setup', 'studio'])
const some = (v: unknown) => (Array.isArray(v) ? v.length > 0 : isObj(v) ? Object.keys(v).length > 0 : v === true)

/** TES-518: the kinds of a plugin (Server admin › Modules & plugins filters by them). */
export function pluginKinds(e: Pick<CatalogEntry, 'category' | 'provides' | 'extensionPoints'>): PluginKind[] {
  const pr = isObj(e.provides) ? e.provides : {}
  const studio = isObj(pr.studio) ? pr.studio as Obj : {}
  const points = e.extensionPoints ?? []
  const widgets = e.category === 'widgets' || some(pr.dashboardWidgets) || some(studio.dashboardWidgets) || points.includes('dashboardWidgets') || points.includes('studio.dashboardWidgets')
  const extends_ = points.some((x) => !NOT_EXTENDING.has(x))
    || Object.entries(pr).some(([k, v]) => !['dashboardWidgets', 'skills', 'studio', 'includePrivate'].includes(k) && some(v))
    || Object.entries(studio).some(([k, v]) => k !== 'dashboardWidgets' && some(v))
  return [...(extends_ || !widgets ? ['extension' as const] : []), ...(widgets ? ['widgets' as const] : [])]
}

/** One settings screen as the catalog lists it. */
export interface SettingsSummary { id: string; title: string; description: string | null; scope: 'instance' | 'project'; icon: string | null; component: boolean; tool: string | null; generated: boolean; /** TES-892: the part it belongs to. */ part: string | string[] | null }
export const settingsSummary = (pages: ResolvedSettingsPage[]): SettingsSummary[] => pages.map((p) => ({
  id: p.id, title: p.title, description: p.description ?? null, scope: p.scope, icon: p.icon ?? null, component: !!p.component, tool: p.tool ?? null, generated: p.generated === true, part: p.part ?? null,
}))

const authorOf = (a: unknown): CatalogEntry['author'] => {
  const x = typeof a === 'string' ? { name: a } : isObj(a) && typeof a.name === 'string' ? { ...a } as NonNullable<CatalogEntry['author']> : null
  if (x && (typeof x.url !== 'string' || !/^https:\/\//.test(x.url))) delete x.url // 0.21: only https links are shown
  return x
}
const permsOf = (p: unknown): string[] => [...new Set((Array.isArray(p) ? p : isObj(p) ? Object.values(p) : []).filter((x): x is string => typeof x === 'string'))]
const str = (v: unknown) => (typeof v === 'string' && v ? v : null)
const strList = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : [])

/** The catalog fields a manifest alone gives (no running server); also the plugin index of a release (scripts/modules-index.mjs, TES-753). */
export function fromManifest(m: Partial<PluginManifest> | null, fallback: { name: string; title?: string; description?: string; version?: string | null }) {
  const purposes = isObj(m?.network?.purposes) ? Object.fromEntries(Object.entries(m!.network!.purposes!).filter(([, v]) => typeof v === 'string')) as Record<string, string> : {}
  const toolInfo = isObj(m?.tools) ? m!.tools! : {}
  const listed = isObj(m?.provides) ? strList((m!.provides as Obj).mcpTools) : []
  const names = [...new Set([...listed, ...Object.keys(toolInfo)])]
  const test = isObj(m?.test) && typeof m!.test!.route === 'string' ? { title: str(m!.test!.title) ?? 'Test', description: str(m!.test!.description) } : null
  return {
    name: fallback.name, title: str(m?.title) ?? fallback.title ?? fallback.name, description: str(m?.description) ?? fallback.description ?? '',
    version: str(m?.version) ?? fallback.version ?? null, icon: str(m?.icon), iconUrl: null as string | null, category: str(m?.category), author: authorOf(m?.author), license: str(m?.license),
    keywords: strList(m?.keywords), homepage: str(m?.homepage) ?? str(m?.repository), docs: str(m?.docs),
    compatibility: isObj(m?.compatibility) ? m!.compatibility as Obj : null, manifest: !!m, permissions: permsOf(m?.permissions),
    network: { outbound: m?.network?.outbound === true, hosts: m?.network?.hosts ?? [], optionHosts: m?.network?.optionHosts ?? [], siteHosts: m?.network?.siteHosts === true, ...(m?.network?.anyHostWith ? { anyHostWith: m.network.anyHostWith } : {}), purposes },
    extensionPoints: strList(m?.extensionPoints),
    tools: names.map((n) => ({ name: n, title: str(toolInfo[n]?.title) ?? toolTitle(n), description: str(toolInfo[n]?.description) })),
    llm: m?.llm === 'required' || m?.llm === 'optional' ? m.llm : null,
    parts: (Array.isArray(m?.parts) ? m!.parts as PartListing[] : []).map((p) => ({ name: p.name, title: p.title, description: p.description ?? '', defaultEnabled: p.defaultEnabled !== false, instance: { enabled: false } })),
    test, instanceOnlyOptions: strList(m?.instanceOnlyOptions), firstParty: m?.firstParty === true || m?.builtin === true,
    settings: settingsSummary(settingsPagesOf(Array.isArray(m?.settings) ? m!.settings as SettingsPage[] : undefined, Array.isArray(m?.options) ? m!.options as FieldDef[] : [], strList(m?.instanceOnlyOptions))),
  }
}

/** `seo_crawler_hits` → "Crawler hits" (a fallback for tools the manifest does not describe). */
const toolTitle = (n: string) => n.split('_').slice(1).join(' ').replace(/^./, (c) => c.toUpperCase()) || n

type PluginLocation = { name?: string; modulePath?: string; manifestFile?: string; manifest?: { firstParty?: unknown; [k: string]: unknown } | null } | { module: string }

/** 0.21: the plugin's README.md, next to its manifest or module (null when it has none). */
export const readmeFile = (lp: PluginLocation): string | null => pluginFile(lp, 'README.md')

/** TES-419: the plugin's CHANGELOG.md (Keep a Changelog), next to its manifest or module (null when it has none). */
export const changelogFile = (lp: PluginLocation): string | null => pluginFile(lp, 'CHANGELOG.md')

/** A file shipped in the plugin's folder (the manifest's folder, else the module's), or null. */
function pluginFile(lp: PluginLocation, fileName: string): string | null {
  const dirs = 'module' in lp ? [dirname(lp.module)] : [lp.manifestFile && dirname(lp.manifestFile), lp.modulePath && dirname(lp.modulePath)].filter((x): x is string => !!x)
  // A bundled plugin imported as an object in the config (no module path): its folder in plugins/.
  if (!('module' in lp) && !dirs.length && lp.manifest?.firstParty === true && lp.name) {
    const b = [...OPTIONAL_FIRST_PARTY, ...BUILTIN_PLUGINS].find((x) => x.name === lp.name)
    if (b) dirs.push(dirname(b.module))
  }
  for (const d of dirs) { const f = join(d, fileName); if (existsSync(f)) return f }
  return null
}

/** 0.21: a source without absolute paths: bundled plugins by name, config modules relative to the config file. */
export function publicSource(app: App, lp: Pick<LoadedPlugin, 'name' | 'source' | 'origin' | 'modulePath'>): string {
  if (lp.source.startsWith(BUILTIN_PREFIX) || lp.source.startsWith('inline:')) return lp.source
  if (lp.origin === 'admin' || isBundledModule(lp.modulePath)) return `bundled:${lp.name}`
  if (!isAbsolute(lp.source) && !lp.source.startsWith('file:')) return lp.source // a package name or a relative specifier
  const configDir = app.plugins.configFile ? dirname(app.plugins.configFile) : null
  const path = lp.modulePath ?? lp.source
  if (configDir && path.startsWith(configDir + sep)) return `./${relative(configDir, path).split(sep).join('/')}`
  return `…/${basename(dirname(path))}/${basename(path)}`
}

const LABEL: Record<CatalogOrigin, string> = { builtin: 'Built in', config: 'From separe.config', admin: 'Installed in Server admin', bundled: 'Bundled with Separe' }

function loadedEntry(app: App, lp: LoadedPlugin, withProjects: boolean): CatalogEntry {
  const rt = app.plugins
  const d = lp.def as unknown as Obj
  const inst = instancePluginState(app, lp.name)
  const base = fromManifest(lp.manifest, { name: lp.name, title: d.title as string | undefined, description: d.description as string | undefined, version: lp.version })
  const provides = rt.providesOf(lp) as unknown as Obj
  const projects = withProjects ? app.admin.listProjects().filter((p) => !p.archivedAt).map((p) => {
    const org = p.organizationId ? app.identity.orgs.get(p.organizationId) : undefined
    return { id: p.id, name: p.name, dataset: p.settings.defaultDataset ?? 'production', enabled: rt.isEnabled(p, lp.name), source: pluginState(app, lp.name, { projectId: p.id }).source, organization: org ? { id: org.id, name: org.name } : null }
  }) : undefined
  const origin: CatalogOrigin = lp.origin
  // A bundled plugin listed in the config by path or as an imported object (its manifest says first-party).
  const bundled = origin === 'builtin' || origin === 'admin' || isBundledModule(lp.modulePath) || (lp.manifest?.firstParty === true && OPTIONAL_FIRST_PARTY.some((b) => b.name === lp.name))
  const restart = rt.restartNeeded.find((x) => x.name === lp.name)?.reason ?? null
  return {
    ...base, icon: lp.icon.icon, iconUrl: lp.icon.iconUrl, firstParty: base.firstParty || (bundled && !!lp.manifest?.firstParty), version: lp.version, source: publicSource(app, lp), origin,
    sourceLabel: origin === 'config' && bundled ? 'Bundled with Separe · from separe.config' : LABEL[origin],
    builtin: lp.source.startsWith(BUILTIN_PREFIX), status: 'loaded', apiVersion: Number(d.apiVersion ?? PLUGIN_API_VERSION),
    install: {
      installed: true, installable: false, uninstallable: origin === 'admin',
      reason: origin === 'config' ? 'Installed by separe.config: remove the entry there and restart to uninstall it' : origin === 'builtin' ? 'Built in: it ships with the server; turn it off here instead' : null,
      restartNeeded: restart,
    },
    // The code is authoritative; the manifest adds detail where the code only says yes or no (MCP tool names, routes).
    provides: { ...provides, ...Object.fromEntries(Object.entries(isObj(lp.manifest?.provides) ? lp.manifest!.provides as Obj : {}).filter(([k, v]) => !(k in provides) || (typeof provides[k] === 'boolean' && provides[k] && (Array.isArray(v) || isObj(v))))) },
    skills: rt.skillsOf(lp).map((s) => s.name),
    readme: !!readmeFile(lp), changelog: !!changelogFile(lp), settings: settingsSummary(lp.settings),
    instance: { enabled: inst.enabled, source: inst.source as CatalogEntry['instance']['source'] },
    parts: lp.parts.map((p) => ({ name: p.name, title: p.title, description: p.description, defaultEnabled: p.enabledByDefault, instance: { enabled: instancePluginState(app, `${lp.name}.${p.name}`).enabled } })),
    ...(projects ? { projects, enabledProjects: projects.filter((p) => p.enabled).length } : {}),
    warnings: lp.warnings, health: { calls: lp.health.calls, failures: lp.health.failures },
  }
}

/** The catalog. `withProjects` (instance admins) adds where each plugin is on. */
export function pluginCatalog(app: App, opts: { withProjects?: boolean } = {}): { version: number; restartNeeded: { name: string; reason: string }[]; plugins: CatalogEntry[] } {
  const rt = app.plugins
  const out: CatalogEntry[] = [...rt.plugins.values()].map((lp) => loadedEntry(app, lp, !!opts.withProjects))
  const seen = new Set(out.map((e) => e.name))
  // 0.31 (TES-356): a custom icon of a plugin that is not loaded, resolved against its manifest file.
  const iconOf = (name: string, found: { manifest: Obj; file: string } | null, module: string) => {
    const r = resolvePluginIcon(found?.manifest.icon, pluginFolder(name, found?.file, module))
    return { icon: r.icon, iconUrl: r.iconUrl, iconWarnings: r.warning ? [r.warning] : [] }
  }
  const notLoaded = (name: string, origin: CatalogOrigin, m: Obj | null, extra: Partial<CatalogEntry>): CatalogEntry => ({
    ...fromManifest(m as Partial<PluginManifest> | null, { name }), source: `${origin === 'builtin' ? BUILTIN_PREFIX : 'bundled:'}${name}`, origin, sourceLabel: LABEL[origin],
    builtin: origin === 'builtin', status: 'available', apiVersion: null, provides: isObj(m?.provides) ? m!.provides as Obj : {}, skills: isObj(m?.provides) ? strList((m!.provides as Obj).skills) : [],
    install: { installed: false, installable: false, uninstallable: false, reason: null, restartNeeded: rt.restartNeeded.find((x) => x.name === name)?.reason ?? null },
    instance: { enabled: false, source: 'default' }, readme: false, changelog: false, warnings: [], ...extra,
  })
  // Built-ins that are not loaded (a load error is listed below): from their manifest.
  for (const b of BUILTIN_PLUGINS) {
    if (seen.has(b.name) || rt.loadErrors.some((e) => e.source === `${BUILTIN_PREFIX}${b.name}`)) continue
    let found: { manifest: Obj; file: string } | null = null
    try { found = findManifestFor(b.module) } catch { /* listed without one */ }
    const m = found?.manifest ?? null
    const ic = iconOf(b.name, found, b.module)
    const check = m ? checkManifest(m) : { warnings: [] as string[], errors: [] as string[] }
    out.push(notLoaded(b.name, 'builtin', m, {
      readme: !!readmeFile(b), changelog: !!changelogFile(b), icon: ic.icon, iconUrl: ic.iconUrl,
      install: { installed: false, installable: false, uninstallable: false, reason: 'Built in: it loads when the server starts', restartNeeded: null },
      warnings: [...check.errors, ...check.warnings, ...ic.iconWarnings, 'not loaded'],
    }))
    seen.add(b.name)
  }
  // 0.21: bundled first-party plugins that are not installed: Server admin › Modules & plugins installs them without a restart.
  const store = readPluginStore(app)
  for (const b of OPTIONAL_FIRST_PARTY) {
    if (seen.has(b.name) || rt.loadErrors.some((e) => e.name === b.name)) continue
    let found: { manifest: Obj; file: string } | null = null
    try { found = findManifestFor(b.module) } catch { /* listed without one */ }
    const m = found?.manifest ?? null
    const ic = iconOf(b.name, found, b.module)
    const problems = m ? compatibilityProblems(m) : []
    out.push(notLoaded(b.name, 'bundled', m, {
      firstParty: true, readme: !!readmeFile(b), changelog: !!changelogFile(b), icon: ic.icon, iconUrl: ic.iconUrl,
      install: { installed: false, installable: !problems.length, uninstallable: false, reason: problems.length ? `Not compatible: ${problems.join('; ')}` : null, restartNeeded: rt.restartNeeded.find((x) => x.name === b.name)?.reason ?? null },
      warnings: [...problems, ...ic.iconWarnings, ...(store[b.name]?.installed ? ['installed in Server admin › Modules & plugins but not loaded; see the load errors'] : [])],
    }))
    seen.add(b.name)
  }
  // Entries that failed to load.
  for (const e of rt.loadErrors) {
    const name = e.name ?? (e.source.startsWith(BUILTIN_PREFIX) ? e.source.slice(BUILTIN_PREFIX.length) : e.source)
    if (seen.has(name)) continue
    const bundled = OPTIONAL_FIRST_PARTY.find((b) => b.name === name)
    const origin: CatalogOrigin = e.source.startsWith(BUILTIN_PREFIX) ? 'builtin' : bundled && store[name]?.installed ? 'admin' : 'config'
    out.push({
      ...fromManifest(null, { name }), source: e.source.startsWith(BUILTIN_PREFIX) || !isAbsolute(e.source) ? e.source : bundled ? `bundled:${name}` : `…/${basename(e.source)}`, origin, sourceLabel: LABEL[origin],
      builtin: e.source.startsWith(BUILTIN_PREFIX), status: 'error', apiVersion: null, provides: {}, skills: [], readme: false, changelog: false,
      install: { installed: false, installable: false, uninstallable: origin === 'admin', reason: null, restartNeeded: null },
      instance: { enabled: false, source: 'default' }, warnings: [],
      error: { code: e.code, message: e.message, ...(e.hint ? { hint: e.hint } : {}) },
    })
  }
  for (const e of out) e.kinds = pluginKinds(e) // TES-518
  return { version: CATALOG_VERSION, restartNeeded: rt.restartNeeded.map(({ name, reason }) => ({ name, reason })), plugins: out }
}
