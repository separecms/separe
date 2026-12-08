// TES-354: a value a field inherits while it is empty, shown by the string, text and image inputs. Two kinds:
//  - "library": an image's alt text from the media library (a string `_inherited`, set by withLibraryAlt). The input
//    shows the text in a box with an Override action, as before.
//  - "placeholder": anything else (the SEO plugin's site defaults): the value is the input's placeholder, with
//    "Inherited from …" under it and, once typed over, a way back to the inherited value.
// A plugin passes values to the fields of an object through renderDefault({ field: { ...field, _inheritedFields } }).

export interface Inherited {
  /** The text the field gets while it is empty (string and text inputs). */
  value: string
  /** Where it comes from, for people: "Site settings › SEO › Title template". */
  from: string
  /** Image inputs: the image the field gets while it is empty. */
  image?: { url: string; alt?: string }
  mode?: 'library' | 'placeholder'
}

/** The inherited value of a field (`field._inherited`), or null. A plain string is the media library's alt text. */
export function inheritedOf(field: { _inherited?: unknown } | null | undefined): Inherited | null {
  const v = field?._inherited
  if (typeof v === 'string') return v ? { value: v, from: 'the media library', mode: 'library' } : null
  if (!v || typeof v !== 'object') return null
  const o = v as Partial<Inherited>
  if (typeof o.from !== 'string' || !o.from) return null
  const value = typeof o.value === 'string' ? o.value : ''
  const image = o.image && typeof o.image.url === 'string' && o.image.url ? { url: o.image.url, ...(typeof o.image.alt === 'string' ? { alt: o.image.alt } : {}) } : undefined
  if (!value && !image) return null
  return { value, from: o.from, ...(image ? { image } : {}), mode: o.mode === 'library' ? 'library' : 'placeholder' }
}

/** Child fields of an object with their inherited values (`field._inheritedFields`: field name → Inherited). */
export function withInheritedFields<T extends { name: string }>(fields: T[], map: unknown): T[] {
  if (!map || typeof map !== 'object') return fields
  const m = map as Record<string, unknown>
  return fields.map((f) => (m[f.name] && typeof m[f.name] === 'object' ? { ...f, _inherited: m[f.name] } : f))
}
