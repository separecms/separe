// 0.54 (TES-443, TES-449): the page editor's model. Which fields a document-mode type shows as its title, body and
// properties, what compact input each property gets, and a note's own properties (`extraProperties`, the built-in note
// type only; TES-650: a project's pages have only their type's fields): kinds, names, retyping and order. Pure (no imports), so test/page-editor.test.ts runs it under node; the field and type
// shapes below are the parts of lib/types.ts it reads (lib/types.ts re-exports the option and property types).

/** 0.54 (TES-443): the `editor` type option (plan 0.54 § 1). */
export interface EditorOption {
  /** 'article': a writing canvas (title, lead, body) with panels in a sidebar or below (src/editor/layout.ts). */
  mode?: 'form' | 'document' | 'article'
  /** A string field; default: the field named title. */
  title?: string | null
  /** A Portable Text field; default: the first one. */
  body?: string | null
  /** Fields shown as properties, in this order; default: every other field. */
  properties?: string[]
  /** Built-in fields the server adds: `icon` (emoji), `cover` (image with hotspot). */
  icon?: boolean
  cover?: boolean
  /** The built-in note type only: the note's own properties (the field `extraProperties`). */
  noteProperties?: boolean
  /** TES-482: mentions and internal links in the body (the resolved schema carries them on the body's block member). */
  mentions?: boolean | { to?: { type: string }[] }
  /** Article mode: the standfirst under the title (a string or text field). */
  lead?: string | null
  /** Article mode: the image at the top of the sidebar's summary. */
  image?: string | null
  /** Titled groups of fields in the sidebar or below the article or the form. */
  panels?: { name: string; title?: string; position?: 'sidebar' | 'below'; group?: string | string[]; fields: string[]; collapsed?: boolean; description?: string }[]
}
/** 0.54 (TES-449): a note's own property (`extraProperties[]`). */
/** TES-482: `relation` holds weak references ([{ _key, _type: "reference", _ref, _weak: true }]); `to` lists the allowed types (empty: any). */
export type ExtraPropertyKind = 'text' | 'number' | 'checkbox' | 'date' | 'url' | 'select' | 'multiSelect' | 'person' | 'relation'
export interface ExtraProperty { _key: string; _type?: string; name: string; kind: ExtraPropertyKind; value?: unknown; options?: string[]; to?: string[] }

interface MemberDef { type: string; name?: string; options?: Record<string, any>; to?: { type: string }[]; taxonomy?: string; of?: MemberDef[] }
interface FieldDef extends MemberDef { name: string; title?: string; hidden?: unknown; inverse?: { name: string; title?: string } }
interface TypeDef { name: string; type: string; fields: FieldDef[]; editor?: EditorOption }

/** Built-in fields of a document-mode type (src/editor/expand.ts) and of a page tree (src/tree/expand.ts). */
export const BUILTIN_PAGE_FIELDS = ['icon', 'cover', 'extraProperties'] as const
const TREE_FIELDS = ['parent', 'order']
const TITLE_FIELDS = ['title', 'name', 'label', 'heading', 'headline']

export const isDocumentMode = (t: Pick<TypeDef, 'editor' | 'type'> | undefined | null): boolean =>
  !!t && t.type === 'document' && t.editor?.mode === 'document'

const isPT = (f: Pick<FieldDef, 'type' | 'of'>) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')

export interface PageLayout<F extends FieldDef = FieldDef> {
  /** The large title (a string field), or null. */
  title: F | null
  /** The full-width body (a Portable Text field), or null. */
  body: F | null
  /** Fields shown as properties, in order. */
  properties: F[]
  /** Fields of the type that are neither the title, the body, a property nor built in (edited on the "All fields" tab). */
  rest: F[]
  icon: boolean
  cover: boolean
  extra: boolean
}

/**
 * The page layout of a document-mode type, following the `editor` option (plan 0.54 § 1): `title` defaults to the
 * field named title (else name, label, …), `body` to the first Portable Text field, `properties` to every other
 * visible field. Names that do not resolve are skipped (the server validates them).
 */
export function pageLayout<F extends FieldDef>(t: { fields: F[]; editor?: EditorOption }): PageLayout<F> {
  const o: EditorOption = t.editor ?? {}
  const byName = new Map(t.fields.map((f) => [f.name, f]))
  const titleCandidate = (o.title ? byName.get(o.title) : undefined) ?? TITLE_FIELDS.map((n) => byName.get(n)).find((f) => f && f.type === 'string' && f.hidden !== true)
  const title = titleCandidate && titleCandidate.type === 'string' ? titleCandidate : null
  const bodyCandidate = (o.body ? byName.get(o.body) : undefined) ?? t.fields.find((f) => isPT(f) && f.hidden !== true)
  const body = bodyCandidate && isPT(bodyCandidate) ? bodyCandidate : null
  const taken = new Set<string>([title?.name, body?.name, ...BUILTIN_PAGE_FIELDS, ...TREE_FIELDS].filter((x): x is string => !!x))
  const eligible = (f: F | undefined): f is F => !!f && f.hidden !== true && !taken.has(f.name) && f.type !== 'message'
  const properties = Array.isArray(o.properties)
    ? [...new Set(o.properties)].map((n) => byName.get(n)).filter(eligible)
    : t.fields.filter(eligible)
  const shown = new Set(properties.map((f) => f.name))
  const rest = t.fields.filter((f) => eligible(f) && !shown.has(f.name))
  return { title, body, properties, rest, icon: !!o.icon, cover: !!o.cover, extra: !!o.noteProperties }
}

// ---------------------------------------------------------------- compact inputs

/**
 * The compact input of a property. `other` opens the field's normal input in a side sheet. `kind` is what the Studio
 * renders the field as (lib/schema kindOf: a field type, `object` or `unknown`).
 */
export type PropertyKind = 'string' | 'text' | 'number' | 'boolean' | 'date' | 'datetime' | 'select' | 'multiSelect'
  | 'reference' | 'references' | 'tags' | 'url' | 'email' | 'slug' | 'image' | 'user' | 'inverse' | 'computed' | 'other'

const hasList = (f: { options?: Record<string, any> } | undefined) => Array.isArray(f?.options?.list) && f!.options!.list.length > 0

export function propertyKind(field: FieldDef | MemberDef, kind: string = field.type): PropertyKind {
  if (field.taxonomy) return 'other' // terms pick from the taxonomy tree
  switch (kind) {
    case 'string': return hasList(field) ? 'select' : 'string'
    case 'number': return hasList(field) ? 'select' : 'number'
    case 'text': case 'url': case 'email': case 'boolean': case 'date': case 'datetime': case 'slug': case 'image': case 'reference': case 'user':
    case 'inverse': // TES-482: the computed other side of a relation (chips, + Add and Remove)
      return kind as PropertyKind
    case 'rollup': case 'formula': return 'computed' // TES-482 (N2): read-only, its value comes from the server
    case 'array': {
      const of = field.of ?? []
      if (!of.length || isPT(field)) return 'other'
      if (of.every((m) => m.type === 'reference' && !m.taxonomy)) return 'references'
      if (of.every((m) => m.type === 'string')) return hasList(field) || hasList(of[0]) ? 'multiSelect' : 'tags'
      return 'other'
    }
    default: return 'other'
  }
}

/** Choices of a select or multi-select property (`options.list` on the field, or on its member). */
export function choicesOf(field: FieldDef | MemberDef): { value: string | number; title: string }[] {
  const raw = hasList(field) ? field.options!.list : hasList(field.of?.[0]) ? field.of![0].options!.list : []
  return (raw as unknown[]).map((o) => (o && typeof o === 'object'
    ? { value: (o as any).value, title: String((o as any).title ?? (o as any).value) }
    : { value: o as string | number, title: String(o) }))
}

/** Empty for the "hidden when empty" rule: nothing, '', [], an object without values (an image without an asset). */
export function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true
  if (Array.isArray(v)) return v.length === 0
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>
    if (o._ref || o.asset) return false
    return Object.keys(o).filter((k) => !k.startsWith('_')).every((k) => isEmptyValue(o[k]))
  }
  return false
}

/** A stable soft colour (0–7) for a select option, so the same value has the same colour everywhere. */
export function optionTone(value: unknown): number {
  let h = 0
  for (const c of String(value)) h = (h * 31 + c.charCodeAt(0)) >>> 0
  return h % 8
}

// ---------------------------------------------------------------- a note's own properties

export const EXTRA_KINDS: { kind: ExtraPropertyKind; title: string }[] = [
  { kind: 'text', title: 'Text' },
  { kind: 'number', title: 'Number' },
  { kind: 'checkbox', title: 'Checkbox' },
  { kind: 'date', title: 'Date' },
  { kind: 'url', title: 'URL' },
  { kind: 'select', title: 'Select' },
  { kind: 'multiSelect', title: 'Multi-select' },
  { kind: 'person', title: 'Person' },
  { kind: 'relation', title: 'Relation' },
]
export const EXTRA_MAX = 50
export const EXTRA_NAME_MAX = 60
export const extraKindTitle = (k: ExtraPropertyKind) => EXTRA_KINDS.find((x) => x.kind === k)?.title ?? k

/** Why a name cannot be used (empty, too long, taken; names are unique per document, ignoring case), or null. */
export function extraNameError(name: string, list: ExtraProperty[], selfKey?: string): string | null {
  const n = name.trim()
  if (!n) return 'Give the property a name.'
  if (n.length > EXTRA_NAME_MAX) return `Keep the name under ${EXTRA_NAME_MAX} characters.`
  if (list.some((p) => p._key !== selfKey && p.name.trim().toLowerCase() === n.toLowerCase())) return `This note already has a property called “${n}”.`
  return null
}

/** A free name for a new property: the kind's title, then "Text 2", "Text 3", … */
export function nextExtraName(base: string, list: ExtraProperty[]): string {
  const taken = new Set(list.map((p) => p.name.trim().toLowerCase()))
  if (!taken.has(base.toLowerCase())) return base
  for (let i = 2; ; i++) if (!taken.has(`${base} ${i}`.toLowerCase())) return `${base} ${i}`
}

const DATE = /^\d{4}-\d{2}-\d{2}/

/** The value converted for another kind (retyping keeps what still makes sense; the rest becomes empty). */
export function convertExtraValue(value: unknown, to: ExtraPropertyKind): unknown {
  if (value === undefined || value === null || value === '') return undefined
  const list = Array.isArray(value) ? value.map(String).filter(Boolean) : null
  const text = list ? list.join(', ') : typeof value === 'boolean' ? (value ? 'Yes' : 'No') : String(value)
  switch (to) {
    case 'text': return text || undefined
    case 'url': return typeof value === 'string' ? value : undefined
    case 'number': {
      if (typeof value === 'number') return value
      if (typeof value === 'boolean') return value ? 1 : 0
      const n = typeof value === 'string' && value.trim() !== '' ? Number(value.replace(',', '.')) : NaN
      return Number.isFinite(n) ? n : undefined
    }
    case 'checkbox':
      if (typeof value === 'boolean') return value
      if (typeof value === 'number') return value !== 0
      return /^(true|yes|1|x|on|done)$/i.test(text.trim())
    case 'date': return typeof value === 'string' && DATE.test(value) ? value.slice(0, 10) : undefined
    case 'select': return list ? list[0] : typeof value === 'string' || typeof value === 'number' ? String(value) : undefined
    case 'multiSelect': {
      const items = list ?? (typeof value === 'string' ? value.split(',').map((s) => s.trim()).filter(Boolean) : typeof value === 'number' ? [String(value)] : [])
      return items.length ? [...new Set(items)] : undefined
    }
    case 'person': return typeof value === 'string' && /^[\w.@-]+$/.test(value) ? value : undefined
    case 'relation': return Array.isArray(value) && value.length > 0 && value.every((x) => x && typeof x === 'object' && typeof (x as { _ref?: unknown })._ref === 'string') ? value : undefined
  }
}

/** Select options that keep every value the property holds after a retype. */
function optionsFor(value: unknown, options: string[] = []): string[] {
  const vals = Array.isArray(value) ? value.map(String) : value === undefined ? [] : [String(value)]
  return [...new Set([...options, ...vals])]
}

/** A property changed to another kind: its value converted, select options kept or filled from the value. */
export function retypeExtra(p: ExtraProperty, kind: ExtraPropertyKind): ExtraProperty {
  if (p.kind === kind) return p
  // A relation's references mean nothing as another kind (and the other way round): the value starts empty.
  const value = p.kind === 'relation' || kind === 'relation' ? undefined : convertExtraValue(p.value, kind)
  const { value: _v, options: _o, to: _t, ...base } = p
  const choice = kind === 'select' || kind === 'multiSelect'
  return { ...base, kind, ...(value !== undefined ? { value } : {}), ...(choice ? { options: optionsFor(value, p.options) } : {}) }
}

/** Set or clear a property's value (an empty value drops the key). */
export function withExtraValue(p: ExtraProperty, value: unknown): ExtraProperty {
  const { value: _v, ...rest } = p
  return isEmptyValue(value) && value !== false ? rest : { ...rest, value }
}

/** Move an item from one index to another (out-of-range moves return the list unchanged). */
export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (from === to || from < 0 || to < 0 || from >= list.length || to >= list.length) return list
  const next = [...list]
  const [item] = next.splice(from, 1)
  next.splice(to, 0, item)
  return next
}

// ---------------------------------------------------------------- schema properties ("+ New property")

export type NewPropertyType = 'string' | 'text' | 'number' | 'boolean' | 'date' | 'datetime' | 'url' | 'email' | 'select' | 'multiSelect' | 'tags' | 'reference' | 'image'
export const NEW_PROPERTY_TYPES: { type: NewPropertyType; title: string }[] = [
  { type: 'string', title: 'Text' },
  { type: 'text', title: 'Long text' },
  { type: 'number', title: 'Number' },
  { type: 'boolean', title: 'Checkbox' },
  { type: 'select', title: 'Select' },
  { type: 'multiSelect', title: 'Multi-select' },
  { type: 'tags', title: 'Tags' },
  { type: 'date', title: 'Date' },
  { type: 'datetime', title: 'Date & time' },
  { type: 'url', title: 'URL' },
  { type: 'email', title: 'Email' },
  { type: 'reference', title: 'Relation' },
  { type: 'image', title: 'Image' },
]

/** A field name from a title: "Due date" → dueDate; unique against `taken` (dueDate2, …). */
export function fieldNameFrom(title: string, taken: Iterable<string>): string {
  const words = title.normalize('NFKD').replace(/[̀-ͯ]/g, '').match(/[A-Za-z0-9]+/g) ?? []
  let name = words.map((w, i) => (i === 0 ? w.charAt(0).toLowerCase() + w.slice(1) : w.charAt(0).toUpperCase() + w.slice(1))).join('')
  if (!name) name = 'property'
  if (/^\d/.test(name)) name = 'p' + name
  name = name.slice(0, 48)
  const used = new Set([...taken].map((n) => n.toLowerCase()))
  const reserved = new Set(['_id', '_type', ...BUILTIN_PAGE_FIELDS, ...TREE_FIELDS].map((n) => n.toLowerCase()))
  if (!used.has(name.toLowerCase()) && !reserved.has(name.toLowerCase())) return name
  for (let i = 2; ; i++) if (!used.has(`${name}${i}`.toLowerCase())) return `${name}${i}`
}

/** The field definition for "+ New property" (choices for selects, the target type for relations). */
export function newPropertyField(input: { title: string; type: NewPropertyType; name: string; choices?: string[]; to?: string; /** TES-482: show the relation on the target type too ("Show on …"). */ inverse?: { name: string; title?: string } | null }): FieldDef {
  const base = { name: input.name, title: input.title.trim() }
  const list = (input.choices ?? []).map((c) => c.trim()).filter(Boolean)
  switch (input.type) {
    case 'select': return { ...base, type: 'string', options: { list: [...new Set(list)] } }
    case 'multiSelect': return { ...base, type: 'array', of: [{ type: 'string' }], options: { list: [...new Set(list)] } }
    case 'tags': return { ...base, type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } }
    case 'reference': return { ...base, type: 'reference', to: [{ type: input.to ?? '' }], ...(input.inverse?.name ? { inverse: { name: input.inverse.name, ...(input.inverse.title?.trim() ? { title: input.inverse.title.trim() } : {}) } } : {}) }
    case 'image': return { ...base, type: 'image', options: { hotspot: true } }
    default: return { ...base, type: input.type }
  }
}

/**
 * The stored type definition with a new property field: the field is appended, and an explicit `editor.properties`
 * list gets its name too (otherwise the page would not show it). For `PUT /schema/types/:name`.
 */
export function withNewProperty<T extends TypeDef>(stored: T, field: FieldDef): T {
  const props = stored.editor?.properties
  return {
    ...stored,
    fields: [...stored.fields, field],
    ...(Array.isArray(props) ? { editor: { ...stored.editor, properties: [...props, field.name] } } : {}),
  }
}
