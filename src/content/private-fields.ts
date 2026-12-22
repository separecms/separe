// TES-858: the one rule for private fields (`visibility: "private"` on a field, group or fieldset of a document type;
// src/schema/private-fields.ts). Whoever lacks `content:private-fields` in the dataset (anonymous readers, websites'
// read tokens, viewers) reads every document without its private fields, in every path: the views every query goes
// through (filters, ordering, projections, `->`, spreads, sub-queries see the fields as absent), documents by id, the
// history, releases, the Trash, webhooks without includePrivate, live events. Writers without it cannot change or
// remove a stored private value (403 private_field_forbidden); what they leave out is kept.
import type { Doc, DatasetView } from '../query/index.ts'
import { mappedView } from '../query/views.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { privateFieldsOf } from '../schema/private-fields.ts'
import { can, type Access } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { stableStringify } from '../lib/json.ts'

export { privateFieldsOf, hasPrivateFields, privateFieldNames, isPrivateField } from '../schema/private-fields.ts'

/** May the principal read (and write) the private fields of documents in this dataset? */
export const readsPrivateFields = (a: Access, dataset?: string): boolean => can(a, 'content:private-fields', dataset)

/** TES-954: document type → the names of its private fields, when `access` may not read them in one of `datasets`; else undefined. */
export function hiddenFieldNames(access: Access, datasets: readonly string[], schema: SchemaIndex): Record<string, string[]> | undefined {
  const all = privateFieldsOf(schema)
  if (!all.size || datasets.every((d) => readsPrivateFields(access, d))) return undefined
  return Object.fromEntries([...all].map(([type, names]) => [type, [...names]]))
}

/** Per schema: document → the same document without its private fields (one copy per stored document). */
const memos = new WeakMap<SchemaIndex, WeakMap<object, Doc>>()

/**
 * `d` without the private fields of its type (the same object when it has none). Release versions and Trash entries
 * use the `_type` they carry. Memoized per schema and document, so views keep their identity per document.
 */
export function withoutPrivateFields<T extends object>(d: T, schema: SchemaIndex): T {
  const type = (d as { _type?: unknown })._type
  const names = typeof type === 'string' ? privateFieldsOf(schema).get(type) : undefined
  if (!names) return d
  let memo = memos.get(schema)
  if (!memo) memos.set(schema, (memo = new WeakMap()))
  const hit = memo.get(d)
  if (hit) return hit as T
  let out: Record<string, unknown> | null = null
  for (const n of names) {
    if (!Object.hasOwn(d, n)) continue
    out ??= { ...(d as Record<string, unknown>) }
    delete out[n]
  }
  const m = (out ?? d) as Doc
  memo.set(d, m)
  return m as T
}

/** `d` as `access` may read it: without private fields unless it holds content:private-fields in `dataset`. */
export function redactFor<T extends object>(access: Access, dataset: string, schema: SchemaIndex, d: T): T
export function redactFor<T extends object>(access: Access, dataset: string, schema: SchemaIndex, d: T | null | undefined): T | null | undefined
export function redactFor<T extends object>(access: Access, dataset: string, schema: SchemaIndex, d: T | null | undefined): T | null | undefined {
  if (!d || readsPrivateFields(access, dataset) || !privateFieldsOf(schema).size) return d
  return withoutPrivateFields(d, schema)
}

const views = new WeakMap<DatasetView, { schema: SchemaIndex; view: DatasetView }>()

/**
 * `view` without private fields (the same view when the schema has none). Every query path reads documents through a
 * view, so the fields are absent for filters, `order()`, projections, `->`, `...` and `select()` alike.
 */
export function privateFieldFreeView(view: DatasetView, schema: SchemaIndex): DatasetView {
  if (!privateFieldsOf(schema).size) return view
  const hit = views.get(view)
  if (hit?.schema === schema) return hit.view
  const out = mappedView(view, (d) => withoutPrivateFields(d, schema))
  views.set(view, { schema, view: out })
  return out
}

/**
 * Validation issues as `access` may read them: an issue on a private field keeps its message but not the value it
 * received (`received`), unless the caller reads private fields.
 */
export function redactIssues<T extends { path: string; received?: unknown }>(access: Access, dataset: string, schema: SchemaIndex, type: string | undefined, issues: T[]): T[] {
  const names = type ? privateFieldsOf(schema).get(type) : undefined
  if (!names || !issues.some((i) => 'received' in i) || readsPrivateFields(access, dataset)) return issues
  return issues.map((i) => {
    if (!('received' in i) || !names.has(i.path.split(/[.[]/)[0])) return i
    const { received: _r, ...rest } = i
    return rest as T
  })
}

/** A value of `before` and `after` the same (stored values compare by their JSON). */
const same = (a: unknown, b: unknown): boolean => a === b || stableStringify(a) === stableStringify(b)

/**
 * The write rule (ContentService's document preparer): a writer without content:private-fields keeps the private values
 * of `base` (the version written, else the other version): a value it left out is put back, a value it sends must be
 * the stored one. A new document (no base) may bring them (form submissions, imports). `patched`: the input is the
 * stored document with a patch applied, so a missing value is a removal (refused) rather than a value never seen.
 */
export function guardPrivateFields(access: Access, dataset: string, schema: SchemaIndex, type: string, doc: Record<string, unknown>, base: Doc | undefined, patched: boolean): void {
  const names = privateFieldsOf(schema).get(type)
  if (!names || !base || readsPrivateFields(access, dataset)) return
  const changed: string[] = []
  for (const n of names) {
    const has = Object.hasOwn(doc, n), had = Object.hasOwn(base, n)
    if (has ? !(had && same(doc[n], base[n])) : patched && had) changed.push(n)
    else if (!has && had) doc[n] = structuredClone(base[n])
  }
  if (changed.length) throw privateFieldForbidden(type, changed)
}

export function privateFieldForbidden(type: string, fields: string[]): SepareError {
  return new SepareError(403, 'private_field_forbidden', `Writing the private field${fields.length > 1 ? 's' : ''} ${fields.map((f) => `"${f}"`).join(', ')} of "${type}" needs the permission content:private-fields`, {
    details: { type, fields, required: 'content:private-fields' },
    hint: 'Leave the private fields out (their stored values are kept), or write with a role or token that has content:private-fields (owner, admin, developer, editor, contributor; a custom role or token can grant it)',
  })
}
