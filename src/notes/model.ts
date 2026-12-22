// TES-586: project notes, the `workspace.notes` part (docs/guides/notes.md). The data model: two built-in system document
// types, present in every schema (src/schema/builtins.ts SchemaIndex) but never part of the project's own schema (its
// definition, the schema editor, typegen, `GET …/schema`, the digest, llms.txt):
//   - separe.note: a Notion-style page (editor.mode "document"): a title and a rich-text body with images and mentions
//     of documents and people, a cover image, an emoji icon and per-note properties (the editor option's built-in
//     fields `cover`, `icon` and `extraProperties`, src/editor/expand.ts), plus the note's own fields: notebook, shared,
//     pinned, author and links. Edited with the page editor; its history is the document history. The project's schema
//     never adds fields to it: a note's own metadata is its per-note properties. Subscribers, reminders and the bell's notices are per-person
//     state in the admin database (migration 007_notes.sql), not content.
//   - separe.notebook: a named group of notes with an optional emoji icon (a note belongs to one notebook or to none).
// Both are fully private types (src/content/visibility.ts privacyOf): no website, public query, sitemap, llms.txt,
// webhook or search index ever sees them. Who reads a note is src/notes/access.ts; every write goes through
// src/notes/service.ts (the document routes refuse note types: 403 notes_api_only).
import type { Doc } from '../query/index.ts'
import type { FieldDef, TypeDef } from '../schema/types.ts'
import { PAGE_BODY_MEMBERS } from '../schema/builder.ts'
import { expandEditor } from '../editor/expand.ts'
import { withContainerBodies } from '../schema/fields/types/notion-blocks.ts' // TES-722

export const NOTE_TYPE = 'separe.note'
export const NOTEBOOK_TYPE = 'separe.notebook'
export const NOTE_TYPES: ReadonlySet<string> = new Set([NOTE_TYPE, NOTEBOOK_TYPE])
export const isNoteType = (type: unknown): boolean => typeof type === 'string' && NOTE_TYPES.has(type)
export const isNoteDoc = (d: { _type?: unknown } | null | undefined): boolean => !!d && isNoteType(d._type)

export const NOTE_LIMITS = {
  /** Characters of a note or notebook title. */
  title: 200,
  /** Blocks of a note's body. */
  blocks: 2000,
  /** Notebooks of a dataset. */
  notebooks: 200,
  /** Documents one note links to. */
  links: 50,
  /** Subscribers of one note. */
  subscribers: 100,
  /** Pending reminders of one note. */
  reminders: 10,
  /** Notes one list returns. */
  list: 200,
  /** Characters of an excerpt. */
  excerpt: 240,
  /** Characters of an icon (one emoji, with its modifiers; the editor option's limit). */
  icon: 32,
} as const

/** A note document as stored. */
export interface NoteDoc extends Doc {
  title?: string
  body?: unknown[]
  notebook?: { _type?: string; _ref: string; _weak?: boolean } | null
  shared?: boolean
  pinned?: boolean
  author?: string
  links?: { _key: string; _type?: string; _ref: string; _weak?: boolean }[]
  /** An emoji shown before the title (the editor option's built-in field). */
  icon?: string
  /** The cover image: { _type: "image", asset: { _ref }, hotspot? }. Its file follows the note's privacy. */
  cover?: { _type?: string; asset?: { _type?: string; _ref: string }; hotspot?: unknown; crop?: unknown }
  /** Per-note properties: [{ _key, _type: "property", name, kind, value, options?, to? }] (src/editor/properties.ts). */
  extraProperties?: { _key: string; _type?: string; name: string; kind: string; value?: unknown; options?: string[]; to?: string[] }[]
}

/** Fields the notes service manages; the page editor shows the title, the body, the cover, the icon and the per-note properties. */
const hidden = (f: FieldDef): FieldDef => ({ ...f, hidden: true })

/**
 * The two types for a schema. `targets`: the project's document types a note can link to and mention (every document
 * type except form submission types and singletons, as `editor.mentions: true` does for a project's own types).
 */
export function noteTypeDefs(targets: string[]): TypeDef[] {
  const to = (targets.length ? targets : [NOTEBOOK_TYPE]).map((type) => ({ type }))
  const note: TypeDef = {
    name: NOTE_TYPE, type: 'document', title: 'Note', visibility: 'private',
    description: 'A project note (the workspace module): personal to its author or shared with the project.',
    // icon, cover and noteProperties add the built-in fields (src/editor/expand.ts): a note looks like a handbook page,
    // and keeps properties of its own (the field extraProperties; project types have only their schema's fields, TES-650).
    editor: { mode: 'document', title: 'title', body: 'body', properties: [], icon: true, cover: true, noteProperties: true, mentions: true },
    // The discussion below the note: the comments engine, whether or not the comments part is on (src/notes/access.ts).
    options: { comments: true },
    preview: { select: { title: 'title' } },
    fields: [
      { name: 'title', type: 'string', title: 'Title', validation: { max: NOTE_LIMITS.title } },
      { name: 'body', type: 'array', title: 'Body', of: PAGE_BODY_MEMBERS as never },
      hidden({ name: 'notebook', type: 'reference', title: 'Notebook', to: [{ type: NOTEBOOK_TYPE }], weak: true }),
      hidden({ name: 'shared', type: 'boolean', title: 'Shared with the project' }),
      hidden({ name: 'pinned', type: 'boolean', title: 'Pinned to top' }),
      hidden({ name: 'author', type: 'string', title: 'Author' }),
      hidden({ name: 'links', type: 'array', title: 'Linked documents', of: [{ type: 'reference', to, weak: true }] }),
    ] as FieldDef[],
  }
  const notebook: TypeDef = {
    name: NOTEBOOK_TYPE, type: 'document', title: 'Notebook', visibility: 'private',
    description: 'A notebook of project notes (the workspace module).',
    preview: { select: { title: 'title' } },
    fields: [
      { name: 'title', type: 'string', title: 'Title', validation: { max: NOTE_LIMITS.title } },
      { name: 'description', type: 'text', title: 'Description' },
      { name: 'icon', type: 'string', title: 'Icon', description: 'An emoji shown before the notebook\'s name.', options: { emoji: true }, validation: { max: NOTE_LIMITS.icon } },
      hidden({ name: 'createdBy', type: 'string', title: 'Created by' }),
    ] as FieldDef[],
  }
  // TES-722: the toggles of the body hold what the body holds (mentions included), as expandSchema gives project types.
  const expanded = expandEditor(note, targets)
  return [{ ...expanded, fields: expanded.fields.map((f) => (f.name === 'body' && Array.isArray(f.of) ? { ...f, of: withContainerBodies(f.of) } : f)) }, notebook]
}

/** A stored emoji icon, or null. */
export const iconOf = (d: object): string | null => { const v = (d as { icon?: unknown }).icon; return typeof v === 'string' && v ? v : null }

/**
 * Exactly one emoji (an RGI emoji: with its skin tone, a ZWJ sequence, a flag or a keycap; one without its emoji
 * variation selector counts as the full one). Security review: nothing else, no text, markup or format characters.
 */
const ONE_EMOJI = new RegExp('^\\p{RGI_Emoji}$', 'v') // the v flag (Node 20+): the TypeScript target predates it
export function isIcon(v: unknown): boolean {
  if (typeof v !== 'string') return false
  const s = v.trim()
  return !!s && s.length <= NOTE_LIMITS.icon && (ONE_EMOJI.test(s) || ONE_EMOJI.test(`${s}\uFE0F`))
}

/** Security review: sizes of a note's properties (a value, the options of a select, the document types of a relation). */
export const NOTE_PROPERTY_LIMITS = {
  /** Characters of a text, URL, select or person value. */
  value: 2000,
  /** Options of a select or multi-select (and values of a multi-select). */
  options: 100,
  /** Characters of one option. */
  option: 100,
  /** Document types of a relation (`to`). */
  to: 50,
} as const

/** Is the note shared with the project (else personal: its author alone)? */
export const isShared = (d: object): boolean => (d as { shared?: unknown }).shared === true
/** The note's author (a user id), or null. */
export const authorOf = (d: object): string | null => { const a = (d as { author?: unknown }).author; return typeof a === 'string' && a ? a : null }

/** The Studio path of a document (under /admin): a note opens on the Notes screen, every other document in Content. */
export function studioDocPath(projectId: string, dataset: string, type: string, id: string): string {
  const base = `/p/${encodeURIComponent(projectId)}/${encodeURIComponent(dataset)}`
  return type === NOTE_TYPE ? `${base}/notes/${encodeURIComponent(id)}` : `${base}/content/${encodeURIComponent(type)}/${encodeURIComponent(id)}`
}
