// 0.21 (WS-W): install and uninstall bundled plugins from Server admin › Modules & plugins without a restart, the per-plugin details
// view, and the plugin's "Test" check.
//
// Only plugins that ship in `plugins/` with `firstParty: true` (src/plugins/builtin.ts OPTIONAL_FIRST_PARTY) can be
// installed here; arbitrary paths and npm packages stay in separe.config.* (the marketplace, TES-329, comes later).
// The config file wins: a plugin it loads shows "Installed by separe.config" and cannot be uninstalled here.
// The choice is stored in the `meta` row `instance.plugin-settings` (src/plugins/instance.ts); other server processes on
// the same database load it at their next start.
import { readFileSync, statSync } from 'node:fs'
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { SepareError, notFound } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { callApi } from '../mcp/dispatch.ts'
import { BUILTIN_PLUGINS, bundledPlugin } from './builtin.ts'
import { findManifestFor, compatibilityProblems } from './manifest.ts'
import { changelogFile, pluginCatalog, readmeFile, type CatalogEntry } from './catalog.ts'
import { parseChangelog, type PluginChangelog } from './changelog.ts'
import { instanceOptionsView, readPluginStore, updatePluginSettings } from './instance.ts'
import { llmStatus } from '../ai/instance.ts'
import type { LoadedPlugin } from './runtime.ts'

const MAX_README = 256 * 1024

function entryOf(app: App, name: string): CatalogEntry {
  const e = pluginCatalog(app, { withProjects: true }).plugins.find((p) => p.name === name)
  if (!e) throw new SepareError(404, 'not_found', `No plugin "${name}" is installed or bundled with this server`, { hint: 'GET /v1/plugins/catalog lists every plugin (list_plugin_catalog over MCP)' })
  return e
}

/** What a plugin uses that an admin should know before installing it (also the dry run's answer). */
function preview(e: CatalogEntry) {
  return { name: e.name, title: e.title, version: e.version, permissions: e.permissions, network: e.network, llm: e.llm, provides: e.provides, tools: e.tools }
}

/** Types a plugin adds that a project's schema uses (uninstalling would leave those fields without a type). */
function typesInUse(app: App, lp: LoadedPlugin): { projectId: string; projectName: string; types: string[] }[] {
  const provided = new Set((lp.def.schemaTypes ?? []).map((t) => t.name))
  if (!provided.size) return []
  const out: { projectId: string; projectName: string; types: string[] }[] = []
  for (const p of app.admin.listProjects()) {
    const used = new Set<string>()
    const walk = (fields: { type: string; fields?: unknown[]; of?: unknown[] }[] | undefined) => {
      for (const f of fields ?? []) { if (provided.has(f.type)) used.add(f.type); walk(f.fields as never); walk(f.of as never) }
    }
    try { for (const t of app.admin.schema(p.id).definition.types) walk(t.fields as never) } catch { /* no schema */ }
    if (used.size) out.push({ projectId: p.id, projectName: p.name, types: [...used] })
  }
  return out
}

const revalidateAll = (app: App) => { for (const p of app.admin.listProjects()) setImmediate(() => app.content.revalidateProject(p.id)) }

/** POST /v1/instance/plugins/:name/install. Idempotent: an installed plugin answers `changed: false`. */
export async function installPlugin(app: App, name: string, o: { dryRun: boolean; by: string | null }) {
  const rt = app.plugins
  const loaded = rt.plugins.get(name)
  if (loaded) {
    if (loaded.origin === 'admin') return { installed: true, changed: false, plugin: entryOf(app, name) }
    throw loaded.origin === 'config'
      ? new SepareError(409, 'plugin_installed_by_config', `"${name}" is installed by the server's separe.config`, { hint: 'It is already running; configure it in Server admin › Modules & plugins or in separe.config.*' })
      : new SepareError(409, 'plugin_builtin', `"${name}" is built in`, { hint: 'Built-in plugins ship with the server; turn it on or off with PATCH /v1/instance/plugins' })
  }
  if (BUILTIN_PLUGINS.some((b) => b.name === name)) throw new SepareError(409, 'plugin_builtin', `"${name}" is built in and did not load`, { hint: 'Built-in plugins load when the server starts; GET /v1/plugins/catalog shows the load error' })
  const b = bundledPlugin(name)
  if (!b) {
    throw new SepareError(404, 'plugin_not_bundled', `"${name}" is not a plugin bundled with this server`, {
      hint: 'Server admin › Modules & plugins installs only the first-party plugins that ship in plugins/. Add other plugins to separe.config.* and restart (docs/extending/plugins.md)',
    })
  }
  const m = findManifestFor(b.module)?.manifest
  const problems = m ? compatibilityProblems(m) : []
  if (problems.length) throw new SepareError(409, 'plugin_incompatible', `"${name}" is not compatible: ${problems.join('; ')}`, { hint: 'Upgrade Separe' })
  const before = entryOf(app, name)
  if (o.dryRun) return { installed: false, changed: false, dryRun: true, plugin: before, preview: preview(before) }
  const errorsBefore = rt.loadErrors.length
  await rt.register([b.module], process.cwd(), 'admin')
  if (!rt.plugins.has(name)) {
    const err = rt.loadErrors.slice(errorsBefore).find((e) => e.name === name || e.source === b.module) ?? rt.loadErrors[rt.loadErrors.length - 1]
    rt.loadErrors = rt.loadErrors.slice(0, errorsBefore) // nothing was installed: no stale load error either
    throw new SepareError(422, err?.code ?? 'plugin_load_failed', `"${name}" could not be loaded: ${err?.message ?? 'unknown error'}`, { hint: err?.hint ?? 'The server log has the details' })
  }
  updatePluginSettings(app, name, (s) => ({ ...s, installed: true, installedAt: nowIso(), installedBy: o.by }))
  rt.restartNeeded = rt.restartNeeded.filter((x) => x.name !== name)
  if (rt.plugins.get(name)!.def.schemaTypes?.length) revalidateAll(app)
  return { installed: true, changed: true, plugin: entryOf(app, name) }
}

/** POST /v1/instance/plugins/:name/uninstall. `force` uninstalls even when project schemas use its types. */
export async function uninstallPlugin(app: App, name: string, o: { dryRun: boolean; force: boolean; by: string | null }) {
  const rt = app.plugins
  const lp = rt.plugins.get(name)
  if (!lp) {
    if (readPluginStore(app)[name]?.installed) { // installed but failed to load: forget it
      if (!o.dryRun) { updatePluginSettings(app, name, (s) => ({ ...s, installed: false })); rt.loadErrors = rt.loadErrors.filter((e) => e.name !== name) }
      return { uninstalled: !o.dryRun, changed: !o.dryRun, clean: true, restartRecommended: false, reasons: [] as string[], ...(o.dryRun ? { dryRun: true } : {}) }
    }
    throw new SepareError(409, 'plugin_not_installed', `"${name}" is not installed`, { hint: 'GET /v1/plugins/catalog lists what is installed' })
  }
  if (lp.origin === 'config') throw new SepareError(409, 'plugin_installed_by_config', `"${name}" is installed by the server's separe.config`, { hint: 'Remove its entry from separe.config.* and restart, or turn it off for the instance with PATCH /v1/instance/plugins' })
  if (lp.origin === 'builtin') throw new SepareError(409, 'plugin_builtin', `"${name}" is built in and cannot be uninstalled`, { hint: 'Turn it off for the instance with PATCH /v1/instance/plugins' })
  const used = typesInUse(app, lp)
  if (used.length && !o.force) {
    throw new SepareError(409, 'plugin_types_in_use', `Project schemas use types provided by "${name}": ${used.map((u) => `${u.projectName} (${u.types.join(', ')})`).join('; ')}`, {
      details: { projects: used }, hint: 'Remove those fields first, or resend with force: true (the fields then fail validation)',
    })
  }
  const willBeClean = !(lp.def.setup && !lp.cleanup)
  if (o.dryRun) return { uninstalled: false, changed: false, dryRun: true, clean: willBeClean, restartRecommended: !willBeClean, typesInUse: used, reasons: willBeClean ? [] : ['its setup() returned no cleanup function'] }
  updatePluginSettings(app, name, (s) => ({ ...s, installed: false }))
  const r = await rt.unload(name)
  rt.dropCachedFiles({ plugin: name })
  if (lp.def.schemaTypes?.length) revalidateAll(app)
  return { uninstalled: true, changed: true, clean: r.clean, restartRecommended: !r.clean, reasons: r.reasons, typesInUse: used }
}

/** The README a plugin ships, as Markdown (null when there is none). The first H1 is left out: the page has the title. */
export function pluginReadme(app: App, name: string): string | null {
  const lp = app.plugins.plugins.get(name)
  const b = lp ? null : bundledPlugin(name) ?? BUILTIN_PLUGINS.find((x) => x.name === name)
  const file = lp ? readmeFile(lp) : b ? readmeFile(b) : null
  if (!file) return null
  try {
    if (statSync(file).size > MAX_README) return null
    return readFileSync(file, 'utf8').replace(/^﻿?#\s[^\n]*\n+/, '')
  } catch { return null }
}

/** TES-419: the plugin's CHANGELOG.md as entries, newest first (null when it ships none). */
export function pluginChangelog(app: App, name: string): PluginChangelog | null {
  const lp = app.plugins.plugins.get(name)
  const b = lp ? null : bundledPlugin(name) ?? BUILTIN_PLUGINS.find((x) => x.name === name)
  const file = lp ? changelogFile(lp) : b ? changelogFile(b) : null
  if (!file) return null
  try {
    if (statSync(file).size > MAX_README) return null
    return parseChangelog(readFileSync(file, 'utf8'))
  } catch { return null }
}

/** GET /v1/instance/plugins/:name: everything Server admin › Modules & plugins › <plugin> shows. */
export function pluginDetails(app: App, name: string) {
  const entry = entryOf(app, name)
  const lp = app.plugins.plugins.get(name)
  const m = lp?.manifest ?? (() => { const b = bundledPlugin(name) ?? BUILTIN_PLUGINS.find((x) => x.name === name); try { return b ? findManifestFor(b.module)?.manifest ?? null : null } catch { return null } })()
  const schema = lp ? lp.optionFields : Array.isArray(m?.options) ? m!.options as LoadedPlugin['optionFields'] : []
  const store = readPluginStore(app)[name]
  return {
    plugin: entry,
    readme: pluginReadme(app, name),
    changelog: pluginChangelog(app, name),
    optionsSchema: schema,
    options: lp ? instanceOptionsView(app, lp) : null,
    // 2026-11-17: the settings screens live apart from this page; these say where (shown while the plugin is on).
    settings: entry.settings,
    llm: entry.llm ? llmStatus(app) : null,
    installedAt: store?.installed ? store.installedAt ?? null : null,
    installedBy: store?.installed ? store.installedBy ?? null : null,
    health: lp ? { calls: lp.health.calls, failures: lp.health.failures, errors: lp.health.errors.slice(0, 20) } : null,
    loadError: app.plugins.loadErrors.find((e) => e.name === name) ?? null,
    loadedAt: lp?.loadedAt ?? null,
  }
}

/**
 * POST /v1/instance/plugins/:name/test: run the plugin's read-only check (manifest `test.route`, a GET under
 * /plugins/<name>/:pid/…) in a project where it is on, as the caller, and report what it answered.
 */
export async function testPlugin(app: App, principal: Principal, name: string, body: Obj) {
  const lp = app.plugins.plugins.get(name)
  if (!lp) throw new SepareError(409, 'plugin_not_installed', `"${name}" is not installed`, { hint: 'Install it first (POST /v1/instance/plugins/:name/install)' })
  const route = isObj(lp.manifest?.test) && typeof lp.manifest!.test!.route === 'string' ? lp.manifest!.test!.route : null
  if (!route) throw new SepareError(404, 'plugin_test_unavailable', `"${name}" offers no test`, { hint: 'A plugin offers one with "test": { "route": "GET /plugins/<name>/:pid/status" } in its manifest' })
  const projects = app.admin.listProjects().filter((p) => !p.archivedAt)
  let project = typeof body.project === 'string' ? projects.find((p) => p.id === body.project) : undefined
  if (typeof body.project === 'string' && !project) throw notFound(`Project "${body.project}"`)
  project ??= projects.find((p) => app.plugins.isEnabled(p, name))
  if (!project) throw new SepareError(409, 'plugin_not_enabled', `"${name}" is not on in any project yet`, { hint: `Turn it on for a project in Settings › Modules & plugins (PATCH /v1/projects/:pid/plugins { "plugins": { "${name}": true } }, MCP update_settings { section: "plugins" }), then test again` })
  if (!app.plugins.isEnabled(project, name)) throw new SepareError(409, 'plugin_not_enabled', `"${name}" is off in ${project.name}`, { hint: 'Turn it on in that project, or test in another project' })
  const path = route.replace(/^GET /, '').replace(':pid', encodeURIComponent(project.id))
  const started = Date.now()
  let status = 200
  let result: unknown
  try { result = await callApi(app, principal, { method: 'GET', path }) } catch (e) {
    const err = e as SepareError
    status = err.status ?? 500
    result = { error: { code: err.code, message: err.message, ...(err.hint ? { hint: err.hint } : {}) } }
  }
  const r = isObj(result) ? result : {}
  const problem = isObj(r.problem) ? r.problem : isObj(r.error) ? r.error : null
  const ok = status < 400 && r.configured !== false && r.ok !== false && !problem
  return {
    ok, status, ms: Date.now() - started, project: { id: project.id, name: project.name },
    title: lp.manifest?.test?.title ?? 'Test',
    summary: ok ? 'The check passed' : typeof problem?.message === 'string' ? problem.message : `The check answered HTTP ${status}`,
    hint: typeof problem?.hint === 'string' ? problem.hint : null,
    result,
  }
}
