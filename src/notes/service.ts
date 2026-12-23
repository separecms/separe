// TES-586: project notes, the `workspace.notes` part (docs/guides/notes.md). Notes and notebooks are documents of the built-in
// private types separe.note and separe.notebook (src/notes/model.ts), written here only: the document routes refuse
// them (403 notes_api_only), so the rules below hold for the Studio, the HTTP API and agents alike.
//
// Who may do what (reads: src/notes/access.ts):
//   - use notes at all: the module on; a person (a Studio session or an agent credential acting for one) with
//     content:read in the dataset, or a project token with content:write. Anonymous callers get 401, others 403
//     notes_forbidden.
//   - write (create, edit, pin, move, link, set reminders): content:write in the dataset, and read access to the note.
//     "See as another user" never writes (403 notes_see_as): a note carries its author.
//   - personal notes (`shared` not true) belong to their author: only the author reads, edits, shares or deletes them.
//     A project token without a person writes shared notes only (a personal note needs a person: 400 note_needs_person).
//   - share or make personal: the author only (making a shared note personal hides it from everyone else).
//   - a new note without a visibility is personal; a reminder for a day alone is at 09:00 in the project's time zone.
//   - delete: the author, or a project admin for a shared note. A deleted note goes to the Trash (TES-649: the Trash
//     screen, restore with POST …/trash/<dataset>/restore { kind: "notes", id }) and its pending reminders are cancelled.
//   - copy a note into a page of the project (TES-891, ./pages.ts): the author only; a personal note only when asked for.
//   - notebooks: create and rename with content:write; delete with admin, or as the person who created it. Notes of a
//     deleted notebook stay, without a notebook.
// Writes go through ContentService with `notes: true` (history, revisions grouped per author and minute, validation,
// files following the note's privacy, page mentions).
// A note is a Notion-style page: an emoji icon, a cover image and per-note properties (the API's `properties`, stored
// as the editor option's `extraProperties`) besides its title and body. The cover is a file like the body's images: an
// upload into a note is a private file whose readers are the note's readers (ContentService.canRead of a private asset),
// so a personal note's cover is its author's alone on every path (private-url, Media, exports, erase). A note may use a
// private file only when the caller may read it or nothing else uses it yet (a fresh upload): linking someone else's
// file into one's own note would otherwise make it readable (422 note_file_invalid). Activity: note.* events for shared notes only (a personal note
// leaves no trace for others), with rapid edits grouped like content edits.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { Mutation } from '../content/service.ts'
import type { TypeDef } from '../schema/types.ts'
import { SepareError, badRequest, unauthorized } from '../lib/errors.ts'
import { pageInfo, readPaging, type PageInfo } from '../lib/paging.ts'
import { newKey } from '../lib/ids.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { noteDoc, noteDocs, noteUntrusted } from '../lib/read-tracker.ts' // TES-935
import { can, personOf, uploaderKey } from '../auth/permissions.ts'
import { assetUploader } from '../media/uploads.ts'
import { dropUnusedPrivateFiles } from './files.ts'
import { moduleEnabled, moduleDisabled } from '../modules.ts'
import { zonedToUtc } from '../lib/time-zone.ts'
import { isTimeZone } from '../setup/project.ts'
import type { Project } from '../store/types.ts'
import { assertDatasetWritable } from '../content/freeze.ts'
import { removeOwnForGood } from '../content/trash.ts' // TES-660
import { assertNotAiDestroy } from '../ai/runtime/scope.ts'
import { historySettings } from '../content/retention.ts'
import { people, type People } from '../content/people.ts'
import { comments } from '../comments/service.ts'
import { blockToInlineMarkdown } from '../content/markdown.ts'
import { documentTitle } from '../schema/title.ts'
import { NOTEBOOK_TYPE, NOTE_LIMITS, NOTE_PROPERTY_LIMITS, NOTE_TYPE, authorOf, iconOf, isIcon, isShared, studioDocPath, type NoteDoc } from './model.ts'
import { collectRefs } from '../content/views.ts'
import { MAX_EXTRA_PROPERTIES, MAX_PROPERTY_NAME, PROPERTY_KINDS } from '../editor/expand.ts'
import { canReadNote, isSeeAs, usesNotes } from './access.ts'
import { noteState, notesNotify } from './notify.ts'
import { copyNote, workedOnPages, type CopyInput, type PageView } from './pages.ts' // TES-891
import type { ActivityAction } from '../activity/actions.ts'

export interface PersonRef { id: string; name: string; avatar?: string; former?: true }
export interface NotebookView { id: string; title: string; description: string | null; icon: string | null; notes: number; createdAt: string; updatedAt: string; can: { edit: boolean; delete: boolean } }
export interface LinkView { id: string; type: string; title: string | null; typeTitle: string | null; readable: boolean }
/** A per-note property as the API shows and takes it (stored with a `_key` in `extraProperties`). */
export interface NoteProperty { _key?: string; name: string; kind: string; value?: unknown; options?: string[]; to?: string[] }
/** The cover as stored: an image value whose asset is a library or private image. */
export interface NoteCover { _type: 'image'; asset: { _type: 'reference'; _ref: string }; hotspot?: unknown; crop?: unknown }
/** The fields of a note's page: versioned content (history, restore, notices). The API calls extraProperties "properties". */
const PAGE_FIELDS = ['title', 'body', 'icon', 'cover', 'extraProperties']
export interface NoteView {
  id: string
  title: string
  /** The note's emoji icon, or null. */
  icon: string | null
  excerpt: string
  notebook: { id: string; title: string; icon: string | null } | null
  visibility: 'personal' | 'shared'
  pinned: boolean
  author: PersonRef | null
  createdAt: string
  updatedAt: string
  rev: string
  /** Comment threads on the note (its discussion): open and resolved threads, and comments. */
  comments: { open: number; resolved: number; comments: number }
  links: LinkView[]
  /** The caller follows the note; how many people do. */
  subscribed: boolean
  subscribers: number
  /** The earliest pending reminder, and how many are pending. */
  reminder: { next: string | null; pending: number }
  studioUrl: string
  can: { edit: boolean; delete: boolean; share: boolean; subscribe: boolean }
}
export interface NoteDetail extends NoteView {
  body: unknown[]
  /** The cover image, or null. A personal note's cover is a private file only its author reads. */
  cover: NoteCover | null
  /** The per-note properties, in order. */
  properties: NoteProperty[]
  subscriberList: PersonRef[]
  reminders: { id: string; at: string; text: string | null; by: PersonRef | null; sentAt: string | null; createdAt: string }[]
}

export interface NoteInput {
  title?: unknown
  /** Portable Text blocks, or Markdown (converted by the write pipeline). */
  body?: unknown
  notebook?: unknown
  /** "personal" | "shared" (or `shared: boolean`). */
  visibility?: unknown
  shared?: unknown
  pinned?: unknown
  /** Document ids the note links to. */
  links?: unknown
  /** One emoji (null removes it). */
  icon?: unknown
  /** An image asset id, or an image value { asset: { _ref }, hotspot? } (null removes it). */
  cover?: unknown
  /** The per-note properties: the full list [{ name, kind, value?, options?, to? }] (null removes them). */
  properties?: unknown
  /** People who follow the note besides the author (create only; later: subscribe). */
  subscribers?: unknown
}

export interface ListQuery { notebook?: unknown; visibility?: unknown; pinned?: unknown; q?: unknown; linkedTo?: unknown; /** TES-891: also the pages the caller works with */ withPages?: unknown; page?: unknown; pageSize?: unknown; sort?: unknown; order?: unknown }

const ID = /^[A-Za-z0-9_][A-Za-z0-9_.-]{0,127}$/
const notFound = (id: string) => new SepareError(404, 'note_not_found', `Note ${id} not found`, { details: { id }, hint: 'List the notes you may read with GET …/notes/<dataset> (MCP list_notes). Personal notes exist for their author only.' })
const notebookNotFound = (id: string) => new SepareError(404, 'notebook_not_found', `Notebook ${id} not found`, { details: { id }, hint: 'List the notebooks with GET …/notes/<dataset>/notebooks (MCP list_notes returns them)' })

/** The plain text of a note's body, for excerpts and emails. */
export function bodyText(body: unknown, max: number = NOTE_LIMITS.excerpt): string {
  if (!Array.isArray(body)) return ''
  let out = ''
  for (const b of body) {
    if (!isObj(b) || b._type !== 'block') continue
    const t = blockToInlineMarkdown(b as never).replace(/[*_`~]|\[([^\]]*)\]\([^)]*\)/g, '$1').replace(/\s+/g, ' ').trim()
    if (!t) continue
    out = out ? `${out}${/[.!?:;…]$/.test(out) ? ' ' : ' · '}${t}` : t // blocks that end without a stop (list items, headings) read apart
    if (out.length > max) break
  }
  return out.length > max ? `${out.slice(0, max - 1).trimEnd()}…` : out
}

export class NotesService {
  app: App
  constructor(app: App) { this.app = app }

  // ================================================================ access

  /** May the caller use notes in this dataset (and write, with `write`)? */
  check(ctx: Ctx, o: { write?: boolean } = {}): void {
    if (!moduleEnabled(this.app, 'workspace.notes', ctx.project.id)) throw moduleDisabled('workspace.notes', ctx.project.id)
    const a = ctx.access
    if (a.principal.kind === 'anonymous') throw unauthorized('Notes are private: sign in to the Studio or send a token', 'Send Authorization: Bearer <token> (a person\'s agent credential, or a project token with content:write)')
    if (!usesNotes(a, ctx.ds.name)) {
      throw new SepareError(403, 'notes_forbidden', can(a, 'content:read', ctx.ds.name) ? 'Notes are private: a project token reads and writes them only with content:write' : 'Notes need read access to the dataset', {
        hint: can(a, 'content:read', ctx.ds.name) ? 'Website tokens never read notes. Use a person\'s agent credential (MCP OAuth or a personal agent token) or a token with content:write' : 'Ask a project admin for a role (or a token) with content:read in this dataset',
      })
    }
    if (o.write) {
      if (!can(a, 'content:write', ctx.ds.name)) throw new SepareError(403, 'forbidden', 'Writing notes needs content:write in this dataset', { details: { required: 'content:write' }, hint: 'Ask a project admin for an editor role, or read the notes shared with you' })
      if (isSeeAs(a)) throw new SepareError(403, 'notes_see_as', 'Notes cannot be written while you see the Studio as another user', { hint: 'Exit "See as another user" first: a note carries its author' })
      assertDatasetWritable(this.app.admin, ctx.project.id, ctx.ds.name)
    }
  }

  #raw(ctx: Ctx) { return this.app.store.load(ctx.ds) }
  #me(ctx: Ctx): string | null { return personOf(ctx.access) }

  /** A note the caller may read, or 404 note_not_found (personal notes of others do not exist for the caller). */
  note(ctx: Ctx, id: unknown): NoteDoc {
    if (typeof id !== 'string' || !ID.test(id)) throw badRequest('id must be a note id', undefined, 'e.g. "note-launch-checklist"')
    const d = this.#raw(ctx).get(id) as NoteDoc | undefined
    if (!d || d._type !== NOTE_TYPE || !canReadNote(this.app, ctx, d)) throw notFound(id)
    return d
  }

  #notebook(ctx: Ctx, id: string): Doc {
    const d = this.#raw(ctx).get(id)
    if (!d || d._type !== NOTEBOOK_TYPE) throw notebookNotFound(id)
    return d
  }

  /** Every note the caller may read in the dataset. */
  #readable(ctx: Ctx): NoteDoc[] {
    return (this.app.content.view(ctx.ds, 'raw').byType(NOTE_TYPE) as NoteDoc[]).filter((d) => !d._id.startsWith('drafts.') && canReadNote(this.app, ctx, d))
  }

  #isAuthor(ctx: Ctx, d: NoteDoc): boolean { const me = this.#me(ctx); return !!me && authorOf(d) === me }
  #canEdit(ctx: Ctx, d: NoteDoc): boolean { return can(ctx.access, 'content:write', ctx.ds.name) && !isSeeAs(ctx.access) && (isShared(d) || this.#isAuthor(ctx, d)) }
  #canDelete(ctx: Ctx, d: NoteDoc): boolean { return this.#canEdit(ctx, d) && (this.#isAuthor(ctx, d) || (isShared(d) && can(ctx.access, 'admin', ctx.ds.name))) }

  // ================================================================ views

  #people(ctx: Ctx) { return people(this.app, ctx.project, ctx.access) }
  #person(labels: People, id: string | null): PersonRef | null {
    if (!id) return null
    const l = labels.label(id)
    return { id, name: l.name, ...(l.avatar ? { avatar: l.avatar } : {}), ...(l.former ? { former: true as const } : {}) }
  }

  #links(ctx: Ctx, d: NoteDoc): LinkView[] {
    const raw = this.#raw(ctx)
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    return (Array.isArray(d.links) ? d.links : []).filter((l) => isObj(l) && typeof l._ref === 'string').map((l) => {
      const doc = raw.get(`drafts.${l._ref}`) ?? raw.get(l._ref)
      const readable = !!doc && this.app.content.canRead(ctx, doc)
      const t = readable ? schema.get(doc!._type) : undefined
      return { id: l._ref, type: readable ? doc!._type : '', title: readable ? documentTitle(t, doc!, locale) || null : null, typeTitle: t?.title ?? (readable ? doc!._type : null), readable }
    })
  }

  view(ctx: Ctx, d: NoteDoc, extras: { counts?: Record<string, { open: number; resolved: number; comments: number }>; labels?: People; notebooks?: Map<string, { title: string; icon: string | null }> } = {}): NoteView {
    noteDoc(d, ctx.ds) // TES-935: inside an AI tool call: who wrote the note decides what the run may do next
    const labels = extras.labels ?? this.#people(ctx)
    const nb = d.notebook?._ref
    const nbDoc = nb ? extras.notebooks?.get(nb) ?? (() => { const x = this.#raw(ctx).get(nb); return x?._type === NOTEBOOK_TYPE ? { title: String(x.title ?? ''), icon: iconOf(x) } : undefined })() : undefined
    const state = noteState(this.app, ctx, d._id, this.#me(ctx))
    const counts = extras.counts?.[d._id] ?? { open: 0, resolved: 0, comments: 0 }
    return {
      id: d._id, title: typeof d.title === 'string' ? d.title : '', icon: iconOf(d), excerpt: bodyText(d.body),
      notebook: nb && nbDoc !== undefined ? { id: nb, title: nbDoc.title, icon: nbDoc.icon } : null,
      visibility: isShared(d) ? 'shared' : 'personal', pinned: d.pinned === true, author: this.#person(labels, authorOf(d)),
      createdAt: String(d._createdAt ?? ''), updatedAt: String(d._updatedAt ?? d._createdAt ?? ''), rev: String(d._rev ?? ''),
      comments: counts, links: this.#links(ctx, d), subscribed: state.subscribed, subscribers: state.subscribers, reminder: state.reminder,
      studioUrl: `${this.app.config.publicUrl}/admin${studioDocPath(ctx.project.id, ctx.ds.name, NOTE_TYPE, d._id)}`,
      can: { edit: this.#canEdit(ctx, d), delete: this.#canDelete(ctx, d), share: this.#canEdit(ctx, d) && this.#isAuthor(ctx, d), subscribe: !!this.#me(ctx) && !isSeeAs(ctx.access) },
    }
  }

  #counts(ctx: Ctx, ids: string[]): Record<string, { open: number; resolved: number; comments: number }> {
    if (!ids.length) return {}
    try { return comments(this.app).counts(ctx, ids.slice(0, 500)) } catch { return {} }
  }

  /** The notebooks of the dataset (every note reader sees them), with how many of the caller's readable notes each holds. */
  notebooks(ctx: Ctx, readable?: NoteDoc[]): NotebookView[] {
    this.check(ctx)
    const notes = readable ?? this.#readable(ctx)
    const per = new Map<string, number>()
    for (const n of notes) { const r = n.notebook?._ref; if (r) per.set(r, (per.get(r) ?? 0) + 1) }
    const me = this.#me(ctx)
    const writer = can(ctx.access, 'content:write', ctx.ds.name) && !isSeeAs(ctx.access)
    return (this.app.content.view(ctx.ds, 'raw').byType(NOTEBOOK_TYPE) as Doc[]).filter((d) => !d._id.startsWith('drafts.'))
      .map((d) => ({ id: d._id, title: String(d.title ?? ''), description: typeof d.description === 'string' && d.description ? d.description : null, icon: iconOf(d), notes: per.get(d._id) ?? 0,
        createdAt: String(d._createdAt ?? ''), updatedAt: String(d._updatedAt ?? ''), can: { edit: writer, delete: writer && (can(ctx.access, 'admin', ctx.ds.name) || (!!me && d.createdBy === me)) } }))
      .sort((a, b) => a.title.localeCompare(b.title) || a.id.localeCompare(b.id))
  }

  /**
   * The notes the caller may read: pinned first, then the newest (by when they were written). Filters: notebook (an id, or "none"),
   * visibility, pinned, q (words in the title or the text), linkedTo (a document id). TES-638: `page` and `pageSize`
   * (default and max 200), the one sort `created` (pinned notes stay first) and `order`, with the paging answer.
   * TES-891: `withPages` adds `workedOn`, the pages the caller works with (q applies to their titles; empty with a
   * filter only notes have).
   */
  list(ctx: Ctx, q: ListQuery = {}): { notes: NoteView[]; notebooks: NotebookView[]; workedOn?: PageView[] } & PageInfo {
    this.check(ctx)
    const all = this.#readable(ctx)
    const notebook = typeof q.notebook === 'string' && q.notebook ? q.notebook : null
    const vis = q.visibility === 'personal' || q.visibility === 'shared' ? q.visibility : null
    if (q.visibility !== undefined && q.visibility !== null && q.visibility !== '' && !vis) throw badRequest('visibility is personal or shared')
    const pinned = q.pinned === true || q.pinned === 'true' ? true : q.pinned === false || q.pinned === 'false' ? false : null
    const words = typeof q.q === 'string' ? q.q.toLowerCase().split(/\s+/).filter(Boolean).slice(0, 10) : []
    const linked = typeof q.linkedTo === 'string' && q.linkedTo ? q.linkedTo.replace(/^drafts\./, '') : null
    const paging = readPaging(q as Record<string, unknown>, { sorts: ['created'] as const, defaultPageSize: NOTE_LIMITS.list, maxPageSize: NOTE_LIMITS.list })
    const dir = paging.order === 'asc' ? -1 : 1
    const hit = all.filter((d) => {
      if (notebook === 'none' ? !!d.notebook?._ref && this.#raw(ctx).get(d.notebook._ref)?._type === NOTEBOOK_TYPE : notebook && d.notebook?._ref !== notebook) return false
      if (vis && (isShared(d) ? 'shared' : 'personal') !== vis) return false
      if (pinned !== null && (d.pinned === true) !== pinned) return false
      if (linked && !(Array.isArray(d.links) && d.links.some((l) => l?._ref === linked))) return false
      if (words.length) {
        const hay = `${d.title ?? ''} ${bodyText(d.body, 20_000)}`.toLowerCase()
        if (!words.every((w) => hay.includes(w))) return false
      }
      return true
    }).sort((a, b) => Number(b.pinned === true) - Number(a.pinned === true) || dir * (String(b._createdAt ?? '').localeCompare(String(a._createdAt ?? '')) || a._id.localeCompare(b._id)))
    const page = hit.slice(paging.offset, paging.offset + paging.pageSize)
    noteDocs(page, ctx.ds) // TES-935: also when there are none
    const labels = this.#people(ctx)
    const books = this.notebooks(ctx, all)
    const names = new Map(books.map((b) => [b.id, { title: b.title, icon: b.icon }]))
    const counts = this.#counts(ctx, page.map((d) => d._id))
    return { notes: page.map((d) => this.view(ctx, d, { counts, labels, notebooks: names })), notebooks: books,
      ...(q.withPages === true || q.withPages === 'true' ? { workedOn: notebook || vis || pinned !== null || linked ? [] : workedOnPages(this.app, ctx, { words }) } : {}), ...pageInfo(paging, hit.length) }
  }

  /** One note with its body, subscribers and reminders. */
  get(ctx: Ctx, id: unknown): NoteDetail {
    this.check(ctx)
    const d = this.note(ctx, id)
    const labels = this.#people(ctx)
    const state = noteState(this.app, ctx, d._id, this.#me(ctx), { detail: true })
    if (state.reminders?.some((r) => r.text)) noteUntrusted(NOTE_TYPE) // TES-935: nothing records whether an agent wrote a reminder's text
    return {
      ...this.view(ctx, d, { counts: this.#counts(ctx, [d._id]), labels }),
      body: Array.isArray(d.body) ? d.body : [],
      cover: isObj(d.cover) && isObj(d.cover.asset) && typeof d.cover.asset._ref === 'string' ? d.cover as NoteCover : null,
      properties: (Array.isArray(d.extraProperties) ? d.extraProperties : []).filter((p) => isObj(p)).map((p) => ({
        _key: p._key, name: p.name, kind: p.kind, value: p.value ?? null, ...(Array.isArray(p.options) ? { options: p.options } : {}), ...(Array.isArray(p.to) ? { to: p.to } : {}),
      })),
      subscriberList: (state.list ?? []).map((u) => this.#person(labels, u)!).filter(Boolean),
      reminders: (state.reminders ?? []).map((r) => ({ id: r.id, at: r.at, text: r.text, by: this.#person(labels, r.created_by), sentAt: r.sent_at, createdAt: r.created_at })),
    }
  }

  /** The note type for the Studio's page editor: the resolved type with its page fields only (the rest is the side column). */
  editorType(ctx: Ctx): TypeDef {
    this.check(ctx)
    const t = this.app.schemas.get(ctx.project.id).get(NOTE_TYPE)!
    return { ...t, fields: t.fields.filter((f) => PAGE_FIELDS.includes(f.name)) }
  }

  // ================================================================ writes

  #visibility(input: NoteInput): boolean | undefined {
    if (input.visibility !== undefined && input.visibility !== null) {
      if (input.visibility !== 'personal' && input.visibility !== 'shared') throw badRequest('visibility is "personal" or "shared"', undefined, '"visibility": "shared" shares the note with the project')
      return input.visibility === 'shared'
    }
    if (input.shared !== undefined && input.shared !== null) {
      if (typeof input.shared !== 'boolean') throw badRequest('shared must be true or false')
      return input.shared
    }
    return undefined
  }

  #title(v: unknown): string {
    if (typeof v !== 'string') throw badRequest('title must be a string')
    const t = v.replace(/\s+/g, ' ').trim()
    if (t.length > NOTE_LIMITS.title) throw new SepareError(422, 'note_title_too_long', `A title has at most ${NOTE_LIMITS.title} characters`, { hint: 'Shorten the title; the rest belongs in the body' })
    return t
  }

  #body(v: unknown): unknown {
    // Markdown: the write pipeline turns it into blocks. 0.121: a mention written the way comments and discussions write
    // it, <@user id>, becomes a page mention @[](user:<id>) (the name is never stored).
    if (typeof v === 'string') return v.replace(/<@([A-Za-z0-9_-]{1,64})>/g, '@[](user:$1)')
    if (!Array.isArray(v)) throw badRequest('body is Portable Text (an array of blocks) or Markdown (a string)')
    if (v.length > NOTE_LIMITS.blocks) throw new SepareError(413, 'too_large', `A note has at most ${NOTE_LIMITS.blocks} blocks`, { hint: 'Split it into several notes' })
    return v
  }

  #icon(v: unknown): string | null {
    if (v === null || v === '') return null
    if (!isIcon(v)) throw new SepareError(422, 'note_icon_invalid', 'icon is one emoji', { details: { received: typeof v === 'string' ? v.slice(0, 40) : typeof v }, hint: 'e.g. "📝"; null removes it' })
    return (v as string).trim()
  }

  /** The cover as stored, from an asset id or an image value; the file must be an image the caller may use here. */
  #cover(ctx: Ctx, noteId: string, v: unknown, before?: NoteDoc): NoteCover | null {
    if (v === null || v === '') return null
    const ref = typeof v === 'string' ? v : isObj(v) ? (typeof v.asset === 'string' ? v.asset : isObj(v.asset) && typeof v.asset._ref === 'string' ? v.asset._ref : null) : null
    if (!ref) {
      throw new SepareError(422, 'note_cover_invalid', 'cover is an image asset id or { "asset": { "_ref": "<image asset id>" }, "hotspot"?: { "x", "y", "width", "height" } }', {
        hint: 'Upload the image first (upload_asset; private: true keeps it with the note), or pick one from the media library (list_assets), then pass its id. null removes the cover',
      })
    }
    const asset = this.#raw(ctx).get(ref)
    // The same answer for a missing file and one the caller may not use (#usableFiles): no probing for files.
    if (!asset || asset._type !== 'separe.imageAsset') throw coverInvalid(ref)
    try { this.#usableFiles(ctx, noteId, [ref], before) } catch { throw coverInvalid(ref) }
    // Security review: the hotspot and the crop are numbers only (a reference hidden in them would reach the file check
    // of no one, yet make a file readable through this note).
    const out: NoteCover = { _type: 'image', asset: { _type: 'reference', _ref: ref } }
    const hotspot = isObj(v) ? numbers(v.hotspot, ['x', 'y', 'width', 'height']) : null
    const crop = isObj(v) ? numbers(v.crop, ['top', 'bottom', 'left', 'right']) : null
    if (hotspot) out.hotspot = hotspot
    if (crop) out.crop = crop
    return out
  }

  /**
   * Security: the private files a write newly brings into a note (every reference of the new values, wherever it
   * sits). Each must be the caller's own upload, or a file the caller may read where something already uses it (a
   * document, a note, a note's history or Trash). Otherwise pointing one's own note at someone else's file (the
   * picture of a personal note, a form upload, someone's fresh upload) would make it readable through that note. A
   * missing file is left to the write pipeline (asset_missing).
   */
  #usableFiles(ctx: Ctx, noteId: string, refs: string[], before?: NoteDoc) {
    const had = new Set(before ? collectRefs(before).map((r) => r.id) : [])
    const raw = this.#raw(ctx)
    const me = uploaderKey(ctx.access)
    for (const id of new Set(refs)) {
      if (had.has(id) || !id.startsWith('private-')) continue
      const a = raw.get(id)
      if (!a || a.private !== true) continue
      if (assetUploader(this.app.admin.db, ctx.ds.id, id) === me) continue
      const used = this.app.content.referrers(ctx.ds, id).some((src) => src !== id && src.replace(/^drafts\./, '') !== noteId) || this.app.content.noteOnlyAssets(ctx.ds).has(id)
      if (used && this.app.content.canRead(ctx, a)) continue
      throw new SepareError(422, 'note_file_invalid', `No file you may use has the id ${id}`, { details: { id }, hint: 'Upload the file into the note (upload_asset with private: true), or use one from the media library' })
    }
  }

  /**
   * Security review: a private file a write took out of a note (a replaced cover, a removed picture) that nothing
   * holds any more (no document, no earlier version, no Trash, no waiting change) is deleted with its blob. Left
   * alone it would be a file nothing uses, which callers who read all content may open: a personal note's file must
   * never become that. A file an earlier version holds stays the note's (ContentService.noteOnlyAssets).
   */
  #dropUnusedFiles(ctx: Ctx, before: NoteDoc, after: NoteDoc | undefined) {
    const now = new Set(after ? collectRefs(after).map((r) => r.id) : [])
    const gone = [...new Set(collectRefs(before).map((r) => r.id))].filter((id) => id.startsWith('private-') && !now.has(id) && this.#raw(ctx).get(id)?.private === true)
    if (!gone.length) return
    // Deleted only in state "unused" (a fresh scan of documents, history, the Trash and waiting changes).
    dropUnusedPrivateFiles(this.app, ctx.project, ctx.ds, gone)
  }

  /** The per-note properties as stored: names unique (ignoring case), kinds from the list; values are checked on write. */
  #properties(ctx: Ctx, v: unknown, current: NoteDoc['extraProperties'] = []): NonNullable<NoteDoc['extraProperties']> {
    const shape = `Each property is { "name", "kind": ${PROPERTY_KINDS.map((k) => `"${k}"`).join(' | ')}, "value"?, "options"? (select, multiSelect), "to"? (relation: document types) }`
    if (!Array.isArray(v)) throw new SepareError(422, 'note_properties_invalid', 'properties is the full list: [{ "name": "Status", "kind": "select", "value": "Draft", "options": ["Draft", "Final"] }]', { hint: `${shape}; null removes every property` })
    if (v.length > MAX_EXTRA_PROPERTIES) throw new SepareError(422, 'note_properties_invalid', `A note has at most ${MAX_EXTRA_PROPERTIES} properties`, { hint: 'Keep the ones that matter; the rest belongs in the text' })
    const keys = new Map((current ?? []).filter((p) => isObj(p)).map((p) => [String(p.name ?? '').toLowerCase(), p._key]))
    const seen = new Set<string>()
    const used = new Set<string>()
    return v.map((p, i) => {
      const bad = (message: string) => new SepareError(422, 'note_properties_invalid', `properties[${i}]: ${message}`, { details: { index: i }, hint: shape })
      if (!isObj(p)) throw bad('a property is an object')
      const name = typeof p.name === 'string' ? p.name.replace(/\s+/g, ' ').trim() : ''
      if (!name) throw bad('name is required')
      if (name.length > MAX_PROPERTY_NAME) throw bad(`name has at most ${MAX_PROPERTY_NAME} characters`)
      if (seen.has(name.toLowerCase())) throw bad(`another property is named "${name}" (names are unique, ignoring case)`)
      seen.add(name.toLowerCase())
      if (!(PROPERTY_KINDS as readonly unknown[]).includes(p.kind)) throw bad(`kind is one of ${PROPERTY_KINDS.join(', ')}`)
      // A stable key: the one sent, else the one this name had, else a new one.
      let key = typeof p._key === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(p._key) ? p._key : keys.get(name.toLowerCase()) ?? newKey()
      if (used.has(key)) key = newKey()
      used.add(key)
      const out: NonNullable<NoteDoc['extraProperties']>[number] = { _key: key, _type: 'property', name, kind: String(p.kind) }
      // Security review: sizes are bounded (a value, the options, the document types of a relation).
      const strings = (x: unknown, what: string, max: number) => {
        if (!Array.isArray(x) || x.some((s) => typeof s !== 'string')) throw bad(`${what} is a list of strings`)
        if (x.length > max) throw bad(`${what} has at most ${max} items`)
        if (x.some((s) => (s as string).length > NOTE_PROPERTY_LIMITS.option)) throw bad(`each of ${what} has at most ${NOTE_PROPERTY_LIMITS.option} characters`)
        return x as string[]
      }
      if (p.value !== undefined && p.value !== null) {
        if (p.kind === 'relation') out.value = this.#relationRefs(ctx, p.value, i)
        else if (p.kind === 'multiSelect' && Array.isArray(p.value)) out.value = strings(p.value, 'value', NOTE_PROPERTY_LIMITS.options)
        else {
          if (typeof p.value === 'string' && p.value.length > NOTE_PROPERTY_LIMITS.value) throw bad(`value has at most ${NOTE_PROPERTY_LIMITS.value} characters`)
          if (typeof p.value === 'object') throw bad(`a ${String(p.kind)} value is not an object`)
          out.value = p.value
        }
      }
      if (p.options !== undefined && p.options !== null) out.options = strings(p.options, 'options', NOTE_PROPERTY_LIMITS.options)
      if (p.to !== undefined && p.to !== null) out.to = strings(p.to, 'to', NOTE_PROPERTY_LIMITS.to)
      return out
    })
  }

  /** A relation property's value: documents the caller may read, as for links (never notes, assets or submissions). */
  #relationRefs(ctx: Ctx, v: unknown, i: number): { _type: 'reference'; _ref: string; _weak: true }[] {
    const list = Array.isArray(v) ? v : [v]
    if (list.length > NOTE_LIMITS.links) throw new SepareError(422, 'note_properties_invalid', `properties[${i}]: a relation holds at most ${NOTE_LIMITS.links} documents`, { details: { index: i } })
    const ids = [...new Set(list.map((x) => (typeof x === 'string' ? x : isObj(x) && typeof x._ref === 'string' ? x._ref : isObj(x) && typeof x.id === 'string' ? x.id : '')).map((x) => x.replace(/^drafts\./, '')))]
    return ids.map((id) => { this.#linkTarget(ctx, id); return { _type: 'reference', _ref: id, _weak: true } })
  }

  /** A document a note may point to (a link, a relation property): one the caller reads, of the project's content types. */
  #linkTarget(ctx: Ctx, id: string) {
    const doc = id ? this.#raw(ctx).get(`drafts.${id}`) ?? this.#raw(ctx).get(id) : undefined
    const t = doc ? this.app.schemas.get(ctx.project.id).get(doc._type) : undefined
    if (!id || !doc || !this.app.content.canRead(ctx, doc) || doc._type.startsWith('separe.') || !t || t.form) {
      throw new SepareError(422, 'note_link_invalid', `Cannot link to ${id || '(empty)'}: no document you may read has this id`, { details: { id }, hint: 'Link documents of the project\'s content types by id (query or search_documents finds them)' })
    }
  }

  #notebookRef(ctx: Ctx, v: unknown): { _type: 'reference'; _ref: string; _weak: true } | null {
    if (v === null || v === '' || v === 'none') return null
    if (typeof v !== 'string') throw badRequest('notebook is a notebook id (or null for none)')
    this.#notebook(ctx, v)
    return { _type: 'reference', _ref: v, _weak: true }
  }

  #linkRefs(ctx: Ctx, v: unknown, current: NoteDoc['links'] = []): NonNullable<NoteDoc['links']> {
    if (!Array.isArray(v)) throw badRequest('links is a list of document ids')
    const ids = [...new Set(v.map((x) => (typeof x === 'string' ? x : isObj(x) && typeof x._ref === 'string' ? x._ref : isObj(x) && typeof x.id === 'string' ? x.id : '')).map((x) => x.replace(/^drafts\./, '')))]
    if (ids.length > NOTE_LIMITS.links) throw new SepareError(422, 'too_many_links', `A note links to at most ${NOTE_LIMITS.links} documents`, { hint: 'Link the most relevant documents' })
    const keep = new Map((current ?? []).map((l) => [l._ref, l]))
    return ids.map((id) => {
      if (keep.has(id)) return keep.get(id)!
      this.#linkTarget(ctx, id) // only documents the caller may read, and only content documents (not notes, assets or form submissions)
      return { _key: newKey(), _type: 'reference', _ref: id, _weak: true }
    })
  }

  #write(ctx: Ctx, mutations: Mutation[], o: { dryRun?: boolean; transactionId?: string; keepCreatedAt?: boolean; quietEmails?: boolean } = {}) {
    return this.app.content.mutate(ctx, mutations, { notes: true, dryRun: o.dryRun, returnDocuments: true, ...(o.transactionId ? { transactionId: o.transactionId } : {}), ...(o.keepCreatedAt ? { keepCreatedAt: true } : {}), ...(o.quietEmails ? { quietEmails: true } : {}) })
  }

  #record(ctx: Ctx, action: ActivityAction, d: NoteDoc, summary: string, details: Record<string, unknown> = {}, coalesce = false) {
    if (!isShared(d)) return // a personal note leaves no trace for others
    const label = typeof d.title === 'string' && d.title ? d.title : null
    const e = { action, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, category: 'content' as const, docType: NOTE_TYPE,
      target: { type: 'note', id: d._id, label }, summary, details: { ...details, ...(d.notebook?._ref ? { notebook: d.notebook._ref } : {}) } }
    if (coalesce) this.app.activity.recordContent({ ...e, revision: String(d._rev ?? ''), coalesce: true })
    else this.app.activity.record(e)
  }

  /** Write a new note. The author follows it; `subscribers` adds people who may read it. */
  create(ctx: Ctx, input: NoteInput, o: { dryRun?: boolean; id?: string; transactionId?: string; /** the demo seed: a creation time in the past (project admins only, as for imports) and no emails */ createdAt?: string; quiet?: boolean } = {}): NoteDetail | { dryRun: true; note: NoteView } {
    this.check(ctx, { write: true })
    if (!isObj(input)) throw badRequest('Body must be an object', undefined, '{ "title": "Launch checklist", "body": "- [ ] Images", "visibility": "shared" }')
    const me = this.#me(ctx)
    const shared = this.#visibility(input) ?? false
    if (!shared && !me) throw new SepareError(400, 'note_needs_person', 'A personal note needs a person: a project token writes shared notes only', { hint: 'Pass "visibility": "shared", or write with a person\'s agent credential' })
    const id = o.id ?? `note-${newKey()}${newKey()}`.toLowerCase()
    if (!ID.test(id)) throw badRequest('id is invalid')
    if (this.#raw(ctx).has(id)) throw new SepareError(409, 'document_exists', `Document ${id} already exists`)
    const doc: Obj = { _id: id, _type: NOTE_TYPE, title: input.title === undefined ? '' : this.#title(input.title), shared, ...(me ? { author: me } : {}) }
    if (input.body !== undefined && input.body !== null) doc.body = this.#body(input.body)
    if (input.notebook !== undefined) { const r = this.#notebookRef(ctx, input.notebook); if (r) doc.notebook = r }
    if (input.pinned !== undefined) { if (typeof input.pinned !== 'boolean') throw badRequest('pinned must be true or false'); if (input.pinned) doc.pinned = true }
    if (input.links !== undefined && input.links !== null) { const l = this.#linkRefs(ctx, input.links); if (l.length) doc.links = l }
    if (input.icon !== undefined) { const v = this.#icon(input.icon); if (v) doc.icon = v }
    if (input.cover !== undefined) { const v = this.#cover(ctx, id, input.cover); if (v) doc.cover = v }
    if (input.properties !== undefined && input.properties !== null) { const v = this.#properties(ctx, input.properties); if (v.length) doc.extraProperties = v }
    this.#usableFiles(ctx, id, collectRefs(doc).map((r) => r.id)) // every reference of the new note (body, cover, properties)
    const extra = input.subscribers === undefined || input.subscribers === null ? [] : this.#ids(input.subscribers)
    if (o.createdAt) doc._createdAt = o.createdAt
    if (o.dryRun) {
      const r = this.#write(ctx, [{ create: doc }], { dryRun: true })
      const d = (r.documents?.find((x) => x._id === id) ?? doc) as NoteDoc
      return { dryRun: true, note: this.view(ctx, d) }
    }
    const r = this.#write(ctx, [{ create: doc }], { transactionId: o.transactionId, keepCreatedAt: !!o.createdAt, quietEmails: o.quiet })
    const d = (r.documents?.find((x) => x._id === id) ?? this.#raw(ctx).get(id)) as NoteDoc
    const subs = notesNotify(this.app)
    if (me) subs.subscribe(ctx, d, [me], me)
    if (extra.length) subs.subscribe(ctx, d, extra, me, { check: true })
    this.#record(ctx, 'note.created', d, `Wrote the note${d.title ? ` “${d.title}”` : ''}`)
    return this.get(ctx, id)
  }

  /** TES-891: copy the caller's own note into a new draft page (./pages.ts). The note stays as it is. */
  copy(ctx: Ctx, id: unknown, input: CopyInput, o: { dryRun?: boolean } = {}): ReturnType<typeof copyNote> {
    this.check(ctx, { write: true })
    const d = this.note(ctx, id)
    if (!this.#isAuthor(ctx, d)) throw new SepareError(403, 'note_not_yours', 'Only the author copies a note into a page', { hint: 'Ask the author: more people may read a page than the note' })
    return copyNote(this.app, ctx, d, input, o)
  }

  #ids(v: unknown): string[] {
    if (!Array.isArray(v) || v.some((x) => typeof x !== 'string' || !x)) throw badRequest('Pass user ids as a list of strings', undefined, '["usr_…"]')
    if (v.length > NOTE_LIMITS.subscribers) throw new SepareError(422, 'too_many_subscribers', `A note has at most ${NOTE_LIMITS.subscribers} subscribers`)
    return [...new Set(v as string[])]
  }

  /**
   * Change a note: title, body, notebook, visibility, pinned, links. `ifRevisionID` refuses the write when the note
   * changed meanwhile (409 revision_mismatch), like the editor's autosave.
   */
  update(ctx: Ctx, id: unknown, input: NoteInput & { ifRevisionID?: unknown }, o: { dryRun?: boolean } = {}): NoteDetail | { dryRun: true; note: NoteView } {
    this.check(ctx, { write: true })
    if (!isObj(input)) throw badRequest('Body must be an object', undefined, '{ "title": "New title" } or { "pinned": true }')
    const d = this.note(ctx, id)
    if (!this.#canEdit(ctx, d)) throw new SepareError(403, 'note_read_only', 'You cannot edit this note', { hint: 'Editing needs content:write in the dataset' })
    const set: Obj = {}
    const unset: string[] = []
    if (input.title !== undefined) set.title = this.#title(input.title)
    if (input.body !== undefined) { if (input.body === null) unset.push('body'); else set.body = this.#body(input.body) }
    if (input.notebook !== undefined) { const r = this.#notebookRef(ctx, input.notebook); if (r) set.notebook = r; else unset.push('notebook') }
    if (input.pinned !== undefined) { if (typeof input.pinned !== 'boolean') throw badRequest('pinned must be true or false'); if (input.pinned) set.pinned = true; else unset.push('pinned') }
    if (input.links !== undefined) { const l = input.links === null ? [] : this.#linkRefs(ctx, input.links, d.links); if (l.length) set.links = l; else unset.push('links') }
    if (input.icon !== undefined) { const v = this.#icon(input.icon); if (v) set.icon = v; else unset.push('icon') }
    if (input.cover !== undefined) { const v = this.#cover(ctx, d._id, input.cover, d); if (v) set.cover = v; else unset.push('cover') }
    if (input.properties !== undefined) { const v = input.properties === null ? [] : this.#properties(ctx, input.properties, d.extraProperties); if (v.length) set.extraProperties = v; else unset.push('extraProperties') }
    this.#usableFiles(ctx, d._id, collectRefs(set).map((r) => r.id), d) // every reference the change brings
    const shared = this.#visibility(input)
    const visChange = shared !== undefined && shared !== isShared(d)
    if (visChange) {
      if (!this.#isAuthor(ctx, d)) throw new SepareError(403, 'note_not_yours', 'Only the author shares a note or makes it personal', { hint: 'Ask the author; making a shared note personal hides it from everyone else' })
      set.shared = shared
    }
    if (!Object.keys(set).length && !unset.length) return o.dryRun ? { dryRun: true, note: this.view(ctx, d) } : this.get(ctx, d._id)
    const ifRev = typeof input.ifRevisionID === 'string' && input.ifRevisionID ? input.ifRevisionID : undefined
    const patch: Mutation = { patch: { id: d._id, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}), ...(ifRev ? { ifRevisionID: ifRev } : {}) } } as Mutation
    if (o.dryRun) {
      const r = this.#write(ctx, [patch], { dryRun: true })
      return { dryRun: true, note: this.view(ctx, (r.documents?.find((x) => x._id === d._id) ?? d) as NoteDoc) }
    }
    this.#write(ctx, [patch])
    const after = this.#raw(ctx).get(d._id) as NoteDoc
    this.#dropUnusedFiles(ctx, d, after)
    if (visChange) {
      // Shared → personal: the other subscribers no longer read it; they stop following it.
      if (!shared) notesNotify(this.app).dropUnreadable(ctx, after)
      const recordOn = shared ? after : d
      this.#record(ctx, shared ? 'note.shared' : 'note.made_personal', recordOn, shared ? `Shared the note${after.title ? ` “${after.title}”` : ''} with the project` : `Made the note${d.title ? ` “${d.title}”` : ''} personal`)
    }
    const content = PAGE_FIELDS.some((f) => set[f] !== undefined || unset.includes(f))
    if (content) this.#record(ctx, 'note.updated', after, `Updated the note${after.title ? ` “${after.title}”` : ''}`, {}, true)
    if (input.pinned !== undefined && (input.pinned === true) !== (d.pinned === true)) this.#record(ctx, input.pinned ? 'note.pinned' : 'note.unpinned', after, `${input.pinned ? 'Pinned' : 'Unpinned'} the note${after.title ? ` “${after.title}”` : ''}`)
    if (input.notebook !== undefined && (d.notebook?._ref ?? null) !== ((set.notebook as { _ref?: string } | undefined)?._ref ?? null)) this.#record(ctx, 'note.moved', after, `Moved the note${after.title ? ` “${after.title}”` : ''} to ${set.notebook ? 'another notebook' : 'no notebook'}`)
    if (input.links !== undefined) this.#record(ctx, 'note.linked', after, `Changed the documents the note${after.title ? ` “${after.title}”` : ''} links to`, { links: (after.links ?? []).length })
    return this.get(ctx, d._id)
  }

  /** Bring back the title and body of an older revision (or some fields, or one block of the body). */
  restoreRevision(ctx: Ctx, id: unknown, input: { revision?: unknown; fields?: unknown; block?: unknown }, o: { dryRun?: boolean } = {}) {
    this.check(ctx, { write: true })
    const d = this.note(ctx, id)
    if (!this.#canEdit(ctx, d)) throw new SepareError(403, 'note_read_only', 'You cannot edit this note')
    if (typeof input.revision !== 'string' || !input.revision) throw badRequest('revision is required (a rev from the note\'s history)')
    const snap = this.app.store.revision(ctx.ds, d._id, input.revision) as NoteDoc | null
    // Security review: a revision from the note's personal period is its author's alone, as on the revision route.
    if (!snap || snap._type !== NOTE_TYPE || !this.app.content.canRead(ctx, snap)) throw new SepareError(404, 'not_found', `Revision ${input.revision} of ${d._id} not found`, { hint: 'Take revisions from GET …/data/history/<dataset>/documents/<id>' })
    const set: Obj = {}
    const unset: string[] = []
    const CONTENT = PAGE_FIELDS
    if (input.block !== undefined && input.block !== null) {
      const b = input.block
      if (!isObj(b) || b.field !== 'body' || typeof b.key !== 'string' || !b.key) throw badRequest('block is { field: "body", key: "<block _key>" }')
      const old = Array.isArray(snap.body) ? snap.body : []
      const at = old.findIndex((x) => isObj(x) && x._key === b.key)
      if (at === -1) throw new SepareError(404, 'block_missing', `Revision ${input.revision} has no block "${b.key}"`)
      const now = Array.isArray(d.body) ? [...d.body] : []
      const here = now.findIndex((x) => isObj(x) && (x as Obj)._key === b.key)
      if (here >= 0) now[here] = old[at]
      else {
        let pos = 0
        for (let k = at - 1; k >= 0; k--) { const prev = old[k]; const i = isObj(prev) ? now.findIndex((x) => isObj(x) && (x as Obj)._key === prev._key) : -1; if (i >= 0) { pos = i + 1; break } }
        now.splice(pos, 0, old[at])
      }
      set.body = now
    } else {
      // The API's "properties" is the stored extraProperties.
      const fields = input.fields === undefined || input.fields === null ? CONTENT : Array.isArray(input.fields) ? input.fields.map((f) => (f === 'properties' ? 'extraProperties' : f)) : null
      if (!fields || fields.some((f) => !CONTENT.includes(String(f)))) throw badRequest('fields lists "title", "body", "icon", "cover" and/or "properties": the note\'s settings (notebook, visibility, pinned, links) are not versioned content')
      for (const f of fields as string[]) { const v = (snap as Obj)[f]; if (v === undefined) unset.push(f); else set[f] = v }
    }
    this.#usableFiles(ctx, d._id, collectRefs(set).map((r) => r.id), d) // an old version may name a file that is no longer the note's
    const r = this.#write(ctx, [{ patch: { id: d._id, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } } as Mutation], { dryRun: o.dryRun })
    if (o.dryRun) return { dryRun: true, note: this.view(ctx, (r.documents?.find((x) => x._id === d._id) ?? d) as NoteDoc) }
    const after = this.#raw(ctx).get(d._id) as NoteDoc
    this.#dropUnusedFiles(ctx, d, after)
    this.#record(ctx, 'note.restored', after, `Restored an earlier version of the note${after.title ? ` “${after.title}”` : ''}`, { revision: input.revision, ...(input.block ? { block: (input.block as Obj).key } : {}) })
    return this.get(ctx, d._id)
  }

  /** Delete a note: it goes to the Trash (the Trash's restore brings it back) and its pending reminders are cancelled. */
  remove(ctx: Ctx, id: unknown, o: { dryRun?: boolean } = {}): { deleted: string; dryRun?: boolean; remindersCancelled: number } {
    this.check(ctx, { write: true })
    const d = this.note(ctx, id)
    if (!this.#canDelete(ctx, d)) throw new SepareError(403, 'note_not_yours', isShared(d) ? 'Only the author or a project admin deletes a shared note' : 'Only the author deletes a personal note', { hint: 'Ask the author, or make your own copy' })
    const pending = notesNotify(this.app).pendingReminders(ctx, d._id)
    if (o.dryRun) { this.#write(ctx, [{ delete: { id: d._id } }], { dryRun: true }); return { deleted: d._id, dryRun: true, remindersCancelled: pending } }
    this.#write(ctx, [{ delete: { id: d._id } }])
    notesNotify(this.app).cancelReminders(ctx, d._id) // the commit listener did it already; a second call is harmless
    const cancelled = pending
    this.#record(ctx, 'note.deleted', d, `Deleted the note${d.title ? ` “${d.title}”` : ''}`, cancelled ? { remindersCancelled: cancelled } : {})
    return { deleted: d._id, remindersCancelled: cancelled }
  }

  /**
   * TES-649: the deleted notes the caller may restore (the Trash screen): their own, and a project admin also the shared
   * ones. Newest first; at most 1000 are read.
   */
  trashed(ctx: Ctx): { id: string; title: string; author: string | null; deletedAt: string; deletedBy: string; expiresAt: string | null }[] {
    this.check(ctx)
    const hs = historySettings(ctx.project.settings)
    const labels = this.#people(ctx)
    const { rows } = this.app.store.trashList(ctx.ds, { types: [NOTE_TYPE], sort: 'deletedAt', order: 'desc', limit: 1000, offset: 0 })
    return rows.flatMap((r) => {
      const t = this.app.store.trashItem(ctx.ds, r.id)
      const doc = (t?.draft ?? t?.published) as NoteDoc | null | undefined
      if (!doc || !canReadNote(this.app, ctx, doc) || !this.#canDelete(ctx, { ...doc, _id: r.id })) return []
      return [{ id: r.id, title: String(doc.title ?? '') || 'Untitled note', author: this.#person(labels, authorOf(doc))?.name ?? null, deletedAt: r.deletedAt,
        deletedBy: this.#person(labels, r.deletedBy)?.name ?? r.deletedBy, expiresAt: hs.retention ? new Date(Date.parse(r.deletedAt) + hs.days * 864e5).toISOString() : null }]
    })
  }

  /** Take a deleted note back from the Trash (its author, or a project admin for a shared note). */
  restore(ctx: Ctx, id: unknown): NoteDetail {
    this.check(ctx, { write: true })
    if (typeof id !== 'string' || !ID.test(id)) throw badRequest('id must be a note id')
    const row = this.app.store.trashItem(ctx.ds, id)
    const doc = (row?.published ?? row?.draft) as NoteDoc | null | undefined
    if (!row || row.type !== NOTE_TYPE || !doc || !canReadNote(this.app, ctx, doc)) {
      throw new SepareError(404, 'not_found', `Note ${id} is not in the Trash`, { hint: 'A deleted note stays in the Trash as long as the project keeps deleted documents (Settings › Data retention)' })
    }
    const note = { ...doc, _id: id } as NoteDoc
    if (!this.#canDelete(ctx, note)) throw new SepareError(403, 'note_not_yours', 'Only the author or a project admin restores this note')
    if (this.#raw(ctx).has(id)) throw new SepareError(409, 'document_exists', `Note ${id} exists again`)
    this.app.content.restoreDocuments(ctx, [note], { notes: true })
    this.#record(ctx, 'note.restored', note, `Restored the deleted note${note.title ? ` “${note.title}”` : ''}`, { fromTrash: true })
    return this.get(ctx, id)
  }

  /**
   * TES-660: delete a note in the Trash for good: its text, its history and the private files only it used. The same
   * people as its restore: its author, or a project admin for a shared note (never another person's personal note).
   */
  purge(ctx: Ctx, id: unknown, o: { dryRun?: boolean } = {}): { purged: string; dryRun?: boolean } {
    assertNotAiDestroy('delete a note for good', { id: String(id) })
    this.check(ctx, { write: true })
    if (typeof id !== 'string' || !ID.test(id)) throw badRequest('id must be a note id')
    const row = this.app.store.trashItem(ctx.ds, id)
    const doc = (row?.published ?? row?.draft) as NoteDoc | null | undefined
    if (!row || row.type !== NOTE_TYPE || !doc || !canReadNote(this.app, ctx, doc)) {
      throw new SepareError(404, 'not_found', `Note ${id} is not in the Trash`, { hint: 'List the deleted notes you may delete with GET …/trash/<dataset>?kind=notes (MCP list_deleted_documents { kind: "notes" })' })
    }
    const note = { ...doc, _id: id } as NoteDoc
    if (!this.#canDelete(ctx, note)) throw new SepareError(403, 'note_not_yours', 'Only the author or a project admin deletes this note for good', { hint: 'Ask the author; a project admin deletes shared notes only' })
    if (o.dryRun) return { purged: id, dryRun: true }
    removeOwnForGood(this.app, ctx, NOTE_TYPE, id)
    this.#record(ctx, 'note.purged', note, `Deleted the note${note.title ? ` “${note.title}”` : ''} for good`)
    return { purged: id }
  }

  // ================================================================ notebooks

  createNotebook(ctx: Ctx, input: { title?: unknown; description?: unknown; icon?: unknown; id?: string }, o: { dryRun?: boolean } = {}): NotebookView | { dryRun: true } {
    this.check(ctx, { write: true })
    if (!isObj(input)) throw badRequest('Body must be an object', undefined, '{ "title": "Clients" }')
    const title = this.#title(input.title ?? '')
    if (!title) throw badRequest('A notebook needs a title', undefined, '{ "title": "Clients" }')
    const raw = this.#raw(ctx)
    const books = this.app.content.view(ctx.ds, 'raw').byType(NOTEBOOK_TYPE)
    if (books.length >= NOTE_LIMITS.notebooks) throw new SepareError(422, 'too_many_notebooks', `A dataset has at most ${NOTE_LIMITS.notebooks} notebooks`)
    if (books.some((b) => String(b.title ?? '').toLowerCase() === title.toLowerCase())) throw new SepareError(409, 'notebook_exists', `A notebook named “${title}” exists`, { hint: 'Pick another name, or use the existing notebook' })
    const id = input.id ?? `notebook-${newKey()}`.toLowerCase()
    if (raw.has(id)) throw new SepareError(409, 'document_exists', `Document ${id} already exists`)
    const description = typeof input.description === 'string' && input.description.trim() ? input.description.trim().slice(0, 1000) : undefined
    const me = this.#me(ctx)
    const icon = input.icon === undefined ? null : this.#icon(input.icon)
    const doc: Obj = { _id: id, _type: NOTEBOOK_TYPE, title, ...(description ? { description } : {}), ...(icon ? { icon } : {}), ...(me ? { createdBy: me } : {}) }
    this.#write(ctx, [{ create: doc }], { dryRun: o.dryRun })
    if (o.dryRun) return { dryRun: true }
    this.app.activity.record({ action: 'notebook.created', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, category: 'content', target: { type: 'notebook', id, label: title }, summary: `Created the notebook “${title}”` })
    return this.notebooks(ctx).find((b) => b.id === id)!
  }

  updateNotebook(ctx: Ctx, id: unknown, input: { title?: unknown; description?: unknown; icon?: unknown }): NotebookView {
    this.check(ctx, { write: true })
    if (typeof id !== 'string') throw badRequest('id must be a notebook id')
    const nb = this.#notebook(ctx, id)
    const set: Obj = {}
    const unset: string[] = []
    if (input.title !== undefined) {
      const t = this.#title(input.title)
      if (!t) throw badRequest('A notebook needs a title')
      if (this.app.content.view(ctx.ds, 'raw').byType(NOTEBOOK_TYPE).some((b) => b._id !== id && String(b.title ?? '').toLowerCase() === t.toLowerCase())) throw new SepareError(409, 'notebook_exists', `A notebook named “${t}” exists`)
      set.title = t
    }
    if (input.description !== undefined) { const v = typeof input.description === 'string' ? input.description.trim().slice(0, 1000) : ''; if (v) set.description = v; else unset.push('description') }
    if (input.icon !== undefined) { const v = this.#icon(input.icon); if (v) set.icon = v; else unset.push('icon') }
    if (Object.keys(set).length || unset.length) {
      this.#write(ctx, [{ patch: { id, ...(Object.keys(set).length ? { set } : {}), ...(unset.length ? { unset } : {}) } } as Mutation])
      this.app.activity.record({ action: 'notebook.updated', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, category: 'content', target: { type: 'notebook', id, label: String(set.title ?? nb.title ?? '') }, summary: set.title && set.title !== nb.title ? `Renamed the notebook “${String(nb.title ?? '')}” to “${String(set.title)}”` : `Changed the notebook “${String(nb.title ?? '')}”` })
    }
    return this.notebooks(ctx).find((b) => b.id === id)!
  }

  /** Delete a notebook (admin, or who created it). Its notes stay, without a notebook. */
  deleteNotebook(ctx: Ctx, id: unknown, o: { dryRun?: boolean } = {}): { deleted: string; notes: number; dryRun?: boolean } {
    this.check(ctx, { write: true })
    if (typeof id !== 'string') throw badRequest('id must be a notebook id')
    const nb = this.#notebook(ctx, id)
    const me = this.#me(ctx)
    if (!can(ctx.access, 'admin', ctx.ds.name) && !(me && nb.createdBy === me)) throw new SepareError(403, 'notebook_not_yours', 'Only a project admin or the person who created it deletes a notebook', { hint: 'Its notes would stay, without a notebook' })
    const notes = (this.app.content.view(ctx.ds, 'raw').byType(NOTE_TYPE) as NoteDoc[]).filter((d) => d.notebook?._ref === id).length
    this.#write(ctx, [{ delete: { id } }], { dryRun: o.dryRun })
    if (o.dryRun) return { deleted: id, notes, dryRun: true }
    this.app.activity.record({ action: 'notebook.deleted', projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, category: 'content', target: { type: 'notebook', id, label: String(nb.title ?? '') }, summary: `Deleted the notebook “${String(nb.title ?? '')}”`, details: { notes } })
    return { deleted: id, notes }
  }

  // ================================================================ subscribers and reminders

  /** Follow a note (yourself), or add people who may read it (`userIds`, needs edit access). */
  subscribe(ctx: Ctx, id: unknown, input: { userIds?: unknown } = {}): NoteDetail {
    this.check(ctx)
    const d = this.note(ctx, id)
    const me = this.#me(ctx)
    if (isSeeAs(ctx.access)) throw new SepareError(403, 'notes_see_as', 'You cannot follow notes while you see the Studio as another user')
    const ids = input.userIds === undefined || input.userIds === null ? null : this.#ids(input.userIds)
    if (!ids) {
      if (!me) throw new SepareError(403, 'notes_people_only', 'Only people follow notes', { hint: 'Pass userIds to add people, with a token that may edit the note' })
      notesNotify(this.app).subscribe(ctx, d, [me], me)
    } else {
      if (ids.some((u) => u !== me) && !this.#canEdit(ctx, d)) throw new SepareError(403, 'note_read_only', 'Adding other people needs edit access to the note', { hint: 'Follow it yourself (no userIds), or ask someone who may edit it' })
      notesNotify(this.app).subscribe(ctx, d, ids, me, { check: true })
      this.#record(ctx, 'note.subscribers_added', d, `Added ${ids.length === 1 ? 'a subscriber' : `${ids.length} subscribers`} to the note${d.title ? ` “${d.title}”` : ''}`, { userIds: ids })
    }
    return this.get(ctx, d._id)
  }

  /** Stop following a note (yourself), or remove people (`userIds`, needs edit access). */
  unsubscribe(ctx: Ctx, id: unknown, input: { userIds?: unknown } = {}): NoteDetail {
    this.check(ctx)
    const d = this.note(ctx, id)
    const me = this.#me(ctx)
    const ids = input.userIds === undefined || input.userIds === null ? (me ? [me] : null) : this.#ids(input.userIds)
    if (!ids) throw new SepareError(403, 'notes_people_only', 'Only people follow notes', { hint: 'Pass userIds to remove people, with a token that may edit the note' })
    if (ids.some((u) => u !== me) && !this.#canEdit(ctx, d)) throw new SepareError(403, 'note_read_only', 'Removing other people needs edit access to the note')
    notesNotify(this.app).unsubscribe(ctx, d._id, ids)
    const others = ids.filter((u) => u !== me)
    if (others.length) this.#record(ctx, 'note.subscribers_removed', d, `Removed ${others.length === 1 ? 'a subscriber' : `${others.length} subscribers`} from the note${d.title ? ` “${d.title}”` : ''}`, { userIds: others })
    return this.get(ctx, d._id)
  }

  /** A reminder: at `at` (ISO date and time, in the future) the note notifies its subscribers once. */
  addReminder(ctx: Ctx, id: unknown, input: { at?: unknown; text?: unknown }, o: { dryRun?: boolean } = {}): NoteDetail | { dryRun: true; at: string } {
    this.check(ctx, { write: true })
    const d = this.note(ctx, id)
    if (!this.#canEdit(ctx, d)) throw new SepareError(403, 'note_read_only', 'You cannot set reminders on this note')
    const at = reminderInstant(ctx.project, input.at)
    if (!Number.isFinite(at)) throw badRequest('at is a date and time (ISO 8601, e.g. 2026-12-01T09:00:00Z), or a day (2026-12-01: at 09:00 in the project\'s time zone)')
    if (at < Date.now() - 60_000) throw new SepareError(422, 'reminder_in_past', 'A reminder is for a time in the future', { hint: 'Pick a later date and time' })
    if (at > Date.now() + 5 * 365 * 864e5) throw new SepareError(422, 'reminder_too_far', 'A reminder is at most five years ahead')
    const text = typeof input.text === 'string' && input.text.trim() ? input.text.replace(/\s+/g, ' ').trim().slice(0, 200) : null
    const svc = notesNotify(this.app)
    if (svc.pendingReminders(ctx, d._id) >= NOTE_LIMITS.reminders) throw new SepareError(422, 'too_many_reminders', `A note has at most ${NOTE_LIMITS.reminders} pending reminders`, { hint: 'Remove one first' })
    const iso = new Date(at).toISOString()
    if (o.dryRun) return { dryRun: true, at: iso }
    const by = this.#me(ctx) ?? (ctx.access.principal.kind === 'token' ? ctx.access.principal.token.id : 'system')
    svc.addReminder(ctx, d, { at: iso, text, by })
    this.#record(ctx, 'note.reminder_set', d, `Set a reminder on the note${d.title ? ` “${d.title}”` : ''}`, { at: iso })
    return this.get(ctx, d._id)
  }

  removeReminder(ctx: Ctx, id: unknown, reminderId: unknown): NoteDetail {
    this.check(ctx, { write: true })
    const d = this.note(ctx, id)
    if (!this.#canEdit(ctx, d)) throw new SepareError(403, 'note_read_only', 'You cannot change reminders on this note')
    if (typeof reminderId !== 'string' || !notesNotify(this.app).removeReminder(ctx, d._id, reminderId)) throw new SepareError(404, 'reminder_not_found', `Reminder ${String(reminderId)} not found on this note`)
    this.#record(ctx, 'note.reminder_removed', d, `Removed a reminder from the note${d.title ? ` “${d.title}”` : ''}`)
    return this.get(ctx, d._id)
  }

  /** The people who may be added as subscribers (project members and organization administrators who may read the note). */
  people(ctx: Ctx, id: unknown): PersonRef[] {
    this.check(ctx)
    const d = this.note(ctx, id)
    const labels = this.#people(ctx)
    return notesNotify(this.app).readers(ctx, d).map((u) => this.#person(labels, u.id)!).sort((a, b) => a.name.localeCompare(b.name))
  }
}

/** A cover whose file is missing, not an image, or not one the caller may use (one answer: no probing for files). */
const coverInvalid = (id: string) => new SepareError(422, 'note_cover_invalid', `No image you may use has the id ${id}`, {
  details: { id }, hint: 'A cover is an image asset: upload one (upload_asset; private: true keeps it with the note) or pick one from the media library (list_assets)',
})

/** The time of day of a reminder set for a day alone. */
export const REMINDER_TIME = { hour: 9, minute: 0 } as const

/**
 * The instant of a reminder: an ISO date and time as it is, or a day alone (YYYY-MM-DD) at 09:00 in the project's time
 * zone (UTC without one). NaN when it is neither.
 */
export function reminderInstant(project: Project, v: unknown): number {
  if (typeof v !== 'string') return NaN
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(v.trim())
  if (!day) return Date.parse(v)
  const { hour: h, minute: m } = REMINDER_TIME
  const tz = isTimeZone(project.settings.timeZone) ? project.settings.timeZone : 'UTC'
  return zonedToUtc(Number(day[1]), Number(day[2]), Number(day[3]), h, m, 0, 0, tz)
}

const services = new WeakMap<App, NotesService>()
export function notes(app: App): NotesService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new NotesService(app)))
  return s
}

/** An object of finite numbers under these keys only (a cover's hotspot or crop), or null. */
function numbers(v: unknown, keys: string[]): Record<string, number> | null {
  if (!isObj(v)) return null
  const out: Record<string, number> = {}
  for (const k of keys) if (typeof v[k] === 'number' && Number.isFinite(v[k])) out[k] = v[k] as number
  return Object.keys(out).length ? out : null
}
