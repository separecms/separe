// 0.17 (WS-C): optional modules (src/modules.ts). Instance admins turn modules on for the instance; a project admin
// turns one off for a project with `PATCH /v1/projects/:pid/modules { modules: { <name>: false } }` (TES-677: the body of
// the instance and organization routes; PATCH /v1/projects/:pid refuses settings.modules).
// TES-888: a switch write that names a former module (calendar, type_locks, preview_links, magic_link, reach_probe,
// client_details) is refused with 400 not_a_module and where it is decided now (src/modules.ts NOT_MODULES).
// MCP: get_instance_status { part: "modules" } (src/mcp/tools/instance-status.ts), update_settings { scope: "instance", section: "modules" }. Guide: docs/self-hosting/modules.md.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { DEFAULT_ON, MODULE_CATEGORIES, MODULE_INFO, checkModuleChanges, moduleStates, setInstanceModules, setProjectModules } from '../../modules.ts'
import { instanceSwitches } from '../../lib/switches.ts'

export function modulesView(app: App) {
  return {
    // 0.54: whenOff says what keeps working while a module is off; defaultOn marks ai, forms and discussions (on until turned off).
    // modules-ui (TES-629): `summary` is the one-line text for lists, `category` the group, `requires` the modules it
    // needs to do anything, `docs` its guide (a docs path).
    modules: moduleStates(app).map((m) => ({ ...m, ...MODULE_INFO[m.name], defaultOn: DEFAULT_ON.includes(m.name) })),
    // TES-517 (B12): what the instance stores, { "<module>": true | false }; a module left out follows its default.
    stored: instanceSwitches(app, 'modules') ?? {},
    // modules-ui: the groups each module's `category` names, in display order (the Studio's Modules tab groups by them).
    categories: MODULE_CATEGORIES,
  }
}

export function registerModules(http: Http, app: App, h: Helpers) {
  // Any signed-in principal may read which modules exist and are on (the Studio hides tools of modules that are off).
  http.get('/v1/instance/modules', (c) => {
    const p = c.get('principal')
    if (p.kind === 'anonymous') h.instanceAdmin(c) // 401 with the usual message
    c.header('Cache-Control', 'no-store')
    return c.json(modulesView(app))
  })
  http.patch('/v1/instance/modules', async (c) => {
    h.instanceAdmin(c)
    // { modules: { "<module>": true | false } } changes those modules; null puts one back to its default.
    const changes = checkModuleChanges((await h.body<{ modules?: unknown }>(c)).modules)
    setInstanceModules(app, changes)
    app.activity.record({ action: 'instance.modules', actor: c.get('principal'), details: { changes } })
    return c.json(modulesView(app))
  })
  // TES-677: the project's switches, the one way a project turns modules off (or on, where the server and its
  // organization allow it): { modules: { "<module>": true | false | null } }, null takes the default again. Project
  // admins; the answer is the organization route's: every module with the level that decided, and what the project stored.
  http.patch('/v1/projects/:pid/modules', async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const changes = checkModuleChanges((await h.body<{ modules?: unknown }>(c)).modules)
    const stored = setProjectModules(app, a.projectId, changes)
    app.activity.record({ action: 'project.modules', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId }, details: { changes } })
    return c.json({ modules: moduleStates(app, a.projectId), stored: stored ?? {} })
  })
}

