// Schema builder (the Studio's "Add document type" wizard): a small, typed draft of a new document type and the one
// function that turns it into the type JSON the server stores. The Studio bundles this module (alias
// @separecms/schema-builder, Studio-safe: it imports only ./code.ts and sdk/forms.js), so the wizard, the server and
// agents agree:
//   - the JSON is what PUT /v1/projects/:pid/schema/types/:name and MCP upsert_type take (test/schema-builder.test.ts
//     round-trips every kind through the server's meta-validation and the HTTP API);
//   - the code is typeToCode / typeModule from ./code.ts, the generator behind GET …/schema/code and `separe schema pull`;
//   - website forms go through defineForm (sdk/forms.js), exactly like a form written in code.
// A later full builder (edit the fields of existing types, reorder, delete with impact analysis) reuses the field
// drafts and fieldDef below; see internal/schema-builder.md.
import { defineForm, formPreview } from '../../sdk/forms.js'
import { typeModule, typeToCode } from './code.ts'

export { typeModule, typeToCode }

// ------------------------------------------------------------------------------------------------ names

/** Type names: camelCase, starting lowercase (the server's meta-validation, src/schema/meta.ts). */
export const TYPE_NAME_RE = /^[a-z][a-zA-Z0-9]{0,63}$/
/** Field names (src/lib/names.ts FIELD_NAME; this module keeps its own copy so the Studio can bundle it). */
export const FIELD_NAME_RE = /^[a-zA-Z][a-zA-Z0-9_]{0,63}$/

const words = (title: string) => title.normalize('NFKD').replace(/[̀-ͯ]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().split(/\s+/).filter(Boolean)

/** "Meeting notes" → "meetingNotes" (accents dropped, a leading digit skipped; a first word in capitals is lowercased whole: "FAQ items" → "faqItems"). Empty when the title has no letters. */
export function camelName(title: string): string {
  const w = words(title)
  const s = w.map((x, i) => (i === 0 ? (/^[A-Z0-9]+$/.test(x) ? x.toLowerCase() : x.charAt(0).toLowerCase() + x.slice(1)) : x.charAt(0).toUpperCase() + x.slice(1))).join('')
  return s.replace(/^[^A-Za-z]+/, '').replace(/^./, (c) => c.toLowerCase()).slice(0, 64)
}

/** "metrologyOrder" → "Metrology order". */
export function titleFromName(name: string): string {
  const s = name.replace(/[_-]+/g, ' ').replace(/([a-z0-9])([A-Z])/g, '$1 $2').toLowerCase().trim()
  return s.charAt(0).toUpperCase() + s.slice(1)
}

/** Why a new type name cannot be used, or null. `existing`: the names of the schema's types (plugin types too). */
export function typeNameProblem(name: string, existing: readonly string[] = []): string | null {
  if (!name) return 'Give the type a name'
  if (!TYPE_NAME_RE.test(name)) return 'Use letters and digits in camelCase, starting with a lowercase letter (e.g. meetingNote)'
  if (name.startsWith('separe')) return 'Names starting with "separe" are reserved'
  if (existing.includes(name)) return `A type named "${name}" already exists`
  return null
}

// ------------------------------------------------------------------------------------------------ kinds and fields

export const TYPE_KINDS = ['standard', 'notion', 'tree', 'singleton', 'form'] as const
export type TypeKind = (typeof TYPE_KINDS)[number]

/** What each kind is, for the wizard (icons are lucide names in kebab-case). */
export const KIND_INFO: Record<TypeKind, { title: string; description: string; icon: string; example: string }> = {
  standard: { title: 'Collection', description: 'Many documents edited with a form of fields.', icon: 'files', example: 'Blog posts, products, events' },
  notion: { title: 'Notion-style page', description: 'Pages with an icon, a cover, properties and a full-width body. Pages nest.', icon: 'notebook-pen', example: 'Wiki, meeting notes, projects' },
  tree: { title: 'Page tree', description: 'Pages that nest under each other, edited with a form.', icon: 'folders', example: 'Docs, knowledge base, site pages' },
  singleton: { title: 'One per site', description: 'Exactly one document (or one per website).', icon: 'settings', example: 'Site settings, footer, home page' },
  form: { title: 'Website form', description: 'Private submissions from a form on your website, read in Submissions.', icon: 'inbox', example: 'Contact, newsletter, job application' },
}

/**
 * TES-686: the definition keys that make each kind (what buildType writes), for people and agents: the type builder's
 * Kind section on a schema managed in code, and the agent guide (src/schema/kinds-guide.ts).
 */
export const KIND_KEYS: Record<TypeKind, string> = {
  standard: 'none of singleton, tree, editor.mode "document" or form',
  notion: 'editor: { mode: "document", icon: true, cover: true } with tree: {}',
  tree: 'tree: {} (maxDepth 1 to 20, orderable)',
  singleton: 'singleton: true, or "perSite" for one per website',
  form: 'form: { enabled: true, … } (defineForm in code)',
}

type KindSource = { type?: unknown; form?: unknown; taxonomy?: unknown; singleton?: unknown; tree?: unknown; editor?: unknown }
const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v)

/**
 * TES-686: the kind of a stored type, the inverse of buildType: a website form (`form`), one per site (`singleton`), a
 * Notion-style page (`editor.mode: "document"`, with or without `tree`), a page tree (`tree`) or a collection. Null for
 * object types and taxonomies, which are no kind of the wizard.
 */
export function kindOfType(t: KindSource): TypeKind | null {
  if (t.type !== 'document' || isRecord(t.taxonomy)) return null
  if (isRecord(t.form)) return 'form'
  if (t.singleton) return 'singleton'
  if (isRecord(t.editor) && t.editor.mode === 'document') return 'notion'
  if (isRecord(t.tree)) return 'tree'
  return 'standard'
}

/**
 * TES-686: why a type of kind `from` cannot become `to` without losing data or meaning (null: it can, as a schema
 * change with a dry run). A website form and a content type keep different things; a taxonomy holds terms.
 */
export function kindChangeProblem(from: TypeKind | 'taxonomy', to: TypeKind): string | null {
  if (from === to) return null
  if (from === 'taxonomy') return 'A taxonomy holds terms with built-in fields, so it keeps its kind.'
  if (from === 'form') return 'A website form keeps private submissions. Add a new type for content.'
  if (to === 'form') return 'Website forms keep private submissions. Add one as a new type.'
  return null
}

export const FIELD_KINDS = ['string', 'text', 'portableText', 'number', 'boolean', 'date', 'datetime', 'select', 'tags', 'reference', 'image', 'slug', 'email', 'url', 'phone', 'user'] as const
export type FieldKind = (typeof FIELD_KINDS)[number]

/** Field kinds for people (icons are lucide names). `form`: offered for website forms; `content`: for other kinds. */
export const FIELD_KIND_INFO: Record<FieldKind, { title: string; description: string; icon: string; form: boolean; content: boolean }> = {
  string: { title: 'Text', description: 'One line of text', icon: 'type', form: true, content: true },
  text: { title: 'Long text', description: 'Several lines of plain text', icon: 'align-left', form: true, content: true },
  portableText: { title: 'Rich text', description: 'Headings, lists, links and images (Portable Text)', icon: 'pilcrow', form: false, content: true },
  number: { title: 'Number', description: 'A whole or decimal number', icon: 'hash', form: true, content: true },
  boolean: { title: 'Checkbox', description: 'Yes or no', icon: 'toggle-left', form: true, content: true },
  date: { title: 'Date', description: 'A calendar day', icon: 'calendar', form: true, content: true },
  datetime: { title: 'Date and time', description: 'A moment, stored in UTC', icon: 'calendar-clock', form: false, content: true },
  select: { title: 'Select', description: 'One option from a list (or several)', icon: 'list-checks', form: true, content: true },
  tags: { title: 'Tags', description: 'Free-form labels', icon: 'tags', form: false, content: true },
  reference: { title: 'Reference', description: 'A link to documents of other types (in a website form: a linked document, the id the page sends)', icon: 'waypoints', form: true, content: true },
  image: { title: 'Image', description: 'An image with a focal point', icon: 'image', form: false, content: true },
  slug: { title: 'Slug', description: 'The URL part, made from the title', icon: 'link-2', form: false, content: true },
  email: { title: 'Email', description: 'An email address', icon: 'at-sign', form: true, content: true },
  url: { title: 'URL', description: 'A web address', icon: 'link', form: true, content: true },
  phone: { title: 'Phone', description: 'A phone number', icon: 'phone', form: true, content: false },
  user: { title: 'Person', description: 'A member of this project', icon: 'user-round', form: false, content: true },
}

/** The field kinds the wizard offers for a type kind. */
export const fieldKindsFor = (kind: TypeKind): FieldKind[] => FIELD_KINDS.filter((k) => (kind === 'form' ? FIELD_KIND_INFO[k].form : FIELD_KIND_INFO[k].content))

export interface FieldDraft {
  /** A stable id for lists (never stored). */
  key: string
  kind: FieldKind
  name: string
  title: string
  description?: string
  required?: boolean
  /** select: the options (the values stored). */
  options?: string[]
  /** select: several options (checkboxes); reference: several documents; user: several people. */
  multiple?: boolean
  /** reference: the document types it may point at (website forms: public document types only, src/forms/references.ts). */
  to?: string[]
  /** TES-686, website forms, a reference with several documents: at most this many (default 10, at most 20). */
  max?: number
  /** Website forms, a checkbox: consent the visitor must give (stored with the submission). */
  consent?: boolean
}

export type Translation = 'none' | 'field' | 'document'

export interface TypeDraft {
  name: string
  title: string
  description?: string
  /** A lucide icon name (kebab-case), e.g. "notebook-pen". */
  icon?: string
  kind: TypeKind
  /** Never returned to the website or public tokens (website forms are always private). */
  private: boolean
  /** none, localized fields (one document, a value per language) or one document per language. */
  translation: Translation
  /** A featured image: the first top-level image field, or a built-in `featuredImage` field. */
  featuredImage: boolean
  /** Publishing dates: `publishedAt` set on the first publish, `updatedAt` on every publish. */
  dates: boolean
  /** One per site (a singleton for each website of the project). */
  perSite?: boolean
  /** Page trees and Notion-style pages: how deep pages nest (1–20; empty: no limit). */
  maxDepth?: number
  fields: FieldDraft[]
}

let seq = 0
const key = () => `f${++seq}`

/** A field draft with a fresh key (`name` from the title when left out). */
export function fieldDraft(kind: FieldKind, title: string, extra: Partial<Omit<FieldDraft, 'key' | 'kind' | 'title'>> = {}): FieldDraft {
  return { key: key(), kind, title, name: extra.name ?? camelName(title), ...extra }
}

/** The starter fields of each kind (the wizard's presets). */
export function presetFields(kind: TypeKind): FieldDraft[] {
  switch (kind) {
    case 'notion': return [
      fieldDraft('string', 'Title', { required: true }),
      fieldDraft('select', 'Status', { options: ['Not started', 'In progress', 'Done'] }),
      fieldDraft('user', 'Owner'),
      fieldDraft('tags', 'Tags'),
      fieldDraft('portableText', 'Body'),
    ]
    case 'tree': return [
      fieldDraft('string', 'Title', { required: true }),
      fieldDraft('slug', 'Slug', { required: true }),
      fieldDraft('text', 'Summary'),
      fieldDraft('portableText', 'Body'),
    ]
    case 'singleton': return [
      fieldDraft('string', 'Title', { required: true }),
      fieldDraft('text', 'Description'),
      fieldDraft('image', 'Logo'),
    ]
    case 'form': return [
      fieldDraft('string', 'Name', { required: true }),
      fieldDraft('email', 'Email', { required: true }),
      fieldDraft('text', 'Message', { required: true }),
      fieldDraft('boolean', 'I agree that my details are stored to answer my request.', { name: 'consent', consent: true }),
    ]
    default: return [
      fieldDraft('string', 'Title', { required: true }),
      fieldDraft('slug', 'Slug', { required: true }),
      fieldDraft('text', 'Excerpt'),
      fieldDraft('portableText', 'Body'),
      fieldDraft('image', 'Main image', { name: 'mainImage' }),
      fieldDraft('datetime', 'Published at', { name: 'publishedAt' }),
    ]
  }
}

/** A new draft of a kind, with its starter fields and the options that suit it. */
export function newDraft(kind: TypeKind = 'standard', init: Partial<TypeDraft> = {}): TypeDraft {
  return {
    name: '', title: '', kind, private: kind === 'form', translation: 'none',
    featuredImage: kind === 'standard', dates: kind === 'standard',
    icon: KIND_INFO[kind].icon, ...(kind === 'notion' ? { maxDepth: 6 } : kind === 'tree' ? { maxDepth: 4 } : {}),
    fields: presetFields(kind), ...init,
  }
}

/** Options that do not apply to a kind are switched off (the wizard calls this when the kind changes). */
export function fitDraft(d: TypeDraft): TypeDraft {
  const out = { ...d }
  if (d.kind === 'form') { out.private = true; out.translation = 'none'; out.featuredImage = false; out.dates = false }
  if (d.kind === 'singleton' && d.translation === 'document') out.translation = 'field'
  if (d.kind !== 'singleton') delete out.perSite
  if (d.kind !== 'tree' && d.kind !== 'notion') delete out.maxDepth
  const allowed = new Set(fieldKindsFor(d.kind))
  out.fields = d.fields.filter((f) => allowed.has(f.kind))
  return out
}

// ------------------------------------------------------------------------------------------------ problems

/** A problem of a draft (TES-686: the server's issues may carry a hint, the next step in words). */
export interface DraftProblem { path: string; message: string; hint?: string }
export interface DraftContext {
  /** Names of every type in the schema (to refuse duplicates). */
  existingTypes?: readonly string[]
  /** Document types a reference may point at. */
  documentTypes?: readonly string[]
  /** Private document types: a public type's reference to one is made weak (it dereferences to null for the public). */
  privateTypes?: readonly string[]
}

/** Field names each kind adds itself (a field of the type may not reuse them). */
export function reservedFieldNames(d: Pick<TypeDraft, 'kind' | 'featuredImage' | 'dates' | 'fields'>): string[] {
  const out: string[] = []
  if (d.kind === 'tree' || d.kind === 'notion') out.push('parent', 'order')
  if (d.kind === 'notion') out.push('icon', 'cover')
  if (d.featuredImage && !d.fields.some((f) => f.kind === 'image')) out.push('featuredImage')
  return out
}

/** What stops the draft from becoming a type, before the server's own check (path: "name", "title", "fields[2].name"…). */
export function draftProblems(d: TypeDraft, ctx: DraftContext = {}): DraftProblem[] {
  const out: DraftProblem[] = []
  const nameIssue = typeNameProblem(d.name, ctx.existingTypes)
  if (nameIssue) out.push({ path: 'name', message: nameIssue })
  if (!d.title.trim()) out.push({ path: 'title', message: 'Give the type a title' })
  if (!d.fields.length) out.push({ path: 'fields', message: 'Add at least one field' })
  if (d.maxDepth !== undefined && (!Number.isInteger(d.maxDepth) || d.maxDepth < 1 || d.maxDepth > 20)) out.push({ path: 'maxDepth', message: 'Depth is a whole number from 1 to 20' })
  const reserved = new Set(reservedFieldNames(d))
  const seen = new Set<string>()
  d.fields.forEach((f, i) => {
    const p = `fields[${i}]`
    if (!f.title.trim()) out.push({ path: `${p}.title`, message: 'Give the field a title' })
    if (!f.name) out.push({ path: `${p}.name`, message: 'Give the field a name' })
    else if (!FIELD_NAME_RE.test(f.name)) out.push({ path: `${p}.name`, message: 'Letters, digits and "_", starting with a letter' })
    else if (seen.has(f.name)) out.push({ path: `${p}.name`, message: `Another field is named "${f.name}"` })
    else if (reserved.has(f.name)) out.push({ path: `${p}.name`, message: `"${f.name}" is a built-in field of this kind of type` })
    seen.add(f.name)
    if (f.kind === 'select' && !(f.options ?? []).some((o) => o.trim())) out.push({ path: `${p}.options`, message: 'Add at least one option' })
    if (f.kind === 'reference') {
      const to = f.to ?? []
      if (!to.length) out.push({ path: `${p}.to`, message: 'Pick at least one type to point at' })
      else if (ctx.documentTypes) for (const t of to) if (t !== d.name && !ctx.documentTypes.includes(t)) out.push({ path: `${p}.to`, message: `"${t}" is not a document type of this schema` })
      // TES-686: a website form points to public document types only; the server's check (src/forms/references.ts)
      // names private types and other forms, and the Studio offers only those types.
      if (d.kind === 'form' && to.includes(d.name)) out.push({ path: `${p}.to`, message: 'A form cannot point to its own submissions' })
    }
  })
  if (d.kind === 'notion') {
    const title = d.fields.find((f) => f.name === 'title')
    if (!title || title.kind !== 'string') out.push({ path: 'fields', message: 'A Notion-style page needs a Text field named "title"' })
  }
  if (d.dates) {
    for (const [n, kinds] of [['publishedAt', ['date', 'datetime']], ['updatedAt', ['datetime']]] as const) {
      const f = d.fields.find((x) => x.name === n)
      if (f && !(kinds as readonly string[]).includes(f.kind)) out.push({ path: `fields[${d.fields.indexOf(f)}].kind`, message: `Publishing dates use "${n}" as a ${kinds.join(' or ')} field` })
    }
  }
  return out
}

// ------------------------------------------------------------------------------------------------ the type JSON

type Json = Record<string, unknown>
/** The type JSON (a TypeDef of src/schema/types.ts; typed loosely so the Studio can bundle this module). */
export interface BuiltType { name: string; type: 'document'; title?: string; fields: Json[]; [key: string]: unknown }

const LOCALIZABLE = new Set<FieldKind>(['string', 'text', 'portableText'])
const options = (f: FieldDraft) => (f.options ?? []).map((o) => o.trim()).filter(Boolean)

/**
 * What the text of a Notion-style page holds when the type is made here (and the body of a project note): text and the
 * built-in media and structure blocks, so "/", a drop and a paste add an image, a gallery, a video, audio, a file, an
 * embed, code or a table without a schema change, and (TES-722) Notion's basic blocks: callouts, dividers, toggles and a
 * table of contents (to-do lists are a list kind of the text), and (TES-723) columns, equations and buttons. A
 * Notion-style page type adds a breadcrumb (it is a page tree). Other rich text fields start with text and images.
 */
export const PAGE_BODY_MEMBERS: Json[] = [
  { type: 'block' }, { type: 'image', options: { hotspot: true } }, { type: 'gallery' }, { type: 'video', options: { external: true } },
  { type: 'audio' }, { type: 'file' }, { type: 'embed' }, { type: 'code' }, { type: 'table' },
  { type: 'callout' }, { type: 'divider' }, { type: 'toggle' }, { type: 'tableOfContents' },
  { type: 'columns' }, { type: 'equation' }, { type: 'button' },
]

/** One content field (not website forms) as schema JSON. */
export function fieldDef(f: FieldDraft, d: Pick<TypeDraft, 'translation' | 'private' | 'fields'> & { kind?: TypeDraft['kind'] } = { translation: 'none', private: false, fields: [] }, ctx: DraftContext = {}): Json {
  const out: Json = { name: f.name, type: 'string', title: f.title.trim() || titleFromName(f.name) }
  if (f.description?.trim()) out.description = f.description.trim()
  switch (f.kind) {
    case 'string': case 'text': case 'number': case 'boolean': case 'date': case 'datetime': case 'email': case 'url': case 'image':
      out.type = f.kind
      if (f.kind === 'image') out.options = { hotspot: true }
      break
    case 'phone': out.options = { inputType: 'tel' }; break
    case 'slug': {
      out.type = 'slug'
      const source = d.fields.find((x) => x.kind === 'string' && x.name === 'title') ?? d.fields.find((x) => x.kind === 'string')
      if (source) out.options = { source: source.name }
      break
    }
    case 'portableText': out.type = 'array'; out.of = d.kind === 'notion' ? [...PAGE_BODY_MEMBERS, { type: 'breadcrumb' }].map((m) => ({ ...m })) : [{ type: 'block' }, { type: 'image', options: { hotspot: true } }]; break
    case 'tags': out.type = 'array'; out.of = [{ type: 'string' }]; out.options = { layout: 'tags' }; break
    case 'select':
      if (f.multiple) { out.type = 'array'; out.of = [{ type: 'string' }]; out.options = { list: options(f) } }
      else out.options = { list: options(f) }
      break
    case 'user': out.type = 'user'; if (f.multiple) out.multiple = true; break
    case 'reference': {
      const to = (f.to ?? []).map((type) => ({ type }))
      const weak = !d.private && (f.to ?? []).some((t) => ctx.privateTypes?.includes(t))
      const ref: Json = { type: 'reference', to, ...(weak ? { weak: true } : {}) }
      if (f.multiple) { out.type = 'array'; out.of = [ref] } else Object.assign(out, ref)
      break
    }
  }
  if (d.translation === 'field' && LOCALIZABLE.has(f.kind)) out.localized = true
  if (f.required) out.validation = { required: true }
  return out
}

/** A website form's field in the website's terms (the defineForm shorthand). */
function formSpec(f: FieldDraft): Json {
  const type = f.kind === 'select' ? 'select' : f.kind
  const out: Json = { name: f.name, type, title: f.title.trim() || titleFromName(f.name) }
  if (f.required && !f.consent) out.required = true
  if (f.kind === 'select') out.options = options(f)
  if (f.kind === 'boolean' && f.consent) out.consent = true
  // TES-686: a linked document (TES-566): the type or types the page sends the id of; several with a limit.
  if (f.kind === 'reference') {
    const to = f.to ?? []
    out.to = to.length === 1 ? to[0] : to
    if (f.multiple) { out.multiple = true; if (f.max !== undefined) out.max = f.max }
  }
  if (f.description?.trim()) out.description = f.description.trim()
  return out
}

/**
 * The draft as the type JSON the server stores (PUT …/schema/types/:name, MCP upsert_type). Website forms go through
 * defineForm, so the type is byte-for-byte what a form written in code deploys.
 */
export function buildType(d: TypeDraft, ctx: DraftContext = {}): BuiltType {
  const title = d.title.trim() || titleFromName(d.name)
  if (d.kind === 'form') {
    return defineForm({
      name: d.name, title, ...(d.icon ? { icon: d.icon } : {}), ...(d.description?.trim() ? { description: d.description.trim() } : {}),
      fields: d.fields.map(formSpec),
    } as never) as unknown as BuiltType
  }
  const t: BuiltType = { name: d.name, type: 'document', title, fields: [] }
  if (d.description?.trim()) t.description = d.description.trim()
  if (d.icon) t.icon = d.icon
  if (d.private) t.visibility = 'private'
  if (d.kind === 'singleton') t.singleton = d.perSite ? 'perSite' : true
  if (d.kind === 'tree' || d.kind === 'notion') t.tree = d.maxDepth ? { maxDepth: d.maxDepth } : {}
  if (d.kind === 'notion') t.editor = { mode: 'document', icon: true, cover: true }
  if (d.translation === 'document' && d.kind !== 'singleton') t.i18n = 'document'
  const fields = [...d.fields]
  if (d.dates) {
    if (!fields.some((f) => f.name === 'publishedAt')) fields.push({ key: 'publishedAt', kind: 'datetime', name: 'publishedAt', title: 'Published at' })
    if (!fields.some((f) => f.name === 'updatedAt')) fields.push({ key: 'updatedAt', kind: 'datetime', name: 'updatedAt', title: 'Updated at' })
  }
  t.fields = fields.map((f) => fieldDef(f, { ...d, fields }, ctx))
  if (d.featuredImage) {
    const image = fields.find((f) => f.kind === 'image')
    t.featuredImage = image ? image.name : true
  }
  if (d.dates) t.options = { dates: { published: 'publishedAt', updated: 'updatedAt' } }
  return t
}

/**
 * TES-480: the wizard's type with the fields the person arranged in the builder's field list (the palette, drag and
 * drop, the settings panel) instead of the kind's starter fields. Options that point at fields follow what is there:
 * the featured image uses the first image field (else the built-in one), publishing dates keep only the date fields
 * that still exist, a form's list preview is worked out again.
 */
export function withFields(d: TypeDraft, built: BuiltType, fields: Json[]): BuiltType {
  const t: BuiltType = { ...built, fields }
  if (d.kind === 'form') {
    const preview = formPreview(fields as never)
    if (preview) t.preview = preview; else delete t.preview
    return t
  }
  if (d.featuredImage) {
    const image = fields.find((f) => f.type === 'image' && f.localized !== true)
    t.featuredImage = image ? image.name : true
  }
  if (d.dates) {
    const has = (name: string, kinds: string[]) => fields.some((f) => f.name === name && kinds.includes(String(f.type)) && f.localized !== true)
    const dates = { ...(has('publishedAt', ['date', 'datetime']) ? { published: 'publishedAt' } : {}), ...(has('updatedAt', ['datetime']) ? { updated: 'updatedAt' } : {}) }
    const options = { ...(t.options as Json | undefined) }
    if (Object.keys(dates).length) options.dates = dates; else delete options.dates
    if (Object.keys(options).length) t.options = options; else delete t.options
  }
  return t
}

/** What stops the wizard's edited fields from fitting the kind (the builder's own checks cover names, options and targets). */
export function fieldProblems(d: TypeDraft, fields: Json[]): DraftProblem[] {
  const out: DraftProblem[] = []
  const reserved = new Set<string>()
  if (d.kind === 'tree' || d.kind === 'notion') for (const n of ['parent', 'order']) reserved.add(n)
  if (d.kind === 'notion') for (const n of ['icon', 'cover']) reserved.add(n)
  if (d.featuredImage && !fields.some((f) => f.type === 'image' && f.localized !== true)) reserved.add('featuredImage')
  fields.forEach((f, i) => { if (reserved.has(String(f.name))) out.push({ path: `fields[${i}].name`, message: `"${String(f.name)}" is a built-in field of this kind of type; give your field another name` }) })
  if (d.kind === 'notion' && !fields.some((f) => f.name === 'title' && f.type === 'string')) out.push({ path: 'fields', message: 'A Notion-style page needs a Text field named "title"' })
  return out
}

/** The draft as a module to paste into the site's code (`export const <name> = defineType({ … })`). */
export const draftModule = (d: TypeDraft, ctx: DraftContext = {}): string => typeModule(buildType(d, ctx))

/** A Content Structure item that opens the new type (the wizard offers to add it). */
export function structureItemFor(t: { name: string; title?: unknown; icon?: unknown; singleton?: unknown }): Json {
  return { kind: t.singleton ? 'document' : 'type', type: t.name, ...(t.title ? { title: t.title } : {}), ...(typeof t.icon === 'string' ? { icon: t.icon } : {}) }
}
