// 0.43 (TES-413): the featured image of a document type, WordPress's "featured image" as a type option.
//   featuredImage: true                         adds a built-in top-level image field `featuredImage` (hotspot, alt)
//   featuredImage: "mainImage"                  marks an existing top-level image field of the type instead
//   featuredImage: { field?, required?, title? } the same, with `required` and a `title` for the field
// The expanded schema (src/taxonomy/expand.ts calls expandFeaturedImage) carries the built-in field and the option in
// its normalized form `{ field: "<name>" }`, so the Studio, the SEO plugin, typegen and the digest read one shape.
// The Studio shows the image at the top of the editor and uses it as the document's media in lists, reference chips
// and the ⌘K palette; the SEO plugin uses it as the share image after seo.ogImage. Docs: docs/reference/schema/types.md#featured-image.
import type { FieldDef, TypeDef } from './types.ts'
import type { MetaIssue } from './fields/index.ts'
import { isObj } from '../lib/json.ts'

/** The name of the built-in field `featuredImage: true` adds. */
export const FEATURED_IMAGE_FIELD = 'featuredImage'
const KEYS = new Set(['field', 'required', 'title'])

/** The option in one shape (null when off): the field it names, whether it is built in, `required` and `title`. */
export function featuredImageOption(t: Pick<TypeDef, 'featuredImage' | 'type'> | undefined): { field: string; builtIn: boolean; required: boolean; title?: string } | null {
  const o = t?.featuredImage as unknown
  if (t?.type !== 'document' || o === undefined || o === false || o === null) return null
  if (o === true) return { field: FEATURED_IMAGE_FIELD, builtIn: true, required: false }
  if (typeof o === 'string') return o ? { field: o, builtIn: false, required: false } : null
  if (!isObj(o)) return null
  const field = typeof o.field === 'string' && o.field ? o.field : null
  return { field: field ?? FEATURED_IMAGE_FIELD, builtIn: !field, required: o.required === true, ...(typeof o.title === 'string' && o.title ? { title: o.title } : {}) }
}

/**
 * The featured image field of a type (expanded or as written): its name, or null when the type has none or the named
 * field is not a top-level image field.
 */
export function featuredImageField(t: TypeDef | undefined): string | null {
  const o = featuredImageOption(t)
  if (!o) return null
  if (o.builtIn) return o.field
  return (t?.fields ?? []).some((f) => f?.name === o.field && f.type === 'image' && !f.localized) ? o.field : null
}

/** The built-in field `featuredImage: true` adds. */
function builtInField(o: { required: boolean; title?: string }): FieldDef {
  return {
    name: FEATURED_IMAGE_FIELD, type: 'image', title: o.title ?? 'Featured image',
    description: 'The document\'s presentation image: lists, references and the share image for social networks.',
    options: { hotspot: true },
    fields: [{ name: 'alt', type: 'string', title: 'Alt text', description: 'Describe the image. Empty: the media library\'s alt text is used.' }],
    ...(o.required ? { validation: { required: true } } : {}),
  }
}

/** A type with its featured image expanded: the built-in field added (or the named field given `required`/`title`), the option normalized to `{ field }`. */
export function expandFeaturedImage(t: TypeDef): TypeDef {
  const o = featuredImageOption(t)
  if (!o) return t
  const fields = Array.isArray(t.fields) ? t.fields : []
  if (o.builtIn) {
    if (fields.some((f) => f?.name === FEATURED_IMAGE_FIELD)) return { ...t, featuredImage: { field: FEATURED_IMAGE_FIELD } } // refused by meta-validation
    return { ...t, featuredImage: { field: FEATURED_IMAGE_FIELD }, fields: [...fields, builtInField(o)] }
  }
  const out = fields.map((f) => {
    if (f?.name !== o.field || (!o.required && !o.title)) return f
    const rules = f.validation == null ? [] : Array.isArray(f.validation) ? f.validation : [f.validation]
    const required = rules.some((r) => isObj(r) && r.required === true && (r.level ?? 'error') === 'error')
    return { ...f, ...(o.title ? { title: o.title } : {}), ...(o.required && !required ? { validation: [...rules, { required: true }] } : {}) } as FieldDef
  })
  return { ...t, featuredImage: { field: o.field }, fields: out }
}

/** Meta-validation of the `featuredImage` option (path: `types[i]`). */
export function checkFeaturedImage(t: TypeDef, path: string): MetaIssue[] {
  const o = t.featuredImage as unknown
  if (o === undefined || o === false) return []
  const p = `${path}.featuredImage`
  const shape = 'featuredImage must be true, the name of a top-level image field, or { "field"?: "<image field>", "required"?: true, "title"?: "…" }'
  if (t.type !== 'document') return [{ path: p, message: 'featuredImage applies to document types only' }]
  if (o !== true && typeof o !== 'string' && !isObj(o)) return [{ path: p, message: shape }]
  const out: MetaIssue[] = []
  if (isObj(o)) {
    for (const k of Object.keys(o)) if (!KEYS.has(k)) out.push({ path: `${p}.${k}`, message: `Unknown featuredImage key "${k}" (field, required, title)` })
    if (o.field !== undefined && (typeof o.field !== 'string' || !o.field)) out.push({ path: `${p}.field`, message: 'field must name a top-level image field of the type; leave it out for the built-in featuredImage field' })
    if (o.required !== undefined && typeof o.required !== 'boolean') out.push({ path: `${p}.required`, message: 'required must be true or false' })
    if (o.title !== undefined && (typeof o.title !== 'string' || !o.title.trim())) out.push({ path: `${p}.title`, message: 'title must be a non-empty string' })
    if (out.length) return out
  }
  const opt = featuredImageOption(t)
  if (typeof o === 'string' && !o) return [{ path: p, message: shape }]
  if (!opt) return out
  const fields = Array.isArray(t.fields) ? t.fields.filter(isObj) as FieldDef[] : []
  const images = fields.filter((f) => f.type === 'image' && !f.localized).map((f) => f.name)
  const at = typeof o === 'string' ? p : `${p}.field`
  if (opt.builtIn) {
    const i = fields.findIndex((f) => f.name === FEATURED_IMAGE_FIELD)
    if (i >= 0) {
      const own = fields[i].type === 'image' ? ` To use your own field, write featuredImage: "${FEATURED_IMAGE_FIELD}"` : ''
      out.push({ path: `${path}.fields[${i}].name`, message: `featuredImage: true adds a built-in image field named "${FEATURED_IMAGE_FIELD}"; rename your field or name an image field with featuredImage: "<field>".${own}` })
    }
    return out
  }
  const f = fields.find((x) => x.name === opt.field)
  const hint = images.length ? ` Image fields of this type: ${images.join(', ')}` : ' Use featuredImage: true for a built-in image field'
  if (!f) out.push({ path: at, message: `featuredImage names "${opt.field}", which is not a top-level field of this type.${hint}` })
  else if (f.type !== 'image') out.push({ path: at, message: `featuredImage must name an image field; "${opt.field}" is a ${f.type} field.${hint}` })
  else if (f.localized) out.push({ path: at, message: `featuredImage cannot be a localized field ("${opt.field}" has one value per locale); use a plain image field` })
  return out
}
