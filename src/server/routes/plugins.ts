// WS-A (TES-070/071): plugin management API, plugin routes under /plugins/<name>/, Studio plugin assets.
import { existsSync, readFileSync, statSync } from 'node:fs'
import { extname, resolve, sep } from 'node:path'
import type { App } from '../context.ts'
import { SepareError, notFound } from '../../lib/errors.ts'
import { can } from '../../auth/permissions.ts'
import type { Context } from 'hono'
import { NO_ROUTE_HEADER, PARENT_VARS, PLUGIN_API_VERSION, SUPPORTED_PLUGIN_API_VERSIONS } from '../../plugins/runtime.ts'
import { pluginCatalog } from '../../plugins/catalog.ts' // 0.18 (TES-323)
import { instancePluginState, pluginState, projectPluginSwitches, setInstancePlugins, switchRows } from '../../plugins/enablement.ts'
import { keptAddress } from '../../plugins/former.ts' // TES-892
import { splitSwitchName } from '../../plugins/parts.ts' // TES-892
import { checkSwitchChanges, instanceSwitches } from '../../lib/switches.ts'
import { installPlugin, pluginChangelog, pluginDetails, pluginReadme, testPlugin, uninstallPlugin } from '../../plugins/install.ts' // 0.21 (WS-W)
import { findPage, instancePageView, instanceSettingsList, loadedPlugin, projectPageView, projectPreview, projectSettingsList, putInstancePage, putProjectPage, type SettingsPreviewImage } from '../../plugins/settings-api.ts' // 2026-11-17
import { jobView, listProjectJobs } from '../../plugins/jobs.ts' // TES-534
import { objectBody, type Env, type Http, type Helpers } from './shared.ts'
import type { Project } from '../../store/types.ts'

/** The instance view: every installed plugin with its version, health, warnings and instance switch, plus entries that failed to load. */
function instancePluginsView(app: App) {
  return {
    stored: instanceSwitches(app, 'plugins') ?? {}, // TES-517 (B12): { "<name>": true | false }; a plugin left out is on
    apiVersion: PLUGIN_API_VERSION, supportedApiVersions: SUPPORTED_PLUGIN_API_VERSIONS, configFile: app.plugins.configFile ?? null,
    plugins: [...app.plugins.plugins.values()].flatMap((lp) => switchRows(lp).map((r) => {
      const part = r.plugin ? lp.parts.find((p) => `${lp.name}.${p.name}` === r.name)! : null // TES-892
      return {
        ...r, version: lp.version, description: part ? part.description : lp.def.description ?? '', loadedFrom: lp.source,
        enabledByDefault: (part ?? lp).enabledByDefault, ...(part ? {} : { health: lp.health, warnings: lp.warnings }),
        ...instancePluginState(app, r.name),
      }
    })),
    loadErrors: app.plugins.loadErrors,
  }
}

/**
 * TES-677: a project's plugin switches, the same shape as the organization's (PATCH /v1/organizations/:oid/plugins):
 * every installed plugin with whether it is on here and the level that decided, and what the project stored.
 */
function projectSwitchView(app: App, project: Project) {
  return {
    plugins: [...app.plugins.plugins.values()].flatMap(switchRows).map((r) => ({ ...r, ...pluginState(app, r.name, { project }) })),
    stored: projectPluginSwitches(project),
  }
}

const TYPES: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.json': 'application/json',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.jpg': 'image/jpeg', '.webp': 'image/webp', '.woff2': 'font/woff2', '.map': 'application/json',
}

/** 0.121: one answer for a plugin name the server does not have, with the next step. */
const pluginNotFound = (name: string) => new SepareError(404, 'not_found', `No plugin "${name}" is installed`, { hint: 'GET /v1/plugins/catalog lists the installed plugins (MCP list_plugin_catalog)' })

export function registerPlugins(http: Http, app: App, h: Helpers) {
  const rt = app.plugins

  // 0.18 (TES-323): the catalog, from the plugins' manifests. Any signed-in principal sees what is installed (agents
  // decide which plugin to ask an admin for); instance admins also see the projects where each plugin is on.
  http.get('/v1/plugins/catalog', (c) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') h.instanceAdmin(c) // 401 with the usual message
    const admin = p.kind === 'user' && p.user.isInstanceAdmin && !p.agent
    c.header('Cache-Control', 'no-store')
    return c.json({ apiVersion: PLUGIN_API_VERSION, ...pluginCatalog(app, { withProjects: admin }), ...(admin ? { loadErrors: rt.loadErrors } : {}) })
  })

  // Instance switches, the same as optional modules: GET is for instance admins; PUT takes { plugins: { "<name>": true | false } }
  // (a partial change; null puts a plugin back to its default, on). TES-677: the organization (PATCH /v1/organizations/:oid/plugins)
  // and the project (PATCH /v1/projects/:pid/plugins) take the same body.
  http.get('/v1/instance/plugins', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'no-store')
    return c.json(instancePluginsView(app))
  })
  http.patch('/v1/instance/plugins', async (c) => {
    h.instanceAdmin(c)
    const changes = checkSwitchChanges((await h.body<{ plugins?: unknown }>(c)).plugins, rt.switchNames(), 'plugins')
    setInstancePlugins(app, changes)
    // Plugin schema types join or leave every project's schema.
    for (const n of Object.keys(changes)) if (rt.plugins.get(splitSwitchName(n)[0])?.def.schemaTypes?.length) { for (const p of app.admin.listProjects()) setImmediate(() => app.content.revalidateProject(p.id)); break }
    app.activity.record({ action: 'instance.plugins', actor: c.get('principal'), details: { changes } })
    return c.json(instancePluginsView(app))
  })

  // 0.21 (WS-W): Server admin › Modules & plugins › <plugin>. Details (README, what it adds, instance options with secrets masked, where it
  // is on, health), install and uninstall of bundled plugins without a restart, instance options and the "Test" check.
  // Instance admins only (not organization admins, not tokens).
  const flag = (v: unknown, name: string): boolean => {
    if (v === undefined || v === null) return false
    if (typeof v !== 'boolean') throw new SepareError(400, 'bad_request', `${name} must be true or false`)
    return v
  }
  const bodyOf = (c: Context<Env>) => objectBody(h, c)
  http.get('/v1/instance/plugins/:name', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(pluginDetails(app, c.req.param('name')))
  })
  http.post('/v1/instance/plugins/:name/install', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    const b = await bodyOf(c)
    const dryRun = flag(b.dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    const r = await installPlugin(app, c.req.param('name'), { dryRun, by: me.id })
    if (r.changed) app.activity.record({ action: 'instance.plugin_installed', actor: c.get('principal'), target: { type: 'plugin', id: c.req.param('name') }, details: { version: r.plugin.version } })
    return c.json(r, r.changed ? 201 : 200)
  })
  http.post('/v1/instance/plugins/:name/uninstall', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    const b = await bodyOf(c)
    const dryRun = flag(b.dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    const r = await uninstallPlugin(app, c.req.param('name'), { dryRun, force: flag(b.force, 'force') || h.bool(c.req.query('force')), by: me.id })
    if (r.changed) app.activity.record({ action: 'instance.plugin_uninstalled', actor: c.get('principal'), target: { type: 'plugin', id: c.req.param('name') }, details: { clean: r.clean, reasons: r.reasons } })
    return c.json(r)
  })
  // 2026-11-17: settings screens (src/plugins/settings-api.ts). Server admin › Plugin settings lists the plugins on for the
  // server that have instance pages (TES-517 C12: their instance-only options: keys, providers, server limits); each
  // page is read and saved on its own (only its keys; null resets a key). TES-637: the pages are the one write path for
  // plugin options (no whole-options route).
  http.get('/v1/instance/plugin-settings', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(instanceSettingsList(app))
  })
  http.get('/v1/instance/plugins/:name/settings/:page', (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const lp = loadedPlugin(app, c.req.param('name'))
    return c.json(instancePageView(app, lp, findPage(lp, 'instance', c.req.param('page'))))
  })
  http.put('/v1/instance/plugins/:name/settings/:page', { dryRun: true }, async (c) => {
    const me = h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    const lp = loadedPlugin(app, c.req.param('name'))
    const page = findPage(lp, 'instance', c.req.param('page'))
    const b = await bodyOf(c)
    const dryRun = flag(b.dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    const r = putInstancePage(app, lp, page, b, { dryRun, by: me.id })
    if (r.saved) {
      rt.cache.clearPlugin(lp.name)
      app.activity.record({ action: 'instance.plugin_options_updated', actor: c.get('principal'), target: { type: 'plugin', id: lp.name }, details: { ...r.changed, page: page.id } })
    }
    return c.json({ saved: r.saved, changed: r.changed, ...(dryRun ? { dryRun: true } : {}), ...instancePageView(app, lp, page) })
  })
  // 2026-11-17 (owner): the live preview of a project settings page with unsaved values (the plugin's settingsPreview draws it).
  const previewImage = (c: Context<Env>, img: SettingsPreviewImage) => c.body(img.body as Uint8Array<ArrayBuffer>, 200, {
    'content-type': img.contentType, 'cache-control': 'private, no-store', 'x-content-type-options': 'nosniff', 'content-security-policy': "default-src 'none'; sandbox",
  })
  http.post('/v1/instance/plugins/:name/test', async (c) => {
    h.instanceAdmin(c)
    c.header('Cache-Control', 'private, no-store')
    return c.json(await testPlugin(app, c.get('principal'), c.req.param('name'), await bodyOf(c)))
  })
  // The README of an installed or bundled plugin (Markdown), for anyone who may read the catalog.
  http.get('/v1/plugins/:name/readme', (c) => {
    if (c.get('principal').kind === 'anonymous') h.instanceAdmin(c) // 401 with the usual message
    const md = pluginReadme(app, c.req.param('name'))
    if (md === null) throw new SepareError(404, 'not_found', `Plugin "${c.req.param('name')}" has no README`, { hint: 'GET /v1/plugins/catalog lists the plugins (readme: true when one ships)' })
    c.header('Cache-Control', 'no-store')
    return c.json({ name: c.req.param('name'), markdown: md })
  })
  // TES-419: the plugin's changelog (CHANGELOG.md) as entries, newest first, for anyone who may read the catalog.
  http.get('/v1/plugins/:name/changelog', (c) => {
    if (c.get('principal').kind === 'anonymous') h.instanceAdmin(c) // 401 with the usual message
    const name = c.req.param('name')
    const log = pluginChangelog(app, name)
    if (!log) throw new SepareError(404, 'not_found', `Plugin "${name}" has no changelog`, { hint: 'GET /v1/plugins/catalog lists the plugins (changelog: true when one ships)' })
    c.header('Cache-Control', 'no-store')
    return c.json({ name, version: rt.plugins.get(name)?.version ?? log.latest, ...log })
  })

  http.get('/v1/projects/:pid/plugins', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    const project = app.project(a.projectId)
    const admin = can(a, 'admin')
    return c.json({
      apiVersion: PLUGIN_API_VERSION,
      plugins: [...rt.plugins.values()].map((lp) => rt.describe(project, lp, admin)),
      stored: projectPluginSwitches(project), // TES-677: the project's own switches, as the instance and organization reads show theirs
      ...(admin ? { loadErrors: rt.loadErrors } : {}),
    })
  })

  // TES-677: the project's switches, the one way a project turns plugins on or off: { plugins: { "<name>": true | false | null } }
  // (a partial change; null takes the default again), like the instance and the organization. A project can only turn
  // on what the instance and its organization leave on. Turning off a plugin whose types the schema uses needs force
  // (409 plugin_types_in_use); dryRun checks without saving.
  http.patch('/v1/projects/:pid/plugins', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const b = await h.body<{ plugins?: unknown; force?: unknown; dryRun?: unknown }>(c)
    const changes = checkSwitchChanges(b.plugins, rt.switchNames(), 'plugins')
    const force = b.force === true || h.bool(c.req.query('force'))
    const dryRun = b.dryRun === true || h.bool(c.req.query('dryRun'))
    const r = rt.switchProject(a.projectId, changes, { force, dryRun })
    if (!dryRun) app.activity.record({ action: 'project.plugins', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId }, details: { changes, ...(force ? { force: true } : {}) } })
    return c.json({ ...(dryRun ? { dryRun: true } : {}), changed: r.changed, ...projectSwitchView(app, app.project(a.projectId)) })
  })

  http.get('/v1/projects/:pid/plugins/:name', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    const lp = rt.plugins.get(c.req.param('name'))
    if (!lp) throw pluginNotFound(c.req.param('name'))
    return c.json({ plugin: rt.describe(app.project(a.projectId), lp, can(a, 'admin')) })
  })

  // TES-534: the plugins' background jobs (ctx.jobs) in a project, for admins: what waits, runs and failed, and a way out.
  http.get('/v1/projects/:pid/plugins/:name/jobs', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const name = c.req.param('name')
    const status = c.req.query('status')
    if (status !== undefined && !['pending', 'done', 'failed', 'cancelled'].includes(status)) throw new SepareError(400, 'bad_request', 'status must be pending, done, failed or cancelled', { hint: 'Leave status out for every job' })
    // 0.121 (CON-3): one page of the newest 500, { jobs, page, pageSize, total, pages }.
    const num = (k: string, d: number, max: number) => {
      const v = c.req.query(k) === undefined ? d : Number(c.req.query(k))
      if (!Number.isInteger(v) || v < 1 || v > max) throw new SepareError(400, 'bad_request', `${k} must be an integer from 1 to ${max}`, { hint: 'page starts at 1; pageSize defaults to 20' })
      return v
    }
    const page = num('page', 1, 10_000), pageSize = num('pageSize', 20, 100)
    if (!rt.plugins.has(name) && !listProjectJobs(rt.jobStore, a.projectId, name, { limit: 1 }).length) throw pluginNotFound(name)
    const all = listProjectJobs(rt.jobStore, a.projectId, name, { status, name: c.req.query('job'), limit: 500 })
    return c.json({ jobs: all.slice((page - 1) * pageSize, page * pageSize), page, pageSize, total: all.length, pages: Math.max(1, Math.ceil(all.length / pageSize)) })
  })
  http.delete('/v1/projects/:pid/plugins/:name/jobs/:id', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const row = rt.jobStore.get(c.req.param('id'))
    if (!row || row.project_id !== a.projectId || row.plugin !== c.req.param('name')) throw new SepareError(404, 'not_found', `Job ${c.req.param('id')} not found`, { hint: `GET /v1/projects/${a.projectId}/plugins/${c.req.param('name')}/jobs lists the jobs of this plugin` })
    if (!rt.jobStore.cancel(row.id, new Date().toISOString())) {
      throw new SepareError(409, 'conflict', `Job ${row.id} is ${row.status}, not pending`, { hint: 'Only pending jobs can be cancelled; GET …/jobs lists them' })
    }
    app.activity.record({ action: 'project.plugin_job_cancelled', projectId: a.projectId, actor: a, target: { type: 'plugin', id: row.plugin }, details: { plugin: row.plugin, job: row.id, name: row.name } })
    return c.json({ job: jobView(rt.jobStore.get(row.id)!, Date.now()) })
  })

  // 2026-11-17: the project's plugin settings screens. Members who may read content see them (read-only); admins save.
  http.get('/v1/projects/:pid/plugin-settings', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    return c.json(projectSettingsList(app, app.project(a.projectId)))
  })
  http.get('/v1/projects/:pid/plugins/:name/settings/:page', (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    c.header('Cache-Control', 'private, no-store')
    const lp = loadedPlugin(app, c.req.param('name'))
    return c.json(projectPageView(app, app.project(a.projectId), lp, findPage(lp, 'project', c.req.param('page')), { readOnly: !can(a, 'admin') }))
  })
  http.put('/v1/projects/:pid/plugins/:name/settings/:page', { dryRun: true }, async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    c.header('Cache-Control', 'private, no-store')
    const lp = loadedPlugin(app, c.req.param('name'))
    const page = findPage(lp, 'project', c.req.param('page'))
    const b = await bodyOf(c)
    const dryRun = flag(b.dryRun, 'dryRun') || c.req.query('dryRun') === 'true'
    const r = putProjectPage(app, app.project(a.projectId), lp, page, b, { dryRun })
    if (r.saved) {
      app.activity.record({ action: 'plugin_settings.updated', category: 'plugins', projectId: a.projectId, actor: a, target: { type: 'plugin', id: lp.name },
        details: { plugin: lp.name, page: page.id, options: r.changedKeys.filter((k) => !lp.secrets.includes(k)), secrets: r.secrets } })
    }
    return c.json({ saved: r.saved, ...(dryRun ? { dryRun: true } : {}), ...projectPageView(app, app.project(a.projectId), lp, page, { readOnly: false }) })
  })
  http.post('/v1/projects/:pid/plugins/:name/settings/:page/preview', async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'content:read')
    const lp = loadedPlugin(app, c.req.param('name'))
    return previewImage(c, await projectPreview(app, app.project(a.projectId), lp, findPage(lp, 'project', c.req.param('page')), await bodyOf(c), a))
  })

  // Studio plugin modules: /admin/plugins/<name>/<file> from the plugin's studio assets folder (registered before /admin/*).
  http.get('/admin/plugins/:name/*', { fromAnywhere: true }, (c) => {
    const lp = rt.plugins.get(c.req.param('name'))
    if (!lp?.studio) throw notFound('Studio plugin')
    const prefix = `/admin/plugins/${lp.name}/`
    let rel = ''
    try { rel = decodeURIComponent(c.req.path.slice(prefix.length)) } catch { /* a malformed escape names no file: 404 below */ }
    const file = resolve(lp.studio.dir, rel)
    if (!rel || rel.includes('\0') || !file.startsWith(lp.studio.dir + sep) || !existsSync(file) || !statSync(file).isFile()) throw notFound('Plugin asset')
    return c.body(readFileSync(file), 200, {
      'content-type': TYPES[extname(file)] ?? 'application/octet-stream',
      'cache-control': 'no-cache', 'x-content-type-options': 'nosniff', 'cross-origin-resource-policy': 'same-origin',
    })
  })

  // Plugin HTTP routes, isolated per plugin (errors are reported with the plugin name). 0.21 (WS-W): dispatched per
  // request to the plugin's own route app, so plugins installed or uninstalled at runtime gain and lose their routes at once.
  const dispatch = async (c: Context<Env>) => {
    let name = c.req.param('name')!
    let request = c.req.raw
    // TES-1026: the agent boundary read the body to decide (a dry run or not): the plugin gets the same text again.
    if (request.bodyUsed) request = new Request(request.url, { method: request.method, headers: request.headers, body: await c.req.text() })
    if (!rt.plugins.has(name)) {
      const kept = keptAddress(c.req.url) // TES-892: addresses of plugins that joined another one
      if (!kept || !rt.plugins.has('seo')) throw pluginNotFound(name)
      name = 'seo'
      request = new Request(kept, request)
    }
    const routes = rt.routeApp(name)
    if (routes) {
      const res = await routes.fetch(request, { ...(c.env as object), [PARENT_VARS]: c.var })
      if (!res.headers.has(NO_ROUTE_HEADER)) return res
    }
    throw new SepareError(404, 'not_found', `Plugin "${name}" has no route ${c.req.method} ${c.req.path}`, { hint: `GET /v1/plugins/catalog lists each plugin's routes (provides.routes); the project id follows the plugin name: /plugins/${name}/<project>/…` })
  }
  http.all('/plugins/:name', dispatch)
  http.all('/plugins/:name/*', dispatch)
}
