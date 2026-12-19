// 0.54 (N, TES-443): Notion-style document types. `{ type: "document", editor: { mode, title, body, properties, icon,
// cover } }` turns the documents of a type into pages: the Studio shows a cover, an emoji icon, a large title, the
// properties (the type's fields) at the top and the body full width (`mode: "document"`; `"form"` keeps the normal
// editor). At schema load (src/taxonomy/expand.ts calls expandEditor, after the tree expansion) the option gets its
// built-in fields when asked:
//   icon: true  → `icon`, a string holding an emoji (options.emoji: true)
//   cover: true → `cover`, an image with hotspot
// and is normalized with its defaults resolved (title, body, properties), so the Studio, the digest and saved views
// read one shape. TES-650: pages have no properties of their own: every property is a field of the type. Only the
// built-in note type (src/notes/model.ts) keeps a list of its own (`noteProperties: true` → the field
// `extraProperties`, src/editor/properties.ts); a project's schema cannot set that flag (meta-validation refuses it). Pages stay ordinary documents: drafts, publish, history, references, GROQ and exports work unchanged.
// The article layout (`mode: "article"`: a writing canvas with `lead` and `image`) and the panels (`panels`, in the
// sidebar or below the article or the form) resolve in ./layout.ts.
// Meta-validation: src/editor/meta.ts. Docs: docs/guides/notion-style-pages.md, docs/reference/schema/types.md#document-mode.
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { isObj } from '../lib/json.ts'
import { defaultArticleImage, resolvePanels, type ResolvedPanel, type EditorPanel } from './layout.ts'

/** Field names the option can add; the type's own fields may not reuse a name whose flag is on. */
export const EDITOR_FIELD_NAMES = ['icon', 'cover'] as const
/** The keys of the `editor` option in a project's schema. */
export const EDITOR_KEYS = ['mode', 'title', 'body', 'properties', 'icon', 'cover', 'mentions', 'lead', 'image', 'panels'] as const
/** The field of the note type's own properties (`noteProperties: true`). */
export const NOTE_PROPERTIES_FIELD = 'extraProperties'
export const EDITOR_MODES = ['form', 'document', 'article'] as const
export type EditorMode = (typeof EDITOR_MODES)[number]

/** The kinds of a note's own property (`extraProperties[].kind`). */
export const PROPERTY_KINDS = ['text', 'number', 'checkbox', 'date', 'url', 'select', 'multiSelect', 'person', 'relation'] as const
export type PropertyKind = (typeof PROPERTY_KINDS)[number]
/** At most this many properties of a note's own. */
export const MAX_EXTRA_PROPERTIES = 50
/** Longest property name. */
export const MAX_PROPERTY_NAME = 100

/** The option as written on a type. */
export interface EditorOption {
  mode?: EditorMode
  /** Written: a string field name. Expanded: the resolved name, or null when the type has none. */
  title?: string | null
  /** Written: a Portable Text field name. Expanded: the resolved name, or null when the type has none. */
  body?: string | null
  properties?: string[]
  icon?: boolean
  cover?: boolean
  /** The built-in note type only: the field `extraProperties`, the note's own properties. Not a key of a project's schema. */
  noteProperties?: boolean
  /**
   * TES-482: mentions and links to documents in the body. `true`: every document type except form submission types and
   * singletons; `{ to: [{ type }] }` names the types. Adds the `mention` member and `options.links.internal` to the
   * body's block member (the expanded schema shows them there; the expanded option carries true or false).
   * TES-482 (N3): people too. In `mode: "document"` people can be mentioned by default (unset, `true`, or an object
   * without `people: false`); `false` turns mentions of documents and people off. `{ people: true }` without `to`:
   * people only.
   */
  mentions?: boolean | { to?: { type: string }[]; people?: boolean }
  /** Article mode: the standfirst under the title (a string or text field); null: none. */
  lead?: string | null
  /** Article mode: the image at the top of the sidebar (an image field); default: the featured image; null: none. */
  image?: string | null
  /** Article and form modes: titled groups of fields in the sidebar or below the main column, in order (./layout.ts). */
  panels?: EditorPanel[]
}

/** The option with its defaults resolved (the expanded schema carries this shape). */
export interface ResolvedEditor {
  mode: EditorMode
  /** The title field, or null when the type has no string field to use. */
  title: string | null
  /** The Portable Text body field, or null when the type has none. */
  body: string | null
  /** Fields shown as properties, in this order. */
  properties: string[]
  icon: boolean
  cover: boolean
  /** The note type's own properties (the field `extraProperties`). */
  noteProperties: boolean
  /** TES-482: the body takes mentions and links to documents (its block member lists the target types). */
  mentions: boolean
  /** TES-482 (N3): the body takes mentions of people (on by default in document mode). */
  people: boolean
  /** Article mode: the lead field, or null. */
  lead?: string | null
  /** Article mode: the image field, or null. */
  image?: string | null
  /** Article mode always, form mode when written: the panels with their defaults. */
  panels?: ResolvedPanel[]
}

/** A document type with the `editor` option (taxonomies and singletons are refused by meta-validation and ignored here). */
export const hasEditorOption = (t: { type?: string; editor?: unknown; taxonomy?: unknown; singleton?: unknown } | undefined): boolean =>
  t?.type === 'document' && isObj(t.editor) && !t.taxonomy && !t.singleton

/** A Portable Text field: an array with a `block` member. */
export const isPortableText = (f: Pick<FieldDef, 'type' | 'of'> | undefined): boolean =>
  f?.type === 'array' && Array.isArray(f.of) && f.of.some((m: MemberDef) => m?.type === 'block')

/** Field types without a value (layout only) are never default properties; computed inverse relations are appended by the schema expansion (src/schema/inverse.ts). */
const NO_VALUE = new Set(['message', 'inverse'])

/** Fields that are never default properties: the tree's structure fields. */
const treeFields = (t: Pick<TypeDef, 'tree'>): string[] => (isObj(t.tree) ? ['parent', 'order'] : [])

/**
 * The option with its defaults resolved, or null when the type has none. Works on the type as written and on the
 * expanded type (the built-in fields are recognised by name and skipped as default properties).
 */
export function editorOptions(t: TypeDef | undefined): ResolvedEditor | null {
  if (!t || !hasEditorOption(t)) return null
  const o = t.editor as EditorOption
  const fields = (Array.isArray(t.fields) ? t.fields : []).filter((f): f is FieldDef => isObj(f) && typeof f.name === 'string')
  const flags = { icon: o.icon === true, cover: o.cover === true, noteProperties: o.noteProperties === true }
  const builtIn = new Set<string>([...EDITOR_FIELD_NAMES.filter((n) => flags[n]), ...(flags.noteProperties ? [NOTE_PROPERTIES_FIELD] : [])])
  const title = typeof o.title === 'string' && o.title ? o.title
    : fields.find((f) => f.name === 'title' && f.type === 'string')?.name ?? null
  const body = typeof o.body === 'string' && o.body ? o.body : fields.find((f) => isPortableText(f))?.name ?? null
  const skip = new Set([title, body, ...builtIn, ...treeFields(t)].filter((x): x is string => !!x))
  const properties = Array.isArray(o.properties)
    ? o.properties.filter((p): p is string => typeof p === 'string')
    : fields.filter((f) => !skip.has(f.name) && f.hidden !== true && !NO_VALUE.has(f.type)).map((f) => f.name)
  const mode: EditorMode = o.mode === 'document' || o.mode === 'article' ? o.mode : 'form'
  const m = o.mentions
  const mentions = m === true || (isObj(m) && Array.isArray(m.to) && m.to.length > 0)
  // TES-482 (N3): people are mentionable in a page body unless mentions are off or the object says people: false.
  // The expanded option carries `people` itself (expanding twice keeps it).
  const resolved = (o as { people?: unknown }).people
  // An article's body takes people only when asked ({ people: true }).
  const people = !!body && (typeof resolved === 'boolean' ? resolved
    : mode === 'document' ? m === undefined || m === true || (isObj(m) && m.people !== false)
      : mode === 'article' && isObj(m) && m.people === true)
  // The article layout: the lead and the image (default: the featured image); the panels with the article, or as written.
  const field = (v: unknown) => (typeof v === 'string' && v ? v : null)
  const article = mode === 'article'
    ? { lead: field(o.lead), image: o.image === null ? null : field(o.image) ?? defaultArticleImage(t), panels: resolvePanels(o.panels) }
    : o.panels !== undefined ? { panels: resolvePanels(o.panels) } : {}
  return { mode, title, body, properties, ...flags, mentions, people, ...article }
}

/** The definition of a note's own property (`extraProperties[]`). */
export const PROPERTY_MEMBER: MemberDef = {
  type: 'object', name: 'property', title: 'Property',
  fields: [
    { name: 'name', type: 'string', title: 'Name', validation: { required: true, max: MAX_PROPERTY_NAME } },
    { name: 'kind', type: 'string', title: 'Kind', options: { list: [...PROPERTY_KINDS] }, validation: { required: true } },
    { name: 'value', type: 'json', title: 'Value', description: 'Matches the kind: text, url, date and person a string, number a number, checkbox true/false, select one of options, multiSelect a list of options, relation a list of weak references [{ _type: "reference", _ref, _weak: true }] (plain ids are accepted).' },
    { name: 'options', type: 'array', title: 'Options', description: 'The choices of a select or multiSelect property.', of: [{ type: 'string' }] },
    { name: 'to', type: 'array', title: 'Document types', description: 'The document types a relation property may point to (empty or missing: any).', of: [{ type: 'string' }] },
  ],
}

/** The built-in fields the option adds (in this order: icon, cover, the note's own properties). */
function builtInFields(t: TypeDef, r: ResolvedEditor): FieldDef[] {
  // With document-level i18n each translation has its own values (copied when a translation is created); with
  // field-level i18n the values are shared by every language and never sent to translation.
  const translate = { translate: t.i18n === 'document' ? 'copy' as const : 'ignore' as const }
  const out: FieldDef[] = []
  if (r.icon) out.push({ name: 'icon', type: 'string', title: 'Icon', description: 'An emoji shown before the title, in the page tree and in links to the page.', options: { emoji: true, ...translate }, validation: { max: 32 } })
  if (r.cover) out.push({ name: 'cover', type: 'image', title: 'Cover', description: 'A wide image across the top of the page.', options: { hotspot: true, ...translate } })
  if (r.noteProperties) {
    out.push({ name: NOTE_PROPERTIES_FIELD, type: 'array', title: 'Note properties',
      description: `The note's own properties (at most ${MAX_EXTRA_PROPERTIES}; names unique, case-insensitive): { name, kind: ${PROPERTY_KINDS.join(' | ')}, value, options? }. Read one with extraProperties[name == "Owner"][0].value.`,
      options: translate, of: [PROPERTY_MEMBER] })
  }
  return out
}

/**
 * TES-482: the body field with mentions and links to documents: the `mention` member in its block member's `of` and
 * `options.links.internal`, both to `to`. A body that already declares one of them keeps its own. (N3) `people`: the
 * mention member takes people too; `to` null: people only (no links to documents are added).
 */
function withMentions(body: FieldDef, to: { type: string }[] | null, people: boolean): FieldDef {
  if (!Array.isArray(body.of)) return body
  return { ...body, of: body.of.map((m) => {
    if (m?.type !== 'block') return m
    const of = Array.isArray(m.of) ? m.of : []
    const member = { type: 'mention', ...(to ? { to } : {}), ...(people ? { people: true } : {}) }
    // An inline member of its own named "mention" (an object type) keeps the name: nothing is added.
    const next = { ...m, of: of.some((x) => x?.type === 'mention' || x?.name === 'mention') ? of : [...of, member] }
    if (!to) return next
    const links = isObj(m.options?.links) ? (m.options!.links as Record<string, unknown>) : {}
    return { ...next, options: { ...(m.options ?? {}), links: links.internal !== undefined ? links : { ...links, internal: { to } } } }
  }) }
}

/**
 * A type with the `editor` option as the document type the rest of the system works with: its fields plus the built-in
 * ones, the option normalized. `mentionTargets`: the default targets of `mentions: true` (the schema's document types
 * without form submission types and singletons; src/taxonomy/expand.ts).
 */
export function expandEditor(t: TypeDef, mentionTargets: string[] = []): TypeDef {
  const r = editorOptions(t)
  if (!r) return t
  const builtIn = builtInFields(t, r)
  const names = new Set(builtIn.map((f) => f.name))
  // Own fields with a built-in name are refused by meta-validation; the expanded type keeps the built-in one.
  let own = (Array.isArray(t.fields) ? t.fields : []).filter((f) => !names.has(f?.name))
  if ((r.mentions || r.people) && r.body) {
    const o = (t.editor as EditorOption).mentions
    const to = !r.mentions ? null : isObj(o) && Array.isArray(o.to) ? o.to.filter((x) => isObj(x) && typeof x.type === 'string').map((x) => ({ type: x.type })) : mentionTargets.map((type) => ({ type }))
    own = own.map((f) => (f.name === r.body ? withMentions(f, to, r.people) : f))
  }
  return { ...t, editor: r, fields: [...own, ...builtIn] }
}
