// Schema helpers shared by the desk, the editor, the fields and the Schema explorer.
import type { FieldDef, MemberDef, SchemaDef, TypeDef, Rule } from './types'
import { isStudioType } from './fieldtypes'
import { sentenceCase } from './labels'

export const FIELD_TYPES = ['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'slug',
  'reference', 'array', 'object', 'image', 'file', 'block', 'color', 'geopoint', 'json'] as const
export const PRIMITIVE_TYPES = new Set(['string', 'text', 'number', 'boolean', 'date', 'datetime', 'url', 'email', 'color', 'country'])

export { sentenceCase } // TES-472, TES-820: one copy (lib/labels.ts)
export const fieldTitle = (f: { title?: string; name?: string; type?: string }) => f.title || sentenceCase(f.name || f.type || '')
export const memberTypeName = (m: MemberDef) => m.name || m.type
/** The word for one document of the type: "page" for Notion-style types, else its title in lower case ("blog post"). */
export const unitOf = (t: Pick<TypeDef, 'editor' | 'tree' | 'title' | 'name'>) => (t.editor?.mode === 'document' || t.tree ? 'page' : (t.title ?? t.name).toLowerCase())
/** Built-in members whose name does not read as their title. */
const MEMBER_TITLES: Record<string, string> = { databaseView: 'Linked view', syncedBlock: 'Synced block' } // TES-522; TES-482 (N4)
export const memberTitle = (m: MemberDef, schema?: SchemaDef) => m.title || (m.name ? sentenceCase(m.name) : namedType(schema, m.type)?.title || MEMBER_TITLES[m.type] || sentenceCase(m.type))

export const isObj = (v: unknown): v is Record<string, any> => typeof v === 'object' && v !== null && !Array.isArray(v)
export const clone = <T,>(v: T): T => (v === undefined ? v : JSON.parse(JSON.stringify(v)))

export const namedType = (schema: SchemaDef | undefined, name: string) => schema?.types?.find((t) => t.name === name)
/**
 * 0.43 (TES-413): the type's featured image field (the resolved schema carries `featuredImage: { field }`), or null.
 * Only a top-level, non-localized image field counts (src/schema/featured.ts).
 */
export function featuredImageField(t: Pick<TypeDef, 'featuredImage' | 'fields' | 'type'> | undefined): FieldDef | null {
  const o = t?.featuredImage
  if (t?.type !== 'document' || !o) return null
  const name = o === true ? 'featuredImage' : typeof o === 'string' ? o : isObj(o) ? (o.field || 'featuredImage') : null
  return t.fields.find((f) => f.name === name && f.type === 'image' && !f.localized) ?? null
}
export const documentTypes = (schema?: SchemaDef) => (schema?.types ?? []).filter((t) => t.type === 'document')
export const objectTypes = (schema?: SchemaDef) => (schema?.types ?? []).filter((t) => t.type === 'object')

export function resolveFields(field: FieldDef | MemberDef, schema?: SchemaDef): FieldDef[] {
  if (field.fields) return field.fields
  const named = namedType(schema, field.type)
  return named?.type === 'object' ? named.fields ?? [] : []
}
/**
 * What the Studio renders a field or member as: a field type, `object` (a schema object type) or `unknown`. As on the
 * server, a schema object type wins over a field type of the same name (a schema of its own `gallery`, `code` or `table`
 * object keeps its form when the built-in types arrive), except for Sanity's own core types.
 */
export function kindOf(field: { type: string }, schema?: SchemaDef): string {
  if ((FIELD_TYPES as readonly string[]).includes(field.type)) return field.type
  if (namedType(schema, field.type)?.type === 'object') return 'object'
  return isStudioType(field.type) ? field.type : 'unknown'
}
/**
 * TES-162: does a type have at least one localized field, at any depth (inline objects, array members, named object
 * types, Portable Text block members)? Only then does the editor offer a locale switcher.
 */
export function hasLocalizedFields(t: Pick<TypeDef, 'fields'>, schema?: SchemaDef): boolean {
  const seen = new Set<string>()
  const walk = (fields: (FieldDef | MemberDef)[] | undefined): boolean => (Array.isArray(fields) ? fields : []).some((f) => {
    if (!f || typeof f !== 'object') return false
    if (f.localized) return true
    if (f.fields && walk(f.fields)) return true
    if (f.of && walk(f.of)) return true
    const named = namedType(schema, f.type)
    if (!named || named.type === 'document' || seen.has(named.name)) return false
    seen.add(named.name)
    return walk(named.fields)
  })
  return walk(t.fields)
}
/**
 * 0.44 (TES-421): the locales an object or array field has content in, through the localized fields inside it (an
 * object type such as `seo` whose texts are per language, flags shared), or null when nothing inside is localized.
 * TES-428: arrays too (page `sections` whose items hold localized fields): each item is read by its member type.
 */
export function nestedLocales(field: FieldDef | MemberDef, value: unknown, schema: SchemaDef | undefined, locales: string[], defaultLocale: string): string[] | null {
  if (!hasLocalizedFields({ fields: [{ ...field, localized: false } as FieldDef] }, schema)) return null
  const filled = new Set<string>()
  const seen = new Set<string>()
  const walk = (d: FieldDef | MemberDef, v: unknown, depth: number) => {
    if (v === undefined || v === null || depth > 8) return
    if (d.localized) {
      const map = localeMap(v, defaultLocale)
      for (const l of locales) if (!isEmpty(map[l])) filled.add(l)
      return
    }
    if (Array.isArray(v)) {
      const of = d.of ?? []
      for (const item of v) {
        const m = of.length === 1 ? of[0] : of.find((x) => memberTypeName(x) === item?._type)
        if (m) walk({ ...m, localized: false } as MemberDef, item, depth + 1)
      }
      return
    }
    if (!isObj(v)) return
    const n = d.fields ? undefined : namedType(schema, d.type)
    const fields = d.fields ?? (n?.type === 'object' ? n.fields : undefined)
    if (!fields || (n && seen.has(n.name))) return
    if (n) seen.add(n.name)
    for (const x of fields) if (x.name) walk(x, v[x.name], depth + 1)
    if (n) seen.delete(n.name)
  }
  walk({ ...field, localized: false } as FieldDef, value, 0)
  return locales.filter((l) => filled.has(l))
}
export const isPortableText = (field: FieldDef | MemberDef) => field.type === 'array' && Array.isArray(field.of) && field.of.some((m) => m.type === 'block')

export function newMemberValue(member: MemberDef, schema: SchemaDef | undefined, key: string): Record<string, any> {
  const kind = kindOf(member, schema)
  return { _type: kind === 'reference' ? 'reference' : memberTypeName(member), _key: key }
}

/** Lenient localization: a scalar counts as the default locale's value. */
export function localeMap(value: unknown, defaultLocale: string): Record<string, any> {
  if (value === undefined || value === null) return {}
  if (isObj(value) && !value._type && !value._key) return value
  return { [defaultLocale]: value }
}

export function isEmpty(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true
  if (Array.isArray(v)) return v.length === 0
  if (isObj(v)) {
    if (v._ref || v.asset) return false
    return Object.keys(v).filter((k) => !k.startsWith('_')).every((k) => isEmpty(v[k]))
  }
  return false
}

export function validationRules(f: { validation?: Rule | Rule[] }): Rule[] {
  const v = f.validation
  if (!v) return []
  return Array.isArray(v) ? v : [v]
}
export const isRequired = (f: { validation?: Rule | Rule[] }) => validationRules(f).some((r) => r.required === true && (r.level ?? 'error') === 'error')

export function pathSegments(p: string): (string | number)[] {
  const out: (string | number)[] = []
  String(p).replace(/([^.[\]]+)|\[(\d+)\]/g, (_m, name, idx) => { out.push(idx !== undefined ? Number(idx) : name); return '' })
  return out
}
/** Asset reference → CDN path (content-addressed ids). */
export function assetUrl(ref: string | undefined, pid: string, ds: string): string {
  if (!ref) return ''
  let m = /^image-([a-f0-9]{40})-(\d+x\d+)-([a-z0-9]+)$/.exec(ref)
  if (m) return `/images/${pid}/${ds}/${m[1]}-${m[2]}.${m[3]}`
  m = /^file-([a-f0-9]{40})-([a-z0-9]+)$/.exec(ref)
  if (m) return `/files/${pid}/${ds}/${m[1]}.${m[2]}`
  return ''
}
export const imageDims = (ref?: string) => { const m = /-(\d+)x(\d+)-([a-z0-9]+)$/.exec(ref ?? ''); return m ? { w: +m[1], h: +m[2], ext: m[3] } : null }
// Asset URL helpers live in ./asset-urls.ts (import-free, so tests run them under plain Node).
export { studioAssetUrl, withQuery, urlPath, imageVariant, thumb } from './asset-urls.ts'
/** TES-820: a document type as people read it: its title, else its name in sentence case (never the raw `blogPost`). */
export const typeLabel = (schema: SchemaDef | undefined, name: string) => namedType(schema, name)?.title || sentenceCase(name)
export const baseId = (id: string) => String(id).replace(/^drafts\./, '')
export const isDraftId = (id: string) => String(id).startsWith('drafts.')
export type { TypeDef }

/** The field at a change's path; undefined when the schema does not say, or for one language of a field (`title.en`). A list's item (`body[2]`) answers the list. */
export function fieldAt(schema: SchemaDef | undefined, type: string | undefined, path: string): FieldDef | MemberDef | undefined {
  let fields = type ? namedType(schema, type)?.fields : undefined
  let field: FieldDef | MemberDef | undefined
  for (const seg of path.split('.')) {
    field = fields?.find((f) => f.name === seg.replace(/\[.*$/, ''))
    if (!field) return undefined
    fields = resolveFields(field, schema)
  }
  return field
}
