// TES-514: data integrity. What a stored document holds that the current schema does not describe: values without a
// field, values of the wrong type, array items of a type the list does not allow, items without a `_key`, values
// outside a field's options, documents of a type that is gone, references to documents that do not exist.
//
// Pure: detection runs the document validator (src/schema/validate.ts) over a copy of the schema without validation
// rules and keeps the issues that describe a mismatch of shape, so every field type of the registry (plugins'
// included) is covered by its own `validate` and nothing is re-implemented here. A walk adds missing `_key`s.
// `applyFixes` computes the cleaned document; storing it is the content service's job (src/content/integrity.ts).
// Design and the Sanity behaviour it follows: internal/data-integrity-research.md.
import type { FieldDef, MemberDef, SchemaDefinition, TypeDef, ValidationIssue } from './types.ts'
import { SchemaIndex, ASSET_TYPES } from './builtins.ts'
import { validateDocument, type ValidationContext } from './validate.ts'
import { getPath, parsePath, setPath, type Seg } from '../content/paths.ts'
import { clone, isObj, type Obj } from '../lib/json.ts'

export const INTEGRITY_KINDS = ['unknown_field', 'wrong_type', 'unknown_member', 'missing_key', 'invalid_option', 'unknown_type', 'missing_reference'] as const
export type IntegrityKind = (typeof INTEGRITY_KINDS)[number]
export type IntegritySeverity = 'error' | 'warning' | 'info'
/** What a clean-up does with an issue: unset the value, remove the array item, give the item a new `_key`, or nothing. */
export type IntegrityFix = 'unset' | 'remove_item' | 'assign_key' | null

/** Kinds a clean-up can resolve (`unknown_type` has none: restore the type or delete the documents). */
export const CLEANABLE_KINDS: readonly IntegrityKind[] = ['unknown_field', 'wrong_type', 'unknown_member', 'missing_key', 'invalid_option', 'missing_reference']

export interface IntegrityIssue {
  kind: IntegrityKind
  severity: IntegritySeverity
  /** Index path: `sections[2].oldField`. */
  path: string
  /** Keyed path: `sections[_key=="a1"].oldField`; works in patch `unset` and in a clean-up's `paths`. */
  keyedPath: string
  /** The validator's code behind the issue (`unknown_field`, `type_mismatch`, `not_in_list` …). */
  code: string
  message: string
  hint: string
  fix: IntegrityFix
  /** The stored value (large values are cut; see `valueTruncated`). Only with `values`. */
  value?: unknown
  valueType?: string
  valueTruncated?: boolean
}

export interface IntegrityResult { issues: IntegrityIssue[]; truncated: boolean }
export type IntegrityCounts = Partial<Record<IntegrityKind, number>>

/** Validator codes that describe a mismatch between a stored value and the schema, and the kind each one is. */
const CODE_KIND: Record<string, IntegrityKind> = {
  unknown_field: 'unknown_field', unknown_locale: 'unknown_field',
  type_mismatch: 'wrong_type', invalid_date: 'wrong_type', invalid_time: 'wrong_type', invalid_url: 'wrong_type', invalid_email: 'wrong_type',
  invalid_color: 'wrong_type', invalid_geopoint: 'wrong_type', invalid_country: 'wrong_type',
  unknown_member_type: 'unknown_member',
  duplicate_key: 'missing_key',
  not_in_list: 'invalid_option', choice_not_allowed: 'invalid_option', country_not_allowed: 'invalid_option',
  reference_missing: 'missing_reference', asset_missing: 'missing_reference',
}
const REFERENCE_CODES = new Set(['reference_missing', 'asset_missing'])
const ALL_CODES: ReadonlySet<string> = new Set(Object.keys(CODE_KIND))
const NO_REFERENCE_CODES: ReadonlySet<string> = new Set(Object.keys(CODE_KIND).filter((c) => !REFERENCE_CODES.has(c)))

/** The severity of each kind (a weak missing reference is `info` instead). */
export const KIND_SEVERITY: Record<IntegrityKind, IntegritySeverity> = {
  unknown_field: 'warning', wrong_type: 'error', unknown_member: 'error', missing_key: 'warning', invalid_option: 'error', unknown_type: 'error', missing_reference: 'error',
}

const MESSAGE: Record<IntegrityKind, string> = {
  unknown_field: 'The schema has no field for this value',
  wrong_type: 'The value does not fit the field type',
  unknown_member: 'The item has a type this list does not allow',
  missing_key: 'The array item has no _key',
  invalid_option: 'The value is not one of the field\'s options',
  unknown_type: 'The schema has no document type for this document',
  missing_reference: 'The referenced document does not exist',
}

const HINT: Record<IntegrityKind, string> = {
  unknown_field: 'Add the field back to the schema, move the value to another field, or remove it (clean-up kind unknown_field; the keyedPath works in a patch unset)',
  wrong_type: 'Set a value of the field\'s type, or reset it (clean-up kind wrong_type unsets the value)',
  unknown_member: 'Add the item type to the list\'s "of" in the schema, or remove the item (clean-up kind unknown_member)',
  missing_key: 'Any save of the document assigns the key; clean-up kind missing_key does it without another change',
  invalid_option: 'Add the option back to the field in the schema, pick one of its options, or reset the value (clean-up kind invalid_option)',
  unknown_type: 'Add the document type back to the schema (upsert_type), or delete the documents (delete_documents); a clean-up does not touch them',
  missing_reference: 'Point the reference at an existing document, or remove it (clean-up kind missing_reference, only when named)',
}

export const MAX_INTEGRITY_ISSUES = 500
const MAX_VALUE_CHARS = 600

// ------------------------------------------------------------------ the rules-free schema

const stripped = new WeakMap<SchemaIndex, SchemaIndex>()

function stripField<T extends FieldDef | MemberDef>(f: T): T {
  if (!isObj(f)) return f
  const { validation: _validation, ...rest } = f as FieldDef
  const out = rest as FieldDef
  if (Array.isArray(out.fields)) out.fields = out.fields.map(stripField)
  if (Array.isArray(out.of)) out.of = out.of.map(stripField)
  return out as T
}

/**
 * The schema without validation rules (required, min, max, regex, unique, custom and plugin rules): the integrity check
 * looks at the shape of stored values only. Cached per schema index.
 */
export function integritySchema(schema: SchemaIndex): SchemaIndex {
  let s = stripped.get(schema)
  if (s) return s
  const def: SchemaDefinition = { ...schema.def, types: schema.def.types.map((t): TypeDef => {
    const { validation: _validation, ...rest } = t
    return { ...rest, fields: (t.fields ?? []).map(stripField) }
  }) }
  s = new SchemaIndex(def, schema.version, { multiLocale: schema.multiLocale, formSettings: schema.formSettings, moduleTypes: schema.moduleTypes })
  stripped.set(schema, s)
  return s
}

// ------------------------------------------------------------------ detection

const valueType = (v: unknown) => (Array.isArray(v) ? 'array' : v === null ? 'null' : typeof v)

function withValue(issue: IntegrityIssue, doc: Obj): IntegrityIssue {
  let v: unknown
  try { v = getPath(doc, parsePath(issue.keyedPath)) } catch { return issue }
  if (v === undefined) return issue
  issue.valueType = valueType(v)
  const json = JSON.stringify(v) ?? ''
  if (json.length <= MAX_VALUE_CHARS) issue.value = v
  else { issue.value = typeof v === 'string' ? `${v.slice(0, MAX_VALUE_CHARS)}…` : `${json.slice(0, MAX_VALUE_CHARS)}…`; issue.valueTruncated = true }
  return issue
}

const fixOf = (kind: IntegrityKind, keyedPath: string, weak: boolean): IntegrityFix =>
  kind === 'unknown_type' || weak ? null : kind === 'missing_key' ? 'assign_key' : keyedPath.endsWith(']') ? 'remove_item' : 'unset'

function fromValidation(i: ValidationIssue): IntegrityIssue | null {
  const kind = CODE_KIND[i.code]
  if (!kind) return null
  if (i.code === 'type_mismatch' && i.message.startsWith('Schema uses unknown type')) return null // a problem of the schema, not of the data
  const weak = i.code === 'reference_missing' && i.weak === true
  const message = i.code === 'unknown_field' ? MESSAGE.unknown_field
    : i.code === 'unknown_locale' ? `The project has no language for this value (${i.message})`
    : i.code === 'duplicate_key' ? 'Another item of the list has the same _key'
    : i.code === 'reference_missing' && !weak ? MESSAGE.missing_reference
    : i.message || MESSAGE[kind]
  // Two items share the key, so the keyed path finds the first one: the later item (this one) is addressed by its index.
  const keyedPath = i.code === 'duplicate_key' ? i.keyedPath.replace(/\[[^\]]*\]$/, /\[\d+\]$/.exec(i.path)?.[0] ?? '$&') : i.keyedPath
  return { kind, severity: weak ? 'info' : KIND_SEVERITY[kind], path: i.path, keyedPath, code: i.code, message,
    hint: weak ? 'A weak reference (a mention or a link in text) never blocks publishing; edit the text to remove it' : i.hint && kind !== 'unknown_field' ? `${HINT[kind]}. ${i.hint}` : HINT[kind],
    fix: fixOf(kind, keyedPath, weak) }
}

/** The index path of a path that names array items by key (field types report one address for both paths). */
function indexPath(doc: Obj, path: string): string {
  let segs: Seg[]
  try { segs = parsePath(path) } catch { return path }
  let cur: unknown = doc
  let out = ''
  for (const s of segs) {
    if (s.kind === 'field') { out += out ? `.${s.name}` : s.name; cur = isObj(cur) ? cur[s.name] : undefined; continue }
    const list: unknown[] = Array.isArray(cur) ? cur : []
    const i = s.kind === 'index' ? s.index : list.findIndex((x) => isObj(x) && x._key === s.key)
    if (i < 0) return path
    out += `[${i}]`
    cur = list[i]
  }
  return out
}

/** Array items (objects) without a `_key`, anywhere in the document. Top-level system fields are skipped. */
function missingKeys(doc: Obj, out: IntegrityIssue[], limit: number) {
  const walk = (v: unknown, p: string, k: string, depth: number) => {
    if (depth > 64 || out.length >= limit || v === null || typeof v !== 'object') return
    if (Array.isArray(v)) {
      v.forEach((el, i) => {
        if (!isObj(el)) return
        const key = typeof el._key === 'string' && el._key ? el._key : undefined
        const ip = `${p}[${i}]`, ik = key ? `${k}[_key=="${key}"]` : `${k}[${i}]`
        if (!key && out.length < limit) out.push({ kind: 'missing_key', severity: 'warning', path: ip, keyedPath: ik, code: 'missing_key', message: MESSAGE.missing_key, hint: HINT.missing_key, fix: 'assign_key' })
        walk(el, ip, ik, depth + 1)
      })
      return
    }
    for (const [name, x] of Object.entries(v as Obj)) {
      if (depth === 0 && name.startsWith('_')) continue
      if (x !== null && typeof x === 'object') walk(x, p ? `${p}.${name}` : name, k ? `${k}.${name}` : name, depth + 1)
    }
  }
  walk(doc, '', '', 0)
}

const under = (path: string, parent: string) => path.length > parent.length && path.startsWith(parent) && (path[parent.length] === '.' || path[parent.length] === '[')

/**
 * The integrity issues of one stored document against `schema`. `ctx` supplies the lookups of the validator (locales,
 * referenced documents); its rules-related services are never called. `references: false` skips reference checks (a
 * caller that cannot see every document must not take a hidden one for a missing one).
 */
export function checkIntegrity(doc: Obj, schema: SchemaIndex, ctx: ValidationContext, opts: { values?: boolean; references?: boolean; maxIssues?: number } = {}): IntegrityResult {
  const typeName = typeof doc._type === 'string' ? doc._type : ''
  if (ASSET_TYPES.has(typeName)) return { issues: [], truncated: false }
  const type = schema.get(typeName)
  if (!type || type.type !== 'document') {
    const issue: IntegrityIssue = { kind: 'unknown_type', severity: 'error', path: '_type', keyedPath: '_type', code: 'unknown_type',
      message: type ? `"${typeName}" is an object type, not a document type` : `The schema has no document type "${typeName}"`, hint: HINT.unknown_type, fix: null }
    return { issues: [opts.values ? { ...issue, value: typeName, valueType: 'string' } : issue], truncated: false }
  }
  const max = opts.maxIssues ?? MAX_INTEGRITY_ISSUES
  const r = validateDocument(doc, integritySchema(schema), { ...ctx, forPublish: false, runPluginRule: undefined, altText: undefined, member: undefined, isUnique: () => true,
    onlyCodes: opts.references === false ? NO_REFERENCE_CODES : ALL_CODES, maxIssues: max })
  const issues: IntegrityIssue[] = []
  const seen = new Set<string>()
  for (const v of [...r.errors, ...r.warnings]) {
    const i = fromValidation(v)
    if (!i) continue
    if (i.path.includes('_key')) i.path = indexPath(doc, i.path)
    const key = `${i.kind}\0${i.keyedPath}`
    if (seen.has(key)) continue
    seen.add(key)
    issues.push(i)
  }
  // Items without a key, unless they sit inside a value that is reported (and removed) as a whole.
  const whole = issues.filter((i) => i.kind === 'unknown_field' || i.kind === 'wrong_type' || i.kind === 'unknown_member').map((i) => i.path)
  const keys: IntegrityIssue[] = []
  missingKeys(doc, keys, max)
  for (const k of keys) if (issues.length < max && !whole.some((p) => k.path === p || under(k.path, p))) issues.push(k)
  issues.sort((a, b) => a.path.localeCompare(b.path, 'en', { numeric: true }) || a.kind.localeCompare(b.kind))
  return { issues: opts.values ? issues.map((i) => withValue(i, doc)) : issues, truncated: !!r.truncated || keys.length >= max }
}

export type IntegritySeverities = Record<IntegritySeverity, number>

/** Issues per severity, from the counts per kind and the number of `info` issues among them (weak missing references). */
export function severitiesOf(kinds: IntegrityCounts, info: number): IntegritySeverities {
  const out: IntegritySeverities = { error: 0, warning: 0, info: 0 }
  for (const k of INTEGRITY_KINDS) out[KIND_SEVERITY[k]] += kinds[k] ?? 0
  const weak = Math.min(info, kinds.missing_reference ?? 0)
  out.error -= weak; out.info += weak
  return out
}

export function countKinds(issues: IntegrityIssue[], into: IntegrityCounts = {}): IntegrityCounts {
  for (const i of issues) into[i.kind] = (into[i.kind] ?? 0) + 1
  return into
}

// ------------------------------------------------------------------ fixes

/** The container and the key or index a path ends at, or null when the path no longer leads anywhere. */
function locate(root: Obj, keyedPath: string): { parent: Obj; key: string } | { parent: unknown[]; index: number } | null {
  let segs: Seg[]
  try { segs = parsePath(keyedPath) } catch { return null }
  const parent = segs.length === 1 ? root : getPath(root, segs.slice(0, -1))
  const last = segs[segs.length - 1]
  if (last.kind === 'field') return isObj(parent) && Object.hasOwn(parent, last.name) ? { parent, key: last.name } : null
  if (!Array.isArray(parent)) return null
  const index = last.kind === 'index' ? (last.index < 0 ? parent.length + last.index : last.index) : parent.findIndex((x) => isObj(x) && x._key === last.key)
  return index >= 0 && index < parent.length ? { parent, index } : null
}

/**
 * The document with the fixes of `issues` applied (issues without a fix are left out of `applied`). Every target is
 * located before anything changes, so removing several items of one list never shifts the others. The input is not
 * modified.
 */
export function applyFixes(doc: Obj, issues: IntegrityIssue[], newKey: () => string): { doc: Obj; applied: IntegrityIssue[] } {
  const out = clone(doc)
  const unsets = new Map<Obj, Set<string>>()
  const removals = new Map<unknown[], Set<number>>()
  const rekey: { list: unknown[]; item: Obj }[] = []
  const applied: IntegrityIssue[] = []
  for (const i of issues) {
    if (!i.fix) continue
    const at = locate(out, i.keyedPath)
    if (!at) continue
    if ('index' in at) {
      const item = at.parent[at.index]
      if (i.fix === 'assign_key') { if (!isObj(item)) continue; rekey.push({ list: at.parent, item }) }
      else { let s = removals.get(at.parent); if (!s) removals.set(at.parent, (s = new Set())); s.add(at.index) }
    } else {
      if (i.fix === 'assign_key') continue
      let s = unsets.get(at.parent); if (!s) unsets.set(at.parent, (s = new Set())); s.add(at.key)
    }
    applied.push(i)
  }
  for (const { list, item } of rekey) {
    const taken = new Set(list.filter((x) => isObj(x) && x !== item && typeof x._key === 'string').map((x) => (x as Obj)._key as string))
    let key = newKey()
    while (taken.has(key)) key = newKey()
    item._key = key
  }
  for (const [parent, keys] of unsets) for (const k of keys) delete parent[k]
  for (const [list, idx] of removals) for (const i of [...idx].sort((a, b) => b - a)) list.splice(i, 1)
  return { doc: out, applied }
}

/**
 * Move a stray value to a field: the value at `from` is set at `to` and removed from `from`. Returns the new document;
 * the caller checks that the result holds no issue at `to` (the target accepts the value).
 */
export function moveValue(doc: Obj, from: string, to: string): Obj | null {
  const out = clone(doc)
  const at = locate(out, from)
  if (!at) return null
  const value = 'index' in at ? at.parent[at.index] : at.parent[at.key]
  setPath(out, parsePath(to), value)
  const again = locate(out, from)
  if (again) { if ('index' in again) again.parent.splice(again.index, 1); else delete again.parent[again.key] }
  return out
}

export { under as isPathUnder }
