// TES-482: two-way relations. `inverse: { name, title? }` on a top-level reference field (or an array of references,
// or TES-569 a byline: its items hold the reference in `person`)
// of a document type shows the relation on each target type too, like Notion's "Show on": the expanded schema adds a
// virtual field { name, title, type: "inverse", readOnly: true, from: { type, path, multiple? }, groq } after the
// target's own fields. Nothing is stored on the target: the value is computed at read time with the `groq` expression,
// through the reader's own view (private types, private documents and read scopes apply as for any query).
// Meta-validation: checkInverses (called from src/schema/meta.ts). Docs: docs/reference/schema/field-types.md#inverse.
import type { FieldDef, SchemaDefinition, TypeDef } from './types.ts'
import type { MetaIssue } from './fields/registry.ts'
import { isObj } from '../lib/json.ts'
import { FIELD_NAME } from '../lib/names.ts'

export interface InverseDecl {
  /** The type and top-level field that hold the references. */
  source: string
  path: string
  /** The field is an array of references. */
  multiple: boolean
  /** TES-569: a byline: each item holds the reference in this key (`person`). */
  via?: string
  /** Target document types (`to`). */
  targets: string[]
  name: string
  title?: string
}

/** The target types of a reference field or an array whose members are all references; null for any other field. */
export function relationTargets(f: FieldDef | undefined): { targets: string[]; multiple: boolean; via?: string } | null {
  if (!f || typeof f !== 'object') return null
  if (f.type === 'byline') return { targets: (Array.isArray(f.to) ? f.to : []).map((t) => t?.type).filter((t): t is string => typeof t === 'string'), multiple: true, via: 'person' } // TES-569
  if (f.type === 'reference') return { targets: (Array.isArray(f.to) ? f.to : []).map((t) => t?.type).filter((t): t is string => typeof t === 'string'), multiple: false }
  if (f.type === 'array' && Array.isArray(f.of) && f.of.length && f.of.every((m) => m?.type === 'reference')) {
    return { targets: [...new Set(f.of.flatMap((m) => (Array.isArray(m.to) ? m.to : []).map((t) => t?.type)).filter((t): t is string => typeof t === 'string'))], multiple: true }
  }
  return null
}

/** Every well-formed `inverse` declaration of a schema (as written or expanded). */
export function inverseDecls(def: SchemaDefinition): InverseDecl[] {
  const out: InverseDecl[] = []
  for (const t of def?.types ?? []) {
    if (t?.type !== 'document' || !Array.isArray(t.fields)) continue
    for (const f of t.fields) {
      const inv = f?.inverse
      if (!isObj(inv) || typeof inv.name !== 'string' || !FIELD_NAME.test(inv.name) || f.localized) continue
      const rel = relationTargets(f)
      if (!rel) continue
      out.push({ source: t.name, path: f.name, multiple: rel.multiple, ...(rel.via ? { via: rel.via } : {}), targets: rel.targets, name: inv.name, ...(typeof inv.title === 'string' && inv.title ? { title: inv.title } : {}) })
    }
  }
  return out
}

/** The GROQ-lite expression of an inverse relation, for a projection of the target document (`^` is the target). */
export const inverseGroq = (d: Pick<InverseDecl, 'source' | 'path' | 'multiple' | 'via'>): string =>
  (d.multiple ? `*[_type == ${JSON.stringify(d.source)} && ^._id in ${d.path}[]${d.via ? `.${d.via}` : ''}._ref]` : `*[_type == ${JSON.stringify(d.source)} && ${d.path}._ref == ^._id]`)

/** The same relation as a filter on the source documents, with the target's id as `id` (a parameter or a literal). */
export const inverseFilter = (from: { type: string; path: string; multiple?: boolean; via?: string }, id: string): string =>
  (from.multiple ? `_type == ${JSON.stringify(from.type)} && ${id} in ${from.path}[]${from.via ? `.${from.via}` : ''}._ref` : `_type == ${JSON.stringify(from.type)} && ${from.path}._ref == ${id}`)

/** The inverse fields of a type (expanded schema). */
export const inverseFields = (t: TypeDef | undefined): (FieldDef & { from: NonNullable<FieldDef['from']>; groq: string })[] =>
  (Array.isArray(t?.fields) ? t!.fields : []).filter((f): f is FieldDef & { from: NonNullable<FieldDef['from']>; groq: string } => f?.type === 'inverse' && isObj(f.from) && typeof f.groq === 'string')

/**
 * The expanded types with their inverse fields: each target type gets the virtual field after its own fields (a name
 * the target already has is not added twice; meta-validation refuses the clash). `explicitProperties`: Notion-style
 * types whose `editor.properties` was written by hand keep their list; the others show the relation after their own
 * properties.
 */
export function expandInverses(types: TypeDef[], explicitProperties: ReadonlySet<string>): TypeDef[] {
  const decls = inverseDecls({ types })
  if (!decls.length) return types
  const byTarget = new Map<string, InverseDecl[]>()
  for (const d of decls) for (const target of d.targets) {
    let l = byTarget.get(target)
    if (!l) byTarget.set(target, (l = []))
    l.push(d)
  }
  return types.map((t) => {
    const list = byTarget.get(t?.name)
    if (!list || t.type !== 'document' || !Array.isArray(t.fields)) return t
    const names = new Set(t.fields.map((f) => f?.name))
    const added: FieldDef[] = []
    for (const d of list) {
      if (names.has(d.name)) continue
      names.add(d.name)
      added.push({ name: d.name, title: d.title ?? humanize(d.name), type: 'inverse', readOnly: true,
        description: `Computed: the ${d.source} documents whose ${d.path} ${d.via ? 'credits' : d.multiple ? 'lists' : 'is'} this document. Change it on the ${d.source} document.`,
        from: { type: d.source, path: d.path, ...(d.multiple ? { multiple: true } : {}), ...(d.via ? { via: d.via } : {}) }, groq: inverseGroq(d) })
    }
    if (!added.length) return t
    const ed = isObj(t.editor) && Array.isArray((t.editor as { properties?: unknown }).properties) && !explicitProperties.has(t.name)
      ? { ...t.editor, properties: [...(t.editor as { properties: string[] }).properties, ...added.map((f) => f.name)] } : t.editor
    return { ...t, ...(ed ? { editor: ed } : {}), fields: [...t.fields, ...added] }
  })
}

const humanize = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())

const TOP_LEVEL = /^types\[\d+\]\.fields\[\d+\]$/

/** `inverse` on a nested field or an array member (called for every field definition by src/schema/meta.ts). */
export function checkInversePlace(f: { inverse?: unknown }, path: string): MetaIssue[] {
  return f.inverse !== undefined && !TOP_LEVEL.test(path) ? [{ path: `${path}.inverse`, message: 'inverse applies to top-level reference fields of document types (not to fields inside objects or array members; put it on the array field itself)' }] : []
}

/**
 * Meta-validation of every `inverse` declaration. `expanded`: the schema's types with their built-in fields but
 * without inverse fields, so a clash with a target's own or built-in field is found.
 */
export function checkInverses(types: TypeDef[], expanded: TypeDef[]): MetaIssue[] {
  const issues: MetaIssue[] = []
  const byName = new Map(types.filter(isObj).map((t) => [t.name, t]))
  const fieldsOf = new Map(expanded.filter(isObj).map((t) => [t.name, new Set((Array.isArray(t.fields) ? t.fields : []).map((f) => f?.name))]))
  /** target → inverse name → where it was declared */
  const taken = new Map<string, Map<string, string>>()
  types.forEach((t, i) => {
    if (!isObj(t) || !Array.isArray(t.fields)) return
    t.fields.forEach((f, j) => {
      if (!isObj(f) || f.inverse === undefined) return
      const p = `types[${i}].fields[${j}].inverse`
      const inv = f.inverse as unknown
      if (t.type !== 'document') return issues.push({ path: p, message: 'inverse applies to reference fields of document types (an object type has no documents to list)' })
      if (!isObj(inv) || typeof inv.name !== 'string') return issues.push({ path: p, message: 'inverse must be { "name": "<field name on the target type>", "title"?: "<label>" }' })
      for (const k of Object.keys(inv)) if (k !== 'name' && k !== 'title') issues.push({ path: `${p}.${k}`, message: `Unknown inverse key "${k}" (name, title)` })
      if (inv.title !== undefined && typeof inv.title !== 'string') issues.push({ path: `${p}.title`, message: 'title must be a string' })
      const rel = relationTargets(f as FieldDef)
      if (!rel) return issues.push({ path: p, message: `inverse needs a reference field or an array of references; "${f.name}" is ${f.type === 'array' ? 'an array with other members' : `a ${f.type} field`}` })
      if (f.localized) issues.push({ path: p, message: 'A localized field cannot have an inverse (its references differ per language); remove localized or inverse' })
      if (!FIELD_NAME.test(inv.name)) return issues.push({ path: `${p}.name`, message: 'The inverse name must match ^[a-zA-Z][a-zA-Z0-9_]{0,63}$ (no leading underscore)' })
      if (inv.name in Object.prototype) return issues.push({ path: `${p}.name`, message: `"${inv.name}" is reserved (every JavaScript object has a property of that name); choose another name` })
      for (const target of rel.targets) {
        const tt = byName.get(target)
        if (!tt || tt.type !== 'document') continue // unknown targets are reported by the reference field itself
        if (isObj(tt.form) && (tt.form as { enabled?: unknown }).enabled !== false) { issues.push({ path: p, message: `"${target}" is a form submission type; a relation cannot show on it. Remove inverse, or point the reference at another type` }); continue }
        if (fieldsOf.get(target)?.has(inv.name)) { issues.push({ path: `${p}.name`, message: `"${target}" already has a field named "${inv.name}" (its own or a built-in one); choose another inverse name` }); continue }
        let names = taken.get(target)
        if (!names) taken.set(target, (names = new Map()))
        const other = names.get(inv.name)
        if (other) issues.push({ path: `${p}.name`, message: `"${target}" already shows a relation named "${inv.name}" (from ${other}); choose another inverse name` })
        else names.set(inv.name, `${t.name}.${f.name}`)
      }
    })
  })
  return issues
}

/** Inverse names per target type, as declared (for checks that need the names before the schema is expanded). */
export function inverseNames(types: TypeDef[]): Map<string, Set<string>> {
  const out = new Map<string, Set<string>>()
  for (const d of inverseDecls({ types: types.filter(isObj) })) for (const target of d.targets) {
    let s = out.get(target)
    if (!s) out.set(target, (s = new Set()))
    s.add(d.name)
  }
  return out
}
