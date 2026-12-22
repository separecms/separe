// TES-482: backlinks. The documents that point at a document, with how they do it: a reference field, a mention or an
// internal link in rich text (with the block and a snippet), a relation property of a note's own, or the page tree's parent.
// Computed at read time from the reverse-reference index (ContentService.referrers), never stored. Every source is read
// through the caller's own view (ContentService.viewFor), so private types, private documents (inherited visibility
// included), private datasets, read scopes and drafts behave exactly as for a query: the answer equals
// `*[references($id)]` for that caller. A target the caller may not read answers 404, so the route is no existence oracle.
// Route: GET /p/:projectId/v1/data/backlinks/:dataset/:id (src/server/routes/data.ts); MCP: get_backlinks, get_document { format: "text" }.
import type { ContentService, Ctx } from './service.ts'
import type { Doc, DatasetView } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import type { TypeDef } from '../schema/types.ts'
import type { Perspective } from '../store/types.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { documentTitle } from '../schema/title.ts'
import { canReadPrivate } from './visibility.ts'
import { eachRelation, RELATION_KINDS, type RelationKind, type RelationText } from './relations.ts' // TES-911
import { offsetCursor, readOffsetCursor } from '../lib/cursor.ts' // TES-638
import { baseOf } from '../lib/names.ts'

export type BacklinkKind = RelationKind
const KINDS = RELATION_KINDS

/** One place a document points at the target. */
export interface BacklinkVia {
  kind: BacklinkKind
  /** The top-level field that holds it (`extraProperties` for a note's own property). */
  field: string
  /** field, parent: the field's title; extra: the property's name. */
  title?: string
  /** mention, link: the `_key` of the block it is in; synced: the synced block's own `_key`. */
  block?: string
  /** mention, link: the keyed path of the mention or the link annotation (works in patch set/unset). */
  path?: string
  /** mention, link: up to 160 characters of the block's text around it; mentions are written @Title. */
  snippet?: string
  /** mention, link: the block of the target it points at, when it names one. */
  targetBlock?: string
}

export interface Backlink {
  id: string
  type: string
  title: string
  icon: string | null
  status: 'draft' | 'changed' | 'published'
  updatedAt: string | null
  via: BacklinkVia[]
}

export interface BacklinksAnswer { id: string; total: number; next: string | null; backlinks: Backlink[] }

export interface BacklinksOptions {
  /** drafts (the draft when one exists, else the published version) or published. Default: drafts for callers who read the dataset's content, published otherwise. */
  perspective?: unknown
  /** Only sources of these document types. */
  types?: unknown
  limit?: unknown
  cursor?: unknown
  /** Also list child pages (the tree's parent reference). Default false. */
  includeTree?: unknown
  /** TES-482 (N4): only backlinks of this kind (e.g. "synced": the pages that show the document as a synced block). */
  kind?: unknown
}

export const BACKLINK_LIMITS = { default: 50, max: 200, snippet: 160 } as const

const bad = (message: string, hint: string, details?: Record<string, unknown>) => new SepareError(400, 'bad_request', message, { hint, ...(details ? { details } : {}) })


/** A document as the view holds it: by its published id, or the draft of a never-published document. */
const inView = (view: DatasetView, base: string): Doc | undefined => view.byId(base) ?? view.byId(`drafts.${base}`)

/**
 * The text of a block around child `at` (a mention) or around the first span carrying `mark` (a link): at most
 * BACKLINK_LIMITS.snippet characters, cut at word boundaries, mentions written @Title (titles as the caller may see
 * them; a mention of a document it cannot read is "@…").
 */
function snippetOf(block: { children: unknown[] }, focus: Pick<RelationText, 'child' | 'mark'>, title: (id: string) => string | null): string {
  let text = ''
  let start = -1, end = -1
  block.children.forEach((c, i) => {
    if (!isObj(c)) return
    const from = text.length
    if (c._type === 'mention') text += `@${(typeof c._ref === 'string' && title(baseOf(c._ref))) || '…'}`
    else if (typeof c.text === 'string') text += c.text
    const hit = focus.child === i || (focus.mark !== undefined && Array.isArray(c.marks) && c.marks.includes(focus.mark))
    if (hit) { if (start < 0) start = from; end = text.length }
  })
  text = text.replace(/\s+/g, ' ')
  const max = BACKLINK_LIMITS.snippet
  if (text.length <= max) return text.trim()
  if (start < 0) { start = 0; end = 0 }
  const mid = Math.floor((start + Math.min(end, start + max)) / 2)
  let a = Math.max(0, Math.min(mid - Math.floor(max / 2), text.length - max))
  let b = Math.min(text.length, a + max)
  // Prefer word boundaries, without cutting into the focus.
  if (a > 0) { const sp = text.indexOf(' ', a); if (sp >= 0 && sp < start && sp - a < 20) a = sp + 1 }
  if (b < text.length) { const sp = text.lastIndexOf(' ', b); if (sp > end && b - sp < 20) b = sp }
  return `${a > 0 ? '… ' : ''}${text.slice(a, b).trim()}${b < text.length ? ' …' : ''}`
}

/** Every place `doc` points at `target`, read with the one walker of relations (src/content/relations.ts). */
export function backlinkVia(doc: Doc, type: TypeDef | undefined, target: string, title: (id: string) => string | null, opts: { includeTree?: boolean } = {}): BacklinkVia[] {
  // Per top-level field: the places in its text first, then the field itself once, however often it names the target.
  const fields = new Map<string, { places: BacklinkVia[]; plain?: BacklinkVia }>()
  eachRelation(doc, type, (r) => {
    // The page tree's parent is structure, not a link (listed only on request).
    if (r.target !== target || r.inline || (r.kind === 'parent' && !opts.includeTree)) return
    let f = fields.get(r.field)
    if (!f) fields.set(r.field, (f = { places: [] }))
    if (r.kind === 'field') { f.plain ??= { kind: 'field', field: r.field, title: r.title }; return }
    f.places.push({ kind: r.kind, field: r.field, ...(r.kind === 'parent' || r.kind === 'extra' ? { title: r.title } : {}), ...(r.block ? { block: r.block } : {}), ...(r.path ? { path: r.path } : {}),
      ...(r.text ? { snippet: snippetOf(r.text.block, r.text, title) } : {}), ...(r.targetBlock !== undefined ? { targetBlock: r.targetBlock } : {}) })
  }, { detail: true })
  return [...fields.values()].flatMap((f) => (f.plain ? [...f.places, f.plain] : f.places))
}

function readOptions(ctx: Ctx, opts: BacklinksOptions) {
  const reader = canReadPrivate(ctx.access, ctx.ds.name)
  const p = opts.perspective === undefined || opts.perspective === null || opts.perspective === '' ? (reader ? 'drafts' : 'published') : opts.perspective
  if (p !== 'drafts' && p !== 'published') throw bad('perspective must be drafts or published', 'drafts: the draft when one exists, else the published version (needs content:read); published: published documents only', { perspective: opts.perspective })
  let limit: number = BACKLINK_LIMITS.default
  if (opts.limit !== undefined && opts.limit !== null && opts.limit !== '') {
    const n = typeof opts.limit === 'number' ? opts.limit : /^\d+$/.test(String(opts.limit).trim()) ? Number(opts.limit) : NaN
    if (!Number.isInteger(n) || n < 1) throw bad('limit must be a whole number of at least 1', `Pass limit from 1 to ${BACKLINK_LIMITS.max} (default ${BACKLINK_LIMITS.default})`, { limit: opts.limit })
    limit = Math.min(n, BACKLINK_LIMITS.max)
  }
  const raw = opts.types
  const types = raw === undefined || raw === null || raw === '' ? null
    : (Array.isArray(raw) ? raw : String(raw).split(',')).map((t) => String(t).trim()).filter(Boolean)
  const tree = opts.includeTree === true || opts.includeTree === 'true' || opts.includeTree === '1'
  const kind = opts.kind === undefined || opts.kind === null || opts.kind === '' ? null : opts.kind
  if (kind !== null && !KINDS.includes(kind as BacklinkKind)) throw bad('Unknown backlink kind', `kind is one of ${KINDS.join(', ')}`, { kind })
  return { kind: kind as BacklinkKind | null, perspective: p as Perspective & ('drafts' | 'published'), limit, offset: readOffsetCursor(opts.cursor), types: types?.length ? new Set(types) : null, includeTree: tree }
}

/**
 * The backlinks of a document for this caller, newest change first. 404 when the caller may not read the target (or it
 * does not exist in the perspective); 401 for an anonymous caller on a private dataset or with the drafts perspective.
 */
export function backlinks(svc: ContentService, ctx: Ctx, id: string, options: BacklinksOptions = {}): BacklinksAnswer {
  const o = readOptions(ctx, options)
  const base = baseOf(id)
  const view = svc.viewFor(ctx, o.perspective)
  if (!inView(view, base)) throw documentNotFound(base)
  const schema: SchemaIndex = svc.schemas.get(ctx.project.id)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const title = (ref: string): string | null => { const d = inView(view, ref); return d ? documentTitle(schema.get(d._type), d, locale) || null : null }
  const raw = svc.store.load(ctx.ds)
  const status = (b: string): Backlink['status'] => (o.perspective === 'published' ? 'published' : raw.has(`drafts.${b}`) ? (raw.has(b) ? 'changed' : 'draft') : 'published')
  const all: Backlink[] = []
  for (const sourceBase of new Set(svc.referrers(ctx.ds, base).map(baseOf))) {
    if (sourceBase === base) continue
    const doc = inView(view, sourceBase) // the caller's view: unreadable sources are simply not there
    if (!doc || (o.types && !o.types.has(doc._type))) continue
    const type = schema.get(doc._type)
    const via = backlinkVia(doc, type, base, title, { includeTree: o.includeTree || o.kind === 'parent' }).filter((v) => !o.kind || v.kind === o.kind)
    if (!via.length) continue // the version in this perspective no longer points here, or only as the tree parent
    all.push({ id: sourceBase, type: doc._type, title: documentTitle(type, doc, locale) || sourceBase, icon: typeof doc.icon === 'string' && doc.icon ? doc.icon : null,
      status: status(sourceBase), updatedAt: typeof doc._updatedAt === 'string' ? doc._updatedAt : null, via })
  }
  all.sort((a, b) => (b.updatedAt ?? '').localeCompare(a.updatedAt ?? '') || a.id.localeCompare(b.id))
  const page = all.slice(o.offset, o.offset + o.limit)
  return { id: base, total: all.length, next: o.offset + o.limit < all.length ? offsetCursor(o.offset + o.limit) : null, backlinks: page }
}
