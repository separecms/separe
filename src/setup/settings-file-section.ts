// A project's settings file (./settings-file.ts): what a section of it is, and what the sections share. TES-894: the
// sections beside settings, plugins, roles and webhooks are SettingsFileSection entries; an optional module adds its own
// in its definition (src/modules/).
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { isObj, clone, stableStringify, type Obj } from '../lib/json.ts'
import type { ModuleName } from '../modules.ts'

export interface SettingsChange {
  /** settings, plugins, roles, webhooks, or the key of a section (forms, ai, retention, views, notifications). */
  section: string
  /** settings.cache.maxAge, plugins.seo.options.titleTemplate, roles["Translator"], webhooks["Deploy" in production] */
  path: string
  action: 'set' | 'clear' | 'create' | 'update'
  from?: unknown
  to?: unknown
}

export interface SettingsProblem { path: string; code: string; message: string; hint?: string }

export interface SettingsPlan {
  changes: SettingsChange[]
  problems: SettingsProblem[]
  warnings: string[]
  /** `resolve`: the body as it is sent, computed when the step runs (TES-847: a rule's channel names become the ids of channels the same push created). */
  steps: { label: string; method: 'PATCH' | 'PUT' | 'POST'; path: string; body: unknown; query?: Record<string, string>; resolve?: (body: unknown) => unknown }[]
}

export interface SettingsFileSection {
  /** The top-level key of the file. */
  key: string
  is: 'object' | 'array'
  /** The section of another module this one stands before in the file and in a push. Default: at the end. */
  before?: string
  /** The project's value; null leaves the section out (its module is off, the caller may not read it). */
  export(app: App, projectId: string, principal?: Principal): unknown | Promise<unknown>
  /** What a push would change: checks everything and writes nothing. */
  plan(p: SectionPlan): void | Promise<void>
}
export interface SectionPlan {
  app: App
  projectId: string
  /** The section of the file (undefined: the file has none). */
  value: unknown
  /** /v1/projects/<project> */
  base: string
  principal?: Principal
  /** The names of the roles the same push creates. */
  newRoles: Set<string>
  mods: Mods
  out: PlanOut
}

const sections: SettingsFileSection[] = []
/** Add sections (once per key; they are process-wide, each call names its App). */
export function registerFileSections(list: readonly SettingsFileSection[]): void {
  for (const s of list) {
    if (sections.some((x) => x.key === s.key)) continue
    const at = s.before ? sections.findIndex((x) => x.key === s.before) : -1
    if (at < 0) sections.push(s); else sections.splice(at, 0, s)
  }
}
export const fileSections = (): readonly SettingsFileSection[] => sections

// ------------------------------------------------------------------------------------------------- helpers

export const SECRET_KEY = /(secret|password|passphrase|token|apikey|api_key|privatekey|private_key|credential)/i
/** An environment reference ("env:CF_PURGE_TOKEN"): the name of a variable on the server, not a secret. */
export const ENV_REF = /^env:[A-Z_][A-Z0-9_]*$/
/** Remove every secret-looking key (as snapshots and exports do), except values that are environment references. */
export function withoutSecrets<T>(v: T): T {
  if (Array.isArray(v)) return v.map(withoutSecrets) as T
  if (isObj(v)) {
    const out: Obj = {}
    for (const [k, x] of Object.entries(v)) if (!SECRET_KEY.test(k) || (typeof x === 'string' && ENV_REF.test(x))) out[k] = withoutSecrets(x)
    return out as T
  }
  return v
}

/** Objects with their keys in alphabetical order (arrays keep theirs): the same state always gives the same file. */
export const sorted = <T>(v: T): T => (Array.isArray(v) ? v.map(sorted) as T : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sorted(v[k])])) as T : v)

export const same = (a: unknown, b: unknown) => stableStringify(a ?? null) === stableStringify(b ?? null)
export const pathOf = (parts: string[]) => parts.map((p) => (/^[A-Za-z_$][\w$-]*$/.test(p) ? `.${p}` : `[${JSON.stringify(p)}]`)).join('').replace(/^\./, '')

/** Merge semantics: what changes when `want` is deep-merged into `cur` (objects key by key, null clears, arrays replace). */
export const unset = (v: unknown) => v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) || (isObj(v) && !Object.keys(v).length)
export function mergeChanges(cur: unknown, want: unknown, parts: string[], out: { parts: string[]; from: unknown; to: unknown }[]) {
  // null clears a key; a key at its empty default ("") counts as cleared already.
  if (want === null) { if (!unset(cur)) out.push({ parts, from: cur, to: null }); return }
  if (isObj(want) && isObj(cur)) { for (const [k, v] of Object.entries(want)) mergeChanges(cur[k], v, [...parts, k], out); return }
  if (!same(cur, want)) out.push({ parts, from: cur, to: want })
}

/** The nested patch of a list of leaf changes (null where a key is cleared). */
export function patchOf(changes: { parts: string[]; to: unknown }[]): Obj {
  const patch: Obj = {}
  for (const c of changes) {
    let o = patch
    c.parts.forEach((p, i) => {
      if (i === c.parts.length - 1) o[p] = clone(c.to)
      else o = (isObj(o[p]) ? o[p] : (o[p] = {})) as Obj
    })
  }
  return patch
}

export function deepMerge(cur: Obj, patch: Obj): Obj {
  const out: Obj = { ...cur }
  for (const [k, v] of Object.entries(patch)) {
    if (v === null) delete out[k]
    else if (isObj(v) && isObj(out[k])) out[k] = deepMerge(out[k] as Obj, v)
    else out[k] = clone(v)
  }
  return out
}

export const keysOf = (v: Obj, allowed: string[], path: string, problems: SettingsProblem[], hint: string) => {
  for (const k of Object.keys(v)) if (!allowed.includes(k)) problems.push({ path: path ? `${path}.${k}` : k, code: 'unknown_key', message: `Unknown key "${k}"`, hint })
}
export const fail = (problems: SettingsProblem[], path: string, e: unknown) => {
  const x = e as { code?: string; message?: string; hint?: string }
  problems.push({ path, code: typeof x?.code === 'string' ? x.code : 'invalid', message: x?.message ?? String(e), ...(x?.hint ? { hint: x.hint } : {}) })
}

/** A module's state now and once the file's settings.modules are saved. */
export interface Mods { now(m: ModuleName): boolean; after(m: ModuleName): boolean }

export type PlanOut = Pick<SettingsPlan, 'changes' | 'problems' | 'steps'>
export const leafChanges = (cur: unknown, want: unknown) => { const leaf: { parts: string[]; from: unknown; to: unknown }[] = []; mergeChanges(cur, want, [], leaf); return leaf }
/** A secret-looking key anywhere in `v`, except the ones in `allow` (a captcha's secretEnv names a variable). */
export const secretKeyIn = (v: unknown, allow: string[] = []): string | null => {
  if (Array.isArray(v)) { for (const x of v) { const k = secretKeyIn(x, allow); if (k) return k } return null }
  if (!isObj(v)) return null
  for (const [k, x] of Object.entries(v)) {
    if (SECRET_KEY.test(k) && !allow.includes(k)) return k
    const inner = secretKeyIn(x, allow)
    if (inner) return inner
  }
  return null
}
/**
 * A section that changes something while its module is off once the file is saved: refused before anything is written.
 * Off already: turn it on in the file (its settings step runs first) or in the project. Turned off by this file: drop
 * the section's changes or keep the module on.
 */
export const moduleOff = (name: ModuleName, section: string, mods: Mods) => (mods.now(name)
  ? { code: 'module_disabled', message: `The file turns the ${name} module off and changes ${section}`, hint: `Remove the changes of ${section} from the file, or keep the module on (leave settings.modules.${name} out, or set it to true)` }
  : { code: 'module_disabled', message: `The ${name} module is off in this project`, hint: `Turn it on in this file ("settings": { "modules": { "${name}": true } }, saved before ${section}) or with PATCH /v1/projects/<project> { "settings": { "modules": { "${name}": true } } }, or remove ${section} from the file` })
