// 0.21 (WS-W): instance-level plugin settings kept in the admin database (`meta` row `instance.plugin-settings`), the
// way Server admin › Email keeps the server's transport:
//
//   - which bundled plugins an instance admin installed in Server admin › Modules & plugins (src/plugins/install.ts);
//   - the instance-only options per plugin (manifest `instanceOnlyOptions`: keys, providers, server limits), edited in
//     Server admin › Plugin settings › <plugin>. Secret options are sealed with SEPARE_SECRET_KEY and never returned (only
//     whether one is set and its last four characters).
//
// TES-517 (C12): every option has one home. Instance-only options: field defaults ← Admin (stored
// here) ← the separe.config.* entry; projects cannot set them. Every other option is set per project: field defaults ←
// the separe.config.* entry (the server's defaults) ← project options ← project secrets. Admin stores nothing for them.
// The config file wins over Server admin for every key it sets; those keys are read-only in Server admin.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, clone, type Obj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import { decryptSecret, isEncrypted } from '../lib/secrets.ts'
import { sealSecrets, type StoredSecrets } from '../lib/secrets.ts'
import { optionDefaults, validateOptions } from './options.ts'
import type { LoadedPlugin } from './runtime.ts'

export const META_KEY = 'instance.plugin-settings'
/** What the API shows instead of a stored secret. */
export const SECRET_MASK = '••••••'

export interface StoredPluginSettings {
  /** Installed from Server admin › Modules & plugins (bundled plugins only). */
  installed?: boolean
  installedAt?: string | null
  installedBy?: string | null
  /** Instance options (not secret). */
  options?: Obj
  /** Secret options, sealed. */
  secrets?: StoredSecrets
  updatedAt?: string | null
  updatedBy?: string | null
}
export type PluginSettingsStore = Record<string, StoredPluginSettings>

/** Decrypted secrets per plugin, each kept with the sealed values it came from (`__key`). */
const plainSecrets = new WeakMap<App, Map<string, Record<string, string>>>()

/** The stored settings of every plugin (src/store/settings.ts: cached until the `meta` table changes). */
export function readPluginStore(app: App): PluginSettingsStore {
  const raw = app.admin.settings.get(META_KEY)
  return isObj(raw) ? Object.fromEntries(Object.entries(raw).filter(([, v]) => isObj(v))) as PluginSettingsStore : {}
}

const writePluginStore = (app: App, store: PluginSettingsStore) => app.admin.settings.set(META_KEY, store)

/** Change one plugin's stored settings (read, modify, write). */
export function updatePluginSettings(app: App, name: string, fn: (s: StoredPluginSettings) => StoredPluginSettings) {
  const store = { ...readPluginStore(app) }
  store[name] = fn(clone(store[name] ?? {}))
  writePluginStore(app, store)
  app.plugins?.optionsChanged() // TES-471: plugin contexts cached for running writes see the new instance options
}

/** Bundled plugins an instance admin installed in Server admin › Modules & plugins. */
export const adminInstalled = (app: App): string[] => Object.entries(readPluginStore(app)).filter(([, s]) => s.installed === true).map(([n]) => n)

/**
 * The plain instance secrets of a plugin. A value that cannot be decrypted (SEPARE_SECRET_KEY changed or removed) is
 * left out and reported in `problems`.
 */
export function instanceSecrets(app: App, name: string): { values: Record<string, string>; problems: string[] } {
  const store = readPluginStore(app)
  let plain = plainSecrets.get(app)
  if (!plain) { plain = new Map(); plainSecrets.set(app, plain) }
  const stored = store[name]?.secrets ?? {}
  const key = JSON.stringify(stored)
  const memo = plain.get(name) as (Record<string, string> & { __key?: string; __problems?: string[] }) | undefined
  if (memo && memo.__key === key) return { values: Object.fromEntries(Object.entries(memo).filter(([k]) => !k.startsWith('__'))) as Record<string, string>, problems: memo.__problems ?? [] }
  const values: Record<string, string> = {}
  const problems: string[] = []
  for (const [k, v] of Object.entries(stored)) {
    if (!v?.value) continue
    if (!isEncrypted(v.value)) { values[k] = v.value; continue }
    try { values[k] = decryptSecret(v.value) } catch { problems.push(`The secret option ${k} cannot be decrypted (was SEPARE_SECRET_KEY changed or removed?); enter it again`) }
  }
  plain.set(name, Object.assign({}, values, { __key: key, __problems: problems }) as never)
  return { values, problems }
}

/** The options a plugin's manifest keeps for the instance (`instanceOnlyOptions`): keys, providers, server limits. */
export const instanceOnlyOf = (lp: Pick<LoadedPlugin, 'manifest'>): string[] =>
  Array.isArray(lp.manifest?.instanceOnlyOptions) ? lp.manifest!.instanceOnlyOptions!.filter((x): x is string => typeof x === 'string') : []

/**
 * Instance options of a plugin from Server admin › Plugin settings: stored instance-only options plus their plain secrets
 * (only fields still secret and still instance-only; anything else stored is ignored).
 */
export function adminOptions(app: App, lp: Pick<LoadedPlugin, 'name' | 'secrets' | 'optionFields' | 'manifest'>): Obj {
  const s = readPluginStore(app)[lp.name]
  const only = new Set(instanceOnlyOf(lp).filter((n) => lp.optionFields.some((f) => f.name === n)))
  const opts = Object.fromEntries(Object.entries(s?.options ?? {}).filter(([k]) => only.has(k) && !lp.secrets.includes(k)))
  const secrets = Object.fromEntries(Object.entries(instanceSecrets(app, lp.name).values).filter(([k]) => lp.secrets.includes(k) && only.has(k)))
  return { ...clone(opts), ...secrets }
}

/** 422 plugin_option_per_project: an option sent to the server level that each project sets. */
export function perProjectError(plugin: string, keys: string[], instanceOnly: string[]) {
  return new SepareError(422, 'plugin_option_per_project', `${keys.join(', ')} ${keys.length === 1 ? 'is' : 'are'} set in each project, not for the server`, {
    details: keys.map((k) => ({ path: k, message: 'is a project option' })),
    hint: `${instanceOnly.length ? `The server sets only ${instanceOnly.join(', ')} for "${plugin}".` : `"${plugin}" has no server-wide options.`} Set the others in each project (PUT /v1/projects/:pid/plugins/${plugin}/settings/:page), or give every project a default in the plugin's separe.config entry ({ use, options })`,
  })
}

/** Option keys set by the server's separe.config.* entry (read-only in Server admin › Modules & plugins). */
export const configKeys = (lp: Pick<LoadedPlugin, 'instanceOptions'>) => Object.keys(lp.instanceOptions ?? {})

/** The instance options as Server admin › Modules & plugins shows them: values, which secrets are set (never the value), locked keys. */
export function instanceOptionsView(app: App, lp: LoadedPlugin) {
  const s = readPluginStore(app)[lp.name] ?? {}
  const instanceOnly = instanceOnlyOf(lp)
  const locked = configKeys(lp).filter((k) => instanceOnly.includes(k))
  const stored = s.options ?? {}
  const values: Obj = {}
  for (const f of lp.optionFields) {
    if (lp.secrets.includes(f.name) || !instanceOnly.includes(f.name)) continue
    if (f.name in lp.instanceOptions) values[f.name] = clone(lp.instanceOptions[f.name])
    else if (f.name in stored) values[f.name] = clone(stored[f.name])
  }
  const secrets: Record<string, { set: boolean; hint: string | null; updatedAt: string | null; source: 'instance' | 'config' | null }> = {}
  for (const name of lp.secrets.filter((n) => instanceOnly.includes(n))) {
    const fromConfig = typeof lp.instanceOptions[name] === 'string' && lp.instanceOptions[name] !== ''
    const st = s.secrets?.[name]
    secrets[name] = fromConfig ? { set: true, hint: null, updatedAt: null, source: 'config' } : st ? { set: true, hint: st.hint, updatedAt: st.updatedAt, source: 'instance' } : { set: false, hint: null, updatedAt: null, source: null }
  }
  const defaults = optionDefaults(lp.optionFields)
  return {
    values, secrets, defaults: Object.fromEntries(Object.entries(defaults).filter(([k]) => instanceOnly.includes(k))),
    /** Instance-only keys the config file sets: shown, not editable here. */
    lockedByConfig: locked,
    /** The options set here (the rest is set in each project). */
    instanceOnly,
    /** Options each project sets in its Settings › Plugin settings (their server-wide defaults come from separe.config). */
    perProject: lp.optionFields.map((f) => f.name).filter((n) => !instanceOnly.includes(n)),
    problems: instanceSecrets(app, lp.name).problems,
    updatedAt: s.updatedAt ?? null, updatedBy: s.updatedBy ?? null,
  }
}

/**
 * Store the instance options: the save of an instance settings page (putInstancePage, PUT
 * /v1/instance/plugins/:name/settings/:page, which merges the page's keys into the stored options first). `options`
 * replaces the stored instance-only options; secret fields: a string sets the value, null or '' clears it, the mask or an
 * omitted key keeps it. Keys the config file sets are refused (422 plugin_option_set_by_config), and so are options set
 * per project (422 plugin_option_per_project; the pages never hold them). Validation runs on the effective instance options.
 */
export function putInstanceOptions(app: App, lp: LoadedPlugin, body: unknown, o: { dryRun: boolean; by: string | null }) {
  if (!isObj(body) || !isObj(body.options)) throw new SepareError(400, 'bad_request', 'Send { "options": { … } }', { hint: 'GET /v1/instance/plugins/:name returns optionsSchema and the current instance options' })
  const input = { ...(body.options as Obj) }
  const known = new Set(lp.optionFields.map((f) => f.name))
  const unknown = Object.keys(input).filter((k) => !known.has(k))
  if (unknown.length) throw new SepareError(422, 'invalid_options', `Unknown option(s) for plugin "${lp.name}": ${unknown.join(', ')}`, { details: unknown.map((k) => ({ path: k, message: 'is not an option of this plugin' })), hint: `Options: ${[...known].join(', ') || '(none)'}` })
  const instanceOnly = instanceOnlyOf(lp)
  const perProject = Object.keys(input).filter((k) => !instanceOnly.includes(k))
  if (perProject.length) throw perProjectError(lp.name, perProject, instanceOnly)
  const locked = configKeys(lp).filter((k) => instanceOnly.includes(k))
  // A locked key may be sent back unchanged (forms send every value); a different value is refused.
  const changedLocked = locked.filter((k) => k in input && !lp.secrets.includes(k) && JSON.stringify(input[k]) !== JSON.stringify(lp.instanceOptions[k]))
  const secretLocked = locked.filter((k) => lp.secrets.includes(k) && typeof input[k] === 'string' && input[k] !== SECRET_MASK && input[k] !== '')
  if (changedLocked.length || secretLocked.length) {
    const keys = [...changedLocked, ...secretLocked]
    throw new SepareError(422, 'plugin_option_set_by_config', `The server's separe.config sets ${keys.join(', ')} for "${lp.name}"`, {
      details: { keys }, hint: 'Change the option in separe.config.* and restart, or remove it there to manage it in Server admin › Modules & plugins',
    })
  }
  for (const k of locked) delete input[k]
  const secretUpdates: Record<string, string | null> = {}
  for (const s of lp.secrets.filter((n) => instanceOnly.includes(n))) {
    const v = input[s]
    delete input[s]
    if (v === undefined || v === SECRET_MASK) continue
    if (v === null || v === '') secretUpdates[s] = null
    else if (typeof v === 'string') {
      // TES-1034: a `text` secret is a file pasted whole (a Google key), line breaks included.
      const lines = lp.optionFields?.find((f) => f.name === s)?.type === 'text'
      if (v.length > 8192 || (!lines && /[\r\n]/.test(v))) throw new SepareError(422, 'invalid_options', `Option "${s}" must be ${lines ? '' : 'a single line of '}at most 8192 characters`, { details: [{ path: s, message: 'too long or has line breaks' }] })
      secretUpdates[s] = v
    } else throw new SepareError(422, 'invalid_options', `Option "${s}" must be a string`, { details: [{ path: s, message: 'must be a string' }] })
  }
  const { value: cleaned } = validateOptions(lp.optionFields, input)
  const current = instanceSecrets(app, lp.name).values
  const effective: Obj = { ...optionDefaults(lp.optionFields), ...cleaned, ...current, ...lp.instanceOptions }
  for (const [k, v] of Object.entries(secretUpdates)) { if (v === null) delete effective[k]; else if (!locked.includes(k)) effective[k] = v }
  // Only the instance-only options are checked here; the others are validated where they are set (each project).
  const errors = validateOptions(lp.optionFields, effective).errors.filter((e) => !/required/i.test(e.message) && instanceOnly.includes(e.path.split(/[.[]/)[0]))
  if (errors.length) throw new SepareError(422, 'invalid_options', `Invalid options for plugin "${lp.name}"`, { details: errors, hint: 'GET /v1/instance/plugins/:name returns optionsSchema' })
  const changed = { options: Object.keys(cleaned), secrets: Object.fromEntries(Object.entries(secretUpdates).map(([k, v]) => [k, v === null ? 'removed' : 'set'])) as Record<string, 'set' | 'removed'> }
  if (o.dryRun) return { saved: false, changed }
  // Seal first: without SEPARE_SECRET_KEY a secret is refused (400 secret_key_missing) and nothing is stored.
  const at = nowIso()
  const stored = readPluginStore(app)[lp.name]?.secrets ?? {}
  const sealed = sealSecrets(stored, secretUpdates, at)
  updatePluginSettings(app, lp.name, (s) => ({ ...s, options: cleaned, secrets: Object.fromEntries(Object.entries(sealed).filter(([k]) => lp.secrets.includes(k))), updatedAt: at, updatedBy: o.by }))
  return { saved: true, changed }
}
