import type { SchemaDefinition, TypeDef, FieldDef, MemberDef } from './types.ts'
import type { ExpandOptions } from '../taxonomy/expand.ts'
import { expandSchema, getFieldType } from './fields/index.ts' // WS-L: sugar types + taxonomies
import { withFormSettings, type FormSettings } from '../forms/settings.ts' // 0.17
import { noteTypeDefs } from '../notes/model.ts' // TES-586

// WS-P (TES-225): credit, source and licence on every asset (Sanity's media plugin uses creditLine and source too).
const ASSET_CREDIT_FIELDS: FieldDef[] = [
  { name: 'creditLine', type: 'string', title: 'Credit' },
  // 0.18 (H): `prompt` and `model` record how an AI-generated asset was made (plugins/ai-assets sets source.name "ai").
  { name: 'source', type: 'object', fields: [{ name: 'name', type: 'string' }, { name: 'url', type: 'url' }, { name: 'id', type: 'string' }, { name: 'prompt', type: 'text' }, { name: 'model', type: 'string' }] },
  { name: 'license', type: 'string', title: 'Licence' },
  // TES-546: the media library folder (an id of asset_folders, src/media/folders.ts); none = the top level.
  { name: 'folder', type: 'string', title: 'Folder' },
]

/** Built-in asset document types (implicit in every schema, read-only for clients). */
export const BUILTIN_TYPES: TypeDef[] = [
  {
    name: 'separe.imageAsset', type: 'document', title: 'Image asset',
    fields: [
      { name: 'title', type: 'string' }, { name: 'altText', type: 'string' },
      { name: 'description', type: 'text' }, { name: 'tags', type: 'array', of: [{ type: 'string' }] },
      ...ASSET_CREDIT_FIELDS, { name: 'altTextI18n', type: 'json', title: 'Alt text in other locales' },
      // TES-230: defaults for image fields that set neither hotspot nor crop.
      { name: 'hotspot', type: 'json', title: 'Default hotspot' }, { name: 'crop', type: 'json', title: 'Default crop' },
    ],
  },
  {
    name: 'separe.fileAsset', type: 'document', title: 'File asset',
    fields: [
      { name: 'title', type: 'string' }, { name: 'description', type: 'text' },
      { name: 'tags', type: 'array', of: [{ type: 'string' }] }, ...ASSET_CREDIT_FIELDS,
    ],
  },
]
export const ASSET_TYPES = new Set(BUILTIN_TYPES.map((t) => t.name))
/** Fields clients may change on asset documents. */
export const ASSET_EDITABLE = new Set(['title', 'altText', 'description', 'tags', 'creditLine', 'source', 'license', 'altTextI18n', 'hotspot', 'crop', 'folder'])
/** TES-546: fields a patch clears when it leaves them out (an unset); a createOrReplace clears only hotspot and crop. */
export const ASSET_CLEARABLE = new Set(['hotspot', 'crop', 'folder'])
/** TES-230: editable on image assets only. */
export const IMAGE_ASSET_ONLY = new Set(['hotspot', 'crop'])

export class SchemaIndex {
  /** The schema as stored (taxonomies and `terms` fields as written). */
  def: SchemaDefinition
  /** The schema the content pipeline uses: WS-L sugar types expanded, WS-H taxonomies → document types, `terms` → references. */
  expanded: SchemaDefinition
  version: number
  multiLocale: boolean
  types = new Map<string, TypeDef>()
  /** 0.17: per-form operational settings (project settings), merged into `form` of the expanded types. */
  formSettings: Record<string, FormSettings>
  constructor(def: SchemaDefinition, version = 0, opts: ExpandOptions & { formSettings?: Record<string, FormSettings> } = {}) {
    this.def = def
    this.version = version
    this.multiLocale = !!opts.multiLocale
    this.formSettings = opts.formSettings ?? {}
    const expanded = expandSchema(def, opts)
    this.expanded = !expanded?.types ? expanded : { ...expanded, types: expanded.types.map((t) => (t.form && typeof t.form === 'object' && this.formSettings[t.name] ? { ...t, form: withFormSettings(t.form, this.formSettings[t.name]) } : t)) }
    for (const t of [...BUILTIN_TYPES, ...this.expanded.types]) this.types.set(t.name, t)
    // TES-586: the notes module's types (src/notes/model.ts) are known to every schema (get() finds them), but they are
    // not part of the project's own schema: def, expanded and documentTypes() never list them.
    const targets = (this.expanded.types ?? []).filter((t) => t?.type === 'document' && !t.singleton && !(t.form && typeof t.form === 'object' && (t.form as { enabled?: unknown }).enabled !== false)).map((t) => t.name)
    for (const t of noteTypeDefs(targets)) this.types.set(t.name, t)
  }
  get(name: string): TypeDef | undefined { return this.types.get(name) }
  documentTypes(): TypeDef[] { return this.expanded.types.filter((t) => t.type === 'document') }
  objectTypes(): TypeDef[] { return this.expanded.types.filter((t) => t.type === 'object') }
  /** WS-H: expanded taxonomy document types. */
  taxonomies(): TypeDef[] { return this.expanded.types.filter((t) => !!t.taxonomy) }
}

/** The `_type` an array member produces for object values. */
export function memberTypeName(m: MemberDef): string {
  if (m.name) return m.name
  return m.type
}

/** JS type of a primitive field value (`string`, `number`, `boolean`), from the field type registry. */
export const primitiveJsType = (t: string): string | undefined => getFieldType(t)?.primitive

export function fieldTitle(f: FieldDef | MemberDef): string {
  return f.title ?? ('name' in f && f.name ? humanize(f.name) : humanize(f.type))
}
export const humanize = (s: string) => s.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase())

/** The members of an object field (its own, or its named object type's); undefined for any other field. */
export function objectFields(schema: SchemaIndex, f: FieldDef): readonly FieldDef[] | undefined {
  if (f.type === 'object') return f.fields
  const t = schema.get(f.type)
  return t?.type === 'object' ? t.fields : undefined
}

/**
 * A field path in the words of the schema: "seo.metaDescription" → "SEO › Meta description" (TES-769). A segment that is
 * not a field (an array key, a locale) stays as it is. Shared by the assistant's proposals and the draft reviews.
 */
export function pathTitle(schema: SchemaIndex, fields: readonly FieldDef[] | undefined, path: string): string {
  const out: string[] = []
  for (const seg of path.split('.')) {
    const f: FieldDef | undefined = fields?.find((x) => x.name === seg)
    out.push(f ? fieldTitle(f) : seg)
    fields = f ? (f.fields ?? schema.get(f.type)?.fields) : undefined
  }
  return out.join(' › ')
}
