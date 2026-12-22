// 0.18 (TES-323), TES-517 (B12): where a plugin is on. The same three-level switch as optional modules, resolved by the
// same code (src/lib/switches.ts), with the same stored shape `{ "<name>": true | false }`:
//
//   1. Instance: Server admin › Modules & plugins (`PATCH /v1/instance/plugins`). Default: every installed plugin is on.
//   2. Organization: `organization.settings.plugins = { "<name>": false }` turns a plugin off for its projects (`PATCH /v1/organizations/:oid/plugins`).
//   3. Project: `settings.plugins.<name>.enabled` (Settings › Modules & plugins, `PATCH /v1/projects/:pid/plugins`), stored next to the
//      plugin's options. Default: the config entry's `enabled`, then the manifest's `defaultEnabled`.
// TES-677: the three routes take the same body, `{ "plugins": { "<name>": true | false | null } }`, and MCP reaches them
// with update_settings section "plugins" at each scope.
// A lower level can only turn a plugin off that a higher level allows; it can never turn on one the instance has off.
// TES-892: a part of a plugin (src/plugins/parts.ts) is a switch of its own in the same maps, `<plugin>.<part>`; a project
// stores it as `settings.plugins.<plugin>.parts.<part>`. It is on only where its plugin is on.
// On top of the switch: a plugin whose manifest says `"llm": "required"` is off wherever the AI module is off.
import type { App } from '../server/context.ts'
import type { Project } from '../store/types.ts'
import { isObj } from '../lib/json.ts'
import { instanceSwitches, organizationOfProject, organizationSwitches, resolveSwitch, setInstanceSwitches, setOrganizationSwitches, type SwitchMap, type SwitchSource, type SwitchState } from '../lib/switches.ts'
import { moduleEnabled } from '../modules.ts'
import { splitSwitchName } from './parts.ts'
import type { LoadedPlugin } from './runtime.ts'

export interface PluginSwitchState {
  enabled: boolean
  /** Which level decided; `module` = off because the AI module is off. */
  source: SwitchSource | 'module'
}

/** Is the plugin (or a part, with its plugin) on for the instance, and why. */
export function instancePluginState(app: App, name: string): SwitchState {
  const [plugin, part] = splitSwitchName(name)
  const of = (n: string) => resolveSwitch(n, { instance: instanceSwitches(app, 'plugins') }, { instance: true })
  const whole = of(plugin)
  return part && whole.enabled ? of(name) : whole
}

/** Change the instance's plugin switches: `{ "<name>": true | false }`, null back to the default (on). */
export const setInstancePlugins = (app: App, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}) => setInstanceSwitches(app, 'plugins', changes, o)

/** Change the plugins an organization turns off for its projects: `{ "<name>": false }`; true or null inherits again. */
export const setOrganizationPlugins = (app: App, organizationId: string, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}) => setOrganizationSwitches(app, organizationId, 'plugins', changes, o)

/** A project's plugin switches as a switch map (`settings.plugins.<name>.enabled`, and `.parts` as `<name>.<part>`). */
export function projectPluginSwitches(project: Pick<Project, 'settings'>): SwitchMap {
  const out: SwitchMap = {}
  const all = project.settings.plugins
  if (isObj(all)) for (const [name, s] of Object.entries(all)) {
    if (!isObj(s)) continue
    if (typeof s.enabled === 'boolean') out[name] = s.enabled
    if (isObj(s.parts)) for (const [part, on] of Object.entries(s.parts)) if (typeof on === 'boolean') out[`${name}.${part}`] = on
  }
  return out
}

/**
 * TES-892: a plugin's rows in a list of switches: the plugin, then its parts (`plugin` names the plugin a part belongs
 * to). The instance, organization and project answers list the same rows.
 */
export function switchRows(lp: LoadedPlugin): { name: string; title: string; plugin?: string }[] {
  const title = String(lp.def.title ?? lp.manifest?.title ?? lp.name)
  return [{ name: lp.name, title }, ...lp.parts.map((p) => ({ name: `${lp.name}.${p.name}`, title: `${title}: ${p.title}`, plugin: lp.name }))]
}

export interface PluginAt { organizationId?: string | null; projectId?: string | null; /** The project itself, when the caller holds it. */ project?: Project }

/**
 * Is the plugin (or a part, `<plugin>.<part>`) on? Without `projectId` (and `organizationId`): for the instance. With them: for that organization or
 * project, after every higher level. Unknown plugins are off.
 */
export function pluginEnabled(app: App, name: string, at: PluginAt = {}): boolean {
  return pluginState(app, name, at).enabled
}

export function pluginState(app: App, name: string, at: PluginAt = {}): PluginSwitchState {
  const [plugin, part] = splitSwitchName(name)
  const lp = app.plugins.plugins.get(plugin)
  const piece = part ? lp?.parts.find((p) => p.name === part) : undefined
  if (!lp || (part && !piece)) return { enabled: false, source: 'default' }
  if (part) { const whole = pluginState(app, plugin, at); if (!whole.enabled) return whole }
  const projectId = at.project?.id ?? at.projectId ?? undefined
  const project = at.project ?? (projectId ? app.admin.project(projectId) : undefined)
  if (projectId && !project) return { enabled: false, source: 'project' }
  const oid = at.organizationId ?? (projectId ? organizationOfProject(app, projectId) : null)
  const s = resolveSwitch(name, {
    instance: instanceSwitches(app, 'plugins'),
    organization: organizationSwitches(app, oid, 'plugins'),
    ...(project ? { project: projectPluginSwitches(project) } : {}),
  }, { instance: true, project: piece ? piece.enabledByDefault : lp.enabledByDefault })
  // 0.54: "llm": "required" plugins need the AI module (instance, organization, project).
  if (s.enabled && lp.manifest?.llm === 'required' && !moduleEnabled(app, 'ai', projectId, oid)) return { enabled: false, source: 'module' }
  return s
}
