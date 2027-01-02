// Plugin runtime (TES-070): loads instance plugins, resolves per-project enablement and options, and dispatches
// hooks, validators, routes, MCP tools, schema types and Studio assets. Every call into plugin code is isolated:
// a throwing or hanging plugin is reported with its name (log + Settings › Modules & plugins health) and never crashes the server.
import { withoutPrivateFields } from '../content/private-fields.ts' // TES-858
import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash } from 'node:crypto'
import { existsSync, readdirSync, rmSync, statSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Hono, type Context } from 'hono'
import type { App } from '../server/context.ts'
import type { Ctx, WriteHooks } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { SitemapRow } from '../i18n/resolver.ts'
import type { Access } from '../auth/permissions.ts'
import { can, isWriteOnly, assertCan, type Principal } from '../auth/permissions.ts'
import type { Dataset, Permission, Project } from '../store/types.ts'
import type { FieldDef, PluginRule, TypeDef } from '../schema/types.ts'
import type { PluginRuleInfo, PluginRuleIssue } from '../schema/validate.ts'
import { checkSchema, type TypeOptionCheck } from '../schema/meta.ts'
import { registerFieldType, unregisterPluginFieldTypes, type FieldTypeDef } from '../schema/fields/index.ts' // WS-L
import { titleField } from '../schema/title.ts'
import type { ToolAnnotations, ToolHints } from '../mcp/registry.ts'
import { assertWritable } from '../content/archive.ts' // WS-O3 (O3-10)
import { getLocaleConfig } from '../content/i18n.ts'
import { chargeApiRequest } from '../organizations/usage.ts' // WS-O3 (O3-10)
import { clientIp } from '../identity/request.ts'
import { CostBucket, networkKey } from '../lib/rate-limit.ts' // TES-1029
import { ANONYMOUS_QUERY_BUDGET } from '../server/routes/read-context.ts'
import { isPublicProject, reachesProject } from '../auth/project-boundary.ts' // TES-1031
import { SepareError, forbidden, unauthorized } from '../lib/errors.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { PLUGIN_API_VERSION, SUPPORTED_PLUGIN_API_VERSIONS } from '../../sdk/schema.js'
import type { PluginContext, PluginEntry, PluginTool, SeparePlugin } from '../../sdk/schema.js'
import { loadConfigFile, resolvePluginEntry, serverConfigPath, type ResolvedEntry } from './config.ts'
import { PluginDataStore } from './store.ts'
import { privacyOf, isPrivateDoc, isPrivateLibraryFile } from '../content/visibility.ts' // TES-244; TES-455
import { pluginBrand } from '../branding/brand.ts'
import { checkOptionsSchema, checkSiteOptions, optionDefaults, resolveImageOptions, secretFields, siteOptions, validateOptions, withSiteOptions, type AssetFinder } from './options.ts'
import { foldFormerEntries } from './former.ts' // TES-892
import { BUILTIN_PREFIX, builtinEntries, builtinName, expandBuiltin } from './builtin.ts' // 0.18: built-in plugins
import { registerPluginSteps, unregisterPluginSteps, pluginStepType, type PluginStepHost } from '../automations/plugin-steps.ts' // WS-K (0.10)
import { checkManifest, type PluginManifest } from './manifest.ts' // 0.18 (TES-323): manifests
import { checkSettings, settingsPagesOf, type ResolvedSettingsPage, type SettingsPage } from './settings.ts' // 2026-11-17
import { mergeSwitchMap } from '../lib/switches.ts'
import { anyPartOn, joinParts, splitSwitchName, switchNames, type PartOwners, type PluginPart } from './parts.ts' // TES-892
import { instancePluginState, pluginState } from './enablement.ts' // TES-517 (B12): the three-level switch (src/lib/switches.ts)
import { moduleEnabled, type ModuleName } from '../modules.ts' // 0.54: plugins that need the AI module
import { PluginCache } from './cache.ts' // 0.18 (TES-323): ctx.cache
import { adminInstalled, adminOptions, instanceOnlyOf } from './instance.ts' // 0.21 (WS-W): Server admin › Modules & plugins installs and instance options
import { bundledPlugin } from './builtin.ts'
import { pluginFolder, resolvePluginIcon, type PluginIcon } from './icon.ts' // 0.31 (TES-356): custom SVG icons
import { buildApis, projectModules } from './apis.ts' // 0.18 (TES-323): plugin API v2 context services
import { PluginJobStore, jobsApi, jobsIdle, normalizeJobDefs, runDueJobs, type JobDefinition, type JobsHost } from './jobs.ts' // TES-534: ctx.jobs
import { aiStatus } from '../ai/access.ts' // 0.37 (TES-372): tc.llm for mcpTools
import { checkPluginSkills, type PluginSkillSource } from '../skills/index.ts' // 0.18 (TES-323): plugin skills
import { normalizePluginWidgets, type PluginWidget } from '../dashboards/plugin-widgets.ts' // TES-518: dashboard widgets
import type { DashboardWidgetDef, DigestPeriod, WidgetContext } from '../dashboards/types.ts'
import type { DigestSectionOut } from '../digest/blocks.ts'
import { publicCacheControl, PRIVATE_CACHE_CONTROL } from '../cache/http.ts'
import { projectTag, datasetTag, pluginTag, pluginCustomTag } from '../cache/tags.ts'

export { PLUGIN_API_VERSION, SUPPORTED_PLUGIN_API_VERSIONS }

/** Async hooks that run longer than this are reported as timed out (they keep running; we stop waiting). */
const HOOK_TIMEOUT_MS = 30_000
const HEALTH_LIMIT = 20

const pluginRateLimited = (retryAfter: number) => new SepareError(429, 'rate_limited', 'This network used its time for plugin answers without a token', {
  details: { retryAfter }, hint: `Wait ${retryAfter} s. Answers you already have cost nothing (send If-None-Match); a website's server should send a read token, which this limit does not apply to`, headers: { 'Retry-After': String(retryAfter) },
})
const SECRET_MASK = '••••••'

export interface HealthEntry { at: string; where: string; projectId?: string; message: string; /** Repeats of the same error in a row. */ count?: number }
/** A plugin entry that failed to load (bad module, invalid definition or manifest, incompatible, duplicate name). */
export interface LoadError { source: string; message: string; /** The plugin name when it is known. */ name?: string; code: 'plugin_load_failed' | 'plugin_incompatible' | 'plugin_manifest_invalid'; hint?: string; at: string }
export interface ProjectPluginSettings { enabled?: boolean; /** TES-892: the switches of its parts. */ parts?: Record<string, boolean>; options?: Obj }
/**
 * 0.21 (WS-W): where a loaded plugin comes from. builtin: ships with the server and loads by default; config: an entry in
 * separe.config.* (or registered by an embedder); admin: a bundled plugin an instance admin installed in Server admin › Modules & plugins.
 */
export type PluginOrigin = 'builtin' | 'config' | 'admin'
/** The private key under which a plugin route dispatch carries the parent request's context variables. */
export const PARENT_VARS = Symbol('separe.pluginParentVars')
/** Response header of a plugin route dispatch that matched no route of the plugin. */
export const NO_ROUTE_HEADER = 'x-separe-plugin-no-route'

export interface LoadedPlugin {
  def: SeparePlugin<any>
  name: string
  version: string
  source: string
  instanceOptions: Obj
  enabledByDefault: boolean
  optionFields: FieldDef[]
  secrets: string[]
  studio?: { dir: string; entry: string }
  /** WS-S (TES-244): hooks receive private documents (the plugin's opt-in or the config entry's override). */
  includePrivate: boolean
  health: { calls: number; failures: number; errors: HealthEntry[] }
  cleanup?: () => void
  /** 0.18 (TES-323): the validated manifest (null for plugins that ship none), its file, and load warnings. */
  manifest: PluginManifest | null
  manifestFile?: string
  warnings: string[]
  /** Folder with the plugin's agent skills (`<dir>/<skill>/SKILL.md`). */
  skillsDir?: string
  modulePath?: string
  /** 0.21 (WS-W): builtin, config or admin (installed in Server admin › Modules & plugins). */
  origin: PluginOrigin
  loadedAt: string
  /** TES-327: the plugins whose routes this plugin calls with ctx.plugins.call (definition or manifest `calls`). */
  calls: string[]
  /** 0.31 (TES-356): the declared icon and, for a custom SVG, its sanitized data URL (src/plugins/icon.ts). */
  icon: PluginIcon
  /** 2026-11-17: the settings screens (declared, or generated from the options; src/plugins/settings.ts). */
  settings: ResolvedSettingsPage[]
  /** TES-534: the job handlers it declares (ctx.jobs; src/plugins/jobs.ts). */
  jobs: Map<string, JobDefinition>
  /** TES-518: its dashboard widgets (src/dashboards/plugin-widgets.ts). */
  widgets: PluginWidget[]
  /** TES-892: its parts with their own switch, and which part owns which type, validator and widget (src/plugins/parts.ts). */
  parts: PluginPart[]
  owners: PartOwners
}

/** The site ids of a project (Settings › Websites). */
const siteIdsOf = (project: Project): string[] => (Array.isArray(project.settings.sites) ? project.settings.sites : []).map((x) => (x as { id?: unknown }).id).filter((x): x is string => typeof x === 'string' && !!x)

/** TES-327: a plugin call's request and answer (ctx.plugins.call). */
export interface PluginCallRequest { method?: string; path: string; query?: Record<string, unknown>; body?: unknown }
export interface PluginCallResult { status: number; headers: Record<string, string>; data: unknown }
/** The context variable that carries the caller's access into a called plugin route. */
const CALL_ACCESS = 'separe.pluginCallAccess'
/** The plugins on a call path (loop detection), per access object of the call. */
const CALL_CHAINS = new WeakMap<Access, string[]>()
const PLUGIN_NAME_RE = /^[a-z][a-z0-9-]{0,63}$/

class PluginRejection extends Error {
  details?: unknown
  constructor(message: string, details?: unknown) { super(message); this.details = details }
}

const isThenable = (v: unknown): v is Promise<unknown> => !!v && typeof (v as { then?: unknown }).then === 'function'
const errMessage = (e: unknown) => (e instanceof Error ? e.message : String(e))

export class PluginRuntime implements PluginStepHost {
  app: App
  data: PluginDataStore
  plugins = new Map<string, LoadedPlugin>()
  /** Entries that failed to load (bad module, invalid definition or manifest, incompatible, duplicate name). */
  loadErrors: LoadError[] = []
  /** 0.18 (TES-323): ctx.cache entries of every plugin and project (in memory). */
  cache = new PluginCache()
  configFile?: string
  /**
   * TES-928: false: `onPublish` and `onAssetUpload` do not run. For an App nobody visits, whose content is only copied
   * out of it (the throwaway instance of the demo refresh, src/cli/seed-refresh.ts).
   */
  detachedHooks = true
  #pending = new Set<Promise<unknown>>()
  /**
   * The plugins whose writes are in progress in this call chain (their onPublish hooks are skipped for
   * those). Kept per async call chain, not in a shared stack: a write that happens after an `await` inside the host
   * (an upload through the media pipeline, an AI action that waits for the model) still belongs to its plugin, and a
   * write of another request that runs in between does not.
   */
  #writing = new AsyncLocalStorage<readonly string[]>()
  #chain(): readonly string[] { return this.#writing.getStore() ?? [] }
  #asPlugin<T>(name: string, fn: () => T): T { return this.#writing.run([...this.#chain(), name], fn) }
  /** 0.34 (TES-365): the plugin whose code is writing right now (ctx.content, ctx.assets), for the activity log's `via`. */
  writingPlugin(): string | null { const c = this.#chain(); return c.length ? c[c.length - 1] : null }
  #inBeforeWrite = 0
  #secretCache = new Map<string, Record<string, string>>()
  /** 0.21 (WS-W): per-plugin route apps, built on first request (plugins load and unload at runtime). */
  #routeApps = new Map<string, { lp: LoadedPlugin; app: Hono<any> | null }>()
  /** TES-534: the plugins' background jobs (ctx.jobs), run by the 'plugin-jobs' worker (runDueJobs). */
  jobStore: PluginJobStore
  #jobsHost: JobsHost = { app: undefined as unknown as App, store: undefined as unknown as PluginJobStore, defs: (name) => this.plugins.get(name)?.jobs ?? null }
  /** 0.21 (WS-W): plugins unloaded without a clean cleanup; a restart finishes the job. */
  restartNeeded: { name: string; reason: string; at: string }[] = []

  constructor(app: App) {
    this.app = app
    this.data = new PluginDataStore(app.admin.db)
    this.jobStore = new PluginJobStore(() => app.admin.db)
    Object.assign(this.#apiHost, { app, data: this.data, cache: this.cache })
    Object.assign(this.#jobsHost, { app, store: this.jobStore })
    this.#attach()
  }

  // ------------------------------------------------------------------ loading

  /** Load plugins from the server config (SEPARE_CONFIG, or ./separe.config.*). */
  async loadFromEnv(): Promise<this> {
    const file = serverConfigPath()
    if (file) await this.loadFromConfig(file)
    await this.register(builtinEntries(new Set(this.plugins.keys()))) // 0.18: built-ins the config did not provide
    await this.loadInstalled() // 0.21: bundled plugins installed in Server admin › Modules & plugins (the config file wins)
    return this
  }

  /** 0.21 (WS-W): load the bundled plugins an instance admin installed (Server admin › Modules & plugins) that are not loaded yet. */
  async loadInstalled(): Promise<this> {
    for (const name of adminInstalled(this.app)) {
      const b = bundledPlugin(name)
      if (!b || this.plugins.has(name)) continue
      await this.register([b.module], process.cwd(), 'admin')
    }
    return this
  }

  async loadFromConfig(file: string): Promise<this> {
    // TES-360: the schema in the same file (the starter schema in a server directory) is deployed by `separe schema
    // deploy`, which reports its mistakes; it never keeps the server from starting.
    const { config, dir, file: abs } = await loadConfigFile(file, { checkSchema: false })
    this.configFile = abs
    const { entries, warnings } = foldFormerEntries(config.plugins ?? []) // TES-892
    await this.register(entries, dir)
    const seo = this.plugins.get('seo')
    for (const w of warnings) { seo?.warnings.push(w); console.warn(`[separe] ${w}`) }
    return this
  }

  /** Register plugin entries (objects, module specifiers or `{ use, options, enabled }`). Failures are collected, not thrown. */
  async register(entries: PluginEntry[], baseDir = process.cwd(), origin: 'config' | 'admin' = 'config'): Promise<this> {
    for (const entry of entries) {
      let r: ResolvedEntry
      const builtin = builtinName(entry) // 0.18: `builtin:<name>` (src/plugins/builtin.ts)
      try { r = await resolvePluginEntry(expandBuiltin(entry), baseDir) } catch (e) {
        const src = builtin ? `${BUILTIN_PREFIX}${builtin}` : typeof entry === 'string' ? entry : isObj(entry) && typeof (entry as Obj).use === 'string' ? String((entry as Obj).use) : isObj(entry) && typeof (entry as Obj).name === 'string' ? String((entry as Obj).name) : 'plugin entry'
        const msg = errMessage(e)
        this.#loadError(src, msg, { code: /is not compatible/.test(msg) ? 'plugin_incompatible' : /invalid manifest/.test(msg) ? 'plugin_manifest_invalid' : 'plugin_load_failed', hint: (e as { hint?: string }).hint, name: (e as { pluginName?: string }).pluginName ?? builtin })
        continue
      }
      if (builtin) r.source = `${BUILTIN_PREFIX}${builtin}`
      await this.#add(r, builtin ? 'builtin' : origin)
    }
    return this
  }

  async #add(r: ResolvedEntry, origin: PluginOrigin) {
    let { plugin } = r
    if (this.plugins.has(plugin.name)) return this.#loadError(r.source, `Duplicate plugin name "${plugin.name}"`, { name: plugin.name })
    // 0.18 (TES-323): the manifest must be valid and agree with the definition; an incompatible plugin is refused.
    let manifest: PluginManifest | null = null
    const warnings: string[] = []
    if (r.manifest) {
      const check = checkManifest(r.manifest, plugin as unknown as Obj)
      if (check.errors.length) {
        const incompatible = check.errors.some((e) => /^needs /.test(e))
        return this.#loadError(r.source, `${plugin.name}: ${incompatible ? 'not compatible' : 'invalid manifest'}: ${check.errors.slice(0, 4).join('; ')}`, {
          name: plugin.name, code: incompatible ? 'plugin_incompatible' : 'plugin_manifest_invalid',
          hint: incompatible ? 'Install a version of the plugin made for this Separe version, or upgrade Separe' : `Fix ${r.manifestFile ?? 'the manifest'} (docs/reference/plugin-catalog.md)`,
        })
      }
      manifest = r.manifest as PluginManifest
      warnings.push(...check.warnings.map((w) => `manifest: ${w}`))
    }
    // TES-892: what the parts add joins the plugin's own lists (src/plugins/parts.ts).
    const joined = joinParts(plugin, manifest?.parts, r.parts)
    if ('error' in joined) return this.#loadError(r.source, `${plugin.name}: ${joined.error}`, { name: plugin.name, hint: 'docs/reference/plugin-api/options-and-hooks.md#parts' })
    plugin = joined.def
    const apiVersion = Number((plugin as { apiVersion?: unknown }).apiVersion ?? PLUGIN_API_VERSION) // a plain object without definePlugin
    if (!SUPPORTED_PLUGIN_API_VERSIONS.includes(apiVersion)) return this.#loadError(r.source, `${plugin.name}: plugin API ${apiVersion} is not supported`, { name: plugin.name, code: 'plugin_incompatible' })
    const optionFields = (plugin.options ?? manifest?.options ?? []) as FieldDef[]
    const optIssues = checkOptionsSchema(optionFields)
    if (optIssues.length) return this.#loadError(r.source, `${plugin.name}: invalid options schema: ${optIssues.slice(0, 3).join('; ')}`, { name: plugin.name })
    // N4: instance options from separe.config.* are checked against the options schema (a warning, not an error:
    // projects may complete them).
    if (Object.keys(r.options).length) {
      const known = new Set(optionFields.map((f) => f.name))
      const unknown = Object.keys(r.options).filter((k) => !known.has(k))
      if (unknown.length) warnings.push(`instance options: unknown key(s) ${unknown.join(', ')}`)
      const { errors } = validateOptions(optionFields, { ...optionDefaults(optionFields), ...r.options })
      for (const e of errors.filter((x) => !/required/i.test(x.message)).slice(0, 5)) warnings.push(`instance option ${e.path || '(root)'}: ${e.message}`)
    }
    // WS-L: field types are instance-wide definitions (registered before schemaTypes so those can use them).
    const fieldTypes = (plugin as { fieldTypes?: unknown }).fieldTypes
    if (fieldTypes !== undefined) {
      if (!Array.isArray(fieldTypes)) return this.#loadError(r.source, `${plugin.name}: fieldTypes must be an array of defineFieldType(...) definitions`)
      try { for (const ft of fieldTypes) registerFieldType(ft as FieldTypeDef, { plugin: plugin.name }) } catch (e) {
        unregisterPluginFieldTypes(plugin.name)
        return this.#loadError(r.source, `${plugin.name}: invalid fieldTypes: ${errMessage(e)}`)
      }
    }
    if (plugin.schemaTypes?.length) {
      const issues = checkSchema({ types: plugin.schemaTypes as TypeDef[] })
        .filter((i) => !/is not a document type in this schema|Unknown field type/.test(i.message)) // may reference user types
      if (issues.length) unregisterPluginFieldTypes(plugin.name)
      if (issues.length) return this.#loadError(r.source, `${plugin.name}: invalid schemaTypes: ${issues.slice(0, 3).map((i) => `${i.path} ${i.message}`).join('; ')}`)
    }
    let studio: LoadedPlugin['studio']
    if (plugin.studio) {
      try { studio = resolveStudio(plugin.studio) } catch (e) { return this.#loadError(r.source, `${plugin.name}: studio: ${errMessage(e)}`) }
    }
    // WS-K (0.10): automation step types "plugin:<name>/<step>" (src/automations/plugin-steps.ts).
    const stepError = registerPluginSteps(this, plugin, (plugin as { automationSteps?: unknown }).automationSteps)
    if (stepError) { unregisterPluginFieldTypes(plugin.name); return this.#loadError(r.source, `${plugin.name}: invalid automationSteps: ${stepError}`) }
    // Plugin skills: `skills: new URL('./skills/', import.meta.url)` on the definition, else `skills/` next to the module.
    let skillsDir: string | undefined
    const declared = (plugin as { skills?: string | URL }).skills
    if (declared !== undefined) {
      skillsDir = toPath(declared)
      if (!existsSync(skillsDir) || !statSync(skillsDir).isDirectory()) return this.#loadError(r.source, `${plugin.name}: skills folder ${skillsDir} does not exist`, { name: plugin.name })
    } else if (r.modulePath && existsSync(join(dirname(r.modulePath), 'skills'))) skillsDir = join(dirname(r.modulePath), 'skills')
    // TES-327: the other plugins this plugin calls (ctx.plugins.call). Undeclared calls are refused at run time.
    const calls = (plugin as { calls?: unknown }).calls ?? manifest?.calls
    if (calls !== undefined && (!Array.isArray(calls) || calls.some((x) => typeof x !== 'string' || !PLUGIN_NAME_RE.test(x) || x === plugin.name))) {
      unregisterPluginFieldTypes(plugin.name)
      return this.#loadError(r.source, `${plugin.name}: calls must be a list of other plugins' names, e.g. ["seo"]`, { name: plugin.name })
    }
    // 0.31 (TES-356): the definition's icon wins over the manifest's; a refused custom icon is a warning, not an error.
    const icon = resolvePluginIcon((plugin as { icon?: unknown }).icon ?? manifest?.icon, pluginFolder(plugin.name, r.manifestFile, r.modulePath, manifest))
    if (icon.warning) warnings.push(icon.warning)
    // 2026-11-17: settings screens. The definition's `settings` wins over the manifest's (checked there, with the options).
    const instanceOnlyNames = Array.isArray(manifest?.instanceOnlyOptions) ? manifest!.instanceOnlyOptions!.filter((x) => typeof x === 'string') : []
    const ownSettings = (plugin as { settings?: unknown }).settings
    if (ownSettings !== undefined) {
      const check = checkSettings(ownSettings, optionFields, instanceOnlyNames, joined.parts.map((p) => p.name))
      if (check.errors.length) { unregisterPluginFieldTypes(plugin.name); return this.#loadError(r.source, `${plugin.name}: invalid settings: ${check.errors.slice(0, 3).join('; ')}`, { name: plugin.name, hint: 'docs/reference/plugin-api/options-and-hooks.md#settings-screens' }) }
      warnings.push(...check.warnings)
    }
    const settings = settingsPagesOf((ownSettings ?? manifest?.settings) as SettingsPage[] | undefined, optionFields, instanceOnlyNames)
    // TES-534: background job handlers (ctx.jobs).
    const jobs = normalizeJobDefs((plugin as { jobs?: unknown }).jobs)
    if ('error' in jobs) { unregisterPluginFieldTypes(plugin.name); return this.#loadError(r.source, `${plugin.name}: invalid jobs: ${jobs.error}`, { name: plugin.name, hint: 'docs/reference/plugin-api/context.md#background-jobs' }) }
    // TES-518: dashboard widgets.
    const widgets = normalizePluginWidgets((plugin as { dashboardWidgets?: unknown }).dashboardWidgets)
    if ('error' in widgets) { unregisterPluginFieldTypes(plugin.name); return this.#loadError(r.source, `${plugin.name}: invalid dashboardWidgets: ${widgets.error}`, { name: plugin.name, hint: 'docs/reference/plugin-api/context.md#dashboard-widgets' }) }
    const lp: LoadedPlugin = {
      def: plugin, name: plugin.name, version: plugin.version, source: r.source, instanceOptions: r.options,
      // The project default: the config entry's `enabled`, else the manifest's `defaultEnabled`, else on.
      enabledByDefault: r.enabledExplicit ? r.enabled : typeof manifest?.defaultEnabled === 'boolean' ? manifest.defaultEnabled : r.enabled,
      optionFields, secrets: secretFields(optionFields), studio,
      includePrivate: r.includePrivate ?? plugin.includePrivate === true,
      health: { calls: 0, failures: 0, errors: [] },
      manifest, manifestFile: r.manifestFile, warnings, skillsDir, modulePath: r.modulePath, origin, loadedAt: nowIso(),
      calls: [...new Set((calls as string[] | undefined) ?? [])], icon, settings, jobs: jobs.defs, widgets: widgets.widgets, parts: joined.parts, owners: joined.owners,
    }
    if (skillsDir) for (const p of checkPluginSkills({ plugin: lp.name, dir: skillsDir }).problems) warnings.push(`skill ${p}`)
    this.plugins.set(lp.name, lp)
    if (plugin.setup) {
      try {
        const cleanup = await plugin.setup({ log: this.#logger(lp), instanceOptions: this.instanceLevel(lp) })
        if (typeof cleanup === 'function') lp.cleanup = cleanup
      } catch (e) {
        this.#fail(lp, 'setup', undefined, e)
      }
    }
  }

  #loadError(source: string, message: string, extra: { name?: string; code?: LoadError['code']; hint?: string } = {}) {
    this.loadErrors.push({ source, message, code: extra.code ?? 'plugin_load_failed', at: nowIso(), ...(extra.name ? { name: extra.name } : {}), ...(extra.hint ? { hint: extra.hint } : {}) })
    console.error(`[separe] plugin ${source} not loaded: ${message}${extra.hint ? ` (${extra.hint})` : ''}`)
  }

  /**
   * TES-534: one tick of the plugins' job worker (app.jobs 'plugin-jobs' in main.ts; tests call it with a later time).
   * A job runs only while its plugin is loaded and on in the project, as the principal that scheduled it.
   */
  runDueJobs(nowMs = Date.now(), opts: { wait?: boolean } = {}) {
    return runDueJobs({
      app: this.app, store: this.jobStore,
      defs: (name) => this.plugins.get(name)?.jobs ?? null,
      enabled: (project, name) => this.instanceEnabled(name) && this.isEnabled(project, name),
      context: (name, project, ds, access) => this.context(this.plugins.get(name)!, project, ds, access, { job: true }),
      failed: (name, projectId, err) => { const lp = this.plugins.get(name); if (lp) this.#fail(lp, 'job', projectId, err) },
      isPluginError,
    }, nowMs, opts)
  }

  /** Wait for in-flight async hooks and job runs (tests, graceful shutdown). */
  async idle(): Promise<void> {
    while (this.#pending.size || this.jobStore.running.size) {
      await Promise.allSettled([...this.#pending])
      await jobsIdle(this.jobStore)
    }
  }

  async dispose() {
    await this.idle()
    for (const lp of this.plugins.values()) {
      try { lp.cleanup?.() } catch (e) { this.#fail(lp, 'cleanup', undefined, e) }
    }
  }

  /**
   * 0.21 (WS-W): unload a plugin at runtime (Server admin › Modules & plugins › Uninstall). Its routes, MCP tools, hooks, validators,
   * schema types, field types, automation steps, skills, ctx.cache entries and Studio module go at once (they are all
   * looked up in `plugins` per request); in-flight hooks finish first, then its setup() cleanup runs. A clean unload is
   * not possible when setup() returned no cleanup function (timers or connections it opened stay) or the cleanup
   * throws: the plugin is still unloaded, and `clean: false` says a restart finishes the job.
   */
  async unload(name: string): Promise<{ clean: boolean; reasons: string[] }> {
    const lp = this.plugins.get(name)
    if (!lp) throw new SepareError(404, 'not_found', `No plugin "${name}" is installed`, { hint: 'GET /v1/plugins/catalog lists the installed plugins (MCP list_plugin_catalog)' })
    const reasons: string[] = []
    this.plugins.delete(name)
    this.#routeApps.delete(name)
    unregisterPluginFieldTypes(name)
    unregisterPluginSteps(this.app, name)
    this.cache.clearPlugin(name)
    for (const k of [...this.#secretCache.keys()]) if (k.endsWith(`\u0000${name}`)) this.#secretCache.delete(k)
    try { this.jobStore.cancelPlugin(name, nowIso()) } catch { /* the database closed */ } // TES-534: its jobs go with it
    await this.idle()
    if (lp.def.setup && !lp.cleanup) reasons.push('its setup() returned no cleanup function, so timers or connections it opened stay until the server restarts')
    try { lp.cleanup?.() } catch (e) { this.#fail(lp, 'cleanup', undefined, e); reasons.push(`its cleanup failed: ${errMessage(e)}`) }
    if (reasons.length) this.restartNeeded.push({ name, reason: reasons.join('; '), at: nowIso() })
    else this.restartNeeded = this.restartNeeded.filter((x) => x.name !== name)
    return { clean: !reasons.length, reasons }
  }

  // ------------------------------------------------------------------ enablement & options

  projectSettings(project: Project, name: string): ProjectPluginSettings {
    const all = project.settings.plugins
    return isObj(all) && isObj(all[name]) ? all[name] : {}
  }

  /** On for the instance (Server admin › Modules & plugins), not off for the project's organization, and on for the project (src/plugins/enablement.ts). */
  isEnabled(project: Project, name: string): boolean {
    return pluginState(this.app, name, { project }).enabled
  }

  /** TES-892: is the part of the plugin that owns something on in the project (one of them, for a list)? Without a part (the plugin's own): yes. */
  partOn(project: Project, lp: LoadedPlugin, part: string | string[] | undefined): boolean {
    return anyPartOn(part, (n) => this.isEnabled(project, `${lp.name}.${n}`))
  }

  /** The parts of the plugin that are on in the project, by name (`ctx.parts`). */
  partsOf(project: Project, lp: LoadedPlugin): Record<string, boolean> {
    return Object.fromEntries(lp.parts.map((p) => [p.name, this.isEnabled(project, `${lp.name}.${p.name}`)]))
  }

  /** Every switch name: the plugins, and their parts as `<plugin>.<part>`. */
  switchNames(): string[] {
    return [...this.plugins.values()].flatMap(switchNames)
  }

  /** 0.54: a plugin whose manifest says `"llm": "required"` needs the AI module; it is off wherever the module is off. */
  offByModule(project: Project, lp: LoadedPlugin): ModuleName | null {
    return lp.manifest?.llm === 'required' && !moduleEnabled(this.app, 'ai', project.id) ? 'ai' : null
  }

  /** 0.18 (TES-323): is the plugin on for the instance? Off means: no routes, tools, hooks, Studio module or types anywhere. */
  instanceEnabled(name: string): boolean {
    const [plugin, part] = splitSwitchName(name)
    const lp = this.plugins.get(plugin)
    return !!lp && (!part || lp.parts.some((p) => p.name === part)) && instancePluginState(this.app, name).enabled
  }

  enabledFor(project: Project): LoadedPlugin[] {
    if (!this.plugins.size) return []
    return [...this.plugins.values()].filter((lp) => this.isEnabled(project, lp.name))
  }

  #secrets(projectId: string, name: string): Record<string, string> {
    const key = `${projectId}\u0000${name}`
    let s = this.#secretCache.get(key)
    if (!s) this.#secretCache.set(key, (s = this.data.secrets(projectId, name)))
    return s
  }

  /** 2026-11-17: the names of the secrets this project sets itself (Settings › Plugin settings shows which are its own). */
  projectSecretNames(projectId: string, name: string): string[] {
    const lp = this.plugins.get(name)
    return Object.entries(this.#secrets(projectId, name)).filter(([k, v]) => !!lp?.secrets.includes(k) && typeof v === 'string' && v !== '').map(([k]) => k)
  }

  /**
   * The server-level options: the instance-only options from Server admin › Plugin settings (secrets included) ← the
   * separe.config.* entry (the config file wins for every key it sets; for the other options it is every project's
   * default, TES-517 C12).
   */
  instanceLevel(lp: LoadedPlugin): Obj {
    return { ...adminOptions(this.app, lp), ...clone(lp.instanceOptions) }
  }

  /** 0.21: options only the instance sets (manifest `instanceOnlyOptions`); projects cannot override them. */
  instanceOnly(lp: LoadedPlugin): string[] {
    return instanceOnlyOf(lp)
  }

  /** Effective options: field defaults ← server level (Server admin's instance-only options, then the config file) ← project settings ← secrets. */
  options(project: Project, name: string): Obj {
    const lp = this.plugins.get(name)
    if (!lp) return {}
    // TES-219: only fields the plugin declares secret come from the secret store (a field that stopped being secret
    // must not surface its stored value unmasked).
    const only = this.instanceOnly(lp)
    const secrets = Object.fromEntries(Object.entries(this.#secrets(project.id, name)).filter(([k]) => lp.secrets.includes(k) && !only.includes(k)))
    const project_ = Object.fromEntries(Object.entries(clone(this.projectSettings(project, name).options ?? {})).filter(([k]) => !only.includes(k)))
    return { ...optionDefaults(lp.optionFields), ...this.instanceLevel(lp), ...project_, ...secrets }
  }

  /**
   * The project's options as project routes show them: secrets masked, and none of the instance-only options (keys,
   * providers, server limits are the server's business; TES-466: website tokens read this list).
   */
  publicOptions(project: Project, name: string): { options: Obj; secrets: Record<string, { set: boolean }> } {
    const lp = this.plugins.get(name)
    if (!lp) return { options: {}, secrets: {} }
    const only = this.instanceOnly(lp)
    const opts = Object.fromEntries(Object.entries(this.options(project, name)).filter(([k]) => !only.includes(k)))
    const secrets: Record<string, { set: boolean }> = {}
    for (const s of lp.secrets.filter((n) => !only.includes(n))) {
      secrets[s] = { set: typeof opts[s] === 'string' && opts[s] !== '' }
      if (secrets[s].set) opts[s] = SECRET_MASK
      else delete opts[s]
    }
    return { options: opts, secrets }
  }

  /**
   * Change a plugin's per-project options. `options` replaces the project-level options (secrets: a string sets the
   * value, null/'' clears it, the mask or an omitted key keeps it). Turning the plugin on or off is switchProject().
   */
  /**
   * 0.121 (DUP-9): the plugin's `checkOptions({ options, previous, types, settings })`: problems with the project
   * options it is about to store, beyond what the options schema checks. A hook that throws is reported as a problem.
   */
  #checkOptions(lp: LoadedPlugin, project: Project, options: Obj, previous: Obj): { path: string; message: string; hint?: string }[] {
    const fn = (lp.def as { checkOptions?: (e: { options: Obj; previous: Obj; types: unknown[]; settings: unknown }) => unknown }).checkOptions
    if (typeof fn !== 'function') return []
    let r: unknown
    try {
      r = fn({ options: clone(options), previous: clone(previous), types: structuredClone(this.app.schemas.get(project.id).expanded.types), settings: clone(project.settings) })
    } catch (e) {
      return [{ path: '', message: `${lp.name}: checkOptions() failed: ${(e as Error)?.message ?? String(e)}` }]
    }
    return (Array.isArray(r) ? r : []).filter(isObj).map((i) => ({ path: String(i.path ?? ''), message: String(i.message ?? 'invalid'), ...(typeof i.hint === 'string' ? { hint: i.hint } : {}) }))
  }

  configure(projectId: string, name: string, patch: { options?: Obj }, opts: { /** 2026-11-17: validate only */ dryRun?: boolean } = {}) {
    const lp = this.plugins.get(name)
    if (!lp) throw new SepareError(404, 'not_found', `No plugin "${name}" is installed`, { hint: 'GET /v1/plugins/catalog lists the installed plugins (MCP list_plugin_catalog)' })
    const project = this.app.project(projectId)
    const current = this.projectSettings(project, name)
    const next: ProjectPluginSettings = { ...current }
    const secretUpdates: Record<string, string | null> = {}
    if (patch.options !== undefined) {
      if (!isObj(patch.options)) throw new SepareError(400, 'bad_request', 'options must be an object')
      const input = { ...patch.options }
      // 0.21: options only the instance sets. Sent back unchanged (forms send every value) they are dropped; a change is refused.
      const only = this.instanceOnly(lp)
      const level = this.instanceLevel(lp)
      const changedOnly = only.filter((k) => k in input && input[k] !== SECRET_MASK && JSON.stringify(input[k]) !== JSON.stringify(level[k] ?? optionDefaults(lp.optionFields)[k]))
      if (changedOnly.length) {
        throw new SepareError(422, 'plugin_option_instance_only', `Only an instance admin sets ${changedOnly.join(', ')} for "${name}"`, { details: changedOnly.map((k) => ({ path: k, message: 'is set for the whole instance' })), hint: 'Ask an instance admin to change it in Server admin › Plugin settings (PUT /v1/instance/plugins/:name/settings/:page { values }, MCP update_plugin_settings { scope: "instance" })' })
      }
      for (const k of only) delete input[k]
      for (const s of lp.secrets) {
        const v = input[s]
        delete input[s]
        if (v === undefined || v === SECRET_MASK) continue
        if (v === null || v === '') secretUpdates[s] = null
        else if (typeof v === 'string') secretUpdates[s] = v
        else throw new SepareError(422, 'invalid_options', `Option "${s}" must be a string`)
      }
      // Validate the effective result so required options can come from defaults, the instance config or secrets.
      const merged = { ...optionDefaults(lp.optionFields), ...level, ...input, ...this.#secrets(projectId, name) }
      for (const [k, v] of Object.entries(secretUpdates)) { if (v === null) delete merged[k]; else merged[k] = v }
      // TES-327: the schema with the per-site values of this project's sites; image options must name an asset of it.
      const fields = this.optionsSchema(project, lp)
      const lookup = this.#assetFinder(project)
      const errors = [...validateOptions(fields, merged, { lookup }).errors, ...checkSiteOptions(lp.optionFields, input, siteIdsOf(project))]
      if (errors.length) {
        throw new SepareError(422, 'invalid_options', `Invalid options for plugin "${name}"`, { details: errors, hint: 'GET /v1/projects/:pid/plugins returns optionsSchema' })
      }
      next.options = validateOptions(fields, input, { lookup }).value
      // 0.121 (DUP-9): the plugin's own rules (which document types an option may name, …), on every write path.
      const own = this.#checkOptions(lp, project, next.options as Obj, (current.options ?? {}) as Obj)
      if (own.length) throw new SepareError(422, 'invalid_options', `Invalid options for plugin "${name}"`, { details: own, hint: own[0].hint ?? 'Fix the listed options and send them again' })
    }
    if (opts.dryRun) return this.describe(project, lp, true)
    for (const [k, v] of Object.entries(secretUpdates)) this.data.setSecret(projectId, name, k, v)
    this.#secretCache.delete(`${projectId}\u0000${name}`)
    this.optionsChanged() // TES-471: contexts cached for running writes
    this.cache.clearPlugin(name, projectId) // TES-323: cached answers were computed with the old options
    const all = { ...(project.settings.plugins ?? {}), [name]: next }
    this.app.admin.updateProject(projectId, { settings: { plugins: all as Record<string, ProjectPluginSettings> } })
    return this.describe(this.app.project(projectId), lp, true)
  }

  /**
   * TES-677: the project's plugin switches, the one way a project turns plugins on or off (PATCH /v1/projects/:pid/plugins,
   * MCP update_settings section "plugins"). `changes` is `{ "<plugin>": true | false | null }` (checked by
   * checkSwitchChanges); null removes the project's choice, so the default applies again. Stored next to the options as
   * `settings.plugins.<name>.enabled`. Turning off a plugin whose types the schema uses needs `force`.
   */
  switchProject(projectId: string, changes: Record<string, boolean | null>, opts: { force?: boolean; dryRun?: boolean } = {}): { changed: string[] } {
    const project = this.app.project(projectId)
    const all: Record<string, ProjectPluginSettings> = { ...(isObj(project.settings.plugins) ? project.settings.plugins as Record<string, ProjectPluginSettings> : {}) }
    for (const [name, on] of Object.entries(changes)) {
      const [plugin, part] = splitSwitchName(name)
      if (!this.switchNames().includes(name)) throw new SepareError(404, 'not_found', `No plugin "${name}" is installed`, { hint: 'GET /v1/plugins/catalog lists the installed plugins (MCP list_plugin_catalog)' })
      let next: ProjectPluginSettings
      if (part) {
        const { parts, ...rest } = all[plugin] ?? {}
        const map = mergeSwitchMap(parts, { [part]: on })
        next = map ? { ...rest, parts: map } : rest
      } else {
        const { enabled: _old, ...rest } = all[plugin] ?? {}
        next = on === null ? rest : { ...rest, enabled: on }
      }
      if (Object.keys(next).length) all[plugin] = next; else delete all[plugin]
    }
    const after = { ...project, settings: { ...project.settings, plugins: all } } as Project
    const changed = Object.keys(changes).filter((n) => this.isEnabled(project, n) !== this.isEnabled(after, n))
    const pluginsOf = [...new Set(Object.keys(changes).map((n) => splitSwitchName(n)[0]))]
    if (!opts.force) {
      const used = changed.filter((n) => !this.isEnabled(after, n)).flatMap((n) => { const [plugin, part] = splitSwitchName(n); return this.#typesInUse(project, this.plugins.get(plugin)!, part).map((t) => ({ plugin: n, type: t })) })
      if (used.length) {
        const names = [...new Set(used.map((u) => u.plugin))]
        throw new SepareError(409, 'plugin_types_in_use', `The schema uses types provided by ${names.map((n) => `"${n}"`).join(', ')}: ${used.map((u) => u.type).join(', ')}`, { details: { types: used.map((u) => u.type), plugins: names }, hint: 'Remove those fields first, or resend with force: true' })
      }
    }
    if (opts.dryRun) return { changed }
    this.app.admin.updateProject(projectId, { settings: { plugins: all } })
    for (const n of pluginsOf) this.cache.clearPlugin(n, projectId)
    // Enablement changes the effective schema (plugin types) and validator availability.
    if (changed.length && pluginsOf.some((n) => this.plugins.get(n)!.def.schemaTypes?.length)) setImmediate(() => this.app.content.revalidateProject(projectId))
    return { changed }
  }

  /** TES-327: the options schema in a project: the plugin's fields plus the per-site values of the project's sites. */
  optionsSchema(project: Project, lp: LoadedPlugin): FieldDef[] {
    return withSiteOptions(lp.optionFields, siteIdsOf(project))
  }

  /** Asset documents of a project for image options (a dataset first, then the others). */
  #assetFinder(project: Project, first?: Dataset | null): AssetFinder {
    return (id) => {
      for (const ds of [...(first ? [first] : []), ...this.app.admin.datasets(project.id).filter((d) => d.id !== first?.id)]) {
        const d = this.app.content.getDocuments(ds, [id])[0]
        if (d) return d as Obj
      }
      return null
    }
  }

  /** The types of the plugin (or of one part) that the project's schema uses; types of a part that is off already count as gone. */
  #typesInUse(project: Project, lp: LoadedPlugin, part: string | null): string[] {
    const provided = new Set((lp.def.schemaTypes ?? []).map((t) => t.name).filter((n) => { const owner = lp.owners.types.get(n); return part ? owner === part : this.partOn(project, lp, owner) }))
    if (!provided.size) return []
    const stored = this.app.admin.schema(project.id).definition
    const used = new Set<string>()
    const walk = (fields: { type: string; fields?: unknown[]; of?: unknown[] }[] | undefined) => {
      for (const f of fields ?? []) {
        if (provided.has(f.type)) used.add(f.type)
        walk(f.fields as never)
        walk(f.of as never)
      }
    }
    for (const t of stored.types) walk(t.fields as never)
    return [...used]
  }

  /** Public description of an installed plugin for a project (the Studio and CLI read this). */
  describe(project: Project, lp: LoadedPlugin, includeHealth: boolean) {
    const d = lp.def
    const { options, secrets } = this.publicOptions(project, lp.name)
    const m = lp.manifest
    const state = pluginState(this.app, lp.name, { project }) // TES-677: source names the level that decided
    return {
      name: lp.name, version: lp.version, apiVersion: d.apiVersion, title: d.title ?? m?.title ?? lp.name, description: d.description ?? m?.description ?? '',
      enabled: state.enabled, source: state.source, enabledByDefault: lp.enabledByDefault, configured: this.projectSettings(project, lp.name).enabled !== undefined,
      // TES-892: its parts with their own switch (`<plugin>.<part>`).
      parts: lp.parts.map((p) => ({ name: p.name, title: p.title, description: p.description, ...pluginState(this.app, `${lp.name}.${p.name}`, { project }), enabledByDefault: p.enabledByDefault, instanceEnabled: this.instanceEnabled(`${lp.name}.${p.name}`) })),
      offByModule: this.offByModule(project, lp), // 0.54: off because a module it needs (ai) is off
      // 0.18 (TES-323): the instance switch (a project cannot turn on a plugin the instance has off) and listing data.
      instanceEnabled: this.instanceEnabled(lp.name),
      icon: lp.icon.icon, iconUrl: lp.icon.iconUrl, category: m?.category ?? null, author: m?.author ?? null, docs: m?.docs ?? m?.homepage ?? null,
      permissions: m?.permissions ?? null, network: m?.network ? { outbound: m.network.outbound === true, hosts: m.network.hosts ?? [], optionHosts: m.network.optionHosts ?? [], siteHosts: m.network.siteHosts === true, ...(m.network.anyHostWith ? { anyHostWith: m.network.anyHostWith } : {}) } : null,
      options, secrets, optionsSchema: this.optionsSchema(project, lp),
      // 0.21 (WS-W): which options this project sets itself, and which only the instance sets.
      overrides: Object.keys(this.projectSettings(project, lp.name).options ?? {}).filter((k) => !this.instanceOnly(lp).includes(k)), instanceOnlyOptions: this.instanceOnly(lp),
      provides: this.providesOf(lp),
      studio: lp.studio ? { entry: `/admin/plugins/${lp.name}/${lp.studio.entry}` } : null,
      routesBase: d.routes ? `/plugins/${lp.name}` : null,
      calls: lp.calls, // TES-327: the plugins whose routes it calls (ctx.plugins.call)
      // 2026-11-17: its settings screens (project pages: Settings › Plugin settings while it is on here).
      settings: lp.settings.map((p) => ({ id: p.id, title: p.title, description: p.description ?? null, scope: p.scope, icon: p.icon ?? null, component: !!p.component, tool: p.tool ?? null, part: p.part ?? null })),
      ...(includeHealth ? { health: { calls: lp.health.calls, failures: lp.health.failures, errors: lp.health.errors.filter((e) => e.projectId === project.id /* TES-219: only this project */) }, warnings: lp.warnings } : {}),
    }
  }

  /** What a plugin adds (Settings › Modules & plugins, the catalog). */
  providesOf(lp: LoadedPlugin) {
    const d = lp.def
    return {
      hooks: Object.keys(d.hooks ?? {}), includePrivate: lp.includePrivate, routes: !!d.routes, mcpTools: !!d.mcpTools,
      validators: Object.keys(d.validators ?? {}).map((v) => `${lp.name}.${v}`),
      schemaTypes: (d.schemaTypes ?? []).map((t) => t.name), studio: !!lp.studio, sitemap: typeof (d as { sitemap?: unknown }).sitemap === 'function', // 0.18
      automationSteps: ((d as { automationSteps?: { name?: string }[] }).automationSteps ?? []).map((st) => pluginStepType(lp.name, String(st?.name))), // WS-K
      fieldTypes: ((d as { fieldTypes?: { name?: string }[] }).fieldTypes ?? []).map((f) => String(f?.name)), // D6
      skills: this.skillsOf(lp).map((s) => s.name), // TES-323
      typeOptions: Object.keys((d as { typeOptions?: object }).typeOptions ?? {}), // 0.44 (TES-414)
      dashboardWidgets: lp.widgets.map((w) => ({ id: `${lp.name}.${w.name}`, scope: w.scope, title: w.title, category: w.category })), // TES-518
    }
  }

  /**
   * 0.18 (TES-323): skill folders of the plugins that are on for the instance, or (with a project) on in that project.
   * /v1/skills, MCP resources and `separe agents skills` serve them next to the core skills.
   */
  skillSources(project?: Project): PluginSkillSource[] {
    const out: PluginSkillSource[] = []
    for (const lp of this.plugins.values()) {
      if (!lp.skillsDir || !(project ? this.isEnabled(project, lp.name) : this.instanceEnabled(lp.name))) continue
      out.push({ plugin: lp.name, dir: lp.skillsDir })
    }
    return out
  }

  /** 0.18 (TES-323): the agent skills a plugin ships (`<skillsDir>/<name>/SKILL.md`), read through src/skills. */
  skillsOf(lp: LoadedPlugin): { name: string; dir: string }[] {
    if (!lp.skillsDir || !existsSync(lp.skillsDir)) return []
    return checkPluginSkills({ plugin: lp.name, dir: lp.skillsDir }).skills.map((s) => ({ name: s.name, dir: lp.skillsDir! }))
  }

  // ------------------------------------------------------------------ contexts

  /**
   * TES-471: a write hook's context is built once per write call (the core Ctx object) and plugin, not once per
   * document: options, secrets, image options and the API services are resolved once. Measured: 10 µs per build, half
   * of a 500-document write with three beforeWrite plugins. Any options change (configure(), Server admin › Modules & plugins, a reload
   * of the plugin, which is a new LoadedPlugin) bumps the generation, so a cached context never outlives its options.
   */
  #hookContexts = new WeakMap<Ctx, Map<LoadedPlugin, { gen: number; pctx: PluginContext<any> }>>()
  #optionsGen = 0
  /** Plugin options changed somewhere (a project, the instance): contexts cached for running writes are rebuilt. */
  optionsChanged() { this.#optionsGen++ }

  #hookContext(lp: LoadedPlugin, ctx: Ctx): PluginContext<any> {
    let byPlugin = this.#hookContexts.get(ctx)
    if (!byPlugin) { byPlugin = new Map(); this.#hookContexts.set(ctx, byPlugin) }
    const hit = byPlugin.get(lp)
    if (hit && hit.gen === this.#optionsGen) return hit.pctx
    const pctx = this.context(lp, ctx.project, ctx.ds, ctx.access)
    byPlugin.set(lp, { gen: this.#optionsGen, pctx })
    return pctx
  }

  context(lp: LoadedPlugin, project: Project, ds: Dataset | null, access: Access | null, opts: { /** TES-534: an onPublish hook (the anonymous intake may schedule jobs) */ hook?: boolean; /** TES-549: a background job's run */ job?: boolean } = {}): PluginContext<any> {
    const p = access?.principal
    // 0.32: `label` names the actor for records a plugin keeps (a deploy history): the user's name, the token's label.
    const actor = !p ? { kind: 'system' as const, id: 'system', label: 'System' }
      : p.kind === 'user' ? { kind: 'user' as const, id: p.user.id, label: p.user.name || p.user.email }
      : p.kind === 'personal' ? { kind: 'user' as const, id: p.user.id, label: p.user.name || p.user.email, via: 'agent' } // a personal agent token acts as its user
      : p.kind === 'token' ? { kind: 'token' as const, id: p.token.id, label: p.token.label || p.token.id }
      : { kind: 'anonymous' as const, id: 'anonymous', label: 'Anonymous' }
    const pid = project.id
    const name = lp.name
    const data = this.data
    const ctx: Ctx | null = ds && access ? { project, ds, access } : null
    // TES-327: image options carry their asset's URL; ctx.siteOptions(site) applies a site's per-site values.
    const options = resolveImageOptions(lp.optionFields, this.options(project, name), this.#assetFinder(project, ds))
    const app = this.app
    const settings = project.settings as unknown as Obj
    const lc = getLocaleConfig(project.settings)
    const out: PluginContext<any> = {
      plugin: { name, version: lp.version, apiVersion: Number(lp.def.apiVersion ?? PLUGIN_API_VERSION) } as never,
      project: {
        id: pid, name: project.name, settings: clone(settings),
        // v2: the project's locales, and which optional modules are on (lazy: most hooks never read it).
        locales: lc.locales, defaultLocale: lc.defaultLocale,
        get modules() { return projectModules(app, pid) },
      } as never,
      // TES-1025: whose project this is, and whether the server has other organizations (a service they share needs a border).
      get organization() {
        const all = app.identity.orgs.list(), own = all.find((o) => o.id === project.organizationId)
        return { id: project.organizationId, slug: own?.slug ?? null, name: own?.name ?? null, only: all.length < 2 }
      },
      dataset: ds ? { name: ds.name, visibility: ds.visibility } : null,
      options,
      get parts() { return app.plugins.partsOf(project, lp) }, // TES-892
      siteOptions: (site?: string | null) => siteOptions(lp.optionFields, options, site),
      get brand() { return pluginBrand(app, project) }, // TES-959
      actor,
      store: {
        get: (key) => data.get(pid, name, key) as never,
        set: (key, value) => data.set(pid, name, key, value),
        delete: (key) => data.delete(pid, name, key),
        list: (prefix) => data.list(pid, name, prefix) as never,
      },
      log: this.#logger(lp, pid),
      // 0.44 (TES-414): a folder for files the plugin can recompute (rendered images); created by the plugin when needed.
      cacheDir: join(app.config.dataDir, 'cache', 'plugins', name, pid),
      // 0.44 (TES-414): the server's public address, for absolute URLs of the plugin's own routes (no trailing slash).
      get publicUrl() { return app.config.publicUrl },
      content: ctx ? this.#contentApi(lp, ctx) : null,
      // 0.18 (TES-323): plugin API v2 services (src/plugins/apis.ts). Version-1 plugins get them too; they are additive.
      ...buildApis(this.#apiHost, { name, manifest: lp.manifest, includePrivate: lp.includePrivate, calls: lp.calls }, project, ds, access, options, { job: opts.job }),
      // TES-534: durable background jobs of this plugin in this project (src/plugins/jobs.ts).
      jobs: jobsApi(this.#jobsHost, name, project, ds, access, { hook: opts.hook }),
    } as PluginContext<any>
    return out
  }

  #apiHost = {
    app: undefined as unknown as App, // set in the constructor
    data: undefined as unknown as PluginDataStore,
    cache: undefined as unknown as PluginCache,
    asPlugin: <T>(name: string, fn: () => T, opts: { guard?: boolean } = {}): T => {
      if (this.#inBeforeWrite && opts.guard !== false) throw new Error('ctx.assets cannot write from beforeWrite (it runs inside a transaction)')
      return this.#asPlugin(name, fn)
    },
    configure: (projectId: string, name: string, patch: { options?: Obj }) => this.configure(projectId, name, patch),
    isEnabled: (project: Project, name: string) => this.isEnabled(project, name),
    pluginNames: () => [...this.plugins.keys()],
    // 0.20 (TES-328): ctx.plugins.callTool. The tool list is built for the caller (tools of enabled plugins only, as
    // their mcpTools(tc) offers them), the permission is checked like an MCP call, and the run is isolated as usual.
    callTool: async (project: Project, ctx: Ctx, from: string, tool: string, args: Obj): Promise<unknown> => {
      const t = this.tools(project, ctx.access, '').find((x) => x.name === tool)
      if (!t) throw new SepareError(404, 'not_found', `No plugin enabled in this project offers the tool ${tool}`, { hint: 'Check ctx.plugins.enabled(name) first; a plugin may offer no tools until it is configured' })
      if (t.plugin === from) throw new SepareError(400, 'bad_request', `${tool} is this plugin's own tool; call its code directly`)
      if (t.perm && !can(ctx.access, t.perm as Permission, ctx.ds.name)) throw forbidden(t.perm)
      return t.run(args, ctx)
    },
    callRoute: (project: Project, ds: Dataset | null, access: Access, from: string, target: string, req: PluginCallRequest) => this.#callRoute(project, ds, access, from, target, req),
  }

  /**
   * TES-327: ctx.plugins.call. Runs a route of another plugin enabled in the project in-process, as the caller: the
   * target's route sees the caller's access (not re-resolved, so token scopes stay), its own permission checks apply,
   * and calls stay in the caller's project. A plugin may only call the plugins it declares in `calls`.
   */
  async #callRoute(project: Project, ds: Dataset | null, access: Access, from: string, target: string, req: PluginCallRequest): Promise<PluginCallResult> {
    const caller = this.plugins.get(from)
    if (typeof target !== 'string' || !PLUGIN_NAME_RE.test(target)) throw new SepareError(400, 'bad_request', 'ctx.plugins.call needs a plugin name, e.g. ctx.plugins.call("seo", "GET", `/${ctx.project.id}/meta`)')
    if (target === from) throw new SepareError(400, 'bad_request', `"${from}" cannot call its own routes through ctx.plugins.call; call its code directly`)
    if (!caller?.calls.includes(target)) {
      throw new SepareError(403, 'plugin_call_not_declared', `Plugin "${from}" does not declare calls to "${target}"`, {
        details: { plugin: from, target, declared: caller?.calls ?? [] },
        hint: `Add "${target}" to the plugin's calls: calls: ["${target}"] in the definition (or "calls" in manifest.json)`,
      })
    }
    if (!this.isEnabled(project, target)) throw new SepareError(404, 'plugin_disabled', `Plugin "${target}" is not enabled in project ${project.id}`, { hint: `Check ctx.plugins.enabled("${target}") first` })
    const method = String(req.method ?? 'GET').toUpperCase()
    if (!['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method)) throw new SepareError(400, 'bad_request', `ctx.plugins.call: unsupported method ${method}`)
    const path = String(req.path ?? '')
    if (!path.startsWith('/') || /(^|\/)\.\.?(\/|$)|[?#\\]/.test(path)) throw new SepareError(400, 'bad_request', 'ctx.plugins.call: the path starts with "/" and is relative to the plugin\'s routes, e.g. `/${ctx.project.id}/robots`; pass the query in { query }')
    const chain = CALL_CHAINS.get(access) ?? [from]
    if (chain.includes(target) || chain.length > 4) throw new SepareError(508, 'plugin_call_loop', `Plugin calls loop: ${[...chain, target].join(' → ')}`, { hint: 'Plugins must not call each other in a circle' })
    const routes = this.routeApp(target)
    if (!routes) throw new SepareError(404, 'not_found', `Plugin "${target}" has no routes`)
    const url = new URL(`http://plugin.call/plugins/${target}${path}`)
    for (const [k, v] of Object.entries(isObj(req.query) ? req.query : {})) if (v !== undefined && v !== null && v !== '') url.searchParams.set(k, String(v))
    if (ds && !url.searchParams.has('dataset')) url.searchParams.set('dataset', ds.name)
    const inner: Access = { ...access }
    CALL_CHAINS.set(inner, [...chain, target])
    const headers: Record<string, string> = { accept: 'application/json' }
    let body: string | undefined
    if (req.body !== undefined && method !== 'GET' && method !== 'HEAD') { body = JSON.stringify(req.body); headers['content-type'] = 'application/json' }
    const res = await routes.fetch(new Request(url, { method, headers, body }), { [PARENT_VARS]: { principal: access.principal, [CALL_ACCESS]: inner } })
    if (res.headers.has(NO_ROUTE_HEADER)) throw new SepareError(404, 'not_found', `Plugin "${target}" has no route ${method} ${path}`)
    const text = await res.text()
    let data: unknown = text
    if ((res.headers.get('content-type') ?? '').includes('json')) { try { data = text ? JSON.parse(text) : null } catch { data = text } }
    if (res.status >= 400) {
      const e = isObj(data) && isObj(data.error) ? data.error : {}
      throw new SepareError(res.status, typeof e.code === 'string' ? e.code : 'plugin_call_failed', typeof e.message === 'string' ? e.message : `${target} answered HTTP ${res.status}`, { details: { plugin: from, target, ...(e.details !== undefined ? { details: e.details } : {}) }, ...(typeof e.hint === 'string' ? { hint: e.hint } : {}) })
    }
    return { status: res.status, headers: Object.fromEntries(res.headers), data }
  }

  #contentApi(lp: LoadedPlugin, ctx: Ctx): NonNullable<PluginContext['content']> {
    const guard = <T>(fn: () => T): T => {
      if (this.#inBeforeWrite) throw new Error('ctx.content cannot write from beforeWrite (it runs inside a transaction); modify `doc` instead')
      return this.#asPlugin(lp.name, fn)
    }
    return {
      query: (q, params = {}, perspective = 'drafts', opts = {}) => {
        if (opts.visibility !== undefined && opts.visibility !== 'public') throw new TypeError('ctx.content.query: visibility is "public" or left out')
        if (opts.visibility && perspective !== 'published') throw new TypeError('ctx.content.query: visibility "public" reads published content: pass the perspective "published"')
        return this.app.content.query(ctx, q, params, perspective, opts.visibility ? { visibility: opts.visibility } : {}).result as never
      },
      getDocument: (id) => this.app.content.documentsFor(ctx, [id])[0] ?? null, // TES-217: with the caller's read rules
      // TES-757: a value derived from what the caller reads, kept with the caller's view (per plugin and key).
      memo: (key, compute, opts = {}) => {
        if (typeof key !== 'string' || !key || key.length > 200) throw new TypeError('ctx.content.memo keys must be 1-200 characters')
        return this.app.content.memo(ctx, opts.perspective ?? 'drafts', `${lp.name}\u0000${key}`, compute)
      },
      // TES-584: a plugin never answers for a person: the review options are the server's.
      actions: (actions, opts = {}) => guard(() => this.app.content.actions(ctx, actions as never, { ...opts, review: undefined })),
      mutate: (mutations, opts = {}) => guard(() => this.app.content.mutate(ctx, mutations as never, { ...opts, review: undefined })),
    }
  }

  #logger(lp: LoadedPlugin, projectId?: string) {
    const prefix = `[plugin:${lp.name}]`
    const keep = (level: string, message: string) => this.#health(lp, { at: nowIso(), where: `log.${level}`, projectId, message })
    return {
      info: (m: string, d?: unknown) => console.log(prefix, m, ...(d === undefined ? [] : [d])),
      warn: (m: string, d?: unknown) => { console.warn(prefix, m, ...(d === undefined ? [] : [d])); keep('warn', m) },
      error: (m: string, d?: unknown) => { console.error(prefix, m, ...(d === undefined ? [] : [d])); keep('error', m) },
    }
  }

  // WS-K (0.10): what automation plugin steps use (PluginStepHost); calls are counted and failures kept in health.
  stepLogger(name: string, projectId: string) { const lp = this.plugins.get(name); return lp ? this.#logger(lp, projectId) : { info: () => {}, warn: () => {}, error: () => {} } }
  stepCalled(name: string) { const lp = this.plugins.get(name); if (lp) lp.health.calls++ }
  /** 0.20 (TES-328): the plugin context of a step, acting as the automation's run-as credential (sctx.ctx). */
  stepContext(name: string, ctx: Ctx): PluginContext<any> {
    const lp = this.plugins.get(name)
    if (!lp) throw new SepareError(404, 'plugin_disabled', `Plugin "${name}" is not loaded`)
    return this.context(lp, ctx.project, ctx.ds, ctx.access)
  }
  stepFailed(name: string, where: string, projectId: string, err: unknown) { const lp = this.plugins.get(name); if (lp) this.#fail(lp, where, projectId, err) }

  #health(lp: LoadedPlugin, e: HealthEntry) {
    const top = lp.health.errors[0]
    if (top && top.where === e.where && top.message === e.message && top.projectId === e.projectId) { top.at = e.at; top.count = (top.count ?? 1) + 1; return }
    lp.health.errors.unshift(e)
    if (lp.health.errors.length > HEALTH_LIMIT) lp.health.errors.length = HEALTH_LIMIT
  }

  /** TES-587: record a failure of a plugin's code that runs outside this class (file sources, src/files/plugins.ts). */
  recordFailure(lp: LoadedPlugin, where: string, projectId: string | undefined, err: unknown) { this.#fail(lp, where, projectId, err) }

  #fail(lp: LoadedPlugin, where: string, projectId: string | undefined, err: unknown) {
    lp.health.failures++
    const message = errMessage(err)
    this.#health(lp, { at: nowIso(), where, projectId, message })
    console.error(`[plugin:${lp.name}] ${where} failed${projectId ? ` (project ${projectId})` : ''}: ${message}`)
  }

  /** Run async plugin code detached from the request, with a timeout and error isolation. */
  #detached(lp: LoadedPlugin, where: string, projectId: string, fn: () => unknown) {
    lp.health.calls++
    const run = (async () => {
      let timer: NodeJS.Timeout | undefined
      try {
        const r = fn()
        if (isThenable(r)) {
          await Promise.race([r, new Promise((_, rej) => { timer = setTimeout(() => rej(new Error(`timed out after ${HOOK_TIMEOUT_MS} ms`)), HOOK_TIMEOUT_MS); timer.unref?.() })])
        }
      } catch (e) {
        this.#fail(lp, where, projectId, e)
      } finally {
        if (timer) clearTimeout(timer)
      }
    })()
    this.#pending.add(run)
    run.finally(() => this.#pending.delete(run))
  }

  // ------------------------------------------------------------------ wiring into the services

  #attach() {
    const app = this.app
    const hooks: WriteHooks = {
      beforeWrite: (ctx, w) => this.#beforeWrite(ctx, w),
      pluginRules: (project) => (this.plugins.size ? (rule, value, info) => this.#runRule(project, rule, value, info) : undefined),
    }
    app.content.hooks = hooks
    // onPublish rides on the shared commit listeners (WS-D), which also see server-managed writes (assets).
    app.content.listen({ name: 'plugins', drafts: true, inTransaction: false, run: (ctx, w) => {
      if (!this.plugins.size) return
      // TES-323: ctx.cache entries are computed from content; a publish (or an unpublish/delete of a published
      // document) empties them in the project.
      // TES-470: private documents (form submissions arrive here too) only count for plugins that may read them, so
      // a stream of anonymous submissions does not keep emptying every plugin's cache.
      const isPrivate = this.#isPrivate(ctx.project.id)
      const seesPrivate = this.enabledFor(ctx.project).some((lp) => lp.includePrivate)
      const counts = (d: Doc) => { const prev = w.previous?.get(d._id); return seesPrivate || !isPrivate(d) || (!!prev && !isPrivate(prev)) } // public before counts too
      const published = w.upserts.filter((d) => !d._id.startsWith('drafts.') && !String(d._type).startsWith('separe.') && counts(d))
      const unpublished = w.deletes.filter((id) => !id.startsWith('drafts.')).map((id) => w.previous?.get(id)).filter((d): d is Doc => !!d && counts(d))
      // TES-982: a file that turned private leaves what plugins computed from it, too.
      const closed = w.upserts.filter((d) => { const prev = isPrivateLibraryFile(d) ? w.previous?.get(d._id) : undefined; return !!prev && !isPrivateLibraryFile(prev) })
      if (published.length || unpublished.length || closed.length) this.cache.published(ctx.project.id, [...published, ...unpublished, ...closed])
      this.#onPublish(ctx, w.transactionId, w.upserts.filter((d) => !d._id.startsWith('drafts.') && !String(d._type).startsWith('separe.')), (id) => w.previous?.get(id) ?? null)
      // TES-549: new files in the media library (an upload, an import, a replacement's new file), not metadata edits.
      const uploaded = w.upserts.filter((d) => (d._type === 'separe.imageAsset' || d._type === 'separe.fileAsset') && !w.previous?.get(d._id))
      if (uploaded.length) this.#onAssetUpload(ctx, w.transactionId, uploaded)
    } })
    app.schemas.pluginTypes = (pid) => this.schemaTypes(pid)
    app.schemas.pluginGeneration = (pid) => this.#typesKey(pid)
    app.schemas.pluginTypeOptions = () => this.typeOptionChecks() // 0.44 (TES-414)
    app.schemas.pluginValidators = () => new Set([...this.plugins.values()].flatMap((lp) => Object.keys(lp.def.validators ?? {}).map((v) => `${lp.name}.${v}`)))
  }

  /**
   * 0.44 (TES-414): the `typeOptions` checks of the loaded plugins, by key of a type's `options` (first plugin wins).
   * A check that throws is reported as an issue at the key and recorded in the plugin's health; it never crashes a save.
   */
  typeOptionChecks(): Map<string, TypeOptionCheck> {
    const out = new Map<string, TypeOptionCheck>()
    for (const lp of this.plugins.values()) {
      const checks = (lp.def as { typeOptions?: Record<string, (v: unknown, i: unknown) => unknown> }).typeOptions
      if (!isObj(checks)) continue
      for (const [key, fn] of Object.entries(checks)) {
        if (out.has(key) || typeof fn !== 'function') continue
        out.set(key, (value, info) => {
          try {
            const r = fn(value, info)
            return (Array.isArray(r) ? r : []).filter(isObj).map((i) => ({ path: typeof i.path === 'string' ? i.path : '', message: `${String(i.message ?? 'invalid')} (plugin ${lp.name})` }))
          } catch (e) {
            this.#fail(lp, `typeOptions.${key}`, undefined, e)
            return [{ path: '', message: `The ${lp.name} plugin could not check options.${key}: ${(e as Error).message}` }]
          }
        })
      }
    }
    return out
  }

  #withTypes() { return [...this.plugins.values()].filter((lp) => lp.def.schemaTypes?.length) }

  #typesKey(projectId: string): string {
    const withTypes = this.#withTypes()
    if (!withTypes.length) return ''
    const project = this.app.admin.project(projectId)
    return project ? withTypes.filter((lp) => this.isEnabled(project, lp.name)).map((lp) => [lp.name, ...lp.parts.filter((p) => this.partOn(project, lp, p.name)).map((p) => p.name)].join('.')).join(',') : ''
  }

  /** Types contributed by plugins enabled in a project, each marked with `plugin: <name>`. */
  schemaTypes(projectId: string): TypeDef[] {
    const withTypes = this.#withTypes()
    if (!withTypes.length) return []
    const project = this.app.admin.project(projectId)
    if (!project) return []
    const out: TypeDef[] = []
    const seen = new Set<string>()
    for (const lp of withTypes) {
      if (!this.isEnabled(project, lp.name)) continue
      for (const t of lp.def.schemaTypes as TypeDef[]) {
        if (!this.partOn(project, lp, lp.owners.types.get(t.name))) continue
        if (seen.has(t.name)) continue // first plugin wins; later duplicates are ignored
        seen.add(t.name)
        out.push({ ...clone(t), fields: clone(t.fields ?? []), plugin: lp.name })
      }
    }
    return out
  }

  /** TES-244: is this document private (private type, private document of a per-document type, private asset)? */
  #isPrivate(projectId: string): (d: Doc | null | undefined) => boolean {
    const priv = privacyOf(this.app.schemas.get(projectId))
    return (d) => !!d && isPrivateDoc(d, priv)
  }

  #beforeWrite(ctx: Ctx, w: Parameters<NonNullable<WriteHooks['beforeWrite']>>[1]): Doc | void {
    let doc = w.doc
    const isPrivate = this.#isPrivate(ctx.project.id)
    const priv = isPrivate(w.doc) || isPrivate(w.previous)
    for (const lp of this.enabledFor(ctx.project)) {
      const hook = lp.def.hooks?.beforeWrite
      if (!hook) continue
      if (priv && !lp.includePrivate) continue // TES-244: private documents only reach plugins that opted in
      lp.health.calls++
      const event = {
        ctx: this.#hookContext(lp, ctx), id: w.id, operation: w.operation, doc, previous: w.previous ? clone(w.previous) : null,
        isDraft: w.id.startsWith('drafts.'), dryRun: w.dryRun,
        reject: (message: string, details?: unknown): never => { throw new PluginRejection(String(message), details) },
      }
      let r: unknown
      this.#inBeforeWrite++
      try { r = hook(event as never) } catch (e) {
        if (e instanceof PluginRejection) {
          throw new SepareError(422, 'plugin_rejected', `${lp.name}: ${e.message}`, { details: { plugin: lp.name, documentId: w.id, ...(e.details !== undefined ? { details: e.details } : {}) } })
        }
        if (e instanceof SepareError) throw e
        if (isPluginError(e)) throw fromPluginError(lp, e)
        this.#fail(lp, 'beforeWrite', ctx.project.id, e)
        throw pluginError(lp, 'beforeWrite', e)
      } finally {
        this.#inBeforeWrite--
      }
      if (isThenable(r)) {
        r.catch(() => {})
        const e = new Error('beforeWrite must be synchronous (it returned a Promise)')
        this.#fail(lp, 'beforeWrite', ctx.project.id, e)
        throw pluginError(lp, 'beforeWrite', e)
      }
      if (doc && isObj(r)) doc = r as Doc
    }
    return doc ?? undefined
  }

  /** `onPublish` of every enabled plugin, for the documents a commit wrote under their published ids. */
  #onPublish(ctx: Ctx, transactionId: string, published: Doc[], previous: (id: string) => Doc | null) {
    if (!published.length || !this.detachedHooks) return
    const plugins = this.enabledFor(ctx.project).filter((lp) => lp.def.hooks?.onPublish)
    if (!plugins.length) return
    const origin = new Set(this.#chain())
    const isPrivate = this.#isPrivate(ctx.project.id)
    // TES-244; TES-858: and without private fields (they reach plugins with includePrivate only).
    const schema = this.app.schemas.get(ctx.project.id)
    const publicPublished = published.filter((d) => !isPrivate(d) && !isPrivate(previous(d._id))).map((d) => withoutPrivateFields(d, schema))
    for (const lp of plugins) {
      if (origin.has(lp.name)) continue // a plugin's own writes do not re-trigger it
      const docs = lp.includePrivate ? published : publicPublished
      if (!docs.length) continue
      const pctx = this.context(lp, ctx.project, ctx.ds, ctx.access, { hook: true })
      const documents = clone(docs)
      this.#detached(lp, 'onPublish', ctx.project.id, () => lp.def.hooks!.onPublish!({ ctx: pctx, transactionId, documents } as never))
    }
  }

  /**
   * TES-549: `onAssetUpload` of every enabled plugin, for the asset documents a commit created, with the uploader's
   * context (detached like onPublish). Private files (form uploads) only reach plugins with includePrivate; a plugin's
   * own uploads (ctx.assets.upload) do not trigger it.
   */
  #onAssetUpload(ctx: Ctx, transactionId: string, assets: Doc[]) {
    if (!this.detachedHooks) return
    const plugins = this.enabledFor(ctx.project).filter((lp) => lp.def.hooks?.onAssetUpload)
    if (!plugins.length) return
    const origin = new Set(this.#chain())
    for (const lp of plugins) {
      if (origin.has(lp.name)) continue
      const list = lp.includePrivate ? assets : assets.filter((d) => d.private !== true && !isPrivateLibraryFile(d))
      if (!list.length) continue
      const pctx = this.context(lp, ctx.project, ctx.ds, ctx.access, { hook: true })
      const documents = clone(list)
      this.#detached(lp, 'onAssetUpload', ctx.project.id, () => lp.def.hooks!.onAssetUpload!({ ctx: pctx, transactionId, assets: documents } as never))
    }
  }

  #runRule(project: Project, rule: PluginRule, value: unknown, info: PluginRuleInfo): PluginRuleIssue[] {
    const level = rule.level ?? 'error'
    const [name, fn] = String(rule.plugin).split('.')
    const lp = this.plugins.get(name)
    const skip = (message: string, code = 'plugin_unavailable'): PluginRuleIssue[] => [{ message, level: 'warning', code }]
    if (!lp) return skip(`Plugin "${name}" is not installed on this server; rule ${rule.plugin} was skipped`)
    if (!this.isEnabled(project, name)) return skip(`Plugin "${name}" is disabled in this project; rule ${rule.plugin} was skipped`)
    const part = lp.owners.validators.get(fn)
    if (!this.partOn(project, lp, part)) return skip(`"${lp.parts.find((p) => p.name === part)!.title}" of the plugin "${name}" is off in this project; rule ${rule.plugin} was skipped`)
    const validator = lp.def.validators?.[fn]
    if (!validator) return skip(`Plugin "${name}" has no validator "${fn}"`)
    lp.health.calls++
    let r: unknown
    try {
      const st = project.settings as unknown as Obj
      const lc = getLocaleConfig(project.settings)
      const app = this.app
      const docType = typeof (info.document as Obj | undefined)?._type === 'string' ? String((info.document as Obj)._type) : null
      r = validator(value, { document: info.document as Doc, path: info.path, parent: info.parent, ruleOptions: rule.options ?? {}, options: this.options(project, name),
        project: {
          id: project.id, locales: lc.locales, defaultLocale: lc.defaultLocale, // TES-323: locales
          // 0.54: the document types with a URL (a permalink for the project or a site), computed when read.
          get routedTypes() { return routedTypeNames(st) },
        },
        // 0.54: the document's type (expanded, a copy), computed when read: a validator can follow the type's options.
        get type() { const t = docType ? app.schemas.get(project.id).get(docType) : undefined; return t ? clone(t) as never : null },
        /** The field that names documents of this type (ctx.schema.titleField), computed when read. */
        get titleField() { return docType ? titleField(app.schemas.get(project.id).get(docType)) ?? null : null },
        forPublish: info.forPublish, field: info.field ? clone(info.field) : null })
    } catch (e) {
      this.#fail(lp, `validator ${fn}`, project.id, e)
      return skip(`Validator ${rule.plugin} failed (${errMessage(e)}); the rule was skipped`, 'plugin_error')
    }
    if (isThenable(r)) {
      r.catch(() => {})
      this.#fail(lp, `validator ${fn}`, project.id, new Error('validators must be synchronous'))
      return skip(`Validator ${rule.plugin} is asynchronous, which is not supported; the rule was skipped`, 'plugin_error')
    }
    if (r === true || r === undefined || r === null) return []
    if (r === false) return [{ message: rule.message ?? `Failed ${rule.plugin}`, level }]
    if (typeof r === 'string') return [{ message: r, level }]
    const list = Array.isArray(r) ? r : [r]
    return list.filter(isObj).map((i) => ({
      message: typeof i.message === 'string' ? i.message : rule.message ?? `Failed ${rule.plugin}`,
      level: i.level === 'warning' || i.level === 'error' ? i.level : level,
      path: typeof i.path === 'string' && /^[A-Za-z0-9_.[\]]+$/.test(i.path) ? i.path : undefined,
    }))
  }

  // ------------------------------------------------------------------ routes & MCP

  /**
   * 0.21 (WS-W): the route app of a plugin with routes, built on first use and dropped when the plugin unloads, so
   * plugins installed or uninstalled at runtime gain and lose their routes at once. src/server/routes/plugins.ts
   * dispatches /plugins/<name>/* here with the parent request's context variables (env[PARENT_VARS]).
   */
  routeApp(name: string): Hono<any> | null {
    const lp = this.plugins.get(name)
    if (!lp?.def.routes) return null
    const hit = this.#routeApps.get(name)
    if (hit && hit.lp === lp) return hit.app
    const app = this.#buildRoutes(lp)
    this.#routeApps.set(name, { lp, app })
    return app
  }

  #buildRoutes(lp: LoadedPlugin): Hono<any> | null {
    const router = new Hono<any>()
    const apiFor = (part?: string) => ({
      name: lp.name,
      context: (c: Context, opts: { project?: string; dataset?: string; permission?: Permission | 'public' | null } = {}) => this.#routeContext(lp, c, opts, part),
      // TES-323 (N2): Cache-Control from the project's cache settings, an ETag over the content version, Cache-Tag; 304 when it matches.
      cache: (c: Context, pctx: PluginContext<any>, opts: { tags?: string[]; extra?: unknown; ownLimit?: boolean } = {}) => this.#httpCache(lp, c, pctx, opts),
      // TES-471: the caller's address as the core sees it (X-Forwarded-For only from SEPARE_TRUSTED_PROXIES), for rate limits.
      clientIp: (c: Context) => clientIp(c),
      // TES-1036: one way to read a JSON body, whatever the content type says; no body is {} only where the route allows it.
      body: async (c: Context, opts: { optional?: boolean } = {}): Promise<Obj> => {
        const text = await c.req.text()
        let b: unknown
        try { b = text.trim() ? JSON.parse(text) : opts.optional ? {} : undefined } catch { b = undefined }
        if (!isObj(b)) throw new SepareError(400, 'bad_request', 'The body must be a JSON object', { hint: 'Send a JSON object, such as { "dryRun": true }' })
        return b
      },
    })
    // TES-323: a plugin that is off for the instance has no routes at all (project enablement is checked by api.context).
    router.use('*', async (c, next) => {
      if (!this.instanceEnabled(lp.name) || this.plugins.get(lp.name) !== lp) throw new SepareError(404, 'plugin_disabled', `Plugin "${lp.name}" is off for this instance`, { hint: 'An instance admin turns it on in Server admin › Modules & plugins (PATCH /v1/instance/plugins, MCP update_settings { scope: "instance", section: "plugins" })' })
      await next()
      const spend = this.#spending.get(c.req.raw)
      // At most a second per answer: one that waits for something else is not the caller's time.
      if (spend && !spend.free) this.#anonymousTime.charge(spend.key, Math.min(1000, Math.max(ANONYMOUS_QUERY_BUDGET.minMissMs, performance.now() - spend.from)))
    })
    try {
      lp.def.routes!(router as never, apiFor() as never)
      for (const p of lp.parts) p.routes?.(router, apiFor(p.name)) // TES-892: api.context answers 404 while the part is off
    } catch (e) {
      this.#fail(lp, 'routes', undefined, e)
      return null
    }
    router.onError((err, c) => {
      // TES-219: record the project so its admins (and only they) see the failure in Settings › Modules & plugins.
      // WS-O3 (O3-13): only callers with access to the project file errors under it (the project comes from the URL).
      const named = c.req.param('pid') ?? c.req.query('project')
      let pid: string | undefined
      try { pid = named && this.app.admin.project(named) && this.app.identity.access(c.get('principal'), named).perms.size ? named : undefined } catch { pid = undefined }
      const e = err instanceof SepareError ? err : isPluginError(err) ? fromPluginError(lp, err) : (this.#fail(lp, 'route', pid, err), pluginError(lp, 'route', err))
      // Errors are never cached, even when api.cache() already set public headers for the answer.
      for (const h of ['ETag', 'Cache-Tag', 'Surrogate-Key']) c.header(h, undefined)
      c.header('Cache-Control', PRIVATE_CACHE_CONTROL)
      if (e.headers) for (const [k, v] of Object.entries(e.headers)) c.header(k, v)
      return c.json(e.toJSON(), e.status as never)
    })
    const app = new Hono<any>()
    // The parent request's variables (principal, firewall decision, …) for the plugin's handlers.
    app.use('*', async (c, next) => {
      const vars = (c.env as Record<symbol, unknown> | undefined)?.[PARENT_VARS]
      if (isObj(vars)) for (const [k, v] of Object.entries(vars)) c.set(k as never, v as never)
      await next()
    })
    app.route(`/plugins/${lp.name}`, router)
    app.notFound((c) => c.body(null, 404, { [NO_ROUTE_HEADER]: '1' }))
    return app
  }

  #httpCache(lp: LoadedPlugin, c: Context, pctx: PluginContext<any>, opts: { tags?: string[]; extra?: unknown; ownLimit?: boolean }): Response | null {
    c.header('Vary', 'Authorization')
    const anonymous = ((c.get('principal') as { kind?: string } | undefined)?.kind ?? 'anonymous') === 'anonymous'
    const project = this.app.admin.project(pctx.project.id)
    const ds = project && pctx.dataset ? this.app.admin.dataset(project.id, pctx.dataset.name) : undefined
    const cacheable = (c.req.method === 'GET' || c.req.method === 'HEAD') && anonymous && !!project && !!ds && ds.visibility === 'public'
    if (!cacheable) { c.header('Cache-Control', PRIVATE_CACHE_CONTROL); return null }
    // TES-327: the settings of the plugins it calls are part of the answer too.
    const called = lp.calls.map((n) => [n, this.isEnabled(project, n), this.#stampOptions(project, n)])
    const stamp = JSON.stringify([c.req.path, c.req.query(), this.#stampOptions(project, lp.name), called, this.partsOf(project, lp), this.app.schemas.get(project.id).version, lp.version, opts.extra ?? null])
    const etag = `W/"${this.app.admin.contentVersion(ds.id)}-${createHash('sha1').update(stamp).digest('hex').slice(0, 16)}"`
    c.header('ETag', etag)
    c.header('Cache-Control', publicCacheControl(project.settings))
    // R-07: every tag in the project's namespace, the plugin's own tags too (`seo` and `separe:seo` become `separe:<pid>:seo`).
    const tags = [projectTag(project.id), datasetTag(project.id, ds.name), pluginTag(project.id, lp.name), ...(opts.tags ?? []).filter((t) => typeof t === 'string' && /^[\w:.-]{1,100}$/.test(t)).map((t) => pluginCustomTag(project.id, t))]
    c.header('Cache-Tag', tags.join(','))
    c.header('Surrogate-Key', tags.join(' '))
    const spend = this.#spending.get(c.req.raw)
    if (c.req.header('if-none-match') === etag) { if (spend) spend.free = true; return c.body(null, 304) }
    // TES-1029: the answer has to be built: a network that used up its time waits. Work with a limit of its own (share cards
    // stand in a line to be drawn) is not measured here: the time in the line is not the caller's.
    if (spend && opts.ownLimit) spend.free = true
    else if (spend) { const left = this.#anonymousTime.check(spend.key); if (!left.ok) { spend.free = true; throw pluginRateLimited(left.retryAfter) } }
    return null
  }

  /**
   * What an ETag knows about a plugin's settings: the options in effect (field defaults, Server admin › Modules & plugins, the config
   * file and the project's own), so a change at any level makes a new ETag. Secret options are left out: they never
   * shape a public answer, and a hash of one must not be sent to anonymous callers.
   */
  #stampOptions(project: Project, name: string): Obj {
    const lp = this.plugins.get(name)
    if (!lp) return {}
    return Object.fromEntries(Object.entries(this.options(project, name)).filter(([k]) => !lp.secrets.includes(k)))
  }

  /**
   * TES-1029: the time anonymous callers may spend on a plugin's public answers (llms.txt, page metadata), per
   * network across the server, like the time for uncached queries (src/server/routes/read-context.ts) and beside it. An
   * answer the caller has already (304) is free; signed-in callers and tokens are not limited.
   */
  #anonymousTime = new CostBucket(ANONYMOUS_QUERY_BUDGET.burstMs, ANONYMOUS_QUERY_BUDGET.refillMsPerSecond)
  #spending = new WeakMap<Request, { key: string; from: number; free?: boolean }>()
  /** For tests: the time anonymous callers have left. */
  get anonymousTime(): CostBucket { return this.#anonymousTime }

  /** TES-1033: delete the files plugins keep to answer faster (`ctx.cacheDir`): those of a project deleted for good, or of an uninstalled plugin. */
  dropCachedFiles(of: { projectId: string } | { plugin: string }): void {
    const root = join(this.app.config.dataDir, 'cache', 'plugins')
    if (!existsSync(root)) return
    const safe = (name: string) => /^[A-Za-z0-9_-]+$/.test(name)
    if ('plugin' in of) { if (safe(of.plugin)) rmSync(join(root, of.plugin), { recursive: true, force: true }); return }
    if (safe(of.projectId)) for (const plugin of readdirSync(root)) rmSync(join(root, plugin, of.projectId), { recursive: true, force: true })
  }

  /** Requests already counted toward the organization's API requests (a handler may ask for its context twice). */
  #charged = new WeakSet<Request>()

  #routeContext(lp: LoadedPlugin, c: Context, opts: { project?: string; dataset?: string; permission?: Permission | 'public' | null }, part?: string) {
    const pid = opts.project ?? c.req.param('pid') ?? c.req.query('project')
    if (!pid) throw new SepareError(400, 'bad_request', 'Which project? Use a :pid route param or ?project=')
    // TES-327: a ctx.plugins.call carries the caller's access; it stays in the caller's project.
    const inherited = c.get(CALL_ACCESS as never) as Access | undefined
    if (inherited && inherited.projectId !== pid) throw new SepareError(403, 'forbidden', 'ctx.plugins.call stays in the calling project', { hint: `Call /${inherited.projectId}/… routes` })
    // 0.121: a website calls /plugins/<name>/<project>/…; a wrong project id says where the ids are.
    const project = this.app.admin.project(pid)
    const unknown = () => new SepareError(404, 'not_found', `Project ${pid} not found`, { hint: `The project id follows the plugin name: /plugins/${lp.name}/<project>/… (Settings › API shows it; GET /v1/projects lists yours)` })
    if (!project) throw unknown()
    // TES-1031: outside the project, one without a public dataset answers like an unknown one, as the core's routes do. A
    // route without a permission (an incoming webhook) checks its caller itself.
    const caller = c.get('principal') as Principal
    if (!inherited && opts.permission !== null && !reachesProject(this.app, caller, pid) && !isPublicProject(this.app, pid)) throw unknown()
    if (!this.isEnabled(project, lp.name)) throw new SepareError(404, 'plugin_disabled', `Plugin "${lp.name}" is not enabled in project ${pid}`, { hint: `A project admin turns it on in Settings › Modules & plugins (MCP update_settings { section: "plugins", value: { "${lp.name}": true } })` })
    if (!this.partOn(project, lp, part)) {
      const name = `${lp.name}.${part}`
      throw new SepareError(404, 'plugin_disabled', `"${lp.parts.find((p) => p.name === part)!.title}" of the plugin "${lp.name}" is not enabled in project ${pid}`, { hint: `A project admin turns it on in Settings › Modules & plugins (MCP update_settings { section: "plugins", value: { "${name}": true } })` })
    }
    const access = inherited ?? this.app.identity.access(c.get('principal'), pid) // WS-B: custom roles + type scope
    // WS-O3 (O3-10): plugin routes live outside /v1/projects/:pid and /p/:pid, so the HTTP guard and the API request
    // count do not see them: writes to archived projects and suspended organizations are refused here, and every call
    // counts toward the organization's monthly API requests (429 past the quota, except for the superadmin).
    if (!['GET', 'HEAD', 'OPTIONS'].includes(c.req.method)) assertWritable(this.app.admin, project.id)
    const pr = access.principal
    // A nested call is part of the request, and so is a second api.context() of one handler: a request counts once.
    if (!inherited && !this.#charged.has(c.req.raw)) {
      this.#charged.add(c.req.raw)
      chargeApiRequest(this.app, project.organizationId, pr.kind === 'user' && !!pr.user.isInstanceAdmin)
    }
    const perm = opts.permission === undefined ? 'content:read' : opts.permission
    const ds = this.app.dataset(project, opts.dataset ?? c.req.query('dataset') ?? undefined)
    if (perm === 'public') {
      if (!inherited && access.principal.kind === 'anonymous' && !this.#spending.has(c.req.raw)) this.#spending.set(c.req.raw, { key: networkKey(clientIp(c)), from: performance.now() })
      // A website-facing route: published content of a public dataset is open to everyone, like the delivery API; a
      // private dataset needs content:read (401 for anonymous callers). ctx.content still applies the caller's read rules.
      if (isWriteOnly(access)) throw new SepareError(403, 'write_only_token', 'This token can only create documents; it cannot read content')
      if (ds.visibility !== 'public' && !can(access, 'content:read', ds.name)) {
        if (access.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', `Dataset "${ds.name}" is private; send a token`, { hint: 'Send a session or a bearer token with content:read' })
        throw forbidden('content:read')
      }
    } else if (perm !== null) { // null = open route (e.g. an incoming webhook); the plugin authenticates the caller itself
      if (access.principal.kind === 'anonymous') throw unauthorized('Authentication required', `Send a session or a bearer token with ${perm} (Settings › API › Tokens)`)
      assertCan(access, perm, ds.name)
    }
    return this.context(lp, project, ds, access)
  }

  /**
   * 0.18: run the `sitemap` hooks of the plugins enabled in the project, in load order. A hook that throws or returns
   * something else than entries is recorded in health and skipped (the sitemap is served without its changes).
   */
  async sitemap(ctx: Ctx, site: string, entries: SitemapRow[]): Promise<{ entries: SitemapRow[]; pageSize?: number; servedFrom?: 'website' | 'separe' }> {
    let out = entries
    let pageSize: number | undefined
    let servedFrom: 'website' | 'separe' | undefined
    for (const lp of this.enabledFor(ctx.project)) {
      const hook = (lp.def as { sitemap?: (e: unknown) => unknown }).sitemap
      if (typeof hook !== 'function') continue
      lp.health.calls++
      try {
        const r = await hook({ ctx: this.context(lp, ctx.project, ctx.ds, ctx.access), site, entries: clone(out) })
        if (r === undefined || r === null) continue
        const list = Array.isArray(r) ? r : isObj(r) ? (r as { entries?: unknown }).entries : undefined
        if (list !== undefined && (!Array.isArray(list) || list.some((e) => !isObj(e) || typeof e.url !== 'string'))) throw new Error('sitemap must return entries with a url')
        if (list) out = list as SitemapRow[]
        const size = isObj(r) && !Array.isArray(r) ? (r as { pageSize?: unknown }).pageSize : undefined
        if (typeof size === 'number' && Number.isInteger(size) && size > 0) pageSize = size
        // 0.98: where the site's sitemap is served (the website, or Separe: cross-submit).
        const from = isObj(r) && !Array.isArray(r) ? (r as { servedFrom?: unknown }).servedFrom : undefined
        if (from === 'website' || from === 'separe') servedFrom = from
      } catch (e) {
        this.#fail(lp, 'sitemap', ctx.project.id, e)
      }
    }
    return { entries: out, pageSize, servedFrom }
  }

  /** MCP tools of the plugins enabled for a project (called per request by src/mcp/tools/plugins.ts). */
  /**
   * TES-518: the dashboard widgets of every loaded plugin for one scope, as widget definitions (src/dashboards/types.ts).
   * Each shows only where its plugin is on and its own `visible` agrees; `data` runs the plugin's provider with a
   * read-only context: the project's plugin context in a project, a smaller one (plugin, options, actor, log) elsewhere.
   */
  widgetDefs(scope: DashboardWidgetDef['scope']): DashboardWidgetDef[] {
    const out: DashboardWidgetDef[] = []
    for (const lp of this.plugins.values()) {
      for (const w of lp.widgets) {
        if (w.scope !== scope) continue
        out.push({
          id: `${lp.name}.${w.name}`, scope: w.scope, title: w.title, description: w.description, category: w.category, width: w.width, plugin: lp.name,
          ...(w.settings ? { settings: w.settings } : {}),
          studio: lp.studio ? { entry: `/admin/plugins/${lp.name}/${lp.studio.entry}`, version: lp.version } : null,
          visible: (a, ctx) => {
            const part = lp.owners.widgets.get(w.name)
            if (!a.pluginOn(part ? `${lp.name}.${part}` : lp.name)) return false
            if (!w.visible) return true
            try { return !!w.visible(a, this.#widgetInfo(lp, ctx)) } catch (e) { this.#fail(lp, `widget ${w.name} visible()`, ctx.project?.id, e); return false }
          },
          ...(w.data ? { data: (ctx: WidgetContext, settings: Record<string, unknown>) => this.#widgetData(lp, w, ctx, settings) } : {}),
          // TES-819: a digest section; what it returns is checked and bounded by the digest (normalizeSection).
          ...(w.digest ? { digest: (ctx: WidgetContext, settings: Record<string, unknown>, period: DigestPeriod) => this.#widgetCall(lp, w, ctx, `widget ${w.name} digest()`, (pctx) => w.digest!(pctx, settings, { ...period })) as Promise<DigestSectionOut> } : {}),
        })
      }
    }
    return out
  }

  #widgetInfo(lp: LoadedPlugin, ctx: WidgetContext) {
    return {
      scope: ctx.scope,
      project: ctx.project ? { id: ctx.project.id, name: ctx.project.name } : null,
      organization: ctx.organization ? { id: ctx.organization.organization.id, name: ctx.organization.organization.name } : null,
      options: ctx.project ? this.options(ctx.project, lp.name) : this.instanceLevel(lp),
    }
  }

  #widgetData(lp: LoadedPlugin, w: PluginWidget, ctx: WidgetContext, settings: Record<string, unknown>): Promise<unknown> {
    return this.#widgetCall(lp, w, ctx, `widget ${w.name}`, (pctx) => w.data!(pctx, settings))
  }

  /** Run a widget function (data, digest) with the plugin's context for the viewer; a plugin's error is the plugin's. */
  async #widgetCall(lp: LoadedPlugin, w: PluginWidget, ctx: WidgetContext, what: string, run: (pctx: unknown) => unknown): Promise<unknown> {
    lp.health.calls++
    const dashboard = { scope: ctx.scope, id: ctx.id, person: ctx.access.person, call: ctx.call }
    const pctx = ctx.project
      ? { ...this.context(lp, ctx.project, ctx.dataset, ctx.projectAccess ? readOnlyAccess(ctx.projectAccess) : null), dashboard }
      : { plugin: { name: lp.name, version: lp.version }, project: null, dataset: null, content: null, options: this.instanceLevel(lp), log: this.#logger(lp), dashboard,
        organization: ctx.organization ? { id: ctx.organization.organization.id, name: ctx.organization.organization.name } : null }
    try { return await run(pctx) } catch (e) {
      if (e instanceof SepareError) throw e
      if (isPluginError(e)) throw fromPluginError(lp, e)
      this.#fail(lp, what, ctx.project?.id, e)
      throw pluginError(lp, what, e)
    }
  }

  tools(project: Project, access: Access, digest: string | (() => string)) {
    const out: { name: string; plugin: string; title: string; description: string; inputSchema: object; perm?: string; annotations: ToolHints; also?: string[]; sensitiveArgs?: string[]; confirm?: boolean; confirmFor?: (args: any) => boolean; run: (args: any, ctx: Ctx) => unknown }[] = []
    // 0.20: tc.llm, so tools can stay hidden until the server has an LLM; 0.37 (TES-372): until this caller may use AI
    // here. The same for every plugin, so it is worked out once per listing (and only when a plugin has tools).
    let ai: ReturnType<typeof aiStatus> | undefined
    for (const lp of this.enabledFor(project)) {
      if (!lp.def.mcpTools) continue
      let list: PluginTool[]
      try {
        ai ??= aiStatus(this.app, access, 'plugin')
        const tc = { project: { id: project.id, name: project.name }, options: this.options(project, lp.name), permissions: [...access.perms], get digest() { return typeof digest === 'function' ? digest() : digest }, llm: { available: ai.canUse, model: ai.model } } as never
        list = [lp.def.mcpTools, ...lp.parts.filter((p) => this.partOn(project, lp, p.name)).map((p) => p.mcpTools)].flatMap((fn) => (fn?.(tc) ?? []) as PluginTool[])
      } catch (e) {
        this.#fail(lp, 'mcpTools', project.id, e)
        continue
      }
      for (const t of list) {
        if (!t || typeof t.name !== 'string' || typeof t.run !== 'function') { this.#fail(lp, 'mcpTools', project.id, new Error('a tool needs name and run()')); continue }
        const prefix = `${lp.name.replace(/-/g, '_')}_`
        if (!t.name.startsWith(prefix) || !/^[a-z][a-z0-9_]{0,63}$/.test(t.name)) { this.#fail(lp, 'mcpTools', project.id, new Error(`tool "${t.name}" must be snake_case and start with "${prefix}"`)); continue }
        // TES-532: a tool that declares only a read permission (or none) runs with read-only access: its content,
        // asset and plugin-call writes are refused like a viewer's. Any other tool may write, so its readOnlyHint is
        // false whatever it declares, and the agent policies hold it: "Ask before every change" always, "Ask before
        // publishing" when the caller may publish (its writes can then change live content).
        const readOnly = !t.permission || READ_PERMISSIONS.has(t.permission as Permission)
        const declared = isObj(t.annotations) ? t.annotations as ToolAnnotations : {}
        out.push({
          name: t.name, plugin: lp.name, title: t.title ?? t.name.slice(prefix.length).replace(/_/g, ' ').replace(/^./, (c) => c.toUpperCase()),
          // MCP behaviour hints: explicit values win, except that a tool with a write permission is never read-only.
          annotations: { readOnlyHint: readOnly, destructiveHint: false, idempotentHint: readOnly, openWorldHint: false, ...declared, ...(readOnly ? {} : { readOnlyHint: false }) },
          ...(readOnly ? {} : { also: ['content.write', ...(access.perms.has('content:publish') ? ['content.publish'] : [])] }),
          description: `${t.description ?? ''} (plugin: ${lp.name})`.trim(), inputSchema: t.inputSchema ?? { type: 'object', properties: {} }, perm: t.permission,
          // TES-323: arguments that never reach the MCP audit log (prompts, keys): stored as their length and a hash.
          // 0.82 (TES-547): confirm: true for calls that replace data, like the core tools (the MCP server enforces it).
          ...(t.confirm === true ? { confirm: true } : typeof t.confirmFor === 'function' ? { confirmFor: (a: any) => { try { return !!t.confirmFor!(a) } catch { return true } } } : {}),
          ...(Array.isArray((t as { sensitiveArgs?: unknown }).sensitiveArgs) ? { sensitiveArgs: ((t as { sensitiveArgs: unknown[] }).sensitiveArgs).filter((x): x is string => typeof x === 'string') } : {}),
          // TES-551 (M3): the trifecta marks (src/ai/runtime/taint.ts); a tool that calls out (openWorldHint) counts as egress anyway.
          // Security review 2: a plugin that may call out (manifest network.outbound) has egress tools unless a tool says
          // `egress: false`: its calls can carry what a run read to the hosts it reaches. Review 3: what such a tool (or
          // one annotated open-world) returns came from outside, so it is untrusted output unless it says
          // `untrustedOutput: false`.
          ...(() => {
            const d = t as { egress?: unknown; untrustedOutput?: unknown }
            const egress = d.egress === true || (lp.manifest?.network?.outbound === true && d.egress !== false)
            const untrusted = d.untrustedOutput === true || (d.untrustedOutput !== false && (egress || declared.openWorldHint === true))
            return { ...(egress ? { egress: true } : {}), ...(untrusted ? { untrustedOutput: true } : {}) }
          })(),
          run: async (args, ctx) => {
            lp.health.calls++
            try { return await t.run(args, this.context(lp, ctx.project, ctx.ds, readOnly ? readOnlyAccess(ctx.access) : ctx.access)) } catch (e) {
              if (e instanceof SepareError) throw e
              if (isPluginError(e)) throw fromPluginError(lp, e)
              this.#fail(lp, `tool ${t.name}`, project.id, e)
              throw pluginError(lp, `tool ${t.name}`, e)
            }
          },
        })
      }
    }
    return out
  }

}

/** TES-532: the permissions that only read (a plugin tool that declares one of them runs with read-only access). */
const READ_PERMISSIONS: ReadonlySet<Permission> = new Set<Permission>(['content:read', 'content:private-fields', 'analytics:read', 'automations:read', 'email:read', 'activity:read']) // TES-858: reading private fields writes nothing

/** TES-532: the caller's access without its write permissions (`ai:use` stays: using AI writes nothing by itself). */
export function readOnlyAccess(a: Access): Access {
  return { ...a, perms: new Set([...a.perms].filter((p) => READ_PERMISSIONS.has(p) || p === 'ai:use')) }
}

/** Generic codes a plugin may use as they are; any other code is prefixed with the plugin name. */
const GENERIC_CODES = new Set(['bad_request', 'not_found', 'forbidden', 'unauthorized', 'conflict', 'rate_limited', 'too_large', 'invalid_input', 'validation_failed', 'unsupported', 'invalid_url', 'private_address',
  'llm_not_configured', 'ai_disabled', 'ai_forbidden', 'ai_budget_exceeded', 'ai_private_media']) // 0.37 (TES-372): the AI governance codes; TES-549: the private-media rule

/** A PluginError (from any copy of separe/schema: matched by its brand, not by class identity). */
export function isPluginError(e: unknown): e is Error & { status: number; code: string; hint?: string; details?: unknown } {
  if (!(e instanceof Error)) return false
  const x = e as Error & { status?: unknown; code?: unknown }
  return ((x as unknown as Record<symbol, unknown>)[Symbol.for('separe.pluginError')] === true || x.name === 'PluginError') && typeof x.status === 'number' && typeof x.code === 'string'
}

/** TES-323: map a PluginError to the core error: its status, a code under the plugin's prefix, message and hint. */
export function fromPluginError(lp: { name: string }, e: Error & { status: number; code: string; hint?: string; details?: unknown }): SepareError {
  const prefix = `${lp.name.replace(/-/g, '_')}_`
  const raw = /^[a-z][a-z0-9_]*$/.test(e.code) ? e.code : 'error'
  const code = raw.startsWith(prefix) || GENERIC_CODES.has(raw) ? raw : `${prefix}${raw}`
  const status = Number.isInteger(e.status) && e.status >= 400 && e.status <= 599 ? e.status : 500
  return new SepareError(status, code, e.message, { ...(e.details !== undefined ? { details: e.details } : {}), ...(e.hint ? { hint: e.hint } : {}) })
}

function pluginError(lp: LoadedPlugin, where: string, e: unknown) {
  return new SepareError(500, 'plugin_error', `Plugin "${lp.name}" failed in ${where}: ${errMessage(e)}`, {
    details: { plugin: lp.name, where }, hint: 'An admin can disable the plugin under Settings › Modules & plugins',
  })
}

function toPath(v: string | URL): string {
  if (v instanceof URL) return fileURLToPath(v)
  if (v.startsWith('file:')) return fileURLToPath(v)
  return resolve(v)
}

function resolveStudio(studio: { entry: string | URL; assets?: string | URL }) {
  const entry = toPath(studio.entry)
  if (!existsSync(entry) || !statSync(entry).isFile()) throw new Error(`entry ${entry} does not exist`)
  const dir = studio.assets ? toPath(studio.assets) : dirname(entry)
  const rel = relative(dir, entry)
  if (rel.startsWith('..') || rel.includes(`..${sep}`)) throw new Error('entry must be inside the assets folder')
  return { dir, entry: rel.split(sep).join('/') }
}

/** 0.54: names of the document types with a URL: a permalink pattern for the project or for one of its sites. */
function routedTypeNames(settings: Obj): string[] {
  const out = new Set<string>()
  const add = (p: unknown) => { if (isObj(p)) for (const [k, v] of Object.entries(p)) if (v) out.add(k) }
  add(isObj(settings.i18n) ? settings.i18n.permalinks : undefined)
  for (const site of Array.isArray(settings.sites) ? settings.sites : []) if (isObj(site) && isObj(site.i18n)) add(site.i18n.permalinks)
  return [...out]
}
