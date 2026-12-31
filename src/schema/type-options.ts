// TES-750: the type options the type builder reads the way the server does (the featured image, the corrections log, the
// editor's title),
// in one Studio-safe module (types, ../lib/json.ts and ../lib/names.ts only; @separecms/type-editor imports it).
// ./featured.ts and ./corrections.ts expand and check the options and re-export these.
import type { TypeDef } from './types.ts'
import { isObj } from '../lib/json.ts'
import { FIELD_NAME } from '../lib/names.ts'

/** The name of the built-in field `featuredImage: true` adds. */
export const FEATURED_IMAGE_FIELD = 'featuredImage'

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

/** A document type with the `editor` option (taxonomies and singletons are refused by meta-validation and ignored here). */
export const hasEditorOption = (t: { type?: string; editor?: unknown; taxonomy?: unknown; singleton?: unknown } | undefined): boolean =>
  t?.type === 'document' && isObj(t.editor) && !t.taxonomy && !t.singleton

/** The title field of a type with the `editor` option: the one it names, else a string field called `title`; else null. */
export function editorTitle(t: { type?: string; editor?: unknown; taxonomy?: unknown; singleton?: unknown; fields?: readonly { name: string; type: string }[] } | undefined): string | null {
  if (!t || !hasEditorOption(t)) return null
  const named = (t.editor as { title?: unknown }).title
  if (typeof named === 'string' && named) return named
  return (Array.isArray(t.fields) ? t.fields : []).find((f) => f?.name === 'title' && f.type === 'string')?.name ?? null
}

/** The name of the built-in field `options.corrections: true` adds. */
export const CORRECTIONS_FIELD = 'corrections'

/** A form type (it collects submissions). */
export const isFormType = (t: { form?: unknown }) => t.form !== undefined && t.form !== null && t.form !== false

/** The option in one shape (null when off or not a document type): the name of the built-in field. */
export function correctionsOption(t: Pick<TypeDef, 'type' | 'options'> | undefined): { field: string } | null {
  const o = isObj(t?.options) ? t!.options!.corrections : undefined
  if (t?.type !== 'document' || isFormType(t as { form?: unknown }) || o === undefined || o === false || o === null) return null
  if (o === true) return { field: CORRECTIONS_FIELD }
  if (!isObj(o)) return null
  return { field: typeof o.field === 'string' && FIELD_NAME.test(o.field) ? o.field : CORRECTIONS_FIELD }
}

/** The corrections field of a type (expanded or as written), or null when the type keeps no log. */
export function correctionsField(t: TypeDef | undefined): string | null {
  return correctionsOption(t)?.field ?? null
}
