// 0.37 (A1, TES-373; internal/PLAN-0.37.md decision 8): the knowledge base service. Projects may keep Notion-style pages
// (often on private datasets) that the assistant and MCP agents use as knowledge. Everything here reads with the caller's
// own access: a dataset outside its scope, a private dataset it may not read, types outside its read scope and private
// types it was not granted never contribute a result (the dataset view of src/content/service.ts filters them).
//
// Retrieval is the project's full-text search (TES-675: src/search/service.ts, one search per source; stems, typo
// corrections, field weights); semantic search (TES-366) plugs in behind the same functions later. The page tree follows the `tree` type option (0.37, K1 TES-375:
// built-in parent + order) and, for types without it, a plain `parent` reference field. Search hits, pages and
// citations carry their breadcrumb (ancestor titles), so answers can say where a page sits in the knowledge base.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Doc } from '../query/index.ts'
import type { DatasetView } from '../query/evaluate.ts'
import { ASSET_TYPES, type SchemaIndex } from '../schema/builtins.ts'
import { parentOf, termIndex } from '../taxonomy/hierarchy.ts'
import type { FieldDef, MemberDef, TypeDef } from '../schema/types.ts'
import { editorOptions } from '../editor/expand.ts'
import { inverseFields } from '../schema/inverse.ts' // TES-482
import { computedFields } from '../schema/computed.ts' // TES-482 (N2)
import { computedValues } from '../schema/computed-values.ts' // TES-482 (N2)
import { blocksToMarkdown } from '../content/markdown.ts'
import { syncedBodyField } from '../schema/fields/types/synced-block.ts' // TES-482 (N4)
import { documentTitle } from '../schema/title.ts'
import { isObj } from '../lib/json.ts'
import { notFound, SepareError, documentNotFound } from '../lib/errors.ts'
import { pageLang } from '../tree/i18n.ts'
import { people, seesPeople, type PersonLabel } from '../content/people.ts' // TES-476
import { baseOf } from '../lib/names.ts'
import { search, readSearchInput, type SearchAnswer } from '../search/service.ts' // TES-675
import { searchDocs } from '../server/routes/docs.ts' // TES-770

export interface KnowledgeSource { dataset: string; types?: string[] }
export interface PageRef { id: string; dataset: string }
export interface KnowledgeHit { id: string; dataset: string; type: string; typeTitle: string; title: string
  /** Plain text around the match, or the page's description. */
  snippet: string
  /** The search engine's relevance within the hit's dataset: scores of different datasets do not compare. */
  score: number
  /** How the hit's source matched: whole words, words with typos corrected, or words inside words. */
  matched: 'words' | 'typos' | 'substring'
  path: string
  /** 0.37 (K1): ancestor titles, root first ([] for top-level pages and documents outside a tree). */
  breadcrumb: string[] }
/** The hits of a knowledge search, best first; `indexing`: a search index was being built, so hits may be missing. */
export interface KnowledgeAnswer { hits: KnowledgeHit[]; indexing?: true }
export interface PageSummary { id: string; dataset: string; type: string; title: string; path: string; hasChildren: boolean }
export interface PageNode extends PageSummary { children?: PageNode[] }
export interface Page extends PageSummary {
  /** 0.37 (K1): ancestor titles, root first. */
  breadcrumb: string[]
  status: 'draft' | 'published' | 'changed'
  ancestors: { id: string; title: string }[]
  children: { id: string; title: string }[]
  /** TES-453, Notion-style pages only: the emoji icon, the cover image's asset id and the properties. */
  icon?: string | null
  cover?: { asset: string } | null
  properties?: PageProperty[]
  /** TES-476: the people the page names (person properties, user fields), by user id: display name, avatar, former. Never an email. */
  people?: Record<string, PersonLabel>
  /** The page as Markdown-ish text: each field under its label (choices by title, references by page title); Portable Text as Markdown. */
  text: string
  truncated: boolean
  updatedAt: string | null
  /** TES-482: how many documents link here (as the caller may read them) and the first ten; get_backlinks lists them all. */
  backlinks: { total: number; top: { id: string; title: string; kind: string }[] }
  /**
   * TES-482 (N4): the synced blocks of the page (in the text as `[syncedBlock: doc:<id>]`), each with its original's
   * content as Markdown, read with the caller's access (`text: null`: an original the caller may not read, or deleted).
   */
  synced?: { key: string; id: string; title: string | null; text: string | null }[]
  /** TES-482 (N4): the page is an original: how many pages show it as a synced block (as the caller may read them). */
  syncedIn?: number
}

/** TES-453: one property of a Notion-style page (read_page). */
export interface PageProperty { name: string; title: string; kind: string; value: unknown; text: string; options?: string[]; /** TES-482 (N2): rollups and formulas: what the value is (number, boolean, date, string, list). */ returns?: string }

// TES-522 (0.77): a body of linked views only is rich text too.
const isPt = (v: unknown): v is unknown[] => Array.isArray(v) && v.some((b) => isObj(b) && ((b as Doc)._type === 'block' || (b as Doc)._type === 'databaseView'))

/** The Studio path of a document (relative to /admin). Images and files open on their media page: assets are not in the
 *  desk, so a content path would say "not in the desk". */
export const studioPath = (projectId: string, dataset: string, type: string, id: string) =>
  `/p/${encodeURIComponent(projectId)}/${encodeURIComponent(dataset)}/${ASSET_TYPES.has(type) ? 'media' : `content/${encodeURIComponent(type)}`}/${encodeURIComponent(baseOf(id))}`

/** A read context for a dataset, or null when the caller may not read it (scope, private dataset, missing). */
function readCtx(app: App, access: Access, dataset: string): Ctx | null {
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, dataset)
  if (!ds || !inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) return null
  return { project, ds, access }
}

/** The dataset sources to search: the knowledge sources plus extra datasets (the open one), deduplicated. */
export function knowledgeSources(sources: KnowledgeSource[], extra: string[] = []): KnowledgeSource[] {
  const out = new Map<string, KnowledgeSource>()
  for (const s of sources) out.set(s.dataset, s)
  for (const d of extra) if (!out.has(d)) out.set(d, { dataset: d })
  return [...out.values()]
}

function typesOf(ctx: Ctx, app: App, wanted?: string[]): TypeDef[] {
  const schema = app.schemas.get(ctx.project.id)
  return schema.documentTypes().filter((t) => !t.name.startsWith('separe.') && (!wanted?.length || wanted.includes(t.name)))
}

/** Text of a field value in the default locale (localized objects), as plain text or Markdown. */
function valueText(v: unknown, locale: string, refTitle?: RefTitle, page?: string, person?: PersonName): string {
  if (typeof v === 'string') return v
  // TES-482: mentions as @[Title](doc:<id>), titles as the caller may read them; TES-522: linked views name the page and block
  if (isPt(v)) return blocksToMarkdown(v, refTitle, { page, person }) // TES-482 (N3): people by their name
  if (isObj(v)) {
    const o = v as Record<string, unknown>
    if (typeof o.current === 'string') return o.current // slug
    const loc = o[locale]
    if (typeof loc === 'string' || isPt(loc)) return valueText(loc, locale, refTitle, page, person)
  }
  return ''
}

/** TES-453: the title of a referenced document as the caller sees it (null when it cannot read it). */
type RefTitle = (id: string) => string | null
/** TES-476: the display name of a person value (src/content/people.ts), or the id for callers that get no names. */
type PersonName = (id: string) => string

/** The title of a choice (options.list) value, or the value itself. */
function choiceTitle(f: FieldDef | MemberDef | undefined, v: unknown): string {
  const list = (f?.options as { list?: unknown[] } | undefined)?.list
  const hit = Array.isArray(list) ? list.find((o) => isObj(o) && (o as { value?: unknown }).value === v) as { title?: unknown } | undefined : undefined
  return typeof hit?.title === 'string' ? hit.title : String(v)
}

/**
 * TES-453: a property value as one line of text: choices by their title, numbers, yes/no, dates, lists joined,
 * references by the title of the page (when the caller may read it), people by their name (TES-476), images by their asset.
 * Portable Text and long text come from valueText.
 */
function propertyText(f: FieldDef | undefined, v: unknown, locale: string, refTitle: RefTitle, person: PersonName): string {
  if (v === null || v === undefined || v === '') return ''
  if (typeof v === 'string') return f?.options && (f.options as { list?: unknown }).list ? choiceTitle(f, v) : v
  if (typeof v === 'number') return String(v)
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  if (isPt(v)) return blocksToMarkdown(v, refTitle, { person })
  if (Array.isArray(v)) {
    const member = f?.of?.[0]
    return v.map((x) => typeof x === 'string' ? choiceTitle(f?.options && (f.options as { list?: unknown }).list ? f : member, x) : propertyText(undefined, x, locale, refTitle, person)).filter(Boolean).join(', ')
  }
  if (isObj(v)) {
    const o = v as Record<string, unknown>
    if (typeof o._ref === 'string') { const id = baseOf(o._ref); return refTitle(id) ?? id }
    if (o._type === 'userRef' && typeof o.id === 'string') return person(o.id)
    if (isObj(o.asset) && typeof (o.asset as { _ref?: unknown })._ref === 'string') return String((o.asset as { _ref: string })._ref)
    return valueText(v, locale, refTitle)
  }
  return ''
}

/** Fields read_page leaves out of the text: the tree's structure (the breadcrumb says it) and the page's own built-ins. */
const NOT_TEXT = new Set(['parent', 'order', 'icon', 'cover'])

function pageText(type: TypeDef, doc: Doc, locale: string, refTitle: RefTitle, person: PersonName): string {
  const parts: string[] = []
  for (const f of type.fields as FieldDef[]) {
    if (f.hidden === true || NOT_TEXT.has(f.name)) continue
    const v = doc[f.name]
    const local = isObj(v) && !('_type' in (v as object)) && !('current' in (v as object)) ? (v as Record<string, unknown>)[locale] : undefined
    const t = (isPt(v) || isPt(local) ? valueText(v, locale, refTitle, String(doc._id ?? '').replace(/^drafts\./, '') || undefined, person) : propertyText(f, local ?? v, locale, refTitle, person)).trim()
    if (!t) continue
    parts.push(isPt(v) || isPt(local) || t.length > 120 ? `## ${f.title ?? f.name}\n${t}` : `${f.title ?? f.name}: ${t}`)
  }
  return parts.join('\n\n')
}

/** TES-482: the documents of an inverse relation as the caller may read them. */
type InverseValue = (f: FieldDef) => { _id: string; title: string }[]
const inverseProperty = (f: FieldDef, docs: { _id: string; title: string }[]): PageProperty =>
  ({ name: f.name, title: f.title ?? f.name, kind: 'inverse', value: docs, text: docs.map((d) => d.title).join(', ') })

/** TES-482: the documents on the other side of an inverse field, from the caller's view (at most 100). */
function inverseDocs(view: DatasetView, schema: SchemaIndex, f: FieldDef, base: string, locale: string): { _id: string; title: string }[] {
  const from = f.from
  if (!from) return []
  const out = new Map<string, { _id: string; title: string }>()
  const points = (r: unknown) => isObj(r) && typeof (r as Doc)._ref === 'string' && baseOf((r as { _ref: string })._ref) === base
  for (const d of view.byType(from.type)) {
    const v = d[from.path]
    if (!(from.multiple ? Array.isArray(v) && v.some((x) => points(from.via && isObj(x) ? (x as Record<string, unknown>)[from.via] : x)) : points(v))) continue // TES-569: a byline's credit holds the reference in `person`
    const id = baseOf(d._id)
    if (!out.has(id)) out.set(id, { _id: id, title: documentTitle(schema.get(d._type), d, locale) || id })
    if (out.size >= 100) break
  }
  return [...out.values()]
}

/** TES-482 (N2): a rollup or formula as a property: its computed value (in `doc`, added by readPage), and what it returns. */
const computedProperty = (f: FieldDef, doc: Doc, locale: string, refTitle: RefTitle, person: PersonName): PageProperty => {
  const v = doc[f.name] ?? null
  return { name: f.name, title: f.title ?? f.name, kind: f.type, value: v, text: propertyText(f, v, locale, refTitle, person), ...(typeof f.returns === 'string' ? { returns: f.returns } : {}) }
}

/**
 * TES-453: the properties of a Notion-style page (types with editor mode "document"): the type's property fields in
 * their order. value is as stored; text is how read_page writes it.
 */
function pageProperties(type: TypeDef, doc: Doc, locale: string, refTitle: RefTitle, inverse: InverseValue, person: PersonName): PageProperty[] {
  const ed = editorOptions(type)
  // TES-482: a type that is not a Notion-style page still reports its inverse relations (an author's posts), and (N2)
  // its rollups and formulas.
  if (ed?.mode !== 'document') return [...inverseFields(type).map((f) => inverseProperty(f, inverse(f))), ...computedFields(type).map((f) => computedProperty(f, doc, locale, refTitle, person))]
  const out: PageProperty[] = []
  for (const name of ed.properties) {
    const f = (type.fields as FieldDef[]).find((x) => x.name === name)
    if (!f || f.hidden) continue
    if (f.type === 'inverse' && f.from) { out.push(inverseProperty(f, inverse(f))); continue }
    if (f.type === 'rollup' || f.type === 'formula') { out.push(computedProperty(f, doc, locale, refTitle, person)); continue } // TES-482 (N2)
    const v = doc[name] ?? null
    out.push({ name, title: f.title ?? name, kind: f.type, value: v, text: propertyText(f, v, locale, refTitle, person) })
  }
  return out
}

/**
 * 0.37 (K1): a page type is a type with the `tree` option (src/tree/expand.ts), or one with a plain `parent` reference
 * field to itself (or without a target list), as before the option existed.
 */
export const isPageType = (type: TypeDef): boolean =>
  !!type.tree || type.fields.some((f) => f.name === 'parent' && f.type === 'reference' && (!f.to?.length || f.to.some((x) => x.type === type.name)))

const parentRef = (type: TypeDef, doc: Doc): string | null => {
  if (!isPageType(type)) return null
  const p = parentOf(doc)
  return p ? baseOf(p) : null
}

/** Sibling order of pages: `order` (when set), then title. */
function siblingSort(type: TypeDef, locale: string) {
  return (a: Doc, b: Doc) => {
    const oa = typeof a.order === 'number' ? a.order : Infinity, ob = typeof b.order === 'number' ? b.order : Infinity
    return oa !== ob ? oa - ob : (documentTitle(type, a, locale) || a._id).localeCompare(documentTitle(type, b, locale) || b._id)
  }
}

/** Ancestors of a page, root first (cycle-safe; the caller's view, so unreadable ancestors end the chain). */
function ancestorsOf(view: DatasetView, schema: SchemaIndex, type: TypeDef, doc: Doc, locale: string): { id: string; title: string }[] {
  const out: { id: string; title: string }[] = []
  const seen = new Set([baseOf(doc._id)])
  let up = parentRef(type, doc)
  for (let i = 0; up && i < 25 && !seen.has(up); i++) {
    const p = view.byId(up)
    if (!p) break
    seen.add(up)
    out.unshift({ id: up, title: documentTitle(schema.get(p._type), p, locale) || up })
    up = parentRef(schema.get(p._type) ?? type, p)
  }
  return out
}

/** The child pages of `parent` (null: the top-level pages), in sibling order. */
function childrenOf(view: DatasetView, type: TypeDef, parent: string | null, locale: string): Doc[] {
  if (!isPageType(type)) return parent ? [] : view.byType(type.name)
  const idx = termIndex(view, type.name)
  const docs = parent
    ? (idx.children.get(parent) ?? []).map((id) => view.byId(id)).filter((d): d is Doc => !!d && d._type === type.name)
    : view.byType(type.name).filter((d) => { const p = parentRef(type, d); return !p || !view.byId(p) }) // orphans count as top level
  return docs.sort(siblingSort(type, locale))
}

/** Hits a knowledge search returns: default and most. */
export const KNOWLEDGE_HITS = 8
export const MAX_KNOWLEDGE_HITS = 25

/** TES-770: docs sections a knowledge search adds (the Separe docs of this server version). */
export const DOCS_HITS = 3
export interface DocsHit { path: string; title: string; heading: string | null; anchor: string | null; snippet: string }
// Words of a question the docs search would require on every section ("what are our rules for alt text" finds nothing
// with "what", "are" and "our" required): left out unless nothing else is left.
const FILLER = new Set(['a', 'an', 'and', 'are', 'can', 'do', 'does', 'for', 'how', 'i', 'in', 'is', 'it', 'me', 'my', 'of', 'on', 'or', 'our', 'should', 'the', 'there', 'this', 'to', 'we', 'what', 'when', 'where', 'which', 'who', 'why', 'with', 'you', 'your'])

/**
 * TES-770: the Separe docs as a source of answers (the search of search_docs and Help): the best sections for the words
 * of a question, filler words left out. Public product docs, the same for everyone: no access check.
 */
export function searchDocsSections(q: string, limit = DOCS_HITS): DocsHit[] {
  const words = q.toLowerCase().replace(/[^\p{L}\p{N}\s-]+/gu, ' ').split(/\s+/).filter(Boolean)
  const kept = words.filter((w) => !FILLER.has(w))
  const terms = (kept.length ? kept : words).join(' ')
  return searchDocs(terms, Math.min(Math.max(limit, 1), MAX_KNOWLEDGE_HITS))
    .map(({ path, title, heading, anchor, snippet }) => ({ path, title, heading: heading || null, anchor: anchor || null, snippet }))
}

/** TES-770: what an answer from no source says (the assistant's search_knowledge and search_documents { knowledge: true }). */
export const NOT_FOUND_NOTE = 'Nothing in these sources matches. Say plainly that you did not find it and where you looked; do not answer from general knowledge as if a source said it. Try other words once if the question allows.'

/** How well a source matched: whole words before corrected typos before words inside words. */

const isTitlePath = (path: string) => path === 'title' || path.startsWith('title.')

/** A highlight of the search engine as plain text: no `<mark>`, no HTML entities. */
const plain = (snippet: string) => snippet.replace(/<\/?mark>/g, '').replace(/&(amp|lt|gt|quot|#39);/g, (_m, e: string) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" })[e] ?? '')

/**
 * TES-675: search the knowledge sources with the project's search engine (src/search/service.ts: field weights, stems,
 * the last word as a prefix, typo corrections, then words inside words), one search per source with the caller's own
 * access, over drafts and published documents. A source the caller may not read contributes nothing.
 *
 * Scores of different datasets do not compare, so the sources are merged by rank: sources that matched whole words
 * come before those that matched only with typos corrected or inside words, and within such a group the sources take
 * turns (the best hit of each, then the second of each, in the order of `sources`). Returns at most `limit` hits
 * (default 8, at most 25), each with a plain-text snippet and its breadcrumb (ancestor titles) when the page sits in
 * a tree; `indexing` when an index was being built (the answer may be incomplete).
 */
export function searchKnowledge(app: App, access: Access, q: string, opts: { sources: KnowledgeSource[]; types?: string[]; limit?: number }): KnowledgeAnswer {
  const limit = Math.min(Math.max(Math.floor(opts.limit ?? KNOWLEDGE_HITS), 1), MAX_KNOWLEDGE_HITS)
  const groups: { matched: KnowledgeHit['matched']; hits: KnowledgeHit[] }[] = []
  let indexing = false
  for (const src of opts.sources) {
    const ctx = readCtx(app, access, src.dataset)
    if (!ctx) continue
    const wanted = src.types?.length && opts.types?.length ? src.types.filter((t) => opts.types!.includes(t)) : src.types?.length ? src.types : opts.types
    if (src.types?.length && opts.types?.length && !wanted?.length) continue
    const types = typesOf(ctx, app, wanted).map((t) => t.name)
    if (!types.length) continue
    let answer: SearchAnswer
    try {
      answer = search(app).search(ctx, readSearchInput({ q, types, perspective: 'drafts', pageSize: limit }))
    } catch (e) {
      // A dataset this caller may not search is left out, as a source it may not read; a bad query is the caller's to fix.
      if (e instanceof SepareError && (e.status === 401 || e.status === 403)) continue
      throw e
    }
    if (answer.indexing) indexing = true
    if (answer.matched === 'none' || !answer.hits.length) continue
    const locale = ctx.project.settings.i18n.defaultLanguage
    const view = app.content.viewFor(ctx, 'drafts')
    const schema = app.schemas.get(ctx.project.id)
    const hits: KnowledgeHit[] = []
    for (const h of answer.hits) {
      const doc = view.byId(h.id) ?? view.byId(`drafts.${h.id}`)
      const type = doc ? schema.get(doc._type) : undefined
      if (!doc || !type) continue
      // The text around the match (a field other than the title when there is one), else the page's description.
      const body = h.highlights.find((x) => !isTitlePath(x.path))
      const snippet = (body ? plain(body.snippet) : valueText(doc.description ?? doc.excerpt, locale) || (h.highlights[0] ? plain(h.highlights[0].snippet) : '')).replace(/\s+/g, ' ').trim().slice(0, 240)
      hits.push({ id: h.id, dataset: ctx.ds.name, type: type.name, typeTitle: type.title ?? type.name, title: documentTitle(type, doc, locale) || h.title || h.id, snippet, score: h.score, matched: answer.matched,
        path: studioPath(ctx.project.id, ctx.ds.name, type.name, h.id), breadcrumb: isPageType(type) ? ancestorsOf(view, schema, type, doc, locale).map((a) => a.title) : [] })
    }
    if (hits.length) groups.push({ matched: answer.matched, hits })
  }
  const out: KnowledgeHit[] = []
  for (const matched of ['words', 'typos', 'substring'] as const) {
    const turn = groups.filter((g) => g.matched === matched)
    for (let rank = 0; rank < limit && turn.some((g) => g.hits.length > rank); rank++) for (const g of turn) if (g.hits[rank]) out.push(g.hits[rank])
  }
  return { hits: out.slice(0, limit), ...(indexing ? { indexing: true as const } : {}) }
}

/** One page with its text, ancestors and children (the caller's access; 404 when it may not read it). */
export function readPage(app: App, access: Access, ref: PageRef, opts: { maxChars?: number } = {}): Page {
  const ctx = readCtx(app, access, ref.dataset)
  if (!ctx) throw documentNotFound(baseOf(ref.id))
  const view = app.content.viewFor(ctx, 'drafts')
  const stored = view.byId(baseOf(ref.id)) ?? view.byId(`drafts.${baseOf(ref.id)}`)
  if (!stored) throw documentNotFound(baseOf(ref.id))
  const schema = app.schemas.get(ctx.project.id)
  const type = schema.get(stored._type)
  if (!type || type.type !== 'document' || type.name.startsWith('separe.')) throw documentNotFound(baseOf(ref.id))
  // TES-482 (N2): rollups and formulas, computed over the caller's view (only what the caller may read counts).
  const doc = computedFields(type).length ? { ...stored, ...computedValues(view, type, stored, undefined, ctx.project.settings.timeZone) } : stored
  const locale = ctx.project.settings.i18n.defaultLanguage
  const max = opts.maxChars ?? 16_000
  const refTitle: RefTitle = (id) => { const d = view.byId(id); return d ? documentTitle(schema.get(d._type), d, locale) || id : null }
  const base = baseOf(doc._id)
  const inverse: InverseValue = (f) => inverseDocs(view, schema, f, base, locale)
  // TES-476: people by their name, for callers that are not anonymous; `people` lists every one in the answer.
  const ppl = seesPeople(access.principal) ? people(app, ctx.project, ctx.access) : null
  const person: PersonName = (id) => (ppl ? ppl.label(id).name : id)
  const own = pageText(type, doc, locale, refTitle, person)
  // TES-482: computed relations, by their titles (the other side of a reference field with `inverse`).
  const related = inverseFields(type).map((f) => ({ f, docs: inverse(f) })).filter((x) => x.docs.length).map((x) => `${x.f.title ?? x.f.name}: ${x.docs.map((d) => d.title).join(', ')}`)
  const full = [own, ...related].filter(Boolean).join('\n\n')
  const ed = editorOptions(type)
  const properties = pageProperties(type, doc, locale, refTitle, inverse, person)
  // Person values nested in objects and arrays too (depth 4), as the rows of a view collect them.
  if (ppl) for (const f of type.fields as FieldDef[]) if (f.hidden !== true && !NOT_TEXT.has(f.name)) ppl.collect(doc[f.name])
  const named = ppl?.map()
  const page = ed?.mode === 'document' ? {
    icon: ed.icon && typeof doc.icon === 'string' && doc.icon ? doc.icon : null,
    cover: ed.cover && isObj(doc.cover) && isObj((doc.cover as Doc).asset) ? { asset: String(((doc.cover as Doc).asset as { _ref?: unknown })._ref ?? '') } : null,
    properties,
  } : properties.length ? { properties } : {}
  const raw = app.store.load(ctx.ds)
  const links = app.content.backlinks(ctx, base, { perspective: 'drafts', limit: 10 })
  // TES-482 (N4): synced blocks with their originals' content, and how many pages show this page as one.
  const synced = syncedContent(view, schema, doc, refTitle)
  const syncedIn = links.total ? app.content.backlinks(ctx, base, { perspective: 'drafts', kind: 'synced', limit: 1 }).total : 0
  const status = raw.get(`drafts.${base}`) && raw.get(base) ? 'changed' : raw.get(`drafts.${base}`) ? 'draft' : 'published'
  const ancestors = isPageType(type) ? ancestorsOf(view, schema, type, doc, locale) : []
  const children = isPageType(type) ? childrenOf(view, type, base, locale).map((c) => ({ id: baseOf(c._id), title: documentTitle(type, c, locale) || baseOf(c._id) })) : []
  return {
    id: base, dataset: ctx.ds.name, type: type.name, title: documentTitle(type, doc, locale) || base, path: studioPath(ctx.project.id, ctx.ds.name, type.name, base),
    hasChildren: children.length > 0, breadcrumb: ancestors.map((a) => a.title), status, ancestors, children: children.slice(0, 100),
    ...page, ...(named ? { people: named } : {}), text: full.length > max ? `${full.slice(0, max)}\n…(truncated)` : full, truncated: full.length > max, updatedAt: (doc._updatedAt as string | undefined) ?? null,
    backlinks: { total: links.total, top: links.backlinks.map((b) => ({ id: b.id, title: b.title, kind: b.via[0]?.kind ?? 'field' })) },
    ...(synced.length ? { synced } : {}), ...(syncedIn ? { syncedIn } : {}),
  }
}

/** At most this many synced blocks of one page are expanded (each original's text up to 8,000 characters). */
const MAX_SYNCED = 20

/** TES-482 (N4): the synced blocks in a document's fields, each with its original's body as Markdown (the caller's view). */
export function syncedContent(view: DatasetView, schema: SchemaIndex, doc: Doc, refTitle: RefTitle): NonNullable<Page['synced']> {
  const found: { key: string; id: string }[] = []
  const walk = (v: unknown, depth: number) => {
    if (depth > 16 || found.length >= MAX_SYNCED) return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    if (!isObj(v)) return
    if (v._type === 'syncedBlock' && typeof v._ref === 'string') { found.push({ key: typeof v._key === 'string' ? v._key : '', id: baseOf(v._ref) }); return }
    for (const [k, x] of Object.entries(v)) if (!k.startsWith('_')) walk(x, depth + 1)
  }
  for (const [k, x] of Object.entries(doc)) if (!k.startsWith('_')) walk(x, 0)
  return found.map(({ key, id }) => {
    const o = view.byId(id) ?? view.byId(`drafts.${id}`)
    const field = o ? syncedBodyField(schema.get(o._type) as never) : undefined
    if (!o || !field) return { key, id, title: null, text: null }
    const body = Array.isArray(o[field]) ? o[field] as unknown[] : []
    const text = blocksToMarkdown(body, refTitle)
    return { key, id, title: refTitle(id) ?? id, text: text.length > 8000 ? `${text.slice(0, 8000)}\n…(truncated)` : text }
  })
}

/** At most this many pages in one pageTree answer (the first level and the levels below it). */
const MAX_PAGES = 500
/** TES-638: first-level pages per answer by default, and at most. */
export const PAGE_TREE_PAGE_SIZE = 100
export const PAGE_TREE_MAX_PAGE_SIZE = 500

/**
 * The pages under `rootId`, or the top-level pages of the dataset when it is left out (pages of tree types and of types
 * with a `parent` reference that have none; `types` narrows the types). `depth` levels (default 1 = children only, at
 * most 5) are returned nested in `children`; at most 500 pages in all (`truncated` says when a deeper level was cut:
 * ask with a deeper root). TES-638: the first level is paged with `page` and `pageSize` (default 100, at most 500);
 * `total` counts its pages. TES-412: translatable tree types have one tree per language; the top level is the one of
 * `lang` (default locale).
 */
export function pageTree(app: App, access: Access, opts: { dataset: string; rootId?: string | null; types?: string[]; depth?: number; page?: number; pageSize?: number; lang?: string }): { root: (PageSummary & { ancestors: { id: string; title: string }[] }) | null; pages: PageNode[]; truncated: boolean; page: number; pageSize: number; total: number } {
  const ctx = readCtx(app, access, opts.dataset)
  if (!ctx) throw notFound(`Dataset ${opts.dataset}`)
  const view = app.content.viewFor(ctx, 'drafts')
  const schema = app.schemas.get(ctx.project.id)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const depth = Math.min(Math.max(Math.floor(opts.depth ?? 1), 1), 5)
  const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
  if (opts.lang && !locales.includes(opts.lang)) throw new SepareError(422, 'unknown_locale', `Unknown locale "${opts.lang}"`, { hint: `Project locales: ${locales.join(', ')}` })
  const lang = opts.lang || locale
  const page = Math.max(1, Math.floor(opts.page ?? 1))
  const pageSize = Math.min(Math.max(1, Math.floor(opts.pageSize ?? PAGE_TREE_PAGE_SIZE)), PAGE_TREE_MAX_PAGE_SIZE)
  const first = (page - 1) * pageSize
  let count = 0, truncated = false, total = 0
  const summary = (type: TypeDef, d: Doc): PageSummary => ({
    id: baseOf(d._id), dataset: ctx.ds.name, type: type.name, title: documentTitle(type, d, locale) || baseOf(d._id),
    path: studioPath(ctx.project.id, ctx.ds.name, type.name, d._id), hasChildren: isPageType(type) && !!termIndex(view, type.name).children.get(baseOf(d._id))?.length,
  })
  const nodes = (type: TypeDef, parent: string | null, level: number): PageNode[] => {
    const out: PageNode[] = []
    for (const d of childrenOf(view, type, parent, locale)) {
      if (level === 1 && parent === null && type.i18n === 'document' && pageLang(d, locale) !== lang) continue
      if (level === 1) {
        const at = total++
        if (at < first || at >= first + pageSize) continue // another page of the first level
      }
      if (count >= MAX_PAGES) { truncated = true; if (level === 1) continue; break }
      count++
      const s = summary(type, d)
      const kids = s.hasChildren && level < depth ? nodes(type, s.id, level + 1) : undefined
      out.push(kids?.length ? { ...s, children: kids } : s)
    }
    return out
  }
  if (opts.rootId) {
    const root = view.byId(baseOf(opts.rootId))
    const type = root ? schema.get(root._type) : undefined
    if (!root || !type || type.type !== 'document' || type.name.startsWith('separe.')) throw documentNotFound(baseOf(opts.rootId))
    const pages = nodes(type, baseOf(root._id), 1)
    return { root: { ...summary(type, root), ancestors: isPageType(type) ? ancestorsOf(view, schema, type, root, locale) : [] }, pages, truncated, page, pageSize, total }
  }
  const pages: PageNode[] = []
  for (const type of typesOf(ctx, app, opts.types).filter(isPageType)) pages.push(...nodes(type, null, 1))
  return { root: null, pages, truncated, page, pageSize, total }
}
