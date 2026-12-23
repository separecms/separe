// TES-891: notes and pages side by side (docs/guides/workspace.md). A "page" here is a document of a page type: a
// document type with a page tree (`tree`) or the Notion-style editor (`editor.mode: "document"`), what a knowledge base,
// a handbook or a site's page tree is made of. Two things of the notes service live here:
//   - the pages a person works with, listed next to their notes (`workedOnPages`): from the person's own entries in the
//     activity log, each checked with ContentService.canRead at the time of the call;
//   - the copy of a note into a page (`copyNote`): a new draft through ContentService. The note stays as it is.
// Who may copy: the note's author alone, with content:write for the page type in the dataset (type scopes, type locks,
// restricted parents hold as for any write). A page follows the project's roles, not the note's visibility, so:
//   - a personal note is copied only with `personal: true` (409 note_copy_personal says who will read the copy);
//   - what the page type does not take is named first (409 note_copy_does_not_fit) and left out only with `leaveOut: true`;
//   - a private file never goes to a page a website may show: it is among what does not fit.
// Nothing about the note is written anywhere else: no reference back to it, no activity naming it.
import { randomUUID } from 'node:crypto'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { TypeDef } from '../schema/types.ts'
import type { NoteDoc } from './model.ts'
import { iconOf, isNoteType, isShared, studioDocPath } from './model.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { clone, isObj, type Obj } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'
import { assertCan, isSystemType, personOf } from '../auth/permissions.ts'
import { editorOptions } from '../editor/expand.ts'
import { isTreeDef, treeOptions } from '../tree/expand.ts'
import { documentTitle, titleField } from '../schema/title.ts'
import { isFormType } from '../schema/type-options.ts'
import { isDocI18n, isSiteScoped } from '../schema/i18n.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { applyDefaults } from '../content/normalize.ts'
import { uniquifySlugs } from '../content/duplicate.ts'
import { assertTypesUnlocked } from '../content/type-lock.ts'
import { isTemplate } from '../content/templates.ts'
import { isPrivateDoc, privacyOf } from '../content/visibility.ts'
import { collectRefs } from '../content/views.ts'
import { people } from '../content/people.ts'
import { stampOf } from '../ai/provenance.ts'
import { noteDoc, noteDocs } from '../lib/read-tracker.ts'
import { isSeeAs } from './access.ts'

/** Pages one list returns, and how far back the person's work is looked at. */
export const PAGE_LIST = { limit: 50, days: 90 } as const

/** Who reads a page: the people of its restricted list, everyone in the project whose role reads the type, or (published, not private) the website too. */
export type PageReaders = 'people' | 'project' | 'website'

export interface PageView {
  id: string
  type: string
  /** The page type's title ("Handbook page"). */
  typeTitle: string
  title: string
  icon: string | null
  /** Who reads it now. A draft of a public type is read in the project only. */
  readers: PageReaders
  status: 'draft' | 'changed' | 'published'
  /** When the caller last worked on it. */
  editedAt: string
  studioUrl: string
}

/** Something of the note the page type does not take. `plain_text`: the words stay, the formatting goes. */
export interface LeftOut { what: string; count: number; how: 'left_out' | 'plain_text' }
export interface CopyInput { type?: unknown; parent?: unknown; site?: unknown; lang?: unknown; personal?: unknown; leaveOut?: unknown }
export interface CopyPlan {
  type: string
  typeTitle: string
  title: string
  parent: { id: string; title: string } | null
  /** Who will read the page: a draft is read in the project; `website` once it is published. */
  readers: PageReaders
  leftOut: LeftOut[]
}

/** A document type whose documents are pages (a page tree, or the Notion-style editor). */
export const isPageType = (t: TypeDef | undefined): boolean => !!t && t.type === 'document' && !t.singleton && !t.taxonomy && !isFormType(t) && !isNoteType(t.name) && !isSystemType(t.name)
  && (isTreeDef(t) || editorOptions(t)?.mode === 'document')

const typeTitle = (t: TypeDef) => t.title ?? t.name

function readersOf(app: App, ctx: Ctx, doc: Doc, o: { published: boolean }): PageReaders {
  if (app.sharing.hidesReads(ctx.ds, doc)) return 'people'
  return o.published && !isPrivateDoc(doc, privacyOf(app.schemas.get(ctx.project.id))) ? 'website' : 'project'
}

// ------------------------------------------------------------------------------------------------ the list

/** The pages the caller created or changed lately (an agent acting for them counts, as in the activity's person filter), the newest work first. Nobody's for a token without a person or "See as". */
export function workedOnPages(app: App, ctx: Ctx, q: { words?: string[] } = {}): PageView[] {
  const me = personOf(ctx.access)
  if (!me || isSeeAs(ctx.access)) return []
  const schema = app.schemas.get(ctx.project.id)
  const types = schema.documentTypes().filter((t) => isPageType(t) && app.content.canReadType(ctx, t.name)).map((t) => t.name)
  if (!types.length) return []
  const since = new Date(Date.now() - PAGE_LIST.days * 864e5).toISOString()
  const rows = stmt(app.activity.store.db, `SELECT target_id, MAX(ts) AS ts FROM audit_log WHERE project_id = ? AND dataset = ? AND (actor_id = ? OR (behalf_user_id IS NOT NULL AND behalf_user_id = ?)) AND ts >= ?
    AND action IN ('document.created', 'document.edited', 'document.duplicated', 'document.published', 'document.translated')
    AND target_id IS NOT NULL AND doc_type IN (${types.map(() => '?').join(', ')}) GROUP BY target_id ORDER BY MAX(ts) DESC LIMIT 200`)
    .all(ctx.project.id, ctx.ds.name, me, me, since, ...types) as { target_id: string; ts: string }[]
  const raw = app.store.load(ctx.ds)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const out: PageView[] = []
  const docs: Doc[] = []
  for (const r of rows) {
    if (out.length >= PAGE_LIST.limit) break
    const id = r.target_id.replace(/^drafts\./, '')
    const draft = raw.get(`drafts.${id}`), published = raw.get(id)
    const doc = [draft, published].find((d) => d && app.content.canRead(ctx, d))
    const t = doc && schema.get(doc._type)
    if (!doc || !t || !isPageType(t) || isTemplate(doc)) continue
    const title = documentTitle(t, doc, locale)
    if (q.words?.length && !q.words.every((w) => title.toLowerCase().includes(w))) continue
    docs.push(doc)
    out.push({ id, type: t.name, typeTitle: typeTitle(t), title, icon: editorOptions(t)?.icon ? iconOf(doc) : null, readers: readersOf(app, ctx, published ?? doc, { published: !!published }),
      status: published ? (draft ? 'changed' : 'published') : 'draft', editedAt: r.ts, studioUrl: `${app.config.publicUrl}/admin${studioDocPath(ctx.project.id, ctx.ds.name, t.name, id)}` })
  }
  noteDocs(docs, ctx.ds) // TES-935
  return out
}

// ------------------------------------------------------------------------------------------------ the copy

/** The errors that mean "this field does not take that"; others (a missing alt text, a deleted document) the page's editor shows like on any page. */
const DOES_NOT_FIT = new Set(['unknown_member_type', 'not_in_list', 'link_kind_not_allowed', 'embed_provider_not_allowed', 'invalid_embed', 'type_mismatch', 'reference_type', 'asset_type', 'asset_too_large'])

/** The names of the blocks a note can hold, as a person reads them. */
const BLOCK_NAMES: Record<string, string> = {
  block: 'text', image: 'image', gallery: 'gallery', video: 'video', audio: 'audio', file: 'file', embed: 'embed', code: 'code block', table: 'table', callout: 'callout',
  divider: 'divider', toggle: 'toggle', tableOfContents: 'table of contents', columns: 'columns', equation: 'equation', button: 'button',
}
const blockName = (b: unknown) => { const t = isObj(b) && typeof b._type === 'string' ? b._type : ''; return BLOCK_NAMES[t] ?? (t || 'block') }

const isPrivateFile = (v: unknown): boolean => isObj(v) && isObj(v.asset) && typeof v.asset._ref === 'string' && v.asset._ref.startsWith('private-')

/** `value` without the pictures and files stored privately (at any depth: a gallery, a toggle, columns); each is reported. */
function withoutPrivateFiles(value: unknown, gone: (v: Obj) => void): unknown {
  if (Array.isArray(value)) return value.filter((x) => { if (!isPrivateFile(x)) return true; gone(x as Obj); return false }).map((x) => withoutPrivateFiles(x, gone))
  if (!isObj(value)) return value
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, withoutPrivateFiles(v, gone)]))
}

/** What a text block becomes when a part of it does not fit: the part goes, the words stay. */
function simplified(block: Obj, at: string, mentionText: (m: Obj) => string): Obj {
  const b = clone(block)
  const children = (Array.isArray(b.children) ? b.children : []).filter(isObj)
  if (at.startsWith('.style')) return { ...b, style: 'normal', ...(b.toggle !== undefined ? { toggle: undefined } : {}) }
  if (at.startsWith('.listItem') || at.startsWith('.checked')) { delete b.listItem; delete b.level; delete b.checked; return b }
  if (at.startsWith('.markDefs')) return { ...b, markDefs: [], children: children.map((c) => ({ ...c, ...(Array.isArray(c.marks) ? { marks: c.marks.filter((m) => !(Array.isArray(b.markDefs) ? b.markDefs : []).some((d) => isObj(d) && d._key === m)) } : {}) })) }
  if (at.startsWith('.children')) return { ...b, children: children.map((c) => (c._type === 'mention' ? { _type: 'span', _key: c._key, text: mentionText(c), marks: [] } : c)) }
  return plain(b, mentionText)
}
function plain(b: Obj, mentionText: (m: Obj) => string): Obj {
  const text = (Array.isArray(b.children) ? b.children : []).filter(isObj).map((c) => (c._type === 'mention' ? mentionText(c) : typeof c.text === 'string' ? c.text : '')).join('')
  return { _type: 'block', _key: b._key, style: 'normal', markDefs: [], children: [{ _type: 'span', _key: 's0', text, marks: [] }] }
}

/** The note's body as the type's body field takes it, and what had to go. */
function fitBody(app: App, ctx: Ctx, t: TypeDef, blocks: unknown[], place: { field: string; lang: string | null }, report: (what: string, how: LeftOut['how']) => void): unknown[] {
  const labels = people(app, ctx.project, ctx.access)
  const raw = app.store.load(ctx.ds)
  const mentionText = (m: Obj): string => {
    if (typeof m.user === 'string') return `@${labels.label(m.user).name}`
    const d = typeof m._ref === 'string' ? raw.get(m._ref) ?? raw.get(`drafts.${m._ref}`) : undefined
    return d && app.content.canRead(ctx, d) ? documentTitle(app.schemas.get(ctx.project.id).get(d._type), d, ctx.project.settings.i18n.defaultLanguage) || 'a document' : 'a document'
  }
  const path = new RegExp(`^${place.field}${place.lang ? `\\.${place.lang.replace(/[^\w-]/g, '')}` : ''}\\[(\\d+)\\](.*)$`)
  const tries = new Map<unknown, number>()
  let body = blocks
  // One validation reports a limited number of issues, so it runs until nothing is left that does not fit. Every round
  // drops or simplifies at least one block (a block is simplified at most five times, then left out).
  for (let round = 0; round <= blocks.length * 7; round++) {
    const [r] = app.content.validateDocs(ctx, [{ _id: `drafts.${randomUUID()}`, _type: t.name, [place.field]: place.lang ? { [place.lang]: body } : body }])
    const bad = new Map<number, string>()
    for (const e of r.errors) {
      const m = DOES_NOT_FIT.has(e.code) ? path.exec(e.path) : null
      if (m && !bad.has(Number(m[1]))) bad.set(Number(m[1]), m[2])
    }
    if (!bad.size) return body
    body = body.flatMap((b, i) => {
      const at = bad.get(i)
      if (at === undefined) return [b]
      const key = isObj(b) ? b._key : b
      const n = tries.get(key) ?? 0
      tries.set(key, n + 1)
      if (isObj(b) && b._type === 'block' && n < 5) {
        if (n === 0) report('text', 'plain_text')
        return [n < 4 ? simplified(b, at, mentionText) : plain(b, mentionText)]
      }
      report(blockName(b), 'left_out')
      return []
    })
  }
  return body
}

const targetError = (message: string, type: string, hint: string) => new SepareError(422, 'note_copy_target', message, { details: { type }, hint })
const TARGET_HINT = 'Name a document type with a page tree or the Notion-style editor and a rich text body (get_schema lists the types). An agent credential or a token sees a private type only when its types.read names it'

/** The words for who will read a copy. */
export const READERS_TEXT: Record<PageReaders, string> = {
  people: 'the people its parent page is restricted to, and project admins',
  project: 'everyone in the project whose role reads this type',
  website: 'everyone in the project whose role reads this type and, once it is published, the public website',
}

/**
 * Copy a note into a new draft page. The caller (NotesService.copy) has checked the module, the write permission and
 * that the note is readable; this checks that it is the caller's own, and everything about the target.
 */
export function copyNote(app: App, ctx: Ctx, note: NoteDoc, input: CopyInput, o: { dryRun?: boolean } = {}): { dryRun: true; page: CopyPlan; needs: ('personal' | 'leaveOut')[] } | { page: CopyPlan & { id: string; studioUrl: string } } {
  for (const k of ['personal', 'leaveOut'] as const) if (input[k] !== undefined && typeof input[k] !== 'boolean') throw badRequest(`${k} must be true or false`)
  for (const k of ['parent', 'site', 'lang'] as const) if (input[k] !== undefined && input[k] !== null && typeof input[k] !== 'string') throw badRequest(`${k} must be a string`)
  if (typeof input.type !== 'string' || !input.type) throw badRequest('type is required: the page type to copy the note into', undefined, '{ "type": "handbook", "dryRun": true }')
  const schema = app.schemas.get(ctx.project.id)
  const t = schema.get(input.type)
  // A type the caller cannot read is answered like one that does not exist.
  if (!t || !app.content.canReadType(ctx, input.type)) throw targetError(`There is no page type "${input.type.slice(0, 100)}"`, input.type.slice(0, 100), TARGET_HINT)
  if (!isPageType(t)) throw targetError(`"${t.name}" is not a page type`, t.name, TARGET_HINT)
  assertCan(ctx.access, 'content:write', ctx.ds.name, t.name)
  assertTypesUnlocked(app, ctx.project.id, [t.name])
  const ed = editorOptions(t)
  const isText = (f: TypeDef['fields'][number]) => f.type === 'array' && (f.of ?? []).some((m) => m.type === 'block')
  const bodyField = t.fields.find((f) => f.name === ed?.body && isText(f)) ?? t.fields.find((f) => f.name === 'body' && isText(f)) ?? t.fields.find(isText)
  if (!bodyField) throw targetError(`"${typeTitle(t)}" has no rich text field for the note's text`, t.name, TARGET_HINT)

  const raw = app.store.load(ctx.ds)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const parentId = typeof input.parent === 'string' && input.parent ? input.parent.replace(/^drafts\./, '') : null
  const parent = parentId ? [raw.get(`drafts.${parentId}`), raw.get(parentId)].find((d) => d && app.content.canRead(ctx, d)) : undefined
  if (parentId && (!isTreeDef(t) || !parent || parent._type !== t.name || isTemplate(parent))) {
    throw targetError(isTreeDef(t) ? `No page ${parentId.slice(0, 128)} of the type "${t.name}" to put the copy under` : `"${t.name}" has no page tree, so a copy has no parent page`, t.name, 'Leave parent out for a top-level page, or pass the id of a page you may read (get_page_tree)')
  }

  noteDoc(note, ctx.ds) // TES-935
  const lang = isDocI18n(t) ? (input.lang as string | undefined) || (typeof parent?._lang === 'string' ? parent._lang : locale) : null
  if (lang && !ctx.project.settings.i18n.languages.some((l) => l.id === lang)) throw badRequest(`"${lang}" is not a language of the project`)
  const id = randomUUID()
  const doc: Obj = { _id: `drafts.${id}`, _type: t.name }
  if (lang) doc._lang = lang
  if (isSiteScoped(t)) {
    if (input.site) doc._sites = [input.site]
    else if (Array.isArray(parent?._sites)) doc._sites = [...parent._sites]
  }
  if (parentId) doc.parent = { _type: 'reference', _ref: parentId }
  if (isTreeDef(t) && treeOptions(t).orderable) {
    let last = 0
    for (const d of app.content.view(ctx.ds, 'drafts').byType(t.name) as Doc[]) if (!isTemplate(d) && (parentOf(d) ?? null) === parentId && typeof d.order === 'number') last = Math.max(last, d.order)
    doc.order = last + 10
  }

  // Who reads the copy: decided on the page it becomes, with what it inherits from its parent.
  const parentPrivate = parent ? isPrivateDoc(parent, privacyOf(schema)) : undefined
  const probe = { ...doc, ...(parentPrivate === undefined ? {} : { _inheritedVisibility: parentPrivate ? 'private' : 'public' }) } as unknown as Doc
  const readers: PageReaders = parent && app.sharing.hidesReads(ctx.ds, parent) ? 'people' : isPrivateDoc(probe, privacyOf(schema)) ? 'project' : 'website'

  const found = new Map<string, LeftOut>()
  const report = (what: string, how: LeftOut['how'] = 'left_out', count = 1) => { const k = `${how}:${what}`; const x = found.get(k); if (x) x.count += count; else found.set(k, { what, count, how }) }

  const title = typeof note.title === 'string' ? note.title : ''
  const tf = t.fields.find((f) => f.name === titleField(t))
  const localized = (f: TypeDef['fields'][number], v: unknown) => (f.localized ? { [locale]: v } : v)
  if (title && tf) doc[tf.name] = localized(tf, title)
  else if (title) report('title')

  let blocks: unknown[] = Array.isArray(note.body) ? clone(note.body) : []
  if (readers === 'website') blocks = withoutPrivateFiles(blocks, (v) => report(`private ${blockName(v)}`)) as unknown[]
  blocks = fitBody(app, ctx, t, blocks, { field: bodyField.name, lang: bodyField.localized ? locale : null }, report)
  if (blocks.length) doc[bodyField.name] = localized(bodyField, blocks)

  const icon = iconOf(note)
  if (icon) { if (ed?.icon) doc.icon = icon; else report('icon') }
  if (note.cover?.asset?._ref) {
    if (!ed?.cover) report('cover image')
    else if (readers === 'website' && isPrivateFile(note.cover)) report('private cover image')
    else doc.cover = clone(note.cover)
  }
  const properties = (note.extraProperties ?? []).length
  if (properties) report('property', 'left_out', properties)
  // Whatever else could point at a private file (a video's poster) never reaches a page a website shows.
  if (readers === 'website' && collectRefs(doc as Doc).some((r) => r.id.startsWith('private-'))) {
    blocks = blocks.filter((b) => { if (!collectRefs({ b } as unknown as Doc).some((r) => r.id.startsWith('private-'))) return true; report(`private ${blockName(b)}`); return false })
    doc[bodyField.name] = localized(bodyField, blocks)
  }

  const page: CopyPlan = { type: t.name, typeTitle: typeTitle(t), title, parent: parent ? { id: parentId!, title: documentTitle(t, parent, locale) } : null, readers, leftOut: [...found.values()] }
  const needs: ('personal' | 'leaveOut')[] = [...(!isShared(note) && input.personal !== true ? ['personal' as const] : []), ...(page.leftOut.length && input.leaveOut !== true ? ['leaveOut' as const] : [])]
  if (!o.dryRun && needs.includes('personal')) {
    throw new SepareError(409, 'note_copy_personal', `This note is personal: only you read it. The copy will be read by ${READERS_TEXT[readers]}`, { details: { page }, hint: 'Pass "personal": true to copy it all the same. Ask the author first: an agent never decides this alone' })
  }
  if (!o.dryRun && needs.includes('leaveOut')) {
    throw new SepareError(409, 'note_copy_does_not_fit', `"${typeTitle(t)}" does not take everything in this note: ${page.leftOut.map((x) => `${x.count} × ${x.what}${x.how === 'plain_text' ? ' (simplified)' : ''}`).join(', ')}`, { details: { page }, hint: 'Pass "leaveOut": true to copy the rest (the note keeps everything), or choose another page type' })
  }

  applyDefaults(doc, app.content.normalizeCtx(ctx.project), { initialValues: true })
  uniquifySlugs(doc, schema, (function* () { for (const d of raw.values()) if (d._type === t.name && app.content.canRead(ctx, d)) yield d })())
  // The kind "duplicate": the people the note mentions heard about it there. The AI stamp of the text stays with it.
  app.content.mutate(ctx, [{ create: doc }] as never, { dryRun: o.dryRun, revisionKind: 'duplicate' }, new Map([[String(doc._id), stampOf(note._ai)]]))
  if (o.dryRun) return { dryRun: true, page, needs }
  return { page: { ...page, id, studioUrl: `${app.config.publicUrl}/admin${studioDocPath(ctx.project.id, ctx.ds.name, t.name, id)}` } }
}

