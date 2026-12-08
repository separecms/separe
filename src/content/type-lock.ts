// TES-684: locking a document type. A locked type's documents are read-only for everyone (admins, instance admins,
// tokens, agents, automations, releases, schedules, imports, bulk actions): every write to a document of the type is
// refused with 409 document_type_locked and a hint. Reads are untouched (API, GROQ, delivery, search, feeds), and so are
// comments and discussions on its documents (they are stored outside the content).
//
// The state has two sources:
//  - the schema: `options.locked: true` on a document type (code-owned or live schema), the default;
//  - the Studio override, stored in the project settings under `typeLocks` and changed only through its own route
//    (PUT/DELETE /v1/projects/:pid/type-locks/:type, MCP set_type_locked, admins): { locked, until?, note?, by, at }.
//    `until` goes only with an unlock: "unlocked until 15:00", after which the type is locked again without anyone
//    acting (evaluated whenever it is read; no timer).
// In effect: an override, else the schema's option, else unlocked. Removing the override returns to the schema's option.
// The lock is project-wide (the schema is), in every dataset.
//
// It is the `type_locks` module (src/modules.ts, on by default). While the module is off for a project nothing is
// locked there: no write is refused, the lock routes answer 404 module_disabled, and the stored overrides are kept.
//
// Where it is checked: the write pipeline (src/content/write.ts, dry runs too, before validation, so agents learn it
// before they try) and the store commit (src/server/context.ts, the backstop for every other path: imports, system
// writes, link repairs, replaces). Releases and schedules check it when a version or a schedule is added. A restore of a
// snapshot or a backup is the one exception: it replaces the project's data as it was (PreparedWrite.typeLocks).
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { nowIso } from '../lib/ids.ts'
import type { TypeDef } from '../schema/types.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { Project } from '../store/types.ts'

/** The project settings key of the Studio overrides (changed only through the type lock route). */
export const TYPE_LOCKS_KEY = 'typeLocks'
/** The longest temporary unlock. */
export const MAX_UNLOCK_MS = 30 * 24 * 3600_000
export const MAX_LOCK_NOTE = 200

export interface TypeLockBy { kind: string; id: string; label: string }

/** A Studio override of one type, as stored in `settings.typeLocks[type]`. */
export interface TypeLockOverride {
  locked: boolean
  /** With locked: false only: the type is unlocked until then, and locked again afterwards. */
  until?: string
  note?: string
  by: TypeLockBy
  at: string
}

/** The lock of one type as it is now. */
export interface TypeLock {
  type: string
  /** Documents of the type are read-only now. */
  locked: boolean
  /** What decides now: the schema's options.locked, the Studio override, or nothing (unlocked by default). */
  source: 'schema' | 'studio' | null
  /** The schema's options.locked. */
  schema: boolean
  /** A temporary unlock in effect: the type is locked again at this time. */
  unlockedUntil?: string
  /** The Studio override, when there is one (an expired temporary unlock included). */
  override?: TypeLockOverride
}

interface Lookup {
  admin: { project(id: string): Project | undefined }
  schemas: { get(projectId: string): SchemaIndex }
  /** The type_locks module for the project (App and ContentService carry it; missing: on). */
  typeLocksOn?: (projectId: string) => boolean
}

/** Is locking in effect for the project (the type_locks module)? */
export const typeLocksOn = (app: Lookup, projectId: string): boolean => app.typeLocksOn?.(projectId) ?? true

/** The schema's own lock of a type (`options.locked: true` on a document type). */
export const schemaLocked = (def: TypeDef | undefined): boolean => def?.type === 'document' && isObj(def.options) && def.options.locked === true

/** The overrides stored in the project's settings (malformed entries are ignored). */
export function lockOverrides(project: Pick<Project, 'settings'> | undefined): Record<string, TypeLockOverride> {
  const raw = (project?.settings as unknown as Record<string, unknown> | undefined)?.[TYPE_LOCKS_KEY]
  if (!isObj(raw)) return {}
  const out: Record<string, TypeLockOverride> = {}
  for (const [k, v] of Object.entries(raw)) if (isObj(v) && typeof v.locked === 'boolean') out[k] = v as unknown as TypeLockOverride
  return out
}

/** The lock of a type from its definition and its override, at `nowMs`. */
export function typeLockOf(type: string, def: TypeDef | undefined, override: TypeLockOverride | undefined, nowMs = Date.now()): TypeLock {
  const schema = schemaLocked(def)
  if (override) {
    if (override.until) {
      // A temporary unlock: unlocked until then, locked again afterwards (by the schema when it locks the type, else as the Studio's lock).
      if (Date.parse(override.until) > nowMs) return { type, locked: false, source: 'studio', schema, unlockedUntil: override.until, override }
      return { type, locked: true, source: schema ? 'schema' : 'studio', schema, override }
    }
    return { type, locked: override.locked, source: 'studio', schema, override }
  }
  return { type, locked: schema, source: schema ? 'schema' : null, schema }
}

/**
 * Every document type of the project that is locked now or has an override, by name. Empty for most projects (cheap),
 * and while the type_locks module is off (`ignoreModule`: as if it were on, for the warning of the module switch).
 */
export function projectTypeLocks(app: Lookup, projectId: string, nowMs = Date.now(), o: { ignoreModule?: boolean } = {}): Map<string, TypeLock> {
  const out = new Map<string, TypeLock>()
  let schema: SchemaIndex
  try { schema = app.schemas.get(projectId) } catch { return out }
  const overrides = lockOverrides(app.admin.project(projectId))
  for (const t of schema.documentTypes()) {
    const ov = overrides[t.name]
    if (!ov && !schemaLocked(t)) continue
    out.set(t.name, typeLockOf(t.name, t, ov, nowMs))
  }
  // The module is asked only when something is locked (every commit asks here).
  if (out.size && !o.ignoreModule && !typeLocksOn(app, projectId)) out.clear()
  return out
}

/** The lock of one type of the project (unlocked when the project has no such type). Ignores the module (the routes check it). */
export function typeLock(app: Lookup, projectId: string, type: string, nowMs = Date.now()): TypeLock {
  let def: TypeDef | undefined
  try { def = app.schemas.get(projectId).get(type) } catch { def = undefined }
  return typeLockOf(type, def, lockOverrides(app.admin.project(projectId))[type], nowMs)
}

/** 409 document_type_locked. Read by everyone who was refused (also anonymous callers): it names no person and no note. */
export function documentTypeLocked(projectId: string, lock: Pick<TypeLock, 'type' | 'source'>): SepareError {
  const unlock = `A project admin unlocks it: PUT /v1/projects/${projectId}/type-locks/${lock.type} { "locked": false } (add "until": "<ISO time>" for a temporary unlock), the MCP tool set_type_locked { type: "${lock.type}", locked: false }, or Unlock… in the Studio (the notice on the type's documents, or Schema › the type)`
  const where = lock.source === 'schema' ? ` It is locked in the schema (options.locked: true): remove that option and deploy the schema, or ${unlock[0].toLowerCase()}${unlock.slice(1)}.` : ` ${unlock}.`
  return new SepareError(409, 'document_type_locked', `Documents of type "${lock.type}" are locked and read-only`, {
    details: { type: lock.type, source: lock.source },
    hint: `Reads keep working; nothing was written.${where} GET /v1/projects/${projectId}/type-locks (MCP call_api) says who locked it and why`,
  })
}

/** Throws 409 document_type_locked when one of `types` is locked now (never while the type_locks module is off). */
export function assertTypesUnlocked(app: Lookup, projectId: string, types: Iterable<string | undefined | null>): void {
  let locks: Map<string, TypeLock> | undefined
  for (const t of types) {
    if (!t) continue
    locks ??= projectTypeLocks(app, projectId)
    if (!locks.size) return
    const l = locks.get(t)
    if (l?.locked) throw documentTypeLocked(projectId, l)
  }
}

// ------------------------------------------------------------------------------------------------ the Studio override

/** The override a change stores: who and when, the note, `until` (locked: false only). */
export function newOverride(input: { locked: boolean; until?: string; note?: string }, by: TypeLockBy): TypeLockOverride {
  return { locked: input.locked, ...(input.until ? { until: input.until } : {}), ...(input.note ? { note: input.note } : {}), by, at: nowIso() }
}

/**
 * The override map as it is stored after a change of one type (`null` removes its override). Expired temporary unlocks
 * of other types stay: they say the type is locked again and by whom it was unlocked.
 */
export function withOverride(project: Pick<Project, 'settings'>, type: string, override: TypeLockOverride | null): Record<string, TypeLockOverride> {
  const all = { ...lockOverrides(project) }
  if (override) all[type] = override
  else delete all[type]
  return all
}

/** Validation of `settings.typeLocks` from a file (a snapshot restore, an archive import): 422 invalid_settings on a bad shape. */
export function normalizeTypeLocks(v: unknown): Record<string, TypeLockOverride> | null {
  if (v === null) return null
  const bad = (m: string) => new SepareError(422, 'invalid_settings', `settings.typeLocks: ${m}`, { hint: 'Each entry is { "locked": true | false, "until"?: "<ISO time>", "note"?: "…", "by": { "kind", "id", "label" }, "at": "<ISO time>" }; change type locks with PUT /v1/projects/<project>/type-locks/<type>' })
  if (!isObj(v)) throw bad('must be an object of type name → lock')
  const out: Record<string, TypeLockOverride> = {}
  for (const [type, o] of Object.entries(v)) {
    if (!isObj(o) || typeof o.locked !== 'boolean') throw bad(`${type}: locked must be true or false`)
    if (o.until !== undefined && (typeof o.until !== 'string' || !Number.isFinite(Date.parse(o.until)) || o.locked)) throw bad(`${type}: until is an ISO time, with locked: false only`)
    if (o.note !== undefined && (typeof o.note !== 'string' || o.note.length > MAX_LOCK_NOTE)) throw bad(`${type}: note is a text of at most ${MAX_LOCK_NOTE} characters`)
    const by = isObj(o.by) ? o.by : {}
    out[type] = { locked: o.locked, ...(typeof o.until === 'string' ? { until: new Date(o.until).toISOString() } : {}), ...(typeof o.note === 'string' && o.note ? { note: o.note } : {}),
      by: { kind: String(by.kind ?? 'system'), id: String(by.id ?? 'system'), label: String(by.label ?? 'System') }, at: typeof o.at === 'string' ? o.at : nowIso() }
  }
  return out
}

/**
 * The types a module switch unlocks in effect: per project that had the module on and has it off now, its locked types
 * (the warning of the instance, organization and project module routes).
 */
export function unlockedBySwitch(app: Lookup, wasOn: Iterable<string>): { projectId: string; types: string[] }[] {
  const out: { projectId: string; types: string[] }[] = []
  for (const pid of wasOn) {
    if (typeLocksOn(app, pid)) continue
    const types = [...projectTypeLocks(app, pid, Date.now(), { ignoreModule: true }).values()].filter((l) => l.locked).map((l) => l.type)
    if (types.length) out.push({ projectId: pid, types })
  }
  return out
}

/** The warning of a module switch that turned type locks off where types are locked (null: nothing was locked). */
export function typeLocksOffWarning(unlocked: { projectId: string; types: string[] }[]): { code: string; message: string; projects: { projectId: string; types: string[] }[] } | null {
  if (!unlocked.length) return null
  const one = unlocked.length === 1 ? unlocked[0] : null
  return { code: 'type_locks_off', projects: unlocked,
    message: one
      ? `Type locks are off: ${one.types.map((t) => `"${t}"`).join(', ')} ${one.types.length === 1 ? 'is' : 'are'} no longer locked and ${one.types.length === 1 ? 'its' : 'their'} documents can be edited. The locks are kept; turning the module on again restores them`
      : `Type locks are off in ${unlocked.length} projects with locked types: their documents can be edited. The locks are kept; turning the module on again restores them` }
}
