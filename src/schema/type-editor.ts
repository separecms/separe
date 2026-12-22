// Type builder (TES-480): the model behind the Studio's visual type editor, the AI proposal path and its tests. It edits
// the stored type JSON itself (what PUT /v1/projects/:pid/schema/types/:name and MCP upsert_type take), so nothing is
// lost: keys the builder has no control for are carried over unchanged. Studio-safe (alias @separecms/type-editor): it
// imports only ./builder.ts. See internal/type-builder.md.
//   - PALETTE / paletteFor: the field kinds a person picks from, each with the field JSON it makes;
//   - openDraft / toTypeDef and the operations (add, update, move, remove, groups, fieldsets) on a draft;
//   - draftIssues: readable problems before the server's own check;
//   - history: undo and redo;
//   - PROPOSAL_SCHEMA / proposalToType: the AI's simple proposal, built into field JSON through the same palette.
// TES-480 follow-ups: moves between lists (moveFieldTo, moveOut, moveInto), rename paths for nested fields (renamePath),
// the type's options in plain words (preview, orderings, dates, featured image, pages, tree, include), option forms
// from a field type's optionsSchema (optionControls) and the three-way merge for a type that changed under a draft.
import { FIELD_NAME_RE, TYPE_NAME_RE, camelName, kindChangeProblem, kindOfType, titleFromName, type TypeKind } from './builder.ts'
import { REFERENCE_MAX_DEFAULT } from '../../sdk/forms.js' // TES-686: a form's reference field (Studio-safe, like ./builder.ts)
import { authorshipCandidates, automaticAuthorship, checkBylineOption, type AuthorshipKind } from './byline.ts' // TES-688: Studio-safe, the server's own resolution
import type { FieldDef, TypeDef } from './types.ts'
import { isRequired as requiredRule } from './rules.ts' // TES-750: Studio-safe, the server's own rule
import { correctionsOption, featuredImageField } from './type-options.ts' // TES-750: Studio-safe, the server's own resolution
/** TES-750: JSON with sorted keys, the server's own (the type builder compares a draft with the saved type by it). */
export { stableStringify } from '../lib/json.ts'
import { diffType } from './diff-type.ts' // TES-758: Studio-safe, the save review's own rules
import { fieldGroups, inGroup, isPrivateField } from './groups.ts' // TES-858, TES-859: Studio-safe

export { fieldGroups, inGroup, isPrivateField }

export { camelName, titleFromName }
import { dropFromLayout, layoutProblems, renameInLayout } from './type-editor-layout.ts'
export * from './type-editor-layout.ts' // the editor layout: the mode, the article canvas, the panels

export type Json = Record<string, unknown>

/** The rule for field names, for people. */
export const FIELD_NAME_HINT = 'Letters, digits and "_", starting with a letter.'

/** A field (or an array member) of a draft: the stored JSON plus editor-only keys that start with "_" (never saved). */
export interface DraftField extends Json {
  /** A stable id for lists, selection and drag and drop. */
  _k: string
  /** The name the field has in the saved schema (unset for fields added in this session). */
  _saved?: string
  /** Proposed by AI and not accepted yet. */
  _ai?: boolean
  name?: string
  type: string
  title?: string
  fields?: DraftField[]
  of?: DraftField[]
}

export interface DraftType extends Json {
  name: string
  type: 'document' | 'object'
  title?: string
  fields: DraftField[]
  groups?: { name: string; title: string; default?: boolean; visibility?: 'public' | 'private' }[]
  fieldsets?: { name: string; title: string; collapsible?: boolean; collapsed?: boolean; visibility?: 'public' | 'private' }[]
}

export interface Draft {
  def: DraftType
  /** Not in the saved schema yet. */
  isNew: boolean
}

const EDITOR_KEYS = ['_k', '_saved', '_ai']
let seq = 0
const nextKey = () => `n${++seq}`
const isObj = (v: unknown): v is Json => typeof v === 'object' && v !== null && !Array.isArray(v)
const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v)) as T

function keyed(node: Json, saved: boolean): DraftField {
  const out = { ...node, _k: nextKey() } as DraftField
  if (saved && typeof node.name === 'string') out._saved = node.name
  if (Array.isArray(node.fields)) out.fields = node.fields.filter(isObj).map((f) => keyed(f, saved))
  if (Array.isArray(node.of)) out.of = node.of.filter(isObj).map((m) => keyed(m, saved))
  return out
}

/** Field JSON as a draft field with a fresh key (a field that is not saved yet). */
export const asDraftField = (json: Json): DraftField => keyed(clone(json), false)

/** A type as a draft: a deep copy with editor keys. `isNew`: the type is not saved yet (no field is "saved"). */
export function openDraft(type: Json, opts: { isNew?: boolean } = {}): Draft {
  const t = clone(type)
  const fields = Array.isArray(t.fields) ? t.fields.filter(isObj) : []
  return { isNew: !!opts.isNew, def: { ...t, name: String(t.name ?? ''), type: t.type === 'object' ? 'object' : 'document', fields: fields.map((f) => keyed(f, !opts.isNew)) } as DraftType }
}

function strip(node: Json): Json {
  const out: Json = {}
  for (const [k, v] of Object.entries(node)) {
    if (EDITOR_KEYS.includes(k)) continue
    out[k] = (k === 'fields' || k === 'of') && Array.isArray(v) ? v.map((x) => (isObj(x) ? strip(x) : x)) : v
  }
  return out
}

/** The draft as the type JSON to save (editor keys removed, empty groups and fieldsets dropped). */
export function toTypeDef(d: Draft): Json {
  const out = strip(d.def)
  if (Array.isArray(out.groups) && !out.groups.length) delete out.groups
  if (Array.isArray(out.fieldsets) && !out.fieldsets.length) delete out.fieldsets
  return out
}

/** Has the draft changed against the saved type? */
export const isDirty = (d: Draft, saved: Json | undefined): boolean => d.isNew || JSON.stringify(toTypeDef(d)) !== JSON.stringify(saved ? strip(saved) : null)

// ------------------------------------------------------------------------------------------------ the palette

export type PaletteCategory = 'text' | 'choice' | 'date' | 'media' | 'relation' | 'taxonomy' | 'layout' | 'group' | 'advanced'
export const PALETTE_CATEGORIES: { id: PaletteCategory; title: string }[] = [
  { id: 'text', title: 'Text and numbers' }, { id: 'choice', title: 'Choices' }, { id: 'date', title: 'Dates' }, { id: 'media', title: 'Media' },
  { id: 'relation', title: 'Relations' }, { id: 'taxonomy', title: 'Taxonomies' }, { id: 'layout', title: 'Structure' }, { id: 'group', title: 'Reusable groups' }, { id: 'advanced', title: 'Advanced' },
]

/** The sketch the palette and the field list draw for a kind. */
export type PreviewShape = 'line' | 'area' | 'rich' | 'number' | 'toggle' | 'date' | 'select' | 'checks' | 'chips' | 'ref' | 'image' | 'file' | 'group' | 'list' | 'color' | 'map' | 'code' | 'table' | 'note' | 'slider' | 'person'

export interface PaletteItem {
  id: string
  title: string
  description: string
  category: PaletteCategory
  /** A lucide icon name in kebab-case. */
  icon: string
  shape: PreviewShape
  /** Extra words the palette search matches. */
  keywords: string
  /** The field JSON without name and title. */
  make: (ctx: BuilderContext) => Json
  /** Offered only for website forms (a phone number). */
  formOnly?: boolean
  /** TES-866: the tab the field goes to when it is added to a type itself (made when the type has none of that title). */
  tab?: string
  /** TES-911: not an entry of its own when a person adds a field: a setting of this entry makes it (a relation to several documents). */
  settingOf?: string
}

export interface NamedType { name: string; title: string }
/** A reusable group, with what its `palette` says about offering it (TES-866). */
export type GroupType = NamedType & { palette?: false | { description?: string; keywords?: string; tab?: string; singleton?: boolean } }
/** What the builder knows about the rest of the schema. */
export interface BuilderContext {
  documentTypes: NamedType[]
  taxonomies: (NamedType & { hierarchical?: boolean })[]
  objectTypes: GroupType[]
  /** Private document types (a public type's reference to one is made weak). */
  privateTypes?: string[]
  /** The fields of each reusable group (for `include`: what a group brings into a type). */
  groupFields?: Record<string, { name: string; title: string; type: string }[]>
  /** 0.93 (TES-482): what `editor.mentions: true` mentions: document types except singletons and website forms. */
  mentionTargets?: string[]
  /** 0.93 (TES-482): document types with a rich-text field (the types a synced block's original may have). */
  richTextTypes?: NamedType[]
  /** TES-686: the document types a website form's reference field may point to (public, not a form). */
  formTargets?: NamedType[]
  /** TES-687: the type being built is a website form: its fields are named as the form palette names them (kindInfo). */
  form?: boolean
}

const item =(id: string, title: string, description: string, category: PaletteCategory, icon: string, shape: PreviewShape, keywords: string, make: PaletteItem['make']): PaletteItem =>
  ({ id, title, description, category, icon, shape, keywords, make })

/** The built-in kinds. `paletteFor` adds the schema's taxonomies and reusable groups. */
export const PALETTE: PaletteItem[] = [
  item('text', 'Text', 'One line of text: a title, a name, a label', 'text', 'type', 'line', 'string input short single line', () => ({ type: 'string' })),
  item('longText', 'Long text', 'Several lines of plain text: a summary, a note', 'text', 'align-left', 'area', 'textarea paragraph multiline excerpt', () => ({ type: 'text', options: { rows: 4 } })),
  item('richText', 'Rich text', 'Headings, lists, links and images (Portable Text)', 'text', 'pilcrow', 'rich', 'wysiwyg editor body content portable text html', () => ({ type: 'array', of: [{ type: 'block' }, { type: 'image', options: { hotspot: true } }] })),
  item('number', 'Number', 'A whole or decimal number: a price, a count', 'text', 'hash', 'number', 'integer decimal price amount quantity', () => ({ type: 'number' })),
  item('slug', 'Slug', 'The URL part, made from another field', 'text', 'link-2', 'line', 'url permalink path', () => ({ type: 'slug' })),
  item('email', 'Email', 'An email address', 'text', 'at-sign', 'line', 'mail contact', () => ({ type: 'email' })),
  item('url', 'URL', 'A web address', 'text', 'link', 'line', 'website link http', () => ({ type: 'url' })),
  item('color', 'Colour', 'A colour from a picker', 'text', 'palette', 'color', 'color hex picker', () => ({ type: 'color' })),

  item('boolean', 'Switch', 'Yes or no', 'choice', 'toggle-left', 'toggle', 'checkbox true false toggle on off', () => ({ type: 'boolean' })),
  item('select', 'Select', 'One option from a list you define', 'choice', 'list', 'select', 'dropdown radio choice options status', () => ({ type: 'string', options: { list: ['Option 1', 'Option 2'] } })),
  item('multiSelect', 'Multi-select', 'Several options from a list you define', 'choice', 'list-checks', 'checks', 'checkboxes choices options several', () => ({ type: 'array', of: [{ type: 'string' }], options: { list: ['Option 1', 'Option 2'] } })),
  item('tags', 'Tags', 'Free-form labels typed by the editor', 'choice', 'tags', 'chips', 'labels keywords', () => ({ type: 'array', of: [{ type: 'string' }], options: { layout: 'tags' } })),

  item('date', 'Date', 'A calendar day', 'date', 'calendar', 'date', 'day birthday', () => ({ type: 'date' })),
  item('datetime', 'Date and time', 'A moment, stored in UTC', 'date', 'calendar-clock', 'date', 'timestamp event start published', () => ({ type: 'datetime' })),
  item('time', 'Time', 'A time of day', 'date', 'clock', 'date', 'hour opening', () => ({ type: 'time' })),

  item('image', 'Image', 'One image with a focal point and alt text', 'media', 'image', 'image', 'photo picture cover thumbnail', () => ({ type: 'image', options: { hotspot: true } })),
  item('gallery', 'Gallery', 'Several images with captions and focal points, uploaded together', 'media', 'images', 'image', 'photos pictures slideshow', () => ({ type: 'gallery', options: { hotspot: true } })), // TES-685: on, like a new image field
  item('file', 'File', 'A file to download: a PDF, a document', 'media', 'paperclip', 'file', 'upload attachment pdf document', () => ({ type: 'file' })),
  item('video', 'Video', 'An uploaded video or one from YouTube or Vimeo', 'media', 'video', 'image', 'youtube vimeo movie', () => ({ type: 'video' })),
  item('audio', 'Audio', 'An uploaded audio file or an embedded one', 'media', 'audio-lines', 'file', 'podcast sound music', () => ({ type: 'audio' })),
  item('embed', 'Embed', 'A post, a video or a player from another site', 'media', 'code-xml', 'line', 'oembed youtube instagram social', () => ({ type: 'embed' })),

  item('reference', 'Relation', 'Points at documents of the types you choose: one, or several in an order', 'relation', 'waypoints', 'ref', 'reference references list relationship link related documents author several many', (ctx) => ({ type: 'reference', to: ctx.documentTypes.slice(0, 1).map((t) => ({ type: t.name })) })),
  { ...item('references', 'Relation to several', 'Points at several documents, in an order editors choose', 'relation', 'list-tree', 'list', 'relation relationship related documents many', (ctx) => ({ type: 'array', of: [{ type: 'reference', to: ctx.documentTypes.slice(0, 1).map((t) => ({ type: t.name })) }] })), settingOf: 'reference' },
  // TES-569: who wrote it, with roles (author, photos, editing, contributor); SEO, GEO, feeds and author archives read it.
  item('byline', 'Byline: several people with roles', 'Authors, photos and editing credits, in display order', 'relation', 'users-round', 'person', 'byline authors author credits contributors photographer editor writers co-author people',
    (ctx) => { const t = ctx.documentTypes.find((x) => /^(authors?|persons?|people|writers?)$/i.test(x.name)) ?? ctx.documentTypes[0]; return { type: 'byline', to: t ? [{ type: t.name }] : [] } }),
  item('user', 'Person', 'A member of this project', 'relation', 'user-round', 'person', 'user owner assignee author member', () => ({ type: 'user' })),
  item('link', 'Link', 'A relation to a document, or a web address, with a label', 'relation', 'external-link', 'line', 'button cta internal external', () => ({ type: 'link' })),
  // TES-482 (N2): computed properties (nothing stored): a calculation over related documents, and an expression.
  item('rollup', 'Rollup', 'A count, sum, date or percentage over the documents of a relation. Computed, nothing stored', 'relation', 'sigma', 'number', 'computed calculated count sum average total aggregate relation notion', () => ({ type: 'rollup', options: { relation: '', calc: 'count' } })),

  item('object', 'Group of fields', 'Fields kept together under one name', 'layout', 'group', 'group', 'object nested fieldset section', () => ({ type: 'object', fields: [{ name: 'label', type: 'string', title: 'Label' }] })),
  item('list', 'List of items', 'A repeatable set of fields: steps, FAQs, team members', 'layout', 'rows-3', 'list', 'repeater array rows items repeat', () => ({ type: 'array', of: [{ type: 'object', name: 'item', title: 'Item', fields: [{ name: 'title', type: 'string', title: 'Title' }] }] })),
  item('message', 'Note for editors', 'A text shown in the form. It stores nothing', 'layout', 'info', 'note', 'help instruction message hint', () => ({ type: 'message', description: 'Write a note for the people who edit this.' })),

  item('country', 'Country', 'A country from the ISO list', 'advanced', 'globe', 'select', 'iso region nation', () => ({ type: 'country' })),
  item('geopoint', 'Location', 'A point on a map', 'advanced', 'map-pin', 'map', 'map address latitude longitude place', () => ({ type: 'geopoint' })),
  item('range', 'Range', 'A number chosen with a slider', 'advanced', 'sliders-horizontal', 'slider', 'slider rating percent', () => ({ type: 'range' })),
  item('code', 'Code', 'A code snippet with its language', 'advanced', 'code', 'code', 'snippet source programming', () => ({ type: 'code' })),
  item('table', 'Table', 'Rows and columns of text', 'advanced', 'table', 'table', 'grid spreadsheet rows columns', () => ({ type: 'table' })),
  item('json', 'JSON', 'Any JSON value, stored as it is', 'advanced', 'braces', 'code', 'raw data object', () => ({ type: 'json' })),
  item('formula', 'Formula', 'A value computed from the other fields with a GROQ-lite expression. Nothing stored', 'advanced', 'square-function', 'code', 'computed calculated expression formula derived notion', () => ({ type: 'formula', options: { expression: '', returns: 'boolean' } })),
  { ...item('phone', 'Phone', 'A phone number', 'text', 'phone', 'line', 'telephone mobile call', () => ({ type: 'string', options: { inputType: 'tel' }, validation: { max: 40 } })), formOnly: true },
]

/**
 * The kinds a website form takes: what a visitor can fill in and the public intake checks (sdk/forms.js). TES-686: a
 * reference ("Linked document", TES-566): the page sends the id of a published document of a public type.
 */
export const FORM_KINDS = ['text', 'longText', 'email', 'phone', 'url', 'number', 'boolean', 'select', 'date', 'file', 'reference', 'message']

/** TES-686: a website form's reference field: weak (a submission never blocks deleting the document), to public types only. */
const FORM_REFERENCE = item('reference', 'Linked document', 'The page sends the id of a published document (a listing, an event)', 'relation', 'waypoints', 'ref', 'reference relation listing event page document id',
  (ctx) => ({ type: 'reference', to: (ctx.formTargets ?? []).slice(0, 1).map((t) => ({ type: t.name })), weak: true }))

/** TES-686: a form's reference field as the form builder's settings (Submissions): its types, several documents, at most. */
export function formReferenceOf(f: Json): { to: string[]; multiple: boolean; max?: number } {
  const multiple = f.type === 'array'
  const ref = multiple ? (Array.isArray(f.of) ? (f.of.find((m) => isObj(m) && m.type === 'reference') as Json | undefined) : undefined) : f
  const to = ref && Array.isArray(ref.to) ? ref.to.filter(isObj).map((t) => String(t.type)) : []
  const max = multiple ? ruleOf(f).max : undefined
  return { to, multiple, ...(typeof max === 'number' ? { max } : {}) }
}

/**
 * The patch for a form's reference field from those settings, in the shape fieldFromSpec (sdk/forms.js) gives:
 * `{ type: "reference", to, weak: true }`, or with several documents an array of them with a `max` rule (default
 * REFERENCE_MAX_DEFAULT). Other rules (required) stay.
 */
export function formReferencePatch(f: Json, s: { to: string[]; multiple: boolean; max?: number }): Json {
  const to = s.to.map((type) => ({ type }))
  if (s.multiple) return { type: 'array', of: [{ type: 'reference', to, weak: true }], to: undefined, weak: undefined, options: undefined, validation: withRule(f, 'max', s.max ?? REFERENCE_MAX_DEFAULT) }
  const noMin = { ...f, validation: withRule(f, 'min', undefined) }
  return { type: 'reference', to, weak: true, of: undefined, validation: withRule(noMin, 'max', undefined) }
}

/** The schema around a type, read from its types (`self`: the type being edited, left out of the reusable groups). */
export function contextOf(types: readonly Json[], self?: string): BuilderContext {
  const named = (t: Json): NamedType => ({ name: String(t.name), title: typeof t.title === 'string' && t.title ? t.title : titleFromName(String(t.name)) })
  const own = types.filter((t) => typeof t.name === 'string' && !String(t.name).startsWith('separe.'))
  return {
    documentTypes: own.filter((t) => t.type === 'document' && !t.taxonomy && !t.form).map(named),
    taxonomies: own.filter((t) => t.type === 'document' && t.taxonomy).map((t) => ({ ...named(t), hierarchical: !!(t.taxonomy as Json)?.hierarchical })),
    objectTypes: own.filter((t) => t.type === 'object' && t.name !== self).map((t) => ({ ...named(t), ...(t.palette === false || isObj(t.palette) ? { palette: t.palette as GroupType['palette'] } : {}) })),
    privateTypes: own.filter((t) => t.visibility === 'private').map((t) => String(t.name)),
    groupFields: Object.fromEntries(own.filter((t) => t.type === 'object' && t.name !== self).map((t) => [String(t.name),
      (Array.isArray(t.fields) ? t.fields.filter(isObj) : []).map((f) => ({ name: String(f.name), title: typeof f.title === 'string' && f.title ? f.title : titleFromName(String(f.name)), type: String(f.type) }))])),
    // The server's rule (src/taxonomy/expand.ts): every document type but singletons and enabled website forms.
    mentionTargets: own.filter((t) => t.type === 'document' && !t.singleton && !(isObj(t.form) && t.form.enabled !== false)).map((t) => String(t.name)),
    richTextTypes: own.filter((t) => t.type === 'document' && !t.form && Array.isArray(t.fields) && t.fields.some((f) => isObj(f) && isRichText(f))).map(named),
    // TES-686: the rule of src/forms/references.ts: public document types (or private ones with public documents), never a form.
    formTargets: own.filter((t) => t.type === 'document' && !t.form && (t.visibility !== 'private' || t.perDocumentVisibility === true)).map(named),
  }
}

/** TES-866: the reusable groups to offer on a type: not the parts of other types, and the ones for singletons only there. */
export const offeredGroups = (ctx: BuilderContext, singleton: boolean): GroupType[] =>
  ctx.objectTypes.filter((t) => t.palette !== false && (!t.palette?.singleton || singleton))

/**
 * The palette for a schema: the built-in kinds, one per taxonomy and one per reusable group (object type). `form`: only
 * what a website form takes. `singleton`: the type being edited is one (groups made for site settings are offered too).
 */
export function paletteFor(ctx: BuilderContext, opts: { form?: boolean; singleton?: boolean } = {}): PaletteItem[] {
  if (opts.form) return FORM_KINDS.map((id) => (id === 'reference' ? FORM_REFERENCE : PALETTE.find((i) => i.id === id)!))
  return [
    ...PALETTE.filter((i) => !i.formOnly),
    ...ctx.taxonomies.map((t) => item(`taxonomy:${t.name}`, t.title, `Terms of the ${t.title} taxonomy${t.hierarchical ? ' (a hierarchy)' : ''}`, 'taxonomy', 'tags', 'chips', `taxonomy category term ${t.name}`,
      () => ({ type: 'array', of: [{ type: 'reference', to: [{ type: t.name }] }] }))),
    ...offeredGroups(ctx, opts.singleton === true).map((t): PaletteItem => {
      const p = t.palette || {}
      return { ...item(`group:${t.name}`, t.title, p.description ?? 'Its fields, shared by every type that uses it', 'group', 'component', 'group', `reusable shared object ${t.name} ${p.keywords ?? ''}`.trim(),
        () => ({ type: t.name })), ...(p.tab ? { tab: p.tab } : {}) }
    }),
  ]
}

/** TES-911: the entries a person picks from: one per idea (one Relation; whether it takes several documents is its setting). */
export const offeredKinds = (items: PaletteItem[]): PaletteItem[] => items.filter((i) => !i.settingOf)

/**
 * TES-911: the relation on the other side (`inverse`, src/schema/inverse.ts): offered on a top-level relation of a
 * document type that is not a form and not translated per language, as the schema check asks.
 */
export const takesInverse = (t: Json, f: Json, top: boolean): boolean => {
  const refs = f.type === 'array' ? memberTypes(f) : []
  return top && t.type === 'document' && !t.form && !f.localized && (f.type === 'reference' || f.type === 'byline' || (refs.length > 0 && refs.every((m) => m.type === 'reference')))
}
/** The name and title a relation gets on the other side until someone changes them: the plural of the type that holds it. */
export function inverseFor(t: Json): { name: string; title: string } {
  const one = String(t.title || titleFromName(String(t.name ?? 'document')))
  const title = /[^aeiou]y$/i.test(one) ? `${one.slice(0, -1)}ies` : /(s|x|z|ch|sh)$/i.test(one) ? (/[^s]s$/i.test(one) ? one : `${one}es`) : `${one}s`
  return { name: camelName(title) || 'relatedFrom', title }
}

/** Search the palette by title, description and keywords (every word must match). */
export function searchPalette(items: PaletteItem[], query: string): PaletteItem[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean)
  if (!words.length) return items
  return items.filter((i) => { const hay = `${i.title} ${i.description} ${i.keywords} ${i.id}`.toLowerCase(); return words.every((w) => hay.includes(w)) })
}

const memberTypes = (f: Json): Json[] => (Array.isArray(f.of) ? f.of.filter(isObj) : [])
const refTargets = (f: Json): string[] => (Array.isArray(f.to) ? f.to.filter(isObj).map((t) => String(t.type)) : [])
const listOf = (f: Json): unknown[] | undefined => (isObj(f.options) && Array.isArray(f.options.list) ? f.options.list : undefined)

/** Which palette kind a field is (for its icon, its title and the settings it shows). Unknown shapes: the type name. */
export function kindOf(f: Json, ctx: BuilderContext): string {
  const tax = new Set(ctx.taxonomies.map((t) => t.name))
  const type = String(f.type)
  if (ctx.objectTypes.some((t) => t.name === type)) return `group:${type}`
  if (type === 'string') return listOf(f) ? 'select' : isObj(f.options) && f.options.inputType === 'tel' ? 'phone' : 'text'
  if (type === 'text') return 'longText'
  if (type === 'reference') { const to = refTargets(f); return to.length === 1 && tax.has(to[0]) ? `taxonomy:${to[0]}` : 'reference' }
  if (type === 'array') {
    const of = memberTypes(f)
    if (of.some((m) => m.type === 'block')) return 'richText'
    if (of.length === 1 && of[0].type === 'string') return isObj(f.options) && f.options.layout === 'tags' ? 'tags' : listOf(f) ? 'multiSelect' : 'tags'
    if (of.length === 1 && of[0].type === 'reference') { const to = refTargets(of[0]); return to.length === 1 && tax.has(to[0]) ? `taxonomy:${to[0]}` : 'references' }
    if (of.length && of.every((m) => Array.isArray(m.fields))) return 'list'
    return 'array'
  }
  return type
}

/** The palette item of a field, or a plain stand-in for a type the palette does not offer (plugin field types). */
export function kindInfo(f: Json, ctx: BuilderContext): PaletteItem {
  const id = kindOf(f, ctx)
  // TES-687: in a website form a reference field, to one document or several, is the form palette's "Linked document".
  if (ctx.form && (id === 'reference' || id === 'references')) return { ...FORM_REFERENCE, id }
  return paletteFor(ctx).find((i) => i.id === id) ?? PALETTE.find((i) => i.id === id) ?? item(id, titleFromName(String(f.type)), `A field of type "${String(f.type)}"`, 'advanced', 'box', 'line', '', () => ({ type: String(f.type) }))
}

// ------------------------------------------------------------------------------------------------ finding and changing

export interface Found { node: DraftField; list: DraftField[]; index: number; owner: DraftField | null; depth: number; /** Field names from the type down, e.g. ["seo", "title"] (array members: their name or type). */ path: string[] }

/** Every list of fields in the draft: the type's own (owner null), each object field's and each array member's with fields. */
function walk(list: DraftField[], owner: DraftField | null, depth: number, path: string[], visit: (f: Found) => boolean | void): boolean {
  for (let i = 0; i < list.length; i++) {
    const node = list[i]
    const p = [...path, String(node.name ?? node.type)]
    if (visit({ node, list, index: i, owner, depth, path: p })) return true
    if (Array.isArray(node.fields) && walk(node.fields, node, depth + 1, p, visit)) return true
    for (const m of node.of ?? []) {
      if (Array.isArray(m.fields) && walk(m.fields, m, depth + 1, [...p, String(m.name ?? m.type)], visit)) return true
    }
  }
  return false
}

export function findField(d: Draft, key: string): Found | null {
  let found: Found | null = null
  walk(d.def.fields, null, 0, [], (f) => { if (f.node._k === key) { found = f; return true } })
  return found
}

/** A node that holds a list of fields: an object field or an array member (by key). */
function ownerNode(d: Draft, key: string): DraftField | null {
  let out: DraftField | null = null
  walk(d.def.fields, null, 0, [], (f) => {
    if (f.node._k === key) { out = f.node; return true }
    const m = (f.node.of ?? []).find((x) => x._k === key)
    if (m) { out = m; return true }
  })
  return out
}

/** The list of fields of an owner (null: the type's own fields). */
export function fieldsOf(d: Draft, owner: string | null): DraftField[] | null {
  if (owner === null) return d.def.fields
  const n = ownerNode(d, owner)
  return n && Array.isArray(n.fields) ? n.fields : null
}

/** Every field with where it is, in order. */
export function allFields(d: Draft): Found[] {
  const out: Found[] = []
  walk(d.def.fields, null, 0, [], (f) => { out.push(f) })
  return out
}

/** A free field name in a list: "price", "price2", "price3" … */
export function uniqueName(list: readonly Json[], base: string): string {
  const b = base || 'field'
  const taken = new Set(list.map((f) => f.name))
  if (!taken.has(b)) return b
  let n = 2
  while (taken.has(`${b}${n}`)) n++
  return `${b}${n}`
}

/**
 * TES-758: the name a field's title gives it while the name follows the title (a field not saved yet whose name was not
 * typed by hand): the title in camelCase, made free among the other fields of its list ("tags" is taken: "tags2"), so a
 * new title never gives a field the name of another one. `self`: the field's key (it may keep its own name).
 */
export function nameFromTitle(list: readonly Json[], self: string, title: string): string | undefined {
  const base = camelName(title)
  return base ? uniqueName(list.filter((f) => f._k !== self), base) : undefined
}

/**
 * TES-758: how many changes the save review will list for the draft: the same rules (./diff-type.ts) on the type as
 * written. One field with a new title and a new rule is two changes there and here. Built-in fields that a type option
 * adds (the featured image, a corrections log, a page tree, included groups) are listed by the review on their own.
 */
export function changeCount(saved: Json | null, now: Json): number {
  if (!saved) return 0
  const typed = (t: Json) => ({ ...t, fields: Array.isArray(t.fields) ? t.fields : [] }) as unknown as TypeDef
  return diffType(typed(saved), typed(now), [], { featuredImageField: (t) => featuredFieldOf(t as unknown as Json), correctionsField: (t) => correctionsLogOf(t as unknown as Json) }).length
}

/** The featured image's field, by the server's own resolution (./featured.ts). */
const featuredFieldOf = (t: Json): string | null => featuredImageField({ type: 'document', ...t } as unknown as TypeDef)

const change = (d: Draft, fn: (next: Draft) => void): Draft => { const next = clone(d); fn(next); return next }

/** A new field of a palette kind for a list (a free name from the kind's title; a slug follows the list's title field). */
export function newField(kind: PaletteItem, list: readonly Json[], ctx: BuilderContext, title = kind.title): DraftField {
  const def = kind.make(ctx)
  if (kind.id === 'slug') {
    const source = list.find((f) => f.type === 'string' && f.name === 'title') ?? list.find((f) => f.type === 'string')
    if (source) def.options = { source: source.name }
  }
  const name = uniqueName(list, camelName(title) || kind.id.replace(/[^a-zA-Z0-9]/g, ''))
  return keyed({ name, title: name === camelName(title) ? title : `${title} ${name.replace(/^\D+/, '')}`.trim(), ...def }, false)
}

/** Add a field to a list (owner null: the type) at an index (default: the end). */
export function addField(d: Draft, owner: string | null, field: DraftField, index?: number): Draft {
  return change(d, (next) => {
    const list = fieldsOf(next, owner)
    if (!list) return
    list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, clone(field))
  })
}

/**
 * TES-866: add a field of a palette kind to the type itself, on the kind's own tab. The tab is found by its title or
 * made; a type without tabs first gets a Content tab with its fields, so the editor still opens on them.
 */
export function addOnTab(d: Draft, field: DraftField, title: string): Draft {
  const has = () => (d.def.groups ?? []).find((g) => g.name === camelName(title) || g.title === title)?.name
  if (!d.def.groups?.length) {
    d = addSection(d, 'groups', 'Content')
    const content = d.def.groups![0].name
    d = change(d, (next) => { for (const f of next.def.fields) if (!fieldGroups(f).length) f.group = content })
  }
  if (!has()) d = addSection(d, 'groups', title)
  return addField(d, null, { ...field, group: has() } as DraftField)
}

/** Change a field (a patch; a key set to undefined is removed). */
export function updateField(d: Draft, key: string, patch: Json): Draft {
  return change(d, (next) => {
    const f = findField(next, key)
    if (!f) return
    for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete f.node[k]; else f.node[k] = v }
  })
}

/** Replace a field's stored JSON (the Advanced editor); its editor keys and identity stay. */
export function replaceField(d: Draft, key: string, json: Json): Draft {
  return change(d, (next) => {
    const f = findField(next, key)
    if (!f) return
    const fresh = keyed(json, false)
    f.list[f.index] = { ...fresh, _k: f.node._k, ...(f.node._saved ? { _saved: f.node._saved } : {}), ...(f.node._ai ? { _ai: true } : {}) }
  })
}

/**
 * What only shows a removed top-level field goes with it: its places in the editor layout, the preview and the orderings.
 * What decides when or whether a document is published (dates, embargo) or builds a value (a slug's source) stays, so the
 * schema check names it and a person decides.
 */
export function dropFieldFromType(t: Json, name: string): void {
  const inside = (s: unknown) => typeof s === 'string' && (s === name || s.startsWith(`${name}.`) || s.startsWith(`${name}[`))
  if (isObj(t.editor)) dropFromLayout(t.editor, name)
  if (isObj(t.preview) && isObj(t.preview.select)) {
    for (const [k, v] of Object.entries(t.preview.select)) if (inside(v)) delete t.preview.select[k]
    if (!Object.keys(t.preview.select).length) delete t.preview
  }
  if (Array.isArray(t.orderings)) {
    t.orderings = t.orderings.map((o: unknown) => (isObj(o) && Array.isArray(o.by) ? { ...o, by: o.by.filter((b: unknown) => !isObj(b) || !inside(b.field)) } : o))
      .filter((o: unknown) => !isObj(o) || !Array.isArray(o.by) || o.by.length > 0)
    if (!(t.orderings as unknown[]).length) delete t.orderings
  }
}

export function removeField(d: Draft, key: string): Draft {
  return change(d, (next) => {
    const f = findField(next, key)
    if (!f) return
    f.list.splice(f.index, 1)
    if (f.list === next.def.fields) dropFieldFromType(next.def as Json, String(f.node.name ?? ''))
  })
}

/** Move a field inside its list. */
export function reorderField(d: Draft, key: string, toIndex: number): Draft {
  return change(d, (next) => {
    const f = findField(next, key)
    if (!f) return
    const [x] = f.list.splice(f.index, 1)
    f.list.splice(Math.max(0, Math.min(toIndex, f.list.length)), 0, x)
  })
}

/** The keys of a field and of everything inside it. */
function keysInside(n: DraftField, into = new Set<string>()): Set<string> {
  into.add(n._k)
  for (const c of n.fields ?? []) keysInside(c, into)
  for (const m of n.of ?? []) keysInside(m, into)
  return into
}

/** Where a field may move: the type itself and every group or list item that is not the field or inside it. */
export function moveTargets(d: Draft, key: string): { owner: string | null; title: string }[] {
  const self = findField(d, key)
  if (!self) return []
  const inside = keysInside(self.node)
  const out: { owner: string | null; title: string }[] = self.owner ? [{ owner: null, title: 'Top level' }] : []
  for (const f of allFields(d)) {
    if (inside.has(f.node._k)) continue
    const label = f.path.map(titleFromName).join(' › ')
    if (Array.isArray(f.node.fields) && f.node._k !== self.owner?._k) out.push({ owner: f.node._k, title: label })
    for (const m of f.node.of ?? []) if (Array.isArray(m.fields) && m._k !== self.owner?._k) out.push({ owner: m._k, title: `${label} › ${String(m.title ?? m.name ?? 'Item')}` })
  }
  return out
}

/** May the field go into this list? Not into itself or anything inside it; the list must exist. */
export function canMoveTo(d: Draft, key: string, owner: string | null): boolean {
  const self = findField(d, key)
  if (!self || !fieldsOf(d, owner)) return false
  return owner === null || !keysInside(self.node).has(owner)
}

/**
 * Move a field to a place in a list (owner null: the type; index: where it ends up, default the end). Inside its own
 * list this is a reorder. In another list the field is no longer "saved" (its values stay where they were), gets a
 * free name there and leaves its tab and fieldset.
 */
export function moveFieldTo(d: Draft, key: string, owner: string | null, index?: number): Draft {
  if (!canMoveTo(d, key, owner)) return d
  return change(d, (next) => {
    const f = findField(next, key)!
    const list = fieldsOf(next, owner)!
    if (list === f.list) {
      const to = Math.max(0, Math.min(index ?? list.length - 1, list.length - 1))
      const [x] = list.splice(f.index, 1)
      list.splice(to, 0, x)
      return
    }
    const [x] = f.list.splice(f.index, 1)
    const forget = (n: DraftField) => { delete n._saved; for (const c of n.fields ?? []) forget(c); for (const m of n.of ?? []) forget(m) }
    forget(x)
    x.name = uniqueName(list, String(x.name ?? 'field'))
    delete x.group; delete x.fieldset
    list.splice(index === undefined ? list.length : Math.max(0, Math.min(index, list.length)), 0, x)
  })
}

/** Move a field into another list (nest or un-nest), at the end. */
export const moveField = (d: Draft, key: string, owner: string | null): Draft => moveFieldTo(d, key, owner)

/** The list a field is in (owner null: the type) and its place there. */
export function placeOf(d: Draft, key: string): { owner: string | null; index: number } | null {
  const f = findField(d, key)
  return f ? { owner: f.owner?._k ?? null, index: f.index } : null
}

/** The field that holds a list: the group itself, or the list whose item it is. */
function holderOf(d: Draft, owner: string): Found | null {
  return allFields(d).find((f) => f.node._k === owner || (f.node.of ?? []).some((m) => m._k === owner)) ?? null
}

/** Where "move out" puts a field: the list that holds its group, right after the group. Null at the top level. */
export function outTarget(d: Draft, key: string): { owner: string | null; index: number; title: string } | null {
  const f = findField(d, key)
  if (!f?.owner) return null
  const holder = holderOf(d, f.owner._k)
  if (!holder) return null
  return { owner: holder.owner?._k ?? null, index: holder.index + 1, title: holder.owner ? holder.path.slice(0, -1).map(titleFromName).join(' › ') : 'the top level' }
}

/** Where "move in" puts a field: the nearest group or list above it in the same list (else the nearest below), at its end. */
export function inTarget(d: Draft, key: string): { owner: string; title: string } | null {
  const f = findField(d, key)
  if (!f) return null
  const listOwner = (n: DraftField): string | null => (Array.isArray(n.fields) && n.type === 'object' ? n._k : (n.of ?? []).filter((m) => Array.isArray(m.fields)).length === 1 ? (n.of ?? []).find((m) => Array.isArray(m.fields))!._k : null)
  const order = [...f.list.slice(0, f.index).reverse(), ...f.list.slice(f.index + 1)]
  for (const n of order) { const o = listOwner(n); if (o) return { owner: o, title: String(n.title || titleFromName(String(n.name ?? n.type))) } }
  return null
}

/** Keyboard and menu: out of its group, to right after it. */
export function moveOut(d: Draft, key: string): Draft {
  const t = outTarget(d, key)
  return t ? moveFieldTo(d, key, t.owner, t.index) : d
}

/** Keyboard and menu: into the nearest group or list next to it. */
export function moveInto(d: Draft, key: string): Draft {
  const t = inTarget(d, key)
  return t ? moveFieldTo(d, key, t.owner) : d
}

/** A copy of a field right after it. */
export function duplicateField(d: Draft, key: string): Draft {
  return change(d, (next) => {
    const f = findField(next, key)
    if (!f) return
    const copy = keyed(strip(f.node), false)
    copy.name = uniqueName(f.list, `${String(f.node.name ?? 'field')}Copy`)
    if (typeof copy.title === 'string') copy.title = `${copy.title} copy`
    f.list.splice(f.index + 1, 0, copy)
  })
}

/** Change type-level keys (title, description, icon …). */
export function updateType(d: Draft, patch: Json): Draft {
  return change(d, (next) => { for (const [k, v] of Object.entries(patch)) { if (v === undefined) delete (next.def as Json)[k]; else (next.def as Json)[k] = v } })
}

export type Section = 'groups' | 'fieldsets'

/** Add a tab (group) or a fieldset to the type. */
export function addSection(d: Draft, kind: Section, title: string): Draft {
  return change(d, (next) => {
    const list = (next.def[kind] ?? []) as { name: string; title: string }[]
    const name = uniqueName(list, camelName(title) || (kind === 'groups' ? 'tab' : 'section'))
    next.def[kind] = [...list, kind === 'fieldsets' ? { name, title, collapsible: true } : { name, title }] as never
  })
}

/** Rename a tab or fieldset (its title; the name stays, so fields keep pointing at it). */
export function updateSection(d: Draft, kind: Section, name: string, patch: Json): Draft {
  return change(d, (next) => { const s = ((next.def[kind] ?? []) as Json[]).find((x) => x.name === name); if (s) Object.assign(s, patch) })
}

/** Remove a tab or fieldset; its fields stay in the type, outside of it. */
export function removeSection(d: Draft, kind: Section, name: string): Draft {
  return change(d, (next) => {
    next.def[kind] = ((next.def[kind] ?? []) as { name: string }[]).filter((x) => x.name !== name) as never
    for (const f of next.def.fields) {
      if (kind === 'groups') { if (inGroup(f, name)) setGroups(f, fieldGroups(f).filter((g) => g !== name)) } // TES-859: its other tabs stay
      else if (f.fieldset === name) delete f.fieldset
    }
  })
}

/** TES-859: `group` for a list of tab names: none, one name, or the list. */
export const groupValue = (names: readonly string[]): string | string[] | undefined => {
  const list = [...new Set(names.filter(Boolean))]
  return list.length > 1 ? list : list[0]
}
const setGroups = (f: Json, names: readonly string[]) => { const v = groupValue(names); if (v === undefined) delete f.group; else f.group = v }

/**
 * TES-859: a field's `group` after it is moved from tab `from` to tab `to` (dragged, or moved with the keyboard): the
 * tab it left is replaced by the new one and its other tabs stay. To no tab (`to` undefined): no tab at all (shown on
 * All fields only).
 */
export function movedGroups(f: Json, from: string | undefined, to: string | undefined): string | string[] | undefined {
  if (!to) return undefined
  const list = fieldGroups(f)
  const i = from ? list.indexOf(from) : -1
  return groupValue(i >= 0 ? list.map((g, n) => (n === i ? to : g)) : [to, ...list])
}

/** TES-859: the tab a top-level field is listed under in the builder: the first of its tabs that the type declares. */
export const primaryTab = (t: Pick<DraftType, 'groups'>, f: Json | undefined): string | undefined => fieldGroups(f).find((g) => (t.groups ?? []).some((x) => x.name === g))

/** TES-858: why a top-level field is private, in words (its own setting, a private tab or fieldset), or null. */
export function privateReason(t: Pick<DraftType, 'groups' | 'fieldsets'>, f: Json): string | null {
  const tab = (t.groups ?? []).find((g) => g.visibility === 'private' && inGroup(f, g.name))
  if (tab) return `Its tab "${tab.title || tab.name}" is private`
  const set = (t.fieldsets ?? []).find((s) => s.visibility === 'private' && f.fieldset === s.name)
  if (set) return `Its fieldset "${set.title || set.name}" is private`
  return f.visibility === 'private' ? 'Private' : null
}

// ------------------------------------------------------------------------------------------------ rules in plain words

type RuleJson = Json
const plainRule = (r: unknown): r is RuleJson => isObj(r) && !('expr' in r) && !('plugin' in r) && r.level !== 'warning'

/** The field's first plain rule object (required, min, max, length, regex, unique, integer), or {}. */
export function ruleOf(f: Json): RuleJson {
  const v = f.validation
  if (Array.isArray(v)) return v.find(plainRule) ?? {}
  return plainRule(v) ? v : {}
}

/** The `validation` value with one rule key set (undefined, false or '' removes it); other rules are kept. */
export function withRule(f: Json, key: string, value: unknown): unknown {
  const next: RuleJson = { ...ruleOf(f) }
  if (value === undefined || value === false || value === '' || value === null) delete next[key]; else next[key] = value
  const empty = !Object.keys(next).length
  const v = f.validation
  if (Array.isArray(v)) {
    const i = v.findIndex(plainRule)
    const rest = v.filter((_, n) => n !== i)
    const out = empty ? rest : i < 0 ? [...v, next] : v.map((r, n) => (n === i ? next : r))
    return out.length ? out : undefined
  }
  if (isObj(v) && !plainRule(v)) return empty ? v : [v, next]
  return empty ? undefined : next
}

/** Required at the error level, by the rule the save review and publishing use (./rules.ts, TES-750). */
export const isRequired = (f: Json): boolean => requiredRule(f as Pick<FieldDef, 'validation'>)

/** TES-517 C8: `hidden`, `readOnly` or a `required` rule is a condition (not just true). */
export const isConditional = (f: Json): boolean => isObj(f.hidden) || isObj(f.readOnly) || isObj(ruleOf(f).required)

/** The options of a select or multi-select as text lines ("value" or "value | Title"). */
export function optionLines(f: Json): string[] {
  return (listOf(f) ?? []).map((o) => (isObj(o) ? (o.title && o.title !== o.value ? `${String(o.value)} | ${String(o.title)}` : String(o.value)) : String(o)))
}

/** Text lines back to `options.list` (plain values, or { value, title } when a line has " | "). */
export function linesToOptions(lines: string[]): unknown[] {
  return lines.map((l) => l.trim()).filter(Boolean).map((l) => {
    const at = l.indexOf('|')
    if (at < 0) return l
    const value = l.slice(0, at).trim(), title = l.slice(at + 1).trim()
    return title && value ? { value, title } : value || title
  })
}

/** TES-517 C8: the simple "hide when" rule of a field, when its `hidden` condition is one rule (not all / any / not). */
export function simpleCondition(f: Json): { field: string; op: string; value?: unknown } | null {
  const c = f.hidden
  return isObj(c) && typeof c.field === 'string' && typeof c.op === 'string' ? { field: c.field, op: c.op, ...('value' in c ? { value: c.value } : {}) } : null
}

/** Operators the settings panel offers, in plain words. */
export const CONDITION_WORDS: { op: string; title: string; value: boolean }[] = [
  { op: '==', title: 'is', value: true }, { op: '!=', title: 'is not', value: true }, { op: 'notEmpty', title: 'has a value', value: false }, { op: 'empty', title: 'is empty', value: false },
  { op: 'contains', title: 'contains', value: true }, { op: '>', title: 'is more than', value: true }, { op: '<', title: 'is less than', value: true },
]

/** A condition value typed as text: true / false and numbers become their JSON values. */
export function conditionValue(text: string): unknown {
  const t = text.trim()
  if (t === 'true') return true
  if (t === 'false') return false
  if (t !== '' && !Number.isNaN(Number(t))) return Number(t)
  return text
}

// ------------------------------------------------------------------------------------------------ problems

export interface DraftIssue { /** The field's key, or null for the type itself. */ key: string | null; path: string; message: string }

const RESERVED_TOP = new Set(['_id', '_type', '_rev'])

/** What stops the draft from being saved, in plain words (the server checks again). */
export function draftIssues(d: Draft, ctx: BuilderContext, opts: { existingTypes?: readonly string[] } = {}): DraftIssue[] {
  const out: DraftIssue[] = []
  const t = d.def
  if (!t.name) out.push({ key: null, path: 'name', message: 'Give the type a name' })
  else if (!TYPE_NAME_RE.test(t.name)) out.push({ key: null, path: 'name', message: 'The type name uses letters and digits in camelCase, starting with a lowercase letter (e.g. meetingNote)' })
  else if (d.isNew && opts.existingTypes?.includes(t.name)) out.push({ key: null, path: 'name', message: `A type named "${t.name}" already exists` })
  if (d.isNew && !String(t.title ?? '').trim()) out.push({ key: null, path: 'title', message: 'Give the type a title' })
  for (const kind of ['groups', 'fieldsets'] as const) {
    const seen = new Set<string>()
    for (const s of (t[kind] ?? []) as { name: string; title: string }[]) {
      if (!String(s.title ?? '').trim()) out.push({ key: null, path: kind, message: `A ${kind === 'groups' ? 'tab' : 'fieldset'} needs a title` })
      if (seen.has(s.name)) out.push({ key: null, path: kind, message: `Two ${kind === 'groups' ? 'tabs' : 'fieldsets'} are named "${s.name}"` })
      seen.add(s.name)
    }
  }
  const docTypes = new Set([...ctx.documentTypes.map((x) => x.name), ...ctx.taxonomies.map((x) => x.name), t.name])
  const checkList = (list: DraftField[], where: string, top: boolean) => {
    const seen = new Set<string>()
    const names = new Set(list.map((f) => f.name))
    for (const f of list) {
      const label = String(f.title || f.name || 'A field')
      const at = where ? `${where}.${String(f.name ?? '')}` : String(f.name ?? '')
      const say = (message: string) => out.push({ key: f._k, path: at, message })
      const name = String(f.name ?? '')
      if (!name) say(`${label} needs a name`)
      else if (!FIELD_NAME_RE.test(name)) say(`The name "${name}" may use letters, digits and "_", starting with a letter`)
      else if (seen.has(name)) say(`Two fields are named "${name}". Names are unique in a list`)
      else if (top && RESERVED_TOP.has(name)) say(`"${name}" is a system field`)
      seen.add(name)
      const kind = kindOf(f, ctx)
      if (kind === 'select' || kind === 'multiSelect') { if (!(listOf(f) ?? []).length) say(`${label} needs at least one option`) }
      const refs = f.type === 'reference' ? [f as Json] : f.type === 'array' ? memberTypes(f).filter((m) => m.type === 'reference') : []
      for (const r of refs) {
        const to = refTargets(r)
        if (!to.length) say(`${label} needs at least one type to point at`)
        for (const x of to) if (!docTypes.has(x)) say(`${label} points at "${x}", which is not a document type of this schema`)
      }
      if (isObj(f.inverse) && !FIELD_NAME_RE.test(String(f.inverse.name ?? ''))) say(`${label}: the name on the other side may use letters, digits and "_", starting with a letter`)
      if (f.type === 'array' && !memberTypes(f).length) say(`${label} is a list without an item type`)
      // TES-482 (N2): rollups and formulas are top-level fields of document types; the server checks the rest.
      if (f.type === 'rollup' || f.type === 'formula') {
        const o = isObj(f.options) ? f.options : {}
        if (!top || t.type !== 'document') say(`${label} is computed for a document: it belongs to the fields of a document type, not inside a group or list`)
        if (f.type === 'rollup' && !(typeof o.relation === 'string' && o.relation)) say(`${label} needs a relation: the reference field or relation whose documents it reads`)
        if (f.type === 'rollup' && !(typeof o.calc === 'string' && o.calc)) say(`${label} needs a calculation`)
        if (f.type === 'formula' && !(typeof o.expression === 'string' && o.expression.trim())) say(`${label} needs an expression`)
        if (f.type === 'formula' && !['string', 'number', 'boolean', 'date'].includes(String(o.returns))) say(`${label} needs what it returns: text, a number, yes or no, or a date`)
      }
      if (f.type === 'slug' && isObj(f.options) && typeof f.options.source === 'string' && !names.has(f.options.source)) say(`${label} is made from "${f.options.source}", which is not a field here`)
      const rule = ruleOf(f)
      if (typeof rule.min === 'number' && typeof rule.max === 'number' && rule.min > rule.max) say(`${label}: the minimum is larger than the maximum`)
      if (typeof rule.regex === 'string') { try { new RegExp(rule.regex) } catch { say(`${label}: the pattern is not a valid regular expression`) } }
      const cond = simpleCondition(f)
      if (cond && !cond.field.startsWith('/') && !cond.field.startsWith('^') && !names.has(cond.field.split('.')[0])) say(`${label} is hidden depending on "${cond.field}", which is not a field here`)
      if (cond && cond.field === name) say(`${label} cannot depend on itself`)
      if (top) {
        for (const g of fieldGroups(f)) if (!((t.groups ?? []) as { name: string }[]).some((x) => x.name === g)) say(`${label} is in the tab "${g}", which does not exist`) // TES-859: every tab it is on
        // TES-858: a field cannot be more public than its tab or fieldset.
        if (f.visibility === 'public' && t.type === 'document' && privateReason(t as DraftType, { ...f, visibility: undefined })) say(`${label} is public, but ${privateReason(t as DraftType, { ...f, visibility: undefined })!.toLowerCase()}: remove its own setting`)
        if (f.visibility === 'private' && t.type !== 'document') say(`${label}: only fields of document types can be private`)
        if (f.visibility === 'private' && f.type === 'slug') say(`${label}: a slug cannot be private (URLs are public)`)
        if (typeof f.fieldset === 'string' && !((t.fieldsets ?? []) as { name: string }[]).some((g) => g.name === f.fieldset)) say(`${label} is in the fieldset "${f.fieldset}", which does not exist`)
      }
      if (f.type === 'object' && Array.isArray(f.fields)) { if (!f.fields.length) say(`${label} is a group without fields. Add one, or remove the group`); checkList(f.fields, at, false) }
      for (const m of f.of ?? []) if (Array.isArray(m.fields)) { if (!m.fields.length) say(`${label}: the item has no fields yet`); checkList(m.fields, `${at}[]`, false) }
    }
  }
  checkList(t.fields, '', true)
  const included = includesOf(t).flatMap((e) => (ctx.groupFields?.[e.type] ?? []).map((f) => ({ ...f, from: e.type })))
  if (!t.fields.length && !t.taxonomy && !included.length) out.push({ key: null, path: 'fields', message: 'Add at least one field' })
  out.push(...optionIssues(d, ctx, included))
  return out
}

/** Names the server adds itself or keeps on every document: never "missing" for a preview or a sort option. */
const BUILT_IN_NAMES = new Set(['featuredImage', 'parent', 'order', 'icon', 'cover', 'title', 'slug', 'code', 'description'])
const PLAIN_PATH = /^[a-zA-Z][a-zA-Z0-9_]*(\.[a-zA-Z][a-zA-Z0-9_]*)*$/

/** Problems in the type's own options: what they point at must exist and be the right kind of field. */
function optionIssues(d: Draft, ctx: BuilderContext, included: { name: string; from: string }[]): DraftIssue[] {
  const out: DraftIssue[] = []
  const t = d.def as Json
  const say = (path: string, message: string) => out.push({ key: null, path, message })
  const own = new Map(d.def.fields.map((f) => [String(f.name), f]))
  const known = (path: string) => { const head = path.split('.')[0]; return own.has(head) || included.some((f) => f.name === head) || BUILT_IN_NAMES.has(head) }
  const pv = previewOf(t)
  for (const [k, word] of [['title', 'title'], ['subtitle', 'second line'], ['media', 'image']] as const) {
    const v = pv[k]
    if (v && PLAIN_PATH.test(v) && !known(v)) say('preview', `In lists, the ${word} comes from "${v}", which is not a field of this type`)
  }
  for (const o of orderingsOf(t)) {
    if (!o.title.trim()) say('orderings', 'A sort option needs a title')
    if (!o.field) say('orderings', `The sort option "${o.title || o.name}" needs a field to sort by`)
    else if (PLAIN_PATH.test(o.field) && !known(o.field)) say('orderings', `The sort option "${o.title || o.name}" sorts by "${o.field}", which is not a field of this type`)
  }
  const dates = datesOf(t)
  for (const [k, kinds, word] of [['published', ['date', 'datetime'], 'a date or a date and time'], ['updated', ['datetime'], 'a date and time']] as const) {
    const name = dates[k]
    if (!name) continue
    const f = own.get(name)
    if (!f) say('options', `The ${k === 'published' ? 'publish' : 'last update'} date is kept in "${name}", which is not a field of this type`)
    else if (!(kinds as readonly string[]).includes(f.type)) say('options', `The ${k === 'published' ? 'publish' : 'last update'} date needs ${word} field; "${name}" is not one`)
    else if (f.localized === true) say('options', `The ${k === 'published' ? 'publish' : 'last update'} date cannot be a field with a value per language ("${name}")`)
  }
  if (dates.published && dates.published === dates.updated) say('options', 'The publish date and the last update date need two different fields')
  if (dates.planned && (dates.planned === dates.published || dates.planned === dates.updated)) say('options', 'The planned date needs its own field (not the publish date or the last update date)')
  // TES-559: the embargo field.
  const embargo = embargoOf(t)
  if (embargo) {
    const f = own.get(embargo)
    if (!f) say('options', `The embargo is read from "${embargo}", which is not a field of this type`)
    else if (f.type !== 'datetime') say('options', `The embargo needs a date and time field; "${embargo}" is not one`)
    else if (f.localized === true) say('options', `The embargo cannot be a field with a value per language ("${embargo}")`)
    else if (embargo === dates.updated) say('options', 'The embargo needs its own field (not the last update date, which every publish sets)')
  }
  const fi = featuredOf(t)
  if (fi.choice === 'builtin') { if (own.has('featuredImage')) say('featuredImage', 'The built-in featured image is a field named "featuredImage", which this type already has. Pick that field as the featured image instead') }
  else if (fi.choice !== 'none') {
    const f = own.get(fi.choice)
    if (!f) say('featuredImage', `The featured image is "${fi.choice}", which is not a field of this type`)
    else if (f.type !== 'image') say('featuredImage', `The featured image must be an image field; "${fi.choice}" is not one`)
    else if (f.localized === true) say('featuredImage', `The featured image cannot be a field with a value per language ("${fi.choice}")`)
  }
  // TES-688: the authorship field (options.byline), with the server's own check.
  for (const i of checkBylineOption(t as unknown as TypeDef, 'type')) say('options', `Authors: ${i.message}`)
  const log = correctionsLogOf(t) // TES-567
  if (log && own.has(log)) say('options', `The corrections log is a built-in field named "${log}", which this type already has; rename your field or turn the log off`)
  const traits = typeTraits(t)
  if (traits.tree) for (const n of ['parent', 'order']) if (own.has(n)) say('tree', `Pages that nest keep their place in a built-in field named "${n}"; rename your field`)
  if (traits.pages) for (const n of ['icon', 'cover'] as const) if (isObj(t.editor) && t.editor[n] === true && own.has(n)) say('editor', `The page ${n} is a built-in field named "${n}"; rename your field or turn the option off`)
  for (const m of layoutProblems(t)) say('editor', `Editor layout: ${m}`)
  if (t.translationSync === true && t.i18n !== 'document') say('i18n', 'Keeping copied fields in sync needs one document per language')
  const seen = new Map<string, string>()
  for (const e of includesOf(t)) {
    const fields = ctx.groupFields?.[e.type]
    if (!fields) { say('include', `The included group "${e.type}" is not a reusable group of this schema`); continue }
    for (const g of fieldGroups(e)) if (!((d.def.groups ?? []) as { name: string }[]).some((x) => x.name === g)) say('include', `The fields of ${e.type} go to the tab "${g}", which does not exist`)
    if (e.fieldset && !((d.def.fieldsets ?? []) as { name: string }[]).some((g) => g.name === e.fieldset)) say('include', `The fields of ${e.type} go to the fieldset "${e.fieldset}", which does not exist`)
    for (const f of fields) {
      if (own.has(f.name)) say('include', `The included group ${e.type} brings a field named "${f.name}", which this type already has. Rename one of them`)
      else if (seen.has(f.name)) say('include', `The included groups ${seen.get(f.name)} and ${e.type} both bring a field named "${f.name}"`)
      else seen.set(f.name, e.type)
    }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ undo

export interface History<T> { past: T[]; present: T; future: T[] }
const HISTORY_LIMIT = 100
export const historyOf = <T>(present: T): History<T> => ({ past: [], present, future: [] })
/** A new present; the old one can be undone. `merge`: replace the present without a new undo step (typing in one input). */
export function historyPush<T>(h: History<T>, present: T, merge = false): History<T> {
  if (present === h.present) return h
  return merge ? { ...h, present, future: [] } : { past: [...h.past, h.present].slice(-HISTORY_LIMIT), present, future: [] }
}
export const historyUndo = <T>(h: History<T>): History<T> => (h.past.length ? { past: h.past.slice(0, -1), present: h.past[h.past.length - 1], future: [h.present, ...h.future] } : h)
export const historyRedo = <T>(h: History<T>): History<T> => (h.future.length ? { past: [...h.past, h.present], present: h.future[0], future: h.future.slice(1) } : h)

// ------------------------------------------------------------------------------------------------ renames and removals

const memberLabel = (m: Json): string => String(m.name ?? m.type)

/** Every saved field with its `rename_field` path ("seo.title", "steps[step].title") and where it is in the draft. */
function savedFields(d: Draft): { path: string; node: DraftField; list: DraftField[]; top: boolean }[] {
  const out: { path: string; node: DraftField; list: DraftField[]; top: boolean }[] = []
  const walkList = (list: DraftField[], prefix: string, top: boolean) => {
    for (const node of list) {
      if (!node._saved) continue
      const path = `${prefix}${node._saved}`
      out.push({ path, node, list, top })
      if (Array.isArray(node.fields)) walkList(node.fields, `${path}.`, false)
      for (const m of node.of ?? []) if (Array.isArray(m.fields)) walkList(m.fields, `${path}[${memberLabel(m)}].`, false)
    }
  }
  walkList(d.def.fields, '', true)
  return out
}

/**
 * The path `rename_field` takes for a saved field: its name at the top level, "seo.title" inside a group,
 * "steps[step].title" inside a list item. Null for a field that is not saved yet (it is renamed by typing).
 */
export function renamePath(d: Draft, key: string): string | null {
  return savedFields(d).find((f) => f.node._k === key)?.path ?? null
}

const renameIn = (s: string, from: string, to: string) => (s === from ? to : s.startsWith(`${from}.`) || s.startsWith(`${from}[`) ? to + s.slice(from.length) : s)
function renameInCondition(c: unknown, from: string, to: string): void {
  if (Array.isArray(c)) { for (const x of c) renameInCondition(x, from, to); return }
  if (!isObj(c)) return
  if (typeof c.field === 'string') c.field = renameIn(c.field, from, to)
  renameInCondition(c.all, from, to)
  renameInCondition(c.any, from, to)
  renameInCondition(c.not, from, to)
}

/**
 * After `rename_field` moved a saved field: the draft follows. `from` is the field's rename path (a name at the top
 * level), `to` the new name. What points at the field by name follows it, as on the server: a sibling slug's source,
 * sibling conditions, and for the type the preview, orderings, featured image, publishing dates and page options.
 */
export function applyRename(d: Draft, from: string, to: string): Draft {
  return change(d, (next) => {
    const hit = savedFields(next).find((f) => f.path === from)
    if (!hit) return
    const old = String(hit.node._saved)
    hit.node._saved = to; hit.node.name = to
    for (const f of hit.list) {
      if (isObj(f.options) && f.options.source === old) f.options.source = to
      renameInCondition(f.hidden, old, to)
      renameInCondition(f.readOnly, old, to)
      for (const r of Array.isArray(f.validation) ? f.validation : [f.validation]) if (isObj(r)) renameInCondition(r.required, old, to)
    }
    const t = next.def as Json
    if (!from.includes('[')) {
      const target = from.slice(0, from.length - old.length) + to
      if (isObj(t.preview) && isObj(t.preview.select)) for (const [k, v] of Object.entries(t.preview.select)) if (typeof v === 'string') t.preview.select[k] = renameIn(v, from, target)
      for (const o of Array.isArray(t.orderings) ? t.orderings.filter(isObj) : []) for (const b of Array.isArray(o.by) ? o.by.filter(isObj) : []) if (typeof b.field === 'string') b.field = renameIn(b.field, from, target)
    }
    if (!hit.top) return
    if (t.featuredImage === old) t.featuredImage = to
    else if (isObj(t.featuredImage) && t.featuredImage.field === old) t.featuredImage.field = to
    if (isObj(t.options) && isObj(t.options.dates)) for (const k of Object.keys(t.options.dates)) if (t.options.dates[k] === old) t.options.dates[k] = to
    if (isObj(t.options) && t.options.byline === old) t.options.byline = to // TES-569
    if (isObj(t.options) && t.options.embargo === old) t.options.embargo = to // TES-559
    if (isObj(t.editor)) {
      if (t.editor.title === old) t.editor.title = to
      if (t.editor.body === old) t.editor.body = to
      if (Array.isArray(t.editor.properties)) t.editor.properties = t.editor.properties.map((x) => (x === old ? to : x))
      renameInLayout(t.editor, old, to)
    }
  })
}

/** Saved top-level fields that the draft no longer has (they would be removed from the schema on save). */
export function removedSaved(d: Draft, saved: Json | undefined): string[] {
  const now = new Set(d.def.fields.map((f) => f._saved).filter(Boolean))
  return (Array.isArray(saved?.fields) ? saved.fields : []).filter(isObj).map((f) => String(f.name)).filter((n) => !now.has(n))
}

// ------------------------------------------------------------------------------------------------ type options in plain words

/** What a type is, for the options that apply to it. */
export function typeTraits(t: Json): { document: boolean; taxonomy: boolean; form: boolean; singleton: boolean; tree: boolean; pages: boolean } {
  const document = t.type !== 'object'
  return { document, taxonomy: document && isObj(t.taxonomy), form: document && isObj(t.form), singleton: document && !!t.singleton, tree: document && isObj(t.tree), pages: document && isObj(t.editor) && t.editor.mode === 'document' }
}

export interface FieldChoice { name: string; title: string; type: string; localized: boolean }

/** The type's own top-level fields that hold a value, for the pickers of its options (preview, dates, featured image). */
export function fieldChoices(d: Draft, types?: readonly string[]): FieldChoice[] {
  return d.def.fields.filter((f) => typeof f.name === 'string' && f.name && f.type !== 'message' && f.type !== 'inverse' && f.type !== 'rollup' && f.type !== 'formula' && (!types || types.includes(f.type)))
    .map((f) => ({ name: String(f.name), title: String(f.title || titleFromName(String(f.name))), type: f.type, localized: f.localized === true }))
}

const cleaned = (o: Json): Json | undefined => { const out = Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)); return Object.keys(out).length ? out : undefined }

/** What lists show for a document: `preview.select.title | subtitle | media`. Without a title there is no preview. */
export function previewPatch(t: Json, key: 'title' | 'subtitle' | 'media', field: string | undefined): Json {
  const select: Json = { ...(isObj(t.preview) && isObj(t.preview.select) ? t.preview.select : {}) }
  if (field) select[key] = field; else delete select[key]
  if (!select.title) return { preview: undefined }
  return { preview: { ...(isObj(t.preview) ? t.preview : {}), select } }
}
export const previewOf = (t: Json): { title?: string; subtitle?: string; media?: string } => {
  const s = isObj(t.preview) && isObj(t.preview.select) ? t.preview.select : {}
  const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)
  return { title: str(s.title), subtitle: str(s.subtitle), media: str(s.media) }
}

export interface OrderingDraft { name: string; title: string; field: string; direction: 'asc' | 'desc'; /** More than one sort key: shown, edited as JSON. */ extra: number }

/** The sort options editors can pick in a list, in the builder's simple shape (the first sort key of each). */
export function orderingsOf(t: Json): OrderingDraft[] {
  return (Array.isArray(t.orderings) ? t.orderings.filter(isObj) : []).map((o) => {
    const by = Array.isArray(o.by) ? o.by.filter(isObj) : []
    return { name: String(o.name ?? ''), title: String(o.title ?? o.name ?? ''), field: String(by[0]?.field ?? ''), direction: by[0]?.direction === 'desc' ? 'desc' : 'asc', extra: Math.max(0, by.length - 1) }
  })
}

/** Add, change (by name) or remove (patch null) a sort option. Further sort keys of an ordering are kept. */
export function orderingPatch(t: Json, name: string | null, patch: { title?: string; field?: string; direction?: 'asc' | 'desc' } | null): Json {
  const list = (Array.isArray(t.orderings) ? t.orderings.filter(isObj) : []).map((o) => ({ ...o }))
  if (name === null) {
    if (!patch?.field) return {}
    const title = patch.title?.trim() || `${titleFromName(patch.field.split('.').pop()!)}${patch.direction === 'desc' ? ', newest or largest first' : ''}`
    list.push({ name: uniqueName(list, camelName(title) || 'sort'), title, by: [{ field: patch.field, direction: patch.direction ?? 'asc' }] })
  } else {
    const i = list.findIndex((o) => o.name === name)
    if (i < 0) return {}
    if (patch === null) list.splice(i, 1)
    else {
      const by = Array.isArray(list[i].by) ? (list[i].by as Json[]).filter(isObj).map((b) => ({ ...b })) : []
      const first = { field: '', direction: 'asc', ...(by[0] ?? {}) }
      if (patch.field !== undefined) first.field = patch.field
      if (patch.direction !== undefined) first.direction = patch.direction
      list[i] = { ...list[i], ...(patch.title !== undefined ? { title: patch.title } : {}), by: [first, ...by.slice(1)] }
    }
  }
  return { orderings: list.length ? list : undefined }
}

/** The dates the publish action keeps (`options.dates.published | updated`) and whether documents can be scheduled. */
export function datesOf(t: Json): { published?: string; updated?: string; planned?: string; schedule: boolean } {
  const o = isObj(t.options) ? t.options : {}
  const d = isObj(o.dates) ? o.dates : {}
  return { published: typeof d.published === 'string' ? d.published : undefined, updated: typeof d.updated === 'string' ? d.updated : undefined, ...(typeof d.planned === 'string' ? { planned: d.planned } : {}), schedule: o.schedule !== false }
}
export function datesPatch(t: Json, key: 'published' | 'updated' | 'planned', field: string | undefined): Json {
  const o: Json = { ...(isObj(t.options) ? t.options : {}) }
  o.dates = cleaned({ ...(isObj(o.dates) ? o.dates : {}), [key]: field })
  return { options: cleaned(o) }
}
export function schedulePatch(t: Json, on: boolean): Json {
  return { options: cleaned({ ...(isObj(t.options) ? t.options : {}), schedule: on ? undefined : false }) }
}
/** TES-559: the datetime field that holds the embargo (`options.embargo`): documents are not published before its time. */
export const embargoOf = (t: Json): string | undefined => (isObj(t.options) && typeof t.options.embargo === 'string' && t.options.embargo ? t.options.embargo : undefined)
/** Sets or (undefined) removes `options.embargo`. */
export function embargoPatch(t: Json, field: string | undefined): Json {
  return { options: cleaned({ ...(isObj(t.options) ? t.options : {}), embargo: field }) }
}
/** TES-623: whether documents of the type have comment threads: on unless `options.comments: false`. */
export const commentsOf = (t: Json): boolean => !(isObj(t.options) && t.options.comments === false)
/** On removes the option (the default); off stores `options.comments: false`. */
export function commentsPatch(t: Json, on: boolean): Json {
  return { options: cleaned({ ...(isObj(t.options) ? t.options : {}), comments: on ? undefined : false }) }
}

/** TES-826: whether project admins may add a submission of a website form by hand in the Studio (`form.studioCreate`). */
export const studioCreateOf = (t: Json): boolean => isObj(t.form) && t.form.studioCreate === true
/** On stores `form.studioCreate: true`; off removes it (the default). */
export function studioCreatePatch(t: Json, on: boolean): Json {
  const form: Json = { ...(isObj(t.form) ? t.form : { enabled: true }) }
  if (on) form.studioCreate = true
  else delete form.studioCreate
  return { form }
}

/** TES-567: the name of the built-in corrections log field (`options.corrections`), or null when the type keeps none. */
export function correctionsLogOf(t: Json): string | null {
  return correctionsOption({ type: 'document', ...t } as unknown as TypeDef)?.field ?? null // TES-750: the server's own reading
}
/** On stores `options.corrections: true` (a field name set before is kept); off removes the option. */
export function correctionsLogPatch(t: Json, on: boolean): Json {
  const o = isObj(t.options) ? t.options : {}
  return { options: cleaned({ ...o, corrections: on ? (isObj(o.corrections) ? o.corrections : true) : undefined }) }
}

/**
 * TES-688: who wrote a document. `field` is `options.byline` (unset: Automatic), `candidates` the fields it may name
 * (byline fields, references and lists of references) and `automatic` the field Automatic resolves to right now, by the
 * server's own order (src/schema/byline.ts): the first byline field, else a reference named `author` or `authors`.
 */
export function bylineOf(t: Json): { field?: string; candidates: { name: string; kind: AuthorshipKind }[]; automatic: { name: string; kind: AuthorshipKind } | null } {
  const o = isObj(t.options) ? t.options.byline : undefined
  const def = t as unknown as TypeDef
  return { ...(typeof o === 'string' && o ? { field: o } : {}), candidates: authorshipCandidates(def), automatic: automaticAuthorship(def) }
}
/** Sets or (undefined: Automatic) removes `options.byline`. */
export function bylinePatch(t: Json, field: string | undefined): Json {
  return { options: cleaned({ ...(isObj(t.options) ? t.options : {}), byline: field }) }
}

/** The featured image as a choice: "none", "builtin" (a built-in image field) or the name of an image field of the type. */
export function featuredOf(t: Json): { choice: string; required: boolean; title?: string } {
  const o = t.featuredImage
  if (o === true) return { choice: 'builtin', required: false }
  if (typeof o === 'string' && o) return { choice: o, required: false }
  if (isObj(o)) return { choice: typeof o.field === 'string' && o.field ? o.field : 'builtin', required: o.required === true, ...(typeof o.title === 'string' && o.title ? { title: o.title } : {}) }
  return { choice: 'none', required: false }
}
export function featuredPatch(t: Json, next: { choice?: string; required?: boolean }): Json {
  const cur = featuredOf(t)
  const choice = next.choice ?? cur.choice
  const required = next.required ?? cur.required
  if (choice === 'none') return { featuredImage: undefined }
  const field = choice === 'builtin' ? undefined : choice
  if (!required && !cur.title) return { featuredImage: field ?? true }
  return { featuredImage: cleaned({ field, required: required || undefined, title: cur.title }) ?? true }
}

/** Notion-style pages: the `editor` option. Off keeps what was configured (title, body, properties) for the next time. */
export function pagesPatch(t: Json, patch: { on?: boolean; icon?: boolean; cover?: boolean }): Json {
  const cur: Json = { ...(isObj(t.editor) ? t.editor : {}) }
  if (patch.on === true) cur.mode = 'document'
  if (patch.on === false) { delete cur.mode; delete cur.icon; delete cur.cover; delete cur.mentions } // mentions need a page (0.93)
  for (const k of ['icon', 'cover'] as const) if (patch[k] !== undefined) { if (patch[k]) cur[k] = true; else delete cur[k] }
  if (patch.on === false && Object.keys(cur).length) cur.mode = 'form'
  return { editor: cleaned(cur) }
}

/**
 * TES-522 (0.77): linked views in the page body: the `databaseView` member of the body (`editor.body`, else the first
 * Portable Text field). `body` is null when the type has no rich text field to hold them.
 */
export function linkedViewsOf(t: Json): { body: string | null; on: boolean } {
  const fields = Array.isArray(t.fields) ? (t.fields as Json[]) : []
  const isPt = (f: Json) => f.type === 'array' && Array.isArray(f.of) && (f.of as Json[]).some((m) => isObj(m) && m.type === 'block')
  // editor.body names the body; null says the type has none (no fallback to the first rich text field).
  if (isObj(t.editor) && t.editor.body === null) return { body: null, on: false }
  const named = isObj(t.editor) && typeof t.editor.body === 'string' ? fields.find((f) => f.name === (t.editor as Json).body && isPt(f)) : undefined
  const body = named ?? fields.find(isPt)
  if (!body) return { body: null, on: false }
  return { body: String(body.name), on: (body.of as Json[]).some((m) => isObj(m) && m.type === 'databaseView' && !m.name) }
}
/** Turn linked views in the body on or off (adds or removes `{ type: "databaseView" }` in its `of`). */
export function linkedViewsPatch(t: Json, on: boolean): Json {
  const { body, on: now } = linkedViewsOf(t)
  if (!body || now === on) return {}
  const fields = (t.fields as Json[]).map((f) => {
    if (f.name !== body) return f
    const of = f.of as Json[]
    return { ...f, of: on ? [...of, { type: 'databaseView' }] : of.filter((m) => !(isObj(m) && m.type === 'databaseView' && !m.name)) }
  })
  return { fields }
}

const isRichText = (f: Json) => f.type === 'array' && Array.isArray(f.of) && (f.of as Json[]).some((m) => isObj(m) && m.type === 'block')

/** The page body: `editor.body`, else the first rich-text field (null: none, or `editor.body: null`). */
function pageBody(t: Json): Json | null {
  const fields = Array.isArray(t.fields) ? (t.fields as Json[]) : []
  if (isObj(t.editor) && t.editor.body === null) return null
  const named = isObj(t.editor) && typeof t.editor.body === 'string' ? fields.find((f) => f.name === (t.editor as Json).body && isRichText(f)) : undefined
  return named ?? fields.find(isRichText) ?? null
}

/**
 * 0.93 (TES-482): mentions in the page body (`editor.mentions`, docs/reference/schema/types.md#document-mode): of documents
 * (`true`, or `{ to }` naming the types) and of people (on by default in a page). `own`: the body's block member
 * declares a mention member of its own, which the option may not change (edit the field instead).
 */
export function mentionsOf(t: Json): { body: string | null; documents: boolean; people: boolean; to: string[] | null; own: boolean } {
  const body = pageBody(t)
  const m = isObj(t.editor) ? t.editor.mentions : undefined
  const to = isObj(m) && Array.isArray(m.to) ? (m.to as unknown[]).flatMap((x) => (isObj(x) && typeof x.type === 'string' ? [x.type] : [])) : null
  const block = body ? (body.of as Json[]).find((x) => isObj(x) && x.type === 'block') : undefined
  const own = Array.isArray(block?.of) && (block!.of as Json[]).some((x) => isObj(x) && (x.type === 'mention' || x.name === 'mention'))
  return { body: body ? String(body.name) : null, documents: m === true || !!to?.length, people: m === undefined || m === true || (isObj(m) && m.people !== false), to: to?.length ? to : null, own }
}
/**
 * Turn mentions of documents or of people on or off. Documents without people need the types named
 * (`{ to, people: false }`): `targets` are the ones `mentions: true` means (BuilderContext.mentionTargets).
 */
export function mentionsPatch(t: Json, next: { documents?: boolean; people?: boolean }, targets: readonly string[] = []): Json {
  const cur = mentionsOf(t)
  const documents = next.documents ?? cur.documents
  const people = next.people ?? cur.people
  const to = cur.to ?? (documents && !people ? [...targets] : null)
  const value = documents && to?.length && !people ? { to: to.map((type) => ({ type })), people: false }
    : documents && people ? (cur.to ? { to: cur.to.map((type) => ({ type })) } : true)
    : !documents && people ? undefined
    : false
  const editor: Json = { ...(isObj(t.editor) ? t.editor : {}) }
  if (value === undefined) delete editor.mentions; else editor.mentions = value
  return { editor: cleaned(editor) }
}

/**
 * 0.93 (TES-482): synced blocks in the page body: its `syncedBlock` member and the types an original may have (`to`).
 * `body` is null when the type has no rich-text field.
 */
export function syncedBlocksOf(t: Json): { body: string | null; on: boolean; to: string[] } {
  const body = pageBody(t)
  if (!body) return { body: null, on: false, to: [] }
  const m = (body.of as Json[]).find((x) => isObj(x) && x.type === 'syncedBlock')
  const to = m && Array.isArray(m.to) ? (m.to as unknown[]).flatMap((x) => (isObj(x) && typeof x.type === 'string' ? [x.type] : [])) : []
  return { body: String(body.name), on: !!m, to }
}
/** Turn synced blocks on (with the types originals may have; at least one) or off (`to` empty). */
export function syncedBlocksPatch(t: Json, to: readonly string[]): Json {
  const { body } = syncedBlocksOf(t)
  if (!body) return {}
  const fields = (t.fields as Json[]).map((f) => {
    if (f.name !== body) return f
    const of = (f.of as Json[]).filter((m) => !(isObj(m) && m.type === 'syncedBlock'))
    const old = (f.of as Json[]).find((m) => isObj(m) && m.type === 'syncedBlock')
    return { ...f, of: to.length ? [...of, { ...(old ?? { type: 'syncedBlock' }), to: to.map((type) => ({ type })) }] : of }
  })
  return { fields }
}

/** A page tree: documents nest under each other (`tree`). */
export function treePatch(t: Json, patch: { on?: boolean; maxDepth?: number | undefined; orderable?: boolean }): Json {
  if (patch.on === false) return { tree: undefined }
  const cur: Json = { ...(isObj(t.tree) ? t.tree : {}) }
  if ('maxDepth' in patch) { if (patch.maxDepth) cur.maxDepth = patch.maxDepth; else delete cur.maxDepth }
  if (patch.orderable !== undefined) { if (patch.orderable) delete cur.orderable; else cur.orderable = false }
  return { tree: cur }
}

/**
 * TES-686: change a content type's kind (the builder's Kind section): the keys buildType writes for the kind, set or
 * removed on the stored type; everything else stays. A page tree keeps its nesting settings, a Notion-style page gets
 * the icon and cover like the wizard's, one per site keeps "perSite", drops nesting and pages, and keeps translations in
 * the fields (a singleton has no document per language). Website forms and taxonomies do not change kind
 * (kindChangeProblem): the patch is empty for them.
 */
export function kindPatch(t: Json, to: TypeKind): Json {
  const from = kindOfType(t)
  if (!from || kindChangeProblem(from, to) || from === to) return {}
  const tree = isObj(t.tree) ? t.tree : {}
  const noPages = isObj(t.editor) && t.editor.mode === 'document' ? pagesPatch(t, { on: false }) : {}
  switch (to) {
    case 'standard': return { singleton: undefined, tree: undefined, ...noPages }
    case 'tree': return { singleton: undefined, tree, ...noPages }
    case 'notion': return { singleton: undefined, tree, editor: { ...(isObj(t.editor) ? t.editor : {}), mode: 'document', icon: true, cover: true } }
    case 'singleton': return { singleton: t.singleton === 'perSite' ? 'perSite' : true, tree: undefined, ...noPages, ...(t.i18n === 'document' ? { i18n: undefined, translationSync: undefined } : {}) }
    default: return {}
  }
}

export interface IncludeDraft { type: string; group?: string | string[]; fieldset?: string }

/** The reusable groups a type includes (`include`): their fields are the type's own, shared with every type that includes them. */
export function includesOf(t: Json): IncludeDraft[] {
  return (Array.isArray(t.include) ? t.include : []).flatMap((e): IncludeDraft[] => (typeof e === 'string' && e ? [{ type: e }]
    : isObj(e) && typeof e.type === 'string' ? [{ type: e.type, ...(fieldGroups(e).length ? { group: groupValue(fieldGroups(e))! } : {}), ...(typeof e.fieldset === 'string' ? { fieldset: e.fieldset } : {}) }] : []))
}
/** Add a group, change where its fields go (patch) or stop including it (patch null). */
export function includePatch(t: Json, type: string, patch: { group?: string | string[] | undefined; fieldset?: string | undefined } | null): Json {
  let list = includesOf(t)
  const i = list.findIndex((e) => e.type === type)
  if (patch === null) list = list.filter((e) => e.type !== type)
  else if (i < 0) list.push({ type, ...patch })
  else list[i] = { ...list[i], ...patch }
  const out = list.map((e) => { const x = cleaned(e as unknown as Json) as unknown as IncludeDraft; return x.group || x.fieldset ? x : x.type })
  return { include: out.length ? out : undefined }
}

// ------------------------------------------------------------------------------------------------ options forms from a field type's optionsSchema

export type OptionControl =
  | { key: string; kind: 'boolean'; title: string; hint?: string; default?: unknown }
  | { key: string; kind: 'text' | 'number'; title: string; hint?: string; default?: unknown; integer?: boolean; min?: number; max?: number }
  | { key: string; kind: 'choice'; title: string; hint?: string; default?: unknown; choices: { value: string | number; title: string }[] }
  | { key: string; kind: 'choices'; title: string; hint?: string; choices: { value: string | number; title: string }[] }
  | { key: string; kind: 'lines'; title: string; hint?: string; numbers: boolean }

/**
 * The controls a field type's `optionsSchema` (GET /v1/field-types) can be edited with: switches, text and number
 * inputs, selects, checkbox groups and one-per-line lists. Keys in `skip` (the builder has its own control for them)
 * and shapes without a simple control (objects, lists of objects) are left out; they stay editable as JSON.
 */
export function optionControls(schema: unknown, skip: readonly string[] = []): OptionControl[] {
  const props = isObj(schema) && isObj(schema.properties) ? schema.properties : {}
  const out: OptionControl[] = []
  for (const [key, raw] of Object.entries(props)) {
    if (skip.includes(key) || !isObj(raw)) continue
    const title = typeof raw.title === 'string' && raw.title ? raw.title : titleFromName(key)
    const hint = typeof raw.description === 'string' && raw.description ? raw.description : undefined
    const base = { key, title, ...(hint ? { hint } : {}), ...('default' in raw ? { default: raw.default } : {}) }
    const titles = Array.isArray(raw.enumTitles) ? raw.enumTitles : []
    const choices = (list: unknown[], names: unknown[] = titles) => list.filter((v): v is string | number => typeof v === 'string' || typeof v === 'number').map((value, i) => ({ value, title: typeof names[i] === 'string' ? String(names[i]) : titleFromName(String(value)) }))
    if (Array.isArray(raw.enum) && raw.enum.length) { out.push({ ...base, kind: 'choice', choices: choices(raw.enum) }); continue }
    if (raw.type === 'boolean') out.push({ ...base, kind: 'boolean' })
    else if (raw.type === 'string') out.push({ ...base, kind: 'text' })
    else if (raw.type === 'number' || raw.type === 'integer') out.push({ ...base, kind: 'number', ...(raw.type === 'integer' ? { integer: true } : {}), ...(typeof raw.minimum === 'number' ? { min: raw.minimum } : {}), ...(typeof raw.maximum === 'number' ? { max: raw.maximum } : {}) })
    else if (raw.type === 'array' && isObj(raw.items) && !raw['x-editor']) {
      const it = raw.items
      if (Array.isArray(it.enum) && it.enum.length) out.push({ key, title, ...(hint ? { hint } : {}), kind: 'choices', choices: choices(it.enum, Array.isArray(it.enumTitles) ? it.enumTitles : titles) })
      else if (it.type === 'string' || it.type === 'number' || it.type === 'integer') out.push({ key, title, ...(hint ? { hint } : {}), kind: 'lines', numbers: it.type !== 'string' })
    }
  }
  return out
}

/** A type-specific setting of a field: the field-level key, else `options.<key>` (the server reads both). */
export function optionValue(f: Json, key: string): unknown {
  return f[key] !== undefined && key !== 'options' ? f[key] : isObj(f.options) ? f.options[key] : undefined
}

/** The patch that sets a type-specific setting where the field already keeps it (default: `options`). Empty values remove it. */
export function optionPatch(f: Json, key: string, value: unknown): Json {
  const empty = value === undefined || value === '' || value === null || (Array.isArray(value) && !value.length)
  if (f[key] !== undefined && !(isObj(f.options) && key in f.options)) return { [key]: empty ? undefined : value }
  const next: Json = { ...(isObj(f.options) ? f.options : {}) }
  if (empty) delete next[key]; else next[key] = value
  return { options: Object.keys(next).length ? next : undefined }
}

// ------------------------------------------------------------------------------------------------ a type that changed under the draft

const same = (a: unknown, b: unknown): boolean => stableJson(a) === stableJson(b)
function stableJson(v: unknown): string {
  return JSON.stringify(v, (_k, x) => (isObj(x) ? Object.fromEntries(Object.entries(x).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) : x)) ?? 'null'
}
const fieldList = (t: Json | undefined): Json[] => (Array.isArray(t?.fields) ? t.fields.filter(isObj) : [])

/**
 * Three-way merge of a type: `base` is the saved type the draft was opened from, `mine` the draft, `theirs` the type as
 * it is saved now. The result starts from theirs and carries my changes over: type settings I changed, fields I added,
 * changed, removed or reordered. Where both sides changed the same thing, mine wins and the place is listed in
 * `conflicts`, so the person can look before saving.
 */
export function mergeTypes(base: Json, mine: Json, theirs: Json): { type: Json; conflicts: string[]; taken: string[] } {
  const conflicts: string[] = []
  const taken: string[] = []
  const out: Json = clone(theirs)
  for (const key of new Set([...Object.keys(base), ...Object.keys(mine), ...Object.keys(theirs)])) {
    if (key === 'fields' || key === 'name' || EDITOR_KEYS.includes(key)) continue
    const iChanged = !same(base[key], mine[key]), theyChanged = !same(base[key], theirs[key])
    if (theyChanged && !iChanged) taken.push(`the type's ${key}`)
    if (!iChanged) continue
    if (theyChanged && !same(mine[key], theirs[key])) conflicts.push(`the type's ${key}`)
    if (mine[key] === undefined) delete out[key]; else out[key] = clone(mine[key])
  }
  const b = new Map(fieldList(base).map((f) => [String(f.name), f]))
  const m = new Map(fieldList(mine).map((f) => [String(f.name), f]))
  const t = new Map(fieldList(theirs).map((f) => [String(f.name), f]))
  const fields: Json[] = []
  for (const f of fieldList(theirs)) {
    const name = String(f.name)
    const was = b.get(name), my = m.get(name)
    if (!was) { taken.push(`the field ${name} (added)`); if (my && !same(my, f)) { conflicts.push(`the field ${name} (added on both sides)`); fields.push(clone(my)) } else fields.push(clone(f)); continue }
    const theyChanged = !same(was, f)
    if (!my) { if (theyChanged) { conflicts.push(`the field ${name} (you removed it, it was changed)`); taken.push(`the field ${name}`) } continue } // I removed it
    if (same(was, my)) { if (theyChanged) taken.push(`the field ${name}`); fields.push(clone(f)); continue }
    if (theyChanged && !same(my, f)) conflicts.push(`the field ${name}`)
    fields.push(clone(my))
  }
  for (const f of fieldList(base)) if (!t.has(String(f.name))) {
    const my = m.get(String(f.name))
    taken.push(`the field ${String(f.name)} (removed)`)
    if (my && !same(my, f)) { conflicts.push(`the field ${String(f.name)} (it was removed, you changed it)`); fields.push(clone(my)) }
  }
  // My new fields: after the field they followed in my draft, else at the end.
  const mineList = fieldList(mine)
  mineList.forEach((f, i) => {
    const name = String(f.name)
    if (b.has(name) || t.has(name)) return
    const before = mineList.slice(0, i).reverse().map((x) => fields.findIndex((y) => y.name === x.name)).find((n) => n >= 0)
    fields.splice(before === undefined ? (i === 0 ? 0 : fields.length) : before + 1, 0, clone(f))
  })
  // My order, when I reordered and they did not.
  const names = (list: Json[], keep: Set<string>) => list.map((f) => String(f.name)).filter((n) => keep.has(n))
  const shared = new Set([...b.keys()].filter((n) => m.has(n) && t.has(n)))
  if (!same(names(fieldList(base), shared), names(mineList, shared)) && same(names(fieldList(base), shared), names(fieldList(theirs), shared))) {
    const rank = new Map(mineList.map((f, i) => [String(f.name), i]))
    const inMine = fields.filter((f) => rank.has(String(f.name))).sort((x, y) => rank.get(String(x.name))! - rank.get(String(y.name))!)
    let n = 0
    for (let i = 0; i < fields.length; i++) if (rank.has(String(fields[i].name))) fields[i] = inMine[n++]
  }
  out.fields = fields.map(strip)
  out.name = theirs.name
  return { type: strip(out), conflicts, taken }
}

/**
 * Mark again which fields of a draft are saved: a field is saved when the saved type has a field of its name at the
 * same place. A field that was moved into a group and back is saved again; one that stays elsewhere is new there.
 */
export function markSaved(d: Draft, saved: Json | undefined): Draft {
  if (d.isNew || !saved) return d
  return change(d, (next) => {
    const mark = (list: DraftField[], savedList: Json[]) => {
      for (const node of list) {
        const hit = savedList.find((x) => x.name === node.name)
        if (hit && typeof node.name === 'string') node._saved = node.name; else delete node._saved
        if (Array.isArray(node.fields)) mark(node.fields, hit && Array.isArray(hit.fields) ? hit.fields.filter(isObj) : [])
        for (const m of node.of ?? []) {
          const sm = hit && Array.isArray(hit.of) ? hit.of.filter(isObj).find((x) => memberLabel(x) === memberLabel(m)) : undefined
          if (Array.isArray(m.fields)) mark(m.fields, sm && Array.isArray(sm.fields) ? sm.fields.filter(isObj) : [])
        }
      }
    }
    mark(next.def.fields, fieldList(saved))
  })
}

/** A type as a draft over a saved type: a field is "saved" when the saved type has it at the same place (by name). */
export function openDraftOver(type: Json, saved: Json | undefined): Draft {
  const mark = (node: Json, savedList: Json[]): DraftField => {
    const hit = savedList.find((x) => x.name === node.name)
    const out = { ...node, _k: nextKey() } as DraftField
    if (hit && typeof node.name === 'string') out._saved = node.name
    if (Array.isArray(node.fields)) out.fields = node.fields.filter(isObj).map((f) => mark(f, hit && Array.isArray(hit.fields) ? hit.fields.filter(isObj) : []))
    if (Array.isArray(node.of)) out.of = node.of.filter(isObj).map((mem) => {
      const sm = hit && Array.isArray(hit.of) ? hit.of.filter(isObj).find((x) => memberLabel(x) === memberLabel(mem)) : undefined
      const o = { ...mem, _k: nextKey() } as DraftField
      if (Array.isArray(mem.fields)) o.fields = mem.fields.filter(isObj).map((f) => mark(f, sm && Array.isArray(sm.fields) ? sm.fields.filter(isObj) : []))
      return o
    })
    return out
  }
  const t = clone(type)
  return { isNew: !saved, def: { ...t, name: String(t.name ?? ''), type: t.type === 'object' ? 'object' : 'document', fields: (Array.isArray(t.fields) ? t.fields.filter(isObj) : []).map((f) => mark(f, fieldList(saved))) } as DraftType }
}

// ------------------------------------------------------------------------------------------------ the AI proposal

/** TES-482 (N2): kinds that are computed (a rollup, a formula): set up in the builder, never proposed by a model. */
export const COMPUTED_KINDS = ['rollup', 'formula']

/** Kinds a model may propose: the built-in palette (without computed kinds) plus "taxonomy" and "group" (which name their target in `to`). */
export const PROPOSAL_KINDS = [...PALETTE.filter((p) => !COMPUTED_KINDS.includes(p.id)).map((p) => p.id), 'taxonomy', 'group'] as const

const proposalField = (nested: boolean): Json => ({
  type: 'object', additionalProperties: false,
  required: ['title', 'name', 'kind', 'description', 'required', 'options', 'to', ...(nested ? ['fields'] : [])],
  properties: {
    title: { type: 'string', description: 'The label editors see, e.g. "Publish date"' },
    name: { type: 'string', description: 'camelCase name, e.g. "publishDate"' },
    kind: { type: 'string', enum: [...PROPOSAL_KINDS] },
    description: { type: 'string', description: 'One short sentence of help for editors; "" when the title says it all' },
    required: { type: 'boolean' },
    options: { type: 'array', items: { type: 'string' }, description: 'select and multiSelect: the options; otherwise []' },
    to: { type: 'array', items: { type: 'string' }, description: 'reference and references: document type names; taxonomy: one taxonomy name; group: one reusable group name; otherwise []' },
    ...(nested ? { fields: { type: 'array', items: proposalField(false), description: 'object and list: the fields inside; otherwise []' } } : {}),
  },
})

/** JSON Schema of what the model answers (strict: every key is required). */
export const PROPOSAL_SCHEMA: Json = {
  type: 'object', additionalProperties: false, required: ['title', 'name', 'description', 'fields', 'notes'],
  properties: {
    title: { type: 'string', description: 'The type\'s title in the singular, e.g. "Event"' },
    name: { type: 'string', description: 'camelCase type name, e.g. "event"' },
    description: { type: 'string', description: 'One sentence: what a document of this type is' },
    fields: { type: 'array', items: proposalField(true) },
    notes: { type: 'string', description: 'One or two sentences for the person: what you assumed or left out' },
  },
}

export interface ProposedField { title?: unknown; name?: unknown; kind?: unknown; description?: unknown; required?: unknown; options?: unknown; to?: unknown; fields?: unknown }
export interface Proposal { title?: unknown; name?: unknown; description?: unknown; fields?: unknown; notes?: unknown }

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()).map((x) => x.trim()) : [])

/** The names a proposed field points at: a list, or one name on its own (models write both). */
export const targetNames = (v: unknown): string[] => strings(typeof v === 'string' ? [v] : v)

/** One proposed field as field JSON, or a reason it was left out. */
function proposedField(p: ProposedField, list: Json[], ctx: BuilderContext, nested: boolean): { field?: Json; skipped?: string } {
  const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim().slice(0, 120) : ''
  const base = camelName(typeof p.name === 'string' && p.name.trim() ? p.name : title)
  if (!base || !FIELD_NAME_RE.test(base)) return { skipped: `A field without a usable name (${JSON.stringify(p.name ?? p.title ?? '')})` }
  if (list.some((f) => f.name === base)) return { skipped: `"${base}": the type already has a field with this name` }
  const label = title || titleFromName(base)
  const to = targetNames(p.to)
  let kindId = typeof p.kind === 'string' ? p.kind : 'text'
  if (kindId === 'taxonomy') { const t = ctx.taxonomies.find((x) => to.includes(x.name)); if (!t) return { skipped: to.length ? `"${base}": no taxonomy named ${to.join(', ')}. Create it first, then add it as a field` : `"${base}": "to" is missing: the name of the taxonomy, e.g. "to": ["${ctx.taxonomies[0]?.name ?? 'topic'}"]` }; kindId = `taxonomy:${t.name}` }
  if (kindId === 'group') { const t = ctx.objectTypes.find((x) => to.includes(x.name)); if (!t) return { skipped: to.length ? `"${base}": no reusable group named ${to.join(', ')}` : `"${base}": "to" is missing: the name of the reusable group` }; kindId = `group:${t.name}` }
  const kind = paletteFor(ctx).find((k) => k.id === kindId)
  if (!kind) return { skipped: `"${base}": the kind "${kindId}" is not offered` }
  if (nested && (kind.id === 'object' || kind.id === 'list')) return { skipped: `"${base}": groups nest one level in a proposal` }
  const def = kind.make(ctx)
  if (kind.id === 'reference' || kind.id === 'references') {
    const known = to.filter((x) => ctx.documentTypes.some((d) => d.name === x))
    if (!known.length) return { skipped: `"${base}": it points at ${to.join(', ') || 'no type'}, which this schema does not have` }
    const ref = { type: 'reference', to: known.map((type) => ({ type })) }
    if (kind.id === 'reference') Object.assign(def, ref); else def.of = [ref]
  }
  if (kind.id === 'select' || kind.id === 'multiSelect') { const opts = strings(p.options); if (opts.length) def.options = { list: [...new Set(opts)] } }
  if (kind.id === 'slug') { const source = list.find((f) => f.type === 'string' && f.name === 'title') ?? list.find((f) => f.type === 'string'); if (source) def.options = { source: source.name } }
  if (kind.id === 'object' || kind.id === 'list') {
    const inner: Json[] = []
    for (const s of Array.isArray(p.fields) ? p.fields.filter(isObj) : []) { const r = proposedField(s, inner, ctx, true); if (r.field) inner.push(r.field) }
    if (!inner.length) inner.push({ name: 'title', type: 'string', title: 'Title' })
    if (kind.id === 'object') def.fields = inner; else def.of = [{ type: 'object', name: 'item', title: 'Item', fields: inner }]
  }
  const field: Json = { name: base, title: label, ...def }
  if (typeof p.description === 'string' && p.description.trim()) field.description = p.description.trim().slice(0, 300)
  if (p.required === true && kind.id !== 'boolean' && kind.id !== 'message') field.validation = { required: true }
  return { field }
}

/**
 * A model's proposal as a type definition. `base`: an existing type the proposed fields are added to ("suggest fields");
 * without it a new document type is made. Returns the type, the names of the fields added and what was left out.
 */
export function proposalToType(p: Proposal, ctx: BuilderContext, base?: Json): { type: Json; added: string[]; skipped: string[] } {
  const skipped: string[] = []
  const fields: Json[] = base && Array.isArray(base.fields) ? clone(base.fields.filter(isObj)) : []
  const added: string[] = []
  for (const f of Array.isArray(p.fields) ? p.fields.filter(isObj).slice(0, 40) : []) {
    const r = proposedField(f, fields, ctx, false)
    if (r.field) { fields.push(r.field); added.push(String(r.field.name)) } else if (r.skipped) skipped.push(r.skipped)
  }
  if (base) return { type: { ...clone(base), fields }, added, skipped }
  const title = typeof p.title === 'string' && p.title.trim() ? p.title.trim().slice(0, 80) : 'New type'
  const name = camelName(typeof p.name === 'string' && p.name.trim() ? p.name : title) || 'newType'
  const type: Json = { name, type: 'document', title, fields }
  if (typeof p.description === 'string' && p.description.trim()) type.description = p.description.trim().slice(0, 300)
  return { type, added, skipped }
}

/** A proposal opened as a draft: the proposed fields are marked until the person accepts them. */
export function markProposed(d: Draft, added: readonly string[]): Draft {
  return change(d, (next) => { for (const f of next.def.fields) if (added.includes(String(f.name)) && !f._saved) f._ai = true })
}
export const acceptProposed = (d: Draft): Draft => change(d, (next) => { for (const f of next.def.fields) delete f._ai })
export const discardProposed = (d: Draft): Draft => change(d, (next) => { next.def.fields = next.def.fields.filter((f) => !f._ai) })
export const proposedCount = (d: Draft): number => d.def.fields.filter((f) => f._ai).length
