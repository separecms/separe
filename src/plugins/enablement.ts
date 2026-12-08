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
// On top of the switch: a plugin whose manifest says `"llm": "required"` is off wherever the AI module is off.
import type { App } from '../server/context.ts'
import type { Project } from '../store/types.ts'
import { isObj } from '../lib/json.ts'
import { instanceSwitches, organizationOfProject, organizationSwitches, resolveSwitch, setInstanceSwitches, setOrganizationSwitches, type SwitchMap, type SwitchSource, type SwitchState } from '../lib/switches.ts'
import { moduleEnabled } from '../modules.ts'

export interface PluginSwitchState {
  enabled: boolean
  /** Which level decided; `module` = off because the AI module is off. */
  source: SwitchSource | 'module'
}

/** Is the plugin on for the instance, and why. */
export const instancePluginState = (app: App, name: string): SwitchState => resolveSwitch(name, { instance: instanceSwitches(app, 'plugins') }, { instance: true })

/** Change the instance's plugin switches: `{ "<name>": true | false }`, null back to the default (on). */
export const setInstancePlugins = (app: App, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}) => setInstanceSwitches(app, 'plugins', changes, o)

/** Change the plugins an organization turns off for its projects: `{ "<name>": false }`; true or null inherits again. */
export const setOrganizationPlugins = (app: App, organizationId: string, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}) => setOrganizationSwitches(app, organizationId, 'plugins', changes, o)

/** A project's plugin switches as a switch map (`settings.plugins.<name>.enabled`). */
export function projectPluginSwitches(project: Pick<Project, 'settings'>): SwitchMap {
  const out: SwitchMap = {}
  const all = project.settings.plugins
  if (isObj(all)) for (const [name, s] of Object.entries(all)) if (isObj(s) && typeof s.enabled === 'boolean') out[name] = s.enabled
  return out
}

export interface PluginAt { organizationId?: string | null; projectId?: string | null; /** The project itself, when the caller holds it. */ project?: Project }

/**
 * Is the plugin on? Without `projectId` (and `organizationId`): for the instance. With them: for that organization or
 * project, after every higher level. Unknown plugins are off.
 */
export function pluginEnabled(app: App, name: string, at: PluginAt = {}): boolean {
  return pluginState(app, name, at).enabled
}

export function pluginState(app: App, name: string, at: PluginAt = {}): PluginSwitchState {
  const lp = app.plugins.plugins.get(name)
  if (!lp) return { enabled: false, source: 'default' }
  const projectId = at.project?.id ?? at.projectId ?? undefined
  const project = at.project ?? (projectId ? app.admin.project(projectId) : undefined)
  if (projectId && !project) return { enabled: false, source: 'project' }
  const oid = at.organizationId ?? (projectId ? organizationOfProject(app, projectId) : null)
  const s = resolveSwitch(name, {
    instance: instanceSwitches(app, 'plugins'),
    organization: organizationSwitches(app, oid, 'plugins'),
    ...(project ? { project: projectPluginSwitches(project) } : {}),
  }, { instance: true, project: lp.enabledByDefault })
  // 0.54: "llm": "required" plugins need the AI module (instance, organization, project).
  if (s.enabled && lp.manifest?.llm === 'required' && !moduleEnabled(app, 'ai', projectId, oid)) return { enabled: false, source: 'module' }
  return s
}
