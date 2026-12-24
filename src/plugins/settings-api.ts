// 2026-11-17: what the settings screens read and write (src/plugins/settings.ts declares them). One page at a time:
//
//   GET  /v1/instance/plugin-settings                    the plugins on for the server that have instance pages
//   GET  /v1/instance/plugins/:name/settings/:page       one instance page: fields, values, what Reset gives, locks
//   PUT  /v1/instance/plugins/:name/settings/:page       { values, dryRun }
//   GET  /v1/projects/:pid/plugin-settings               the plugins on in the project that have project pages
//   GET  /v1/projects/:pid/plugins/:name/settings/:page  one project page
//   PUT  /v1/projects/:pid/plugins/:name/settings/:page  { values, dryRun }
//
// A PUT changes only the keys it sends, and only keys on that page: a value sets it at this level, `null` removes it
// (back to the separe.config entry's value, else the default). Secrets: a string sets one, null removes it, the mask or
// a left-out key keeps it. Instance keys set by separe.config are locked (422 plugin_option_set_by_config). TES-517
// (C12): instance pages hold only the manifest's `instanceOnlyOptions` (keys, providers, server limits); every other
// option is set per project. TES-637: the instance pages are the only way to change instance options (MCP
// update_plugin_settings { scope: "instance" }). A project's options can also be written whole (PUT
// /v1/projects/:pid/plugins/:name { options } and the settings file), for config as code; the on/off switch is
// PATCH /v1/projects/:pid/plugins (TES-677).
import type { App } from '../server/context.ts'
import type { Project } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { SITES_OPTION, optionDefaults } from './options.ts'
import { SECRET_MASK, configKeys, instanceOnlyOf, instanceOptionsView, putInstanceOptions, readPluginStore } from './instance.ts'
import { aboutOf, mergeSiteEntries, pageFields, pagePerSite, pageSchema, pageSiteEntries, type ResolvedSettingsPage, type SettingsEmpty, type SettingsPreview, type SettingsScope } from './settings.ts'
import { fromPluginError, isPluginError, type LoadedPlugin } from './runtime.ts'
import { anyPartOn } from './parts.ts'
import type { Access } from '../auth/permissions.ts'

const siteIdsOf = (project: Project): string[] => (Array.isArray(project.settings.sites) ? project.settings.sites : []).map((x) => (x as { id?: unknown }).id).filter((x): x is string => typeof x === 'string' && !!x)

export interface PageSummary { id: string; title: string; description: string | null; icon: string | null; component: string | null; preview: SettingsPreview | null; empty: SettingsEmpty | null; tool: string | null; part: string | string[] | null
  /** The settings on the page by title, so a search finds one inside its page. */ fields: { name: string; title: string }[] }
const summary = (lp: LoadedPlugin) => (p: ResolvedSettingsPage): PageSummary => ({ id: p.id, title: p.title, description: p.description ?? null, icon: p.icon ?? null, component: p.component ?? null, preview: p.preview ?? null, empty: p.empty ?? null, tool: p.tool ?? null, part: p.part ?? null,
  fields: pageFields(p).map((name) => ({ name, title: lp.optionFields.find((f) => f.name === name)?.title ?? name })) })

export const pagesOf = (lp: LoadedPlugin, scope: SettingsScope) => lp.settings.filter((p) => p.scope === scope)
/** The pages whose part is on in the project (TES-892). */
const projectPages = (app: App, project: Project, lp: LoadedPlugin) => pagesOf(lp, 'project').filter((p) => app.plugins.partOn(project, lp, p.part))
/** 409 while the plugin, or the part the page belongs to, is off in the project. */
function assertActive(app: App, project: Project, lp: LoadedPlugin, page: ResolvedSettingsPage) {
  if (!app.plugins.isEnabled(project, lp.name)) throw notActive(lp, 'project')
  if (!app.plugins.partOn(project, lp, page.part)) throw notActive(lp, 'project', [page.part ?? []].flat()[0])
}

const pluginRef = (lp: LoadedPlugin) => ({ name: lp.name, title: (lp.def.title ?? lp.manifest?.title ?? lp.name) as string, version: lp.version, icon: lp.icon.icon, iconUrl: lp.icon.iconUrl })
/** 2026-11-17 (owner): what a settings screen says first: what the plugin does, where its results show, what is set where, the guide. */
const aboutRef = (lp: LoadedPlugin, part?: string | string[]) => {
  const about = aboutOf(lp.def as { about?: unknown }, lp.manifest)
  const guide = lp.parts.find((p) => p.name === part)?.guide // a page of a part links to the part's guide (TES-892)
  return {
    description: (lp.def.description ?? lp.manifest?.description ?? null) as string | null,
    about: about && guide ? { ...about, guide } : about,
    docs: typeof lp.manifest?.docs === 'string' && lp.manifest.docs.startsWith('https://') ? lp.manifest.docs : null,
  }
}

/** The installed plugin, or 404 plugin_not_found. */
export function loadedPlugin(app: App, name: string): LoadedPlugin {
  const lp = app.plugins.plugins.get(name)
  if (!lp) throw new SepareError(404, 'not_found', `No plugin "${name}" is installed`, { hint: 'GET /v1/plugins/catalog lists the installed plugins' })
  return lp
}

/** The page, or 404 plugin_settings_page_not_found (with the pages there are). */
export function findPage(lp: LoadedPlugin, scope: SettingsScope, id: string): ResolvedSettingsPage {
  const pages = pagesOf(lp, scope)
  const page = pages.find((p) => p.id === id)
  if (!page) {
    throw new SepareError(404, 'plugin_settings_page_not_found', `"${lp.name}" has no ${scope} settings page "${id}"`, {
      details: { pages: pages.map((p) => p.id) },
      hint: pages.length ? `Its ${scope} pages: ${pages.map((p) => p.id).join(', ')}` : `"${lp.name}" has no ${scope} settings${scope === 'project' ? ' (look in Server admin › Plugin settings)' : ' (look in each project\'s Settings)'}`,
    })
  }
  return page
}

const notActive = (lp: LoadedPlugin, where: 'server' | 'project', part?: string) => new SepareError(409, 'plugin_not_active', `"${part ? `${lp.name}.${part}` : lp.name}" is off ${where === 'server' ? 'for this server' : 'in this project'}, so its settings are hidden`, {
  hint: where === 'server' ? 'Turn it on in Server admin › Modules & plugins (PATCH /v1/instance/plugins { "plugins": { "<name>": true } }) first' : `Turn it on in Settings › Modules & plugins (PATCH /v1/projects/:pid/plugins { "plugins": { "${part ? `${lp.name}.${part}` : lp.name}": true } }, MCP update_settings { section: "plugins" }) first`,
})

/** Only keys on the page (plus `sites` when the page has perSite fields) may be sent. */
function checkKeys(lp: LoadedPlugin, page: ResolvedSettingsPage, values: Obj, extra: string[] = []) {
  const allowed = new Set([...pageFields(page), ...extra])
  const bad = Object.keys(values).filter((k) => !allowed.has(k))
  const only = page.scope === 'project' ? bad.filter((k) => instanceOnlyOf(lp).includes(k)) : []
  if (only.length) {
    throw new SepareError(422, 'plugin_option_instance_only', `Only an instance admin sets ${only.join(', ')} for "${lp.name}"`, {
      details: only.map((k) => ({ path: k, message: 'is set for the whole instance' })),
      hint: `An instance admin changes it on the instance page (PUT /v1/instance/plugins/${lp.name}/settings/:page, MCP update_plugin_settings { scope: "instance" })`,
    })
  }
  if (bad.length) {
    throw new SepareError(422, 'invalid_options', `Not on the settings page "${page.id}" of "${lp.name}": ${bad.join(', ')}`, {
      details: bad.map((k) => ({ path: k, message: lp.optionFields.some((f) => f.name === k) ? `is on another settings page` : 'is not an option of this plugin' })),
      hint: `This page sets ${[...allowed].join(', ')}; GET the other pages for the rest`,
    })
  }
}

const valuesOf = (body: unknown): Obj => {
  if (!isObj(body) || !isObj(body.values)) throw new SepareError(400, 'bad_request', 'Send { "values": { "<option>": value | null }, "dryRun"?: true }', { hint: 'GET the page first: it lists its fields, values and secrets' })
  return body.values as Obj
}

// ------------------------------------------------------------------------------------------------ instance

/** Server admin › Plugin settings: the plugins on for the server with instance pages, in the order they were loaded. */
export function instanceSettingsList(app: App) {
  return {
    plugins: [...app.plugins.plugins.values()].filter((lp) => app.plugins.instanceEnabled(lp.name) && pagesOf(lp, 'instance').length)
      .map((lp) => ({ ...pluginRef(lp), ...aboutRef(lp), pages: pagesOf(lp, 'instance').map(summary(lp)) })),
  }
}

/** One instance page: the page's fields, their values at the instance level, what Reset gives, config locks and secrets. */
export function instancePageView(app: App, lp: LoadedPlugin, page: ResolvedSettingsPage) {
  if (!app.plugins.instanceEnabled(lp.name)) throw notActive(lp, 'server')
  const v = instanceOptionsView(app, lp)
  const names = pageFields(page)
  const isSecret = (n: string) => lp.secrets.includes(n)
  const stored = readPluginStore(app)[lp.name]?.options ?? {}
  const locked = configKeys(lp).filter((k) => names.includes(k))
  const defaults = optionDefaults(lp.optionFields)
  return {
    plugin: { ...pluginRef(lp), ...aboutRef(lp, page.part), active: true },
    scope: 'instance' as const,
    page: { ...summary(lp)(page), sections: page.sections },
    pages: pagesOf(lp, 'instance').map(summary(lp)),
    schema: pageSchema(page, lp.optionFields),
    // Values in effect at the instance level: Server admin's or the config file's, else the default.
    values: Object.fromEntries(names.filter((n) => !isSecret(n) && (v.values[n] ?? defaults[n]) !== undefined).map((n) => [n, clone(v.values[n] ?? defaults[n])])),
    /** What each field shows after Reset (the plugin's default). */
    inherited: Object.fromEntries(names.filter((n) => !isSecret(n) && defaults[n] !== undefined).map((n) => [n, defaults[n]])),
    inheritedFrom: Object.fromEntries(names.filter((n) => !isSecret(n)).map((n) => [n, 'default'])),
    /** Keys this level sets (Reset removes them). */
    overridden: [...names.filter((n) => !isSecret(n) && n in stored && !locked.includes(n)), ...names.filter((n) => isSecret(n) && v.secrets[n]?.source === 'instance')],
    secrets: Object.fromEntries(names.filter(isSecret).map((n) => [n, v.secrets[n]])),
    locked: Object.fromEntries(locked.map((k) => [k, { source: 'config', reason: 'Set in the server\'s separe.config; change it there and restart.' }])),
    /** Options projects cannot change. */
    instanceOnly: v.instanceOnly.filter((k) => names.includes(k)),
    readOnly: false,
    problems: v.problems,
    updatedAt: v.updatedAt, updatedBy: v.updatedBy,
  }
}

/** PUT an instance page: the sent keys change, the rest of the stored instance options stay. */
export function putInstancePage(app: App, lp: LoadedPlugin, page: ResolvedSettingsPage, body: unknown, o: { dryRun: boolean; by: string | null }) {
  if (!app.plugins.instanceEnabled(lp.name)) throw notActive(lp, 'server')
  const values = valuesOf(body)
  checkKeys(lp, page, values)
  const only = new Set(instanceOnlyOf(lp))
  const locked = configKeys(lp)
  const stored = readPluginStore(app)[lp.name]?.options ?? {}
  // The stored instance options minus keys the config file now sets or that are no longer instance-only options.
  const options: Obj = Object.fromEntries(Object.entries(clone(stored)).filter(([k]) => only.has(k) && !locked.includes(k) && !lp.secrets.includes(k)))
  for (const [k, val] of Object.entries(values)) {
    if (lp.secrets.includes(k)) options[k] = val === '' ? null : val
    else if (val === null) delete options[k]
    else options[k] = val
  }
  const r = putInstanceOptions(app, lp, { options }, o)
  return { ...r, changedKeys: Object.keys(values) }
}

// ------------------------------------------------------------------------------------------------ project

/** Settings › Plugin settings: the plugins on in the project with project pages. */
export function projectSettingsList(app: App, project: Project) {
  return {
    plugins: app.plugins.enabledFor(project).filter((lp) => projectPages(app, project, lp).length)
      .map((lp) => ({ ...pluginRef(lp), ...aboutRef(lp), pages: projectPages(app, project, lp).map(summary(lp)) })),
  }
}

/** One project page: values in effect (secrets masked), which ones the project sets, and the server's values Reset gives. */
export function projectPageView(app: App, project: Project, lp: LoadedPlugin, page: ResolvedSettingsPage, o: { readOnly: boolean }) {
  const rt = app.plugins
  assertActive(app, project, lp, page)
  const names = pageFields(page)
  const isSecret = (n: string) => lp.secrets.includes(n)
  const own = rt.projectSettings(project, lp.name).options ?? {}
  const effective = rt.publicOptions(project, lp.name).options
  const instance = rt.instanceLevel(lp)
  const defaults = optionDefaults(lp.optionFields)
  const config = new Set(configKeys(lp))
  const per = pagePerSite(page, lp.optionFields)
  const ownSecrets = new Set(rt.projectSecretNames(project.id, lp.name))
  const sites = per.length ? pageSiteEntries(own[SITES_OPTION], per) : []
  const values: Obj = Object.fromEntries(names.filter((n) => !isSecret(n) && effective[n] !== undefined).map((n) => [n, clone(effective[n])]))
  if (sites.length) values[SITES_OPTION] = sites
  return {
    plugin: { ...pluginRef(lp), ...aboutRef(lp, page.part), active: true },
    scope: 'project' as const,
    page: { ...summary(lp)(page), sections: page.sections },
    pages: projectPages(app, project, lp).map(summary(lp)),
    schema: pageSchema(page, lp.optionFields, siteIdsOf(project)),
    values,
    /** What each field shows after Reset: the server's separe.config entry, else the plugin's default. */
    inherited: Object.fromEntries(names.filter((n) => !isSecret(n)).map((n) => [n, n in instance ? clone(instance[n]) : defaults[n]]).filter(([, x]) => x !== undefined)),
    inheritedFrom: Object.fromEntries(names.filter((n) => !isSecret(n)).map((n) => [n, config.has(n) ? 'config' : 'default'])),
    overridden: [...names.filter((n) => !isSecret(n) && n in own), ...(sites.length ? [SITES_OPTION] : []), ...names.filter((n) => isSecret(n) && ownSecrets.has(n))],
    secrets: Object.fromEntries(names.filter(isSecret).map((n) => {
      const mine = ownSecrets.has(n)
      const server = typeof instance[n] === 'string' && instance[n] !== ''
      return [n, { set: mine || server, hint: null, source: mine ? 'project' : server ? 'config' : null }]
    })),
    locked: {},
    instanceOnly: [],
    readOnly: o.readOnly,
    problems: [] as string[],
    updatedAt: null, updatedBy: null,
  }
}

/**
 * 0.121 (DUP-9): a plugin's whole project options as one `values` per project page, for writers that hold all of them
 * (the settings file): a key the options leave out is null (the server's value again), secrets are never sent, and a
 * page with per-site fields gets the `sites` entries. TES-892: a part that is off (`on`) has no page to write to.
 */
export function pageWrites(lp: LoadedPlugin, options: Obj, on: (part: string) => boolean = () => true): { page: string; values: Obj }[] {
  return pagesOf(lp, 'project').filter((p) => anyPartOn(p.part, on)).map((page) => {
    const values: Obj = Object.fromEntries(pageFields(page).filter((k) => !lp.secrets.includes(k)).map((k) => [k, options[k] === undefined ? null : clone(options[k])]))
    if (pagePerSite(page, lp.optionFields).length) values[SITES_OPTION] = Array.isArray(options[SITES_OPTION]) ? clone(options[SITES_OPTION]) : []
    return { page: page.id, values }
  }).filter((w) => Object.keys(w.values).length)
}

/** PUT a project page: the sent keys change at the project level (null: use the server's value again). */
export function putProjectPage(app: App, project: Project, lp: LoadedPlugin, page: ResolvedSettingsPage, body: unknown, o: { dryRun: boolean }) {
  const rt = app.plugins
  assertActive(app, project, lp, page)
  const values = valuesOf(body)
  const per = pagePerSite(page, lp.optionFields)
  checkKeys(lp, page, values, per.length ? [SITES_OPTION] : [])
  const own = clone(rt.projectSettings(project, lp.name).options ?? {}) as Obj
  const patch: Obj = { ...own }
  for (const [k, val] of Object.entries(values)) {
    if (k === SITES_OPTION) {
      if (val !== null && !Array.isArray(val)) throw new SepareError(422, 'invalid_options', 'sites must be a list of { site, … } entries', { details: [{ path: SITES_OPTION, message: 'must be a list' }] })
      const merged = mergeSiteEntries(own[SITES_OPTION], val ?? [], per)
      if (merged.length) patch[SITES_OPTION] = merged
      else delete patch[SITES_OPTION]
    } else if (lp.secrets.includes(k)) patch[k] = val
    else if (val === null) delete patch[k]
    else patch[k] = val
  }
  // Secrets the page does not send are kept (configure keeps left-out secrets); stored project options never hold secrets.
  rt.configure(project.id, lp.name, { options: patch }, { dryRun: o.dryRun })
  return { saved: !o.dryRun, changedKeys: Object.keys(values), secrets: Object.fromEntries(Object.entries(values).filter(([k, x]) => lp.secrets.includes(k) && x !== undefined && x !== SECRET_MASK).map(([k, x]) => [k, x === null || x === '' ? 'removed' : 'set'])) }
}

// ------------------------------------------------------------------------------------------------ preview

//   POST /v1/projects/:pid/plugins/:name/settings/:page/preview { values }  (content:read)
//
// 2026-11-17 (owner): a project page that declares `preview` gets a live preview next to its form. The Studio sends the
// form's unsaved values; the plugin's `settingsPreview({ scope: 'project', page, options, ctx })` draws an image from the
// options in effect with those values on top (ctx is the project's plugin context). Only raster images are answered (no
// SVG or HTML: nothing that could run script in the Studio's origin), at most 5 MB.

const PREVIEW_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif'])
const PREVIEW_MAX = 5 * 1024 * 1024

export interface SettingsPreviewImage { contentType: string; body: Uint8Array }

/** The page's values on top of the options in effect at that level (secrets never travel; null keeps the level below). */
function previewOptions(lp: LoadedPlugin, page: ResolvedSettingsPage, base: Obj, body: unknown): Obj {
  const values = isObj(body) && isObj(body.values) ? body.values as Obj : {}
  checkKeys(lp, page, values, pagePerSite(page, lp.optionFields).length ? [SITES_OPTION] : [])
  const out: Obj = Object.fromEntries(Object.entries(clone(base)).filter(([k]) => !lp.secrets.includes(k)))
  for (const [k, v] of Object.entries(values)) {
    if (lp.secrets.includes(k) || k === SITES_OPTION || v === null || v === undefined) continue
    out[k] = clone(v)
  }
  return out
}

async function drawPreview(lp: LoadedPlugin, page: ResolvedSettingsPage, scope: 'project', options: Obj, ctx: unknown): Promise<SettingsPreviewImage> {
  const fn = (lp.def as { settingsPreview?: (e: { scope: SettingsScope; page: string; options: Obj; ctx: unknown }) => unknown }).settingsPreview
  if (!page.preview || typeof fn !== 'function') {
    throw new SepareError(404, 'plugin_settings_no_preview', `The settings page "${page.id}" of "${lp.name}" has no preview`, { hint: 'A page has one when its declaration has "preview" and the plugin defines settingsPreview()' })
  }
  let r: unknown
  try { r = await fn({ scope, page: page.id, options, ctx }) } catch (e) {
    if (e instanceof SepareError) throw e
    if (isPluginError(e)) throw fromPluginError(lp, e)
    throw new SepareError(500, 'plugin_error', `${lp.name}: the settings preview failed: ${(e as Error)?.message ?? String(e)}`, { hint: 'The plugin\'s settingsPreview() threw; the server log has the stack' })
  }
  const img = r as { contentType?: unknown; body?: unknown } | null
  const bytes = img && (img.body instanceof Uint8Array ? img.body : img.body instanceof ArrayBuffer ? new Uint8Array(img.body) : null)
  if (!img || typeof img.contentType !== 'string' || !PREVIEW_TYPES.has(img.contentType) || !bytes || bytes.byteLength > PREVIEW_MAX) {
    throw new SepareError(502, 'plugin_settings_preview_invalid', `${lp.name}: settingsPreview() must return { contentType, body } with a PNG, JPEG, WebP or GIF image of at most 5 MB`, { hint: 'Fix the plugin\'s settingsPreview()' })
  }
  return { contentType: img.contentType, body: bytes }
}

/** A project page's preview: the project's options in effect with the unsaved ones on top, in the caller's context. */
export async function projectPreview(app: App, project: Project, lp: LoadedPlugin, page: ResolvedSettingsPage, body: unknown, access: Access): Promise<SettingsPreviewImage> {
  const rt = app.plugins
  assertActive(app, project, lp, page)
  const ctx = rt.context(lp, project, app.dataset(project), access)
  return drawPreview(lp, page, 'project', previewOptions(lp, page, rt.options(project, lp.name), body), ctx)
}
