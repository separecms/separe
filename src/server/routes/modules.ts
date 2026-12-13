// 0.17 (WS-C): optional modules (src/modules.ts). Instance admins turn modules on for the instance; a project admin
// turns one off for a project with `PATCH /v1/projects/:pid/modules { modules: { <name>: false } }` (TES-677: the body of
// the instance and organization routes; PATCH /v1/projects/:pid refuses settings.modules).
// TES-687: PATCH /v1/instance/modules refuses magic_link (400, its one switch is PATCH /v1/instance/sign-in-methods).
// MCP: get_instance_status { part: "modules" } (src/mcp/tools/instance-status.ts), update_settings { scope: "instance", section: "modules" }. Guide: docs/self-hosting/modules.md.
import type { Http, Helpers } from './shared.ts'
import type { App } from '../context.ts'
import { DEFAULT_ON, MODULE_CATEGORIES, MODULE_INFO, checkModuleChanges, isInstanceOnly, moduleEnabled, moduleStates, setInstanceModules, setProjectModules } from '../../modules.ts'
import { typeLocksOffWarning, unlockedBySwitch } from '../../content/type-lock.ts' // TES-684
import { instanceSwitches } from '../../lib/switches.ts'
import { SepareError } from '../../lib/errors.ts'

/** TES-687: 400 for a module switch write that names the magic link (its switch is PATCH /v1/instance/sign-in-methods). */
const magicLinkHere = () => new SepareError(400, 'bad_request', 'The magic link is a sign-in method: switch it with the sign-in methods', {
  details: { module: 'magic_link' },
  hint: 'PATCH /v1/instance/sign-in-methods { "methods": { "magic_link": true | false }, "dryRun": true } (Server admin › Sign-in methods; MCP update_settings { scope: "instance", section: "signin" }; on the server: separe-server instance on|off magic_link). Nothing was changed',
})

export function modulesView(app: App) {
  return {
    // 0.54: whenOff says what keeps working while a module is off; defaultOn marks ai, forms, discussions and type_locks (on until turned off).
    // TES-537: instanceOnly modules have no organization or project level; `manage` names the page that owns the switch.
    // modules-ui (TES-629): `summary` is the one-line text for lists, `category` the group, `requires` the modules it
    // needs to do anything, `docs` its guide (a docs path).
    modules: moduleStates(app).map((m) => ({ ...m, ...MODULE_INFO[m.name], defaultOn: DEFAULT_ON.includes(m.name), instanceOnly: isInstanceOnly(m.name) })),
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
    // TES-687: the magic link is a sign-in method with one write path, the sign-in methods route (its lock-out guard,
    // dry run, step-up and audit entry). This list still shows its state; nothing is written when the body names it.
    if ('magic_link' in changes) throw magicLinkHere()
    // TES-684: turning type locks off unlocks every locked type in effect: the answer and the activity entry say which.
    const wasOn = 'type_locks' in changes ? app.admin.listProjects().map((p) => p.id).filter((pid) => moduleEnabled(app, 'type_locks', pid)) : []
    setInstanceModules(app, changes)
    const warning = typeLocksOffWarning(unlockedBySwitch(app, wasOn))
    app.activity.record({ action: 'instance.modules', actor: c.get('principal'), details: { changes, ...(warning ? { unlocked: warning.projects } : {}) } })
    return c.json({ ...modulesView(app), ...(warning ? { warnings: [warning] } : {}) })
  })
  // TES-677: the project's switches, the one way a project turns modules off (or on, where the server and its
  // organization allow it): { modules: { "<module>": true | false | null } }, null takes the default again. Project
  // admins; the answer is the organization route's: every module with the level that decided, and what the project stored.
  http.patch('/v1/projects/:pid/modules', async (c) => {
    const a = h.access(c, c.req.param('pid')); h.need(a, 'admin')
    const changes = checkModuleChanges((await h.body<{ modules?: unknown }>(c)).modules, 'project')
    const wasOn = 'type_locks' in changes && moduleEnabled(app, 'type_locks', a.projectId) ? [a.projectId] : [] // TES-684
    const stored = setProjectModules(app, a.projectId, changes)
    const warning = typeLocksOffWarning(unlockedBySwitch(app, wasOn))
    app.activity.record({ action: 'project.modules', projectId: a.projectId, actor: a, target: { type: 'project', id: a.projectId }, details: { changes, ...(warning ? { unlocked: warning.projects[0].types } : {}) } })
    return c.json({ modules: moduleStates(app, a.projectId), stored: stored ?? {}, ...(warning ? { warnings: [warning] } : {}) })
  })
}

