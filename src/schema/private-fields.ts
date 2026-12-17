// TES-858: public and private fields in one document type. `visibility: "private"` on a top-level field of a document
// type, or on one of its groups (tabs) or fieldsets, makes the field's value private: anonymous readers, websites and
// tokens without the permission `content:private-fields` never get it, in any read path (src/content/private-fields.ts
// enforces it). The same word as a type's `visibility` and a document's `_visibility`: one ladder, type → document →
// field. A field inherits the visibility of its group and fieldset and may not be more public than they are.
//
// Where it may be set: top-level fields of document types (an object field hides its whole value), their groups and
// fieldsets. Not on the fields of object types, array members or nested fields (a value's visibility is decided once,
// at the top of the document), not on slugs (URLs are public) and not on computed fields (they read other fields:
// make those private). The profile type keeps its own `audience` (TES-483): profiles are about people, not documents.
import type { TypeDef } from './types.ts'
import type { SchemaIndex } from './builtins.ts'
import { isObj } from '../lib/json.ts'
import { isVirtualType } from './computed.ts'
import { fieldGroups, isPrivateField, privateSet } from './groups.ts' // TES-859: a field in several groups; Studio-safe

export { isPrivateField }

interface MetaIssue { path: string; message: string; code?: string; hint?: string }

const VALUES = ['public', 'private'] as const

/** The names of the private top-level fields of a (expanded) type, in schema order. */
export function privateFieldNames(t: TypeDef | undefined): string[] {
  if (!t || t.type !== 'document' || !Array.isArray(t.fields)) return []
  return t.fields.filter((f) => isObj(f) && isPrivateField(t, f)).map((f) => f.name)
}

const cache = new WeakMap<SchemaIndex, Map<string, ReadonlySet<string>>>()

/** Document type → its private field names, for the types that have any (memoized per schema version object). */
export function privateFieldsOf(schema: SchemaIndex): Map<string, ReadonlySet<string>> {
  let m = cache.get(schema)
  if (!m) {
    m = new Map()
    for (const t of schema.documentTypes()) {
      const names = privateFieldNames(t)
      if (names.length) m.set(t.name, new Set(names))
    }
    cache.set(schema, m)
  }
  return m
}

/** Does the schema have a private field anywhere? (The fast path of every read: most schemas have none.) */
export const hasPrivateFields = (schema: SchemaIndex): boolean => privateFieldsOf(schema).size > 0

/** Meta-validation of field, group and fieldset `visibility` (called from src/schema/meta.ts checkSchema). */
export function checkFieldVisibility(types: TypeDef[]): MetaIssue[] {
  const issues: MetaIssue[] = []
  const bad = (v: unknown) => v !== undefined && !(VALUES as readonly unknown[]).includes(v)
  const nested = (fields: unknown, path: string) => {
    if (!Array.isArray(fields)) return
    fields.forEach((f, j) => {
      if (!isObj(f)) return
      const fp = `${path}[${j}]`
      if (f.visibility !== undefined) issues.push({ path: `${fp}.visibility`, code: 'private_field_place', message: 'visibility applies to the top-level fields of document types only: a private object field hides its whole value',
        hint: 'Mark the top-level field that holds this value "visibility": "private", or put it in a private group' })
      if (Array.isArray(f.fieldsets)) f.fieldsets.forEach((g, k) => { if (isObj(g) && g.visibility !== undefined) issues.push({ path: `${fp}.fieldsets[${k}].visibility`, code: 'private_field_place', message: 'Only the fieldsets of document types can be private' }) })
      nested(f.fields, `${fp}.fields`)
      nested(f.of, `${fp}.of`)
    })
  }
  types.forEach((t, i) => {
    if (!isObj(t) || !Array.isArray(t.fields)) return
    const p = `types[${i}]`
    const isDoc = t.type === 'document'
    for (const [key, list] of [['groups', t.groups], ['fieldsets', t.fieldsets]] as const) {
      if (!Array.isArray(list)) continue
      list.forEach((g, j) => {
        if (!isObj(g) || g.visibility === undefined) return
        if (bad(g.visibility)) issues.push({ path: `${p}.${key}[${j}].visibility`, message: 'visibility must be "public" or "private"' })
        else if (!isDoc && g.visibility === 'private') issues.push({ path: `${p}.${key}[${j}].visibility`, code: 'private_field_place', message: `Only the ${key} of document types can be private (an object type follows the field that holds it)` })
      })
    }
    const groups = privateSet(t.groups)
    const fieldsets = privateSet(t.fieldsets)
    t.fields.forEach((f, j) => {
      if (!isObj(f)) return
      const fp = `${p}.fields[${j}]`
      nested(f.fields, `${fp}.fields`)
      nested(f.of, `${fp}.of`)
      if (f.visibility === undefined) return
      if (bad(f.visibility)) return issues.push({ path: `${fp}.visibility`, message: 'visibility must be "public" or "private"' })
      if (!isDoc) return issues.push({ path: `${fp}.visibility`, code: 'private_field_place', message: 'visibility applies to the fields of document types only (an object type follows the field that holds it)',
        hint: t.profile === true ? 'The fields of the profile type use "audience" (public, members, private)' : 'Mark the document type\'s field that holds this object private instead' })
      if (f.visibility === 'private' && f.type === 'slug') issues.push({ path: `${fp}.visibility`, code: 'private_field_place', message: 'A slug cannot be private: it makes the document\'s URL, which is public', hint: 'Keep the slug public, or make the whole type or document private' })
      if (f.visibility === 'private' && isVirtualType(f.type)) issues.push({ path: `${fp}.visibility`, code: 'private_field_place', message: `A ${f.type} field cannot be private: it is computed from other fields`, hint: 'Make the fields it reads private: it then reads them as empty for readers without access to private fields' })
      const privateGroup = fieldGroups(f).find((g) => groups.has(g))
      if (f.visibility === 'public' && (privateGroup || (typeof f.fieldset === 'string' && fieldsets.has(f.fieldset)))) {
        issues.push({ path: `${fp}.visibility`, code: 'private_field_group', message: `"${f.name}" is in a private ${privateGroup ? `group "${privateGroup}"` : `fieldset "${f.fieldset}"`}: a field cannot be more public than its group`,
          hint: 'Move the field to a public group, or leave out "visibility" (it is private like its group)' })
      }
    })
  })
  return issues
}
