// 0.44 (TES-424): the primary item of an array of references, WordPress/Yoast's "primary category" as an array option.
//   options: { primary: true }                          on a top-level array of references of a document type
//   options: { primary: { title?, field? } }            the same, with a label and the name of the built-in field
// Storage: a built-in sibling reference field next to the array (`categories` → `primaryCategory`), declared by the
// option in the expanded schema (src/taxonomy/expand.ts calls expandPrimary). Queries read `primaryCategory->title`,
// typegen types it as a plain reference, the SDK and the Next example need nothing new. The option is normalized to
// `{ field, title }` in the expanded schema, so the Studio, the SEO plugin, routing and the digest read one shape.
// Writes: normalizePrimary fills a missing primary with the first item and clears it when the list is empty;
// validation reports a primary that is not one of the items (primary_not_in_list). Docs: docs/reference/schema/field-types.md#primary-item.
import type { FieldDef, TypeDef } from './types.ts'
import type { MetaIssue } from './fields/index.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { FIELD_NAME } from '../lib/names.ts'

const KEYS = new Set(['title', 'field'])

/** "categories" → "category", "tags" → "tag", "news" → "news". */
export function singular(name: string): string {
  if (/ies$/i.test(name) && name.length > 3) return name.slice(0, -3) + 'y'
  if (/(ss|us|news)$/i.test(name)) return name
  if (/(x|ch|sh|ses)es$/i.test(name)) return name.slice(0, -2)
  if (/s$/i.test(name) && name.length > 1) return name.slice(0, -1)
  return name
}

const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
/** "categories" → "primaryCategory". */
export const defaultPrimaryField = (arrayName: string) => `primary${cap(singular(arrayName))}`
/** "categories" → "Primary category"; "relatedArticles" → "Primary related article". */
const defaultTitle = (arrayName: string) => `Primary ${singular(arrayName).replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase()}`

/** The option in one shape (null when off or malformed): the built-in field's name and title. */
export function primaryOption(f: Pick<FieldDef, 'name' | 'type' | 'options'> | undefined): { field: string; title: string } | null {
  const o = f?.options?.primary as unknown
  if (!f || f.type !== 'array' || o === undefined || o === false || o === null) return null
  if (o === true) return { field: defaultPrimaryField(f.name), title: defaultTitle(f.name) }
  if (!isObj(o)) return null
  const field = typeof o.field === 'string' && FIELD_NAME.test(o.field) ? o.field : defaultPrimaryField(f.name)
  const title = typeof o.title === 'string' && o.title.trim() ? o.title.trim() : defaultTitle(f.name)
  return { field, title }
}

/** Arrays of a type (expanded or as written) with a primary item: `[{ array, field }]`. */
export function primaryFields(t: Pick<TypeDef, 'type' | 'fields'> | undefined): { array: string; field: string; title: string }[] {
  if (t?.type !== 'document') return []
  const out: { array: string; field: string; title: string }[] = []
  for (const f of t.fields ?? []) {
    if (!isObj(f) || !onlyReferences(f)) continue
    const o = primaryOption(f)
    if (o) out.push({ array: f.name, ...o })
  }
  return out
}

const onlyReferences = (f: FieldDef) => f.type === 'array' && Array.isArray(f.of) && f.of.length > 0 && f.of.every((m) => isObj(m) && m.type === 'reference')

/** The built-in sibling field: a reference to any type the array's members accept. */
function builtInField(array: FieldDef, o: { field: string; title: string }): FieldDef {
  const to = [...new Set((array.of ?? []).flatMap((m) => (m.to ?? []).map((t) => t.type)))].map((type) => ({ type }))
  const weak = (array.of ?? []).every((m) => m.weak === true)
  return {
    name: o.field, type: 'reference', title: o.title, to, hidden: true,
    description: `The primary item of "${array.name}": one of its items, the first until an editor or agent picks another. The Studio sets it with the star on a row.`,
    ...(weak ? { weak: true } : {}),
    ...(array.group ? { group: array.group } : {}),
  }
}

/** A type with its primary items expanded: each built-in field added after its array, the option normalized to `{ field, title }`. */
export function expandPrimary(t: TypeDef): TypeDef {
  if (t?.type !== 'document' || !Array.isArray(t.fields) || !t.fields.some((f) => isObj(f) && f.options?.primary !== undefined && f.options.primary !== false)) return t
  const names = new Set(t.fields.filter(isObj).map((f) => f.name))
  const fields: FieldDef[] = []
  for (const f of t.fields) {
    const o = isObj(f) && !f.localized && onlyReferences(f) ? primaryOption(f) : null
    if (!o) { fields.push(f); continue }
    fields.push({ ...f, options: { ...f.options, primary: o } })
    if (!names.has(o.field)) { fields.push(builtInField(f, o)); names.add(o.field) } // a clash is refused by meta-validation
  }
  return { ...t, fields }
}

/** Meta-validation of `options.primary` on the fields of a type (path: `types[i]`). */
export function checkPrimary(t: TypeDef, path: string): MetaIssue[] {
  if (!Array.isArray(t.fields)) return []
  const out: MetaIssue[] = []
  const names = new Set(t.fields.filter(isObj).map((f) => f.name))
  const taken = new Map<string, string>()
  t.fields.forEach((f, i) => {
    if (!isObj(f) || f.options?.primary === undefined || f.options.primary === false) return
    const p = `${path}.fields[${i}].options.primary`
    const o = f.options.primary as unknown
    if (o !== true && !isObj(o)) return out.push({ path: p, message: 'primary must be true or { "title"?: "…", "field"?: "<name of the built-in field>" }' })
    if (isObj(o)) {
      for (const k of Object.keys(o)) if (!KEYS.has(k)) out.push({ path: `${p}.${k}`, message: `Unknown primary key "${k}" (title, field)` })
      if (o.title !== undefined && (typeof o.title !== 'string' || !o.title.trim())) out.push({ path: `${p}.title`, message: 'title must be a non-empty string' })
      if (o.field !== undefined && (typeof o.field !== 'string' || !FIELD_NAME.test(o.field))) out.push({ path: `${p}.field`, message: 'field must be a field name (^[a-zA-Z][a-zA-Z0-9_]{0,63}$)' })
    }
    if (t.type !== 'document') return out.push({ path: p, message: 'primary applies to top-level arrays of document types' })
    if (!onlyReferences(f)) return out.push({ path: p, message: 'primary applies to arrays whose items are all references, e.g. of: [{ "type": "reference", "to": [{ "type": "category" }] }]' })
    if (f.localized) return out.push({ path: p, message: 'primary cannot be used on a localized array (one list per locale); use a shared array' })
    const opt = primaryOption(f)
    if (!opt) return
    if (names.has(opt.field)) {
      const j = t.fields.findIndex((x) => isObj(x) && x.name === opt.field)
      out.push({ path: `${path}.fields[${j}].name`, message: `options.primary of "${f.name}" adds a built-in reference field named "${opt.field}"; rename your field or set primary: { "field": "<another name>" }` })
    } else if (taken.has(opt.field)) {
      out.push({ path: p, message: `"${taken.get(opt.field)}" already adds a primary field named "${opt.field}"; set primary: { "field": "<another name>" }` })
    }
    taken.set(opt.field, f.name)
  })
  return out
}

const refOf = (v: unknown): string | undefined => (isObj(v) && typeof v._ref === 'string' && v._ref ? v._ref : undefined)

/**
 * Write normalization (after the field values are normalized): a missing primary becomes the first item; an empty or
 * missing list clears it. A primary that is set but not among the items is kept for validation to report.
 */
export function normalizePrimary(t: Pick<TypeDef, 'type' | 'fields'> | undefined, doc: Obj) {
  for (const { array, field } of primaryFields(t)) {
    const items = Array.isArray(doc[array]) ? (doc[array] as unknown[]).map(refOf).filter((r): r is string => !!r) : []
    if (!items.length) { delete doc[field]; continue }
    if (!refOf(doc[field])) {
      const first = (doc[array] as unknown[]).find((x) => refOf(x)) as Obj
      doc[field] = { _type: 'reference', _ref: first._ref, ...(first._weak === true ? { _weak: true } : {}) }
    }
  }
}

/** Validation: the primary must be one of the items. Issues are reported at the built-in field. */
export function primaryIssues(t: Pick<TypeDef, 'type' | 'fields'> | undefined, doc: Obj): { field: string; array: string; ref: string; items: string[] }[] {
  const out: { field: string; array: string; ref: string; items: string[] }[] = []
  for (const { array, field } of primaryFields(t)) {
    const ref = refOf(doc[field])
    if (!ref) continue
    const items = Array.isArray(doc[array]) ? (doc[array] as unknown[]).map(refOf).filter((r): r is string => !!r) : []
    if (!items.includes(ref.replace(/^drafts\./, ''))) out.push({ field, array, ref, items })
  }
  return out
}
