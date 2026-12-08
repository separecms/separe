// 2026-11-22: what a page-builder member inherits from the named object type it lists. Pure and import-free (structural
// types only), so test/plugin-blocks.test.ts runs it under plain Node. Mirrors effectiveMember in src/schema/pagebuilder.ts.

// Structural types (the Studio's FieldDef, MemberDef and SchemaDef fit them).
interface FieldDef { name: string; type: string; initialValue?: unknown; options?: Record<string, any>; [k: string]: any }
interface MemberPreview { image?: string; description?: string; category?: string }
interface MemberPreset { title: string; value: Record<string, any>; description?: string; image?: string }
interface MemberDef { type: string; name?: string; fields?: FieldDef[]; preview?: MemberPreview; presets?: MemberPreset[]; [k: string]: any }
interface MemberVariant { value: string; title?: string; image?: string; description?: string }
interface TypeLike { name: string; type: string; fields?: FieldDef[]; preview?: MemberPreview & { select?: unknown }; presets?: MemberPreset[] }
interface SchemaDef { types: TypeLike[] }

/** The `variant` field: a string with an `options.list` turns into the section's layout switcher. */
export const VARIANT_FIELD = 'variant'

const objectType = (m: MemberDef, schema: Pick<SchemaDef, 'types'> | undefined) =>
  m && m.type !== 'object' ? schema?.types?.find((t) => t.name === m.type && t.type === 'object') : undefined

/** A member's fields: its own (an inline object), or the named object type's. */
export function memberFields(m: MemberDef | undefined, schema: Pick<SchemaDef, 'types'> | undefined): FieldDef[] {
  if (!m) return []
  return m.fields ?? objectType(m, schema)?.fields ?? []
}

/**
 * A member that lists a named object type (`{ type: 'pricingTable' }`, a plugin's section) inherits the type's
 * `preview.image`, `preview.description`, `preview.category` and `presets`; the member's own keys win (the preview
 * key by key, presets as a whole).
 */
export function effectiveMember(m: MemberDef, schema: Pick<SchemaDef, 'types'> | undefined): MemberDef {
  if (!m || typeof m !== 'object' || m.type === 'object') return m
  const t = objectType(m, schema)
  if (!t) return m
  const picked: Record<string, string> = {}
  for (const k of ['image', 'description', 'category'] as const) if (typeof t.preview?.[k] === 'string') picked[k] = t.preview[k] as string
  const preview = Object.keys(picked).length ? { ...picked, ...(m.preview ?? {}) } : m.preview
  const presets = m.presets ?? (Array.isArray(t.presets) && t.presets.length ? t.presets : undefined)
  if (preview === m.preview && presets === m.presets) return m
  return { ...m, ...(preview ? { preview } : {}), ...(presets ? { presets } : {}) }
}

/** The variants of a member: the list of its `variant` string field (list items may carry an image and a description). */
export function memberVariants(m: MemberDef | undefined, schema?: Pick<SchemaDef, 'types'>): MemberVariant[] {
  const f = memberFields(m, schema).find((x) => x.name === VARIANT_FIELD && x.type === 'string')
  const list = f?.options?.list
  if (!Array.isArray(list)) return []
  return list.map((o: any) => (o && typeof o === 'object' ? o : { value: String(o) })).filter((o: any) => typeof o.value === 'string')
}

/** The item's variant: its own value, else the field's initial value, else the first one. */
export function currentVariant(m: MemberDef | undefined, item: any, schema?: Pick<SchemaDef, 'types'>): MemberVariant | undefined {
  const list = memberVariants(m, schema)
  if (!list.length) return undefined
  const initial = memberFields(m, schema).find((x) => x.name === VARIANT_FIELD)?.initialValue
  return list.find((v) => v.value === item?.[VARIANT_FIELD]) ?? list.find((v) => v.value === initial) ?? list[0]
}

/** Members with a picker thumbnail, category, description, variants or presets make a page builder. */
export function usesPresentation(m: MemberDef, schema?: Pick<SchemaDef, 'types'>): boolean {
  const e = effectiveMember(m, schema)
  return !!(e.preview?.image || e.preview?.category || e.preview?.description || memberVariants(e, schema).length || e.presets?.length)
}
