// TES-517 (B12): the one on/off switch of optional modules (src/modules.ts), plugins (src/plugins/enablement.ts) and
// (TES-944) the built-in AI instructions (src/ai/writing-style.ts).
//
// One stored shape at every level: `{ "<name>": true | false }`, holding only what that level decided.
//   instance      `app.admin.settings` keys `instance.modules`, `instance.plugins` and `instance.builtInInstructions`
//   organization  `organization.settings.modules`, `.plugins` and `.builtInInstructions`
//   project       `project.settings.modules` and `.builtInInstructions`; for a plugin `project.settings.plugins.<name>.enabled`, next to its options
//
// One rule, top down. A level can only turn off what the level above leaves on:
//   1. The instance: its stored value, else the default (a module's DEFAULT_ON; an installed plugin is on).
//      Off here is off everywhere.
//   2. The organization: `false` turns the name off for its projects. `true` or nothing inherits.
//   3. The project: `false` turns it off, `true` turns it on, nothing takes the project default (on, except for a
//      plugin whose manifest says `defaultEnabled: false`).
// `source` names the level that decided. There is no environment variable and so no "locked" state.
import type { App } from '../server/context.ts'
import { SepareError } from './errors.ts'
import { isObj } from './json.ts'

export type SwitchMap = Record<string, boolean>
export type SwitchSource = 'default' | 'instance' | 'organization' | 'project'
export interface SwitchState { enabled: boolean; source: SwitchSource }
export type SwitchKind = 'modules' | 'plugins' | 'builtInInstructions'
/** What a kind's names are called in messages: one, several. */
const WORDS: Record<SwitchKind, [string, string]> = { modules: ['module', 'Modules'], plugins: ['plugin', 'Installed plugins'], builtInInstructions: ['built-in instruction', 'Built-in instructions'] }

export interface SwitchLevels {
  instance?: SwitchMap | null
  /** Leave out to ask about the instance only. */
  organization?: SwitchMap | null
  /** Leave out to ask about the instance or an organization; pass `{}` or null for a project without overrides. */
  project?: SwitchMap | null
}

export function resolveSwitch(name: string, levels: SwitchLevels, defaults: { instance: boolean; project?: boolean }): SwitchState {
  const inst = levels.instance?.[name]
  const instance: SwitchState = typeof inst === 'boolean' ? { enabled: inst, source: 'instance' } : { enabled: defaults.instance, source: 'default' }
  if (!instance.enabled) return instance
  if (levels.organization?.[name] === false) return { enabled: false, source: 'organization' }
  if (levels.project === undefined) return instance
  const proj = levels.project?.[name]
  if (typeof proj === 'boolean') return { enabled: proj, source: 'project' }
  return defaults.project === false ? { enabled: false, source: 'default' } : instance
}

/** A stored value as a switch map: only boolean entries count; anything else (unset, an older shape) is "nothing decided". */
export function readSwitchMap(v: unknown): SwitchMap | null {
  if (!isObj(v)) return null
  const out: SwitchMap = {}
  for (const [k, x] of Object.entries(v)) if (typeof x === 'boolean') out[k] = x
  return out
}

/**
 * Validate the body every switch write takes: `{ "<name>": true | false | null }`, where null removes the level's
 * decision. `known` are the names that exist (400 bad_request with the list otherwise). An organization may decide
 * about a plugin that is not installed right now, so its plugin names are only checked for their form (PLUGIN_NAME).
 */
export const PLUGIN_NAME = /^[a-z0-9][a-z0-9_.-]{0,63}$/i
export function checkSwitchChanges(v: unknown, known: readonly string[] | RegExp, kind: SwitchKind): Record<string, boolean | null> {
  const [one, several] = WORDS[kind]
  const names = Array.isArray(known) ? known as readonly string[] : null
  const hint = `Send { "${kind}": { "<${one.replaceAll(' ', '-')}>": true | false } }; null removes the setting of this level.${names ? ` ${several}: ${names.join(', ') || 'none'}` : ''}`
  const details = names ? { allowed: [...names] } : undefined
  if (!isObj(v)) throw new SepareError(400, 'bad_request', `${kind} must be an object like { "${names?.[0] ?? one}": false }`, { details, hint })
  const unknown = Object.keys(v).filter((k) => (names ? !names.includes(k) : !(known as RegExp).test(k)))
  if (unknown.length) throw new SepareError(400, 'bad_request', `${names ? 'Unknown' : 'Not a'} ${one}${names ? '' : ' name'}: ${unknown.join(', ')}`, { details, hint })
  const bad = Object.entries(v).filter(([, x]) => typeof x !== 'boolean' && x !== null).map(([k]) => k)
  if (bad.length) throw new SepareError(400, 'bad_request', `${bad.join(', ')} must be true, false or null`, { details, hint })
  return v as Record<string, boolean | null>
}

/** Apply changes to a stored map (null removes an entry). Returns null when nothing is left. */
export function mergeSwitchMap(current: SwitchMap | null | undefined, changes: Record<string, boolean | null>): SwitchMap | null {
  const next: SwitchMap = { ...(current ?? {}) }
  for (const [k, x] of Object.entries(changes)) { if (x === null) delete next[k]; else next[k] = x }
  return Object.keys(next).length ? Object.fromEntries(Object.entries(next).sort(([a], [b]) => a.localeCompare(b))) : null
}

// ---------------------------------------------------------------------------------------------------- storage

const INSTANCE_KEY: Record<SwitchKind, string> = { modules: 'instance.modules', plugins: 'instance.plugins', builtInInstructions: 'instance.builtInInstructions' }

export const instanceSwitches = (app: App, kind: SwitchKind): SwitchMap | null => readSwitchMap(app.admin.settings.get(INSTANCE_KEY[kind]))

/** Change the instance's switches; `replace` stores exactly the given map. Returns the stored map. */
export function setInstanceSwitches(app: App, kind: SwitchKind, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}): SwitchMap | null {
  const next = mergeSwitchMap(o.replace ? null : instanceSwitches(app, kind), changes)
  app.admin.settings.set(INSTANCE_KEY[kind], next)
  return next
}

/** The organization a project belongs to, if any. */
export function organizationOfProject(app: App, projectId: string): string | null {
  return app.identity?.orgs.ofProject(projectId) ?? null
}

export const organizationSwitches = (app: App, organizationId: string | null | undefined, kind: SwitchKind): SwitchMap | null =>
  organizationId ? readSwitchMap(app.identity?.orgs.get(organizationId)?.settings[kind]) : null

/** An organization's next stored map. Only `false` is kept: an organization turns things off, it cannot turn them on. */
export function organizationSwitchMap(current: unknown, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}): SwitchMap | null {
  return mergeSwitchMap(o.replace ? null : readSwitchMap(current), Object.fromEntries(Object.entries(changes).map(([k, x]) => [k, x === false ? false : null])))
}

/** Change an organization's switches (see organizationSwitchMap). Returns the stored map. */
export function setOrganizationSwitches(app: App, organizationId: string, kind: SwitchKind, changes: Record<string, boolean | null>, o: { replace?: boolean } = {}): SwitchMap | null {
  const orgs = app.identity.orgs
  const org = orgs.get(organizationId)
  if (!org) return null
  const next = organizationSwitchMap(org.settings[kind], changes, o)
  const { [kind]: _old, ...rest } = org.settings
  orgs.update(organizationId, { settings: next ? { ...rest, [kind]: next } : rest })
  return next
}
