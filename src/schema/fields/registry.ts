// Field type registry (WS-L, internal/ARCHITECTURE.md §18.13). A field type is defined once here and every layer reads it:
// schema meta-validation, value validation, input normalization, typegen, the agent digest, HTML form
// coercion, translation policy and the Studio's schema builder (`optionsSchema`). Core types live in ./types/*.ts;
// plugins add types through `fieldTypes: [defineFieldType(...)]`.
import type { FieldDef, MemberDef, Rule, TypeDef } from '../types.ts'
import type { SchemaIndex } from '../builtins.ts'
import { type Obj } from '../../lib/json.ts'

export type AnyField = FieldDef | MemberDef
export type FieldCategory = 'basic' | 'choice' | 'content' | 'relational' | 'date' | 'location' | 'layout' | 'advanced'
export const FIELD_CATEGORIES: FieldCategory[] = ['basic', 'choice', 'content', 'relational', 'date', 'location', 'layout', 'advanced']
export type JsonSchema = Record<string, unknown>

/** A schema problem at a path. TES-482 (N2): `code` and `hint` where a check has a stable code and a next step (computed fields). */
export interface MetaIssue { path: string; message: string; code?: string; hint?: string }

/** Schema meta-validation context for `checkDef`. */
export interface MetaCtx {
  /** Path of the field definition, e.g. `types[0].fields[2]`. */
  path: string
  /** True when the definition is an array member (`of` entry). */
  member: boolean
  documentTypes: Set<string>
  objectTypes: Set<string>
  taxonomies: Map<string, TypeDef>
  typeDefs: Map<string, TypeDef>
  /** Checks a nested field list (names, types, rules …) at `path`; `fieldsets` = names its fields may join (default: the field's own `fieldsets`). */
  checkFields(fields: unknown, path: string, fieldsets?: Set<string>): void
  /** Checks one array member definition at `path`. */
  checkMember(member: MemberDef, path: string): void
}

/** An issue a type's `validate` reports, relative to the value being validated. */
export interface FieldIssue {
  code: string
  level?: 'error' | 'warning'
  message?: string
  hint?: string
  received?: unknown
  /** Sub-path below the value: `current`, `href`, `[2]`. */
  at?: string
  /** TES-709, `unknown_field`: the keys the value may have at `at`'s level (the nearest one is suggested to agents). */
  expected?: string[]
  /** `unique` on a slug: a free value of the same field (`<slug>-2`, …). */
  suggestion?: string
  /** The value has the wrong shape: skip the generic constraints, custom and plugin rules. */
  stop?: boolean
}

/** TES-709: the keys of a value shape an agent may set (FieldIssue.expected), without the system keys. */
export const keyNames = (keys: Iterable<string>): string[] => [...keys].filter((k) => !k.startsWith('_'))

/** Returned by `validate` when a ValueCtx helper already reported the problem: skip the remaining checks, add nothing. */
export const STOP: FieldIssue = Object.freeze({ code: '', stop: true })

/** Value validation context: what a type's `validate` may look at and the validator services it may call. */
export interface ValueCtx {
  path: string
  keyedPath: string
  rules: Rule[]
  document: Obj
  /** The object holding the value (array items: the item itself). */
  parent: Obj
  docType: string
  schema: SchemaIndex
  forPublish: boolean
  inLocalized: boolean
  /** A referenced id (published or draft) → its type and mime type. */
  lookup(id: string): { _type: string; mimeType?: string; size?: number; /** audio-field: the probed duration of a file asset (seconds) */ duration?: number } | undefined
  /** Project member by user id; `null` when no membership lookup is available here. */
  member(id: string): { role: string } | undefined | null
  /** True when no other document of this type holds `value` at this field path (+ `sub`). */
  isUnique(value: unknown, sub?: string): boolean
  /** `{ code: 'type_mismatch', stop: true }` with the usual message. */
  mismatch(expected: string, value: unknown): FieldIssue
  /** Validates nested fields of an object value (unknown keys warn unless listed in `extraKeys`). */
  fields(defs: FieldDef[], value: Obj, extraKeys?: Set<string>): void
  /** Validates array items against members (keys, member types, visibility, hidden items). */
  items(members: MemberDef[], value: unknown[]): void
  /** Reference checks (draft ids, missing targets, target types) for `value` at `at`. False when the shape is wrong. */
  reference(field: AnyField, value: unknown, at?: string): boolean
  /** Asset checks (existence, mime type, TES-233 size limit in bytes) for an asset reference at `at`. */
  asset(kind: 'image' | 'file', ref: unknown, accept: string | undefined, at?: string, maxSize?: number): void
  /** Validates one value against another definition (the same pipeline as a field) at `at`. */
  value(def: AnyField, value: unknown, at?: string): void
  /** TES-482: does document `id` hold a block with this `_key` in its rich text? Undefined when the document is not there (or no lookup is bound). */
  blockExists?(id: string, key: string): boolean | undefined
  /** TES-482 (N3): may this person be mentioned in this document: ok, missing (no such member), no_access (cannot read it). Undefined: not checked. */
  mentionable?(userId: string): 'ok' | 'missing' | 'no_access' | undefined
  /** TES-522: a saved database view of the dataset by id (its type, whether it is personal); undefined: none. Unset: not checked. */
  savedView?(id: string): { type: string; personal: boolean } | undefined
  /** TES-482 (N4): the synced blocks' originals in document `id` (its current version, draft over published); undefined when it is not there. Unset: cycles are not checked. */
  syncedRefs?(id: string): string[] | undefined
}

/** Write-time normalization context. */
export interface NormalizeCtx {
  schema: SchemaIndex
  /** Normalizes a value against another definition. */
  value(def: AnyField, v: unknown): unknown
  /** Normalizes the fields of an object in place. */
  fields(defs: FieldDef[], obj: Obj): void
  /** Terms fields: id, slug or code → term id. */
  resolveTerm?: (taxonomy: string, key: string) => string | undefined
}

export interface TypegenCtx {
  ts(def: AnyField): string
  objectLiteral(fields: FieldDef[]): string
  objectNames: Set<string>
  /** 2026-11-22: the schema's types (a member that lists an object type inherits its page-builder metadata). */
  types?: readonly TypeDef[]
}

interface DescribeCtx { describe(def: AnyField): string }
interface TranslatableCtx { schema: SchemaIndex; isTranslatable(def: AnyField): boolean }

export interface FieldTypeDef {
  /** The `type` value, e.g. `select`. */
  name: string
  title: string
  description: string
  category: FieldCategory
  /** JS type of a stored primitive value; unset for objects, arrays and value-less types. */
  primitive?: 'string' | 'number' | 'boolean'
  /** The field stores nothing (`message`). */
  noValue?: boolean
  /** Only valid as an array member (`block`). */
  memberOnly?: boolean
  /** `min` / `max` rules compare as ISO strings (date, datetime, time). */
  lexicalBounds?: boolean
  /** Meta-validation of the type's own keys and options. */
  checkDef?(field: AnyField, ctx: MetaCtx): MetaIssue[]
  /** True when a present value still counts as empty for `required` (e.g. an image without an asset). */
  isEmpty?(value: unknown): boolean
  /** Shape and type-specific checks. */
  validate?(value: unknown, field: AnyField, ctx: ValueCtx): FieldIssue[] | void
  /** Coerces loose input (agents send plain strings for links, selects, geopoints …). Must not throw. */
  normalize?(value: unknown, field: AnyField, ctx: NormalizeCtx): unknown
  /** TypeScript type of the stored value. */
  tsType(field: AnyField, ctx: TypegenCtx): string
  /** One line for agents: the value shape and an example. */
  agentHint(field: AnyField): string
  /** Compact notation in the schema digest (default: the type name). */
  describe?(field: AnyField, ctx: DescribeCtx): string
  /** Document-level i18n: is the value translated (left empty in new translations) by default? Default false. */
  translatable?(field: AnyField, ctx: TranslatableCtx): boolean
  /** HTML form posts: a string → the JSON value. Default: the string, '' → undefined. */
  fromForm?(raw: string, field: AnyField): unknown
  /** How to read it in GROQ, when there is something to know. */
  groq?: string
  /** JSON Schema of `options` (drives the Studio builder's options form). */
  optionsSchema?: JsonSchema
  /** JSON Schema of type-specific keys on the field itself (`to`, `of`, `fields` …). */
  fieldKeys?: Record<string, JsonSchema>
  /** Set for types contributed by a plugin. */
  plugin?: string
}

const NAME_RE = /^[a-z][a-zA-Z0-9]{0,63}$/
const REQUIRED_FNS = ['tsType', 'agentHint'] as const

/** Checks and returns a field type definition (identity otherwise). Throws a TypeError for malformed definitions. */
export function defineFieldType<const T extends FieldTypeDef>(def: T): T {
  if (!def || typeof def !== 'object') throw new TypeError('defineFieldType expects an object')
  if (typeof def.name !== 'string' || !NAME_RE.test(def.name)) throw new TypeError(`defineFieldType: name ${JSON.stringify(def.name)} must match ${NAME_RE}`)
  if (typeof def.title !== 'string' || typeof def.description !== 'string') throw new TypeError(`defineFieldType(${def.name}): title and description are required`)
  if (!FIELD_CATEGORIES.includes(def.category)) throw new TypeError(`defineFieldType(${def.name}): category must be one of ${FIELD_CATEGORIES.join(', ')}`)
  for (const fn of REQUIRED_FNS) if (typeof def[fn] !== 'function') throw new TypeError(`defineFieldType(${def.name}): ${fn}() is required`)
  return def
}

const registry = new Map<string, FieldTypeDef>()
let generation = 0

/** Registers a type. Core types cannot be replaced; a plugin type cannot take a name that is already registered. */
export function registerFieldType(def: FieldTypeDef, opts: { plugin?: string } = {}): FieldTypeDef {
  defineFieldType(def)
  const existing = registry.get(def.name)
  if (existing && existing.plugin !== opts.plugin && (opts.plugin || !existing.plugin)) {
    throw new TypeError(`Field type "${def.name}" is already registered${existing.plugin ? ` by plugin "${existing.plugin}"` : ' (core type)'}`)
  }
  const entry = opts.plugin ? { ...def, plugin: opts.plugin } : def
  registry.set(def.name, entry)
  generation++
  return entry
}

/** Removes the types a plugin registered (plugin unload, tests). */
export function unregisterPluginFieldTypes(plugin: string) {
  for (const [name, def] of registry) if (def.plugin === plugin) registry.delete(name)
  generation++
}

export const getFieldType = (name: string | undefined): FieldTypeDef | undefined => (name ? registry.get(name) : undefined)
/**
 * The field type for a field in a schema: an object type the schema defines under the same name wins over the
 * registry (0.2 schemas may have object types called `link`, `gallery` …), so adding field types never breaks them.
 */
export const fieldTypeIn = (name: string | undefined, isObjectType: (name: string) => boolean): FieldTypeDef | undefined =>
  (name && isObjectType(name) ? undefined : getFieldType(name))
export const fieldTypeNames = (): string[] => [...registry.keys()]
export const listFieldTypes = (): FieldTypeDef[] => [...registry.values()]

/** The JSON a client sees for one type (`GET /v1/field-types`, MCP `get_schema` format "field-types"). */
export function describeFieldTypeDef(def: FieldTypeDef) {
  let agentHint: string
  try { agentHint = def.agentHint({ name: 'example', type: def.name }) } catch { agentHint = '' }
  return {
    name: def.name, title: def.title, category: def.category, description: def.description,
    stores: def.noValue ? 'nothing' : def.primitive ?? 'json',
    agentHint,
    ...(def.groq ? { groq: def.groq } : {}),
    optionsSchema: def.optionsSchema ?? { type: 'object', properties: {} },
    ...(def.fieldKeys ? { fieldKeys: def.fieldKeys } : {}),
    ...(def.plugin ? { plugin: def.plugin } : {}),
  }
}

// ------------------------------------------------------------------------------------------------ helpers for type modules

/** A type-specific setting: the field-level key, else `options.<key>` (both spellings are accepted everywhere). */
export function setting<T = unknown>(f: AnyField, key: string): T | undefined {
  const v = (f as unknown as Record<string, unknown>)[key]
  return (v !== undefined ? v : f.options?.[key]) as T | undefined
}

/** The non-custom rules of a definition. */
export function rulesOf(f: { validation?: AnyField['validation'] }): Rule[] {
  const v = f.validation
  return (v == null ? [] : Array.isArray(v) ? v : [v]).filter((r): r is Rule => !('expr' in r) && !('plugin' in r))
}

export const json = (v: unknown) => JSON.stringify(v)
