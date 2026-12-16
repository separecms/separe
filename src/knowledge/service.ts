// TES-763 (M2): reading a knowledge base: the outline, one entry with its freshness, and the search over its entries
// (and, on request, its sources). Everything reads with the caller's own access, in the base's target dataset (entries)
// and the sources' datasets: an entry or a source the caller may not read is not there for it.
//
//   outline    every entry's path (the slugs of its ancestors and its own: support/returns), title, tag, summary and
//              whether a cited source changed since it was written, in tree order (depth first, `order`, then title).
//              At most KNOWLEDGE_LIMITS.outlineEntries; the prompt's text (outlineText) is cut at promptChars.
//   freshness  per cited source (citations and builtFrom): `changed` when the cited revision is not the current one,
//              or, without a revision, when the source changed after builtAt (else the entry's own last change);
//              `missing` when the caller cannot find it (deleted, or not readable: the same answer, so nothing leaks).
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { Access } from '../auth/permissions.ts'
import type { Doc } from '../query/index.ts'
import type { DatasetView } from '../query/evaluate.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { baseOf } from '../lib/names.ts'
import { parentOf } from '../taxonomy/hierarchy.ts'
import { blocksToMarkdown } from '../content/markdown.ts'
import { documentTitle } from '../schema/title.ts'
import { search, readSearchInput, type HitPassage } from '../search/service.ts'
import { ENTRY_TYPE, KNOWLEDGE_LIMITS, type EntryTag } from './model.ts'
import { baseForDataset, type KnowledgeBase } from './bases.ts'
import { moduleEnabled } from '../modules.ts'
import { FILE_TYPE } from './passages.ts'

export interface SourceRef { dataset: string; document: string; revision?: string }
export interface SourceState extends SourceRef { title: string | null; type: string | null; current: string | null; updatedAt: string | null; state: 'fresh' | 'changed' | 'missing' }
export interface Freshness { state: 'fresh' | 'stale' | 'unknown'; changed: SourceState[]; missing: SourceState[]; checked: number }
export interface OutlineItem { id: string; path: string; depth: number; title: string; tag: EntryTag | null; summary: string; stale: boolean; children: number }
export interface Outline { base: { id: string; name: string; purpose: string; dataset: string }; entries: OutlineItem[]; total: number; truncated: boolean; stale: number }
export interface Entry extends OutlineItem {
  dataset: string; status: 'draft' | 'published' | 'changed'; updatedAt: string | null
  body: string; critical: string[]; citations: (SourceRef & { passage?: string; note?: string; title: string | null })[]; builtFrom: SourceRef[]; builtAt: string | null
  freshness: Freshness; parent: { id: string; path: string; title: string } | null; childEntries: { id: string; path: string; title: string }[]
}
export interface KnowledgeSearchHit { kind: 'entry' | 'source'; id: string; dataset: string; type: string; title: string; path?: string; summary?: string; score: number; passage?: HitPassage }

const str = (v: unknown) => (typeof v === 'string' ? v : '')

/** The caller's read context in a dataset (null: outside its scope or without content:read). */
export function readCtx(app: App, access: Access, dataset: string): Ctx | null {
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, dataset)
  if (!ds || !inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) return null
  return { project, ds, access }
}

/** TES-556: is this source a restricted document the caller is not invited to? */
function hiddenSource(app: App, access: Access, r: { dataset: string; document: string }): boolean {
  const c = readCtx(app, access, r.dataset)
  return !!c && app.content.hiddenIn(c).has(r.document.replace(/^drafts\./, ''))
}

/** The target dataset's context (403 when the caller may not read it). */
function targetCtx(app: App, access: Access, base: KnowledgeBase): Ctx {
  const ctx = readCtx(app, access, base.dataset)
  if (!ctx) throw new SepareError(403, 'forbidden', `This credential may not read the dataset ${base.dataset} of the knowledge base ${base.id}`, { details: { base: base.id, dataset: base.dataset }, hint: 'Ask a project admin for content:read in that dataset' })
  return ctx
}

export const sourceRefs = (v: unknown, dataset: string): (SourceRef & { passage?: string; note?: string })[] => (Array.isArray(v) ? v : [])
  .filter((x): x is Record<string, unknown> => isObj(x) && typeof x.document === 'string' && !!x.document)
  .map((x) => ({ dataset: str(x.dataset) || dataset, document: baseOf(String(x.document)), ...(str(x.revision) ? { revision: str(x.revision) } : {}), ...(str(x.passage) ? { passage: str(x.passage) } : {}), ...(str(x.note) ? { note: str(x.note) } : {}) }))

export interface Tree { view: DatasetView; byId: Map<string, Doc>; children: Map<string | null, Doc[]>; path: Map<string, string>; depth: Map<string, number> }

/** The entries the caller may read, as a tree with their outline paths. */
function entryTree(app: App, ctx: Ctx): Tree {
  const view = app.content.viewFor(ctx, 'drafts')
  return entryTreeOf(app, ctx, view, app.schemas.get(ctx.project.id).get(ENTRY_TYPE) ? view.byType(ENTRY_TYPE) : [])
}

/** TES-763 (M3): a tree of entry documents (the builder's: the entries with an open build release laid over them). */
export function entryTreeOf(app: App, ctx: Ctx, view: DatasetView, docs: Doc[]): Tree {
  const locale = ctx.project.settings.i18n.defaultLanguage
  const type = app.schemas.get(ctx.project.id).get(ENTRY_TYPE)
  const byId = new Map(docs.map((d) => [baseOf(d._id), d]))
  const children = new Map<string | null, Doc[]>()
  for (const d of docs) {
    const p = parentOf(d)
    const key = p && byId.has(baseOf(p)) && baseOf(p) !== baseOf(d._id) ? baseOf(p) : null
    children.set(key, [...(children.get(key) ?? []), d])
  }
  const order = (a: Doc, b: Doc) => {
    const oa = typeof a.order === 'number' ? a.order : Infinity, ob = typeof b.order === 'number' ? b.order : Infinity
    return oa !== ob ? oa - ob : (documentTitle(type, a, locale) || a._id).localeCompare(documentTitle(type, b, locale) || b._id)
  }
  for (const list of children.values()) list.sort(order)
  const path = new Map<string, string>(), depth = new Map<string, number>()
  const walk = (parent: string | null, prefix: string, level: number) => {
    for (const d of children.get(parent) ?? []) {
      const id = baseOf(d._id)
      if (path.has(id)) continue // a cycle (validation refuses them; a hand-made one must not loop)
      const seg = str((d.slug as { current?: unknown } | undefined)?.current) || id
      const p = prefix ? `${prefix}/${seg}` : seg
      path.set(id, p)
      depth.set(id, level)
      walk(id, p, level + 1)
    }
  }
  walk(null, '', 0)
  return { view, byId, children, path, depth }
}

/** The current state of the cited sources of one entry, read with the caller's access. */
function freshnessOf(app: App, access: Access, entry: Doc, dataset: string, cache = new Map<string, Doc | null>()): Freshness {
  const refs = [...sourceRefs(entry.citations, dataset), ...sourceRefs(entry.builtFrom, dataset)]
  const seen = new Map<string, SourceRef>()
  for (const r of refs) {
    const k = `${r.dataset}\u0000${r.document}`
    const had = seen.get(k)
    if (!had || (!had.revision && r.revision)) seen.set(k, { dataset: r.dataset, document: r.document, ...(r.revision ? { revision: r.revision } : {}) })
  }
  const since = str(entry.builtAt) || str(entry._updatedAt)
  const changed: SourceState[] = [], missing: SourceState[] = []
  let checked = 0
  for (const r of [...seen.values()].slice(0, KNOWLEDGE_LIMITS.citations)) {
    checked++
    const k = `${r.dataset}\u0000${r.document}`
    if (!cache.has(k)) {
      const ctx = readCtx(app, access, r.dataset)
      const view = ctx ? app.content.viewFor(ctx, 'drafts') : null
      const doc = view?.byId(r.document) ?? view?.byId(`drafts.${r.document}`) ?? null
      cache.set(k, doc && ctx && (doc._type === FILE_TYPE || app.content.canRead(ctx, doc, 'drafts')) ? doc : null)
    }
    const doc = cache.get(k)
    if (!doc) { missing.push({ ...r, title: null, type: null, current: null, updatedAt: null, state: 'missing' }); continue }
    const current = doc._type === FILE_TYPE ? str(doc.sha1hash) || str(doc._rev) : str(doc._rev)
    const updatedAt = str(doc._updatedAt) || null
    const isChanged = r.revision ? r.revision !== current : !!(since && updatedAt && updatedAt > since)
    if (isChanged) {
      const schema = app.schemas.get(access.projectId)
      changed.push({ ...r, title: documentTitle(schema.get(doc._type), doc, app.project(access.projectId).settings.i18n.defaultLanguage) || str(doc.originalFilename) || r.document, type: doc._type, current, updatedAt, state: 'changed' })
    }
  }
  return { state: !checked ? 'unknown' : changed.length || missing.length ? 'stale' : 'fresh', changed, missing, checked }
}

const itemOf = (app: App, ctx: Ctx, t: Tree, d: Doc, stale: boolean): OutlineItem => {
  const id = baseOf(d._id)
  const type = app.schemas.get(ctx.project.id).get(ENTRY_TYPE)
  const tag = d.tag === 'core' || d.tag === 'peripheral' ? d.tag : null
  return { id, path: t.path.get(id) ?? id, depth: t.depth.get(id) ?? 0, title: documentTitle(type, d, ctx.project.settings.i18n.defaultLanguage) || id, tag, summary: str(d.summary).replace(/\s+/g, ' ').trim(), stale, children: t.children.get(id)?.length ?? 0 }
}

/** The outline of a base: its entries the caller may read, in tree order. */
export function knowledgeOutline(app: App, access: Access, base: KnowledgeBase, o: { limit?: number } = {}): Outline {
  const ctx = targetCtx(app, access, base)
  const t = entryTree(app, ctx)
  const limit = Math.min(Math.max(Math.floor(o.limit ?? KNOWLEDGE_LIMITS.outlineEntries), 1), KNOWLEDGE_LIMITS.outlineEntries)
  const ordered = [...t.path.entries()].map(([id]) => t.byId.get(id)!) // insertion order is tree order
  const cache = new Map<string, Doc | null>()
  const entries = ordered.slice(0, limit).map((d) => itemOf(app, ctx, t, d, freshnessOf(app, access, d, base.dataset, cache).state === 'stale'))
  return { base: { id: base.id, name: base.name, purpose: base.purpose, dataset: base.dataset }, entries, total: ordered.length, truncated: ordered.length > entries.length, stale: entries.filter((e) => e.stale).length }
}

/** The outline as prompt text: one line per entry, indented by depth, cut at a line within `maxChars`. */
export function outlineText(outline: Outline, maxChars: number = KNOWLEDGE_LIMITS.promptChars): string {
  const head = `Knowledge base "${outline.base.name}" (id ${outline.base.id}, dataset ${outline.base.dataset})${outline.base.purpose ? `: ${outline.base.purpose.replace(/\s+/g, ' ').slice(0, 300)}` : ''}`
  const lines: string[] = []
  let used = head.length + 1, shown = 0
  for (const e of outline.entries) {
    const line = `${'  '.repeat(Math.min(e.depth, 5))}- ${e.path}: ${e.title}${e.tag === 'core' ? ' [core]' : ''}${e.stale ? ' [stale]' : ''}${e.summary ? ` — ${e.summary.slice(0, 200)}` : ''}`
    if (used + line.length + 1 > maxChars - 120) break
    lines.push(line)
    used += line.length + 1
    shown++
  }
  const rest = outline.total - shown
  const tail = rest > 0 ? `… ${rest} more entr${rest === 1 ? 'y' : 'ies'}: get_knowledge_outline lists them all.` : ''
  return [head, ...(lines.length ? lines : ['(no entries yet)']), ...(tail ? [tail] : [])].join('\n')
}

/** One entry by id or outline path, with its text, citations and freshness (404 knowledge_entry_not_found). */
export function knowledgeEntry(app: App, access: Access, base: KnowledgeBase, ref: string): Entry {
  const ctx = targetCtx(app, access, base)
  const t = entryTree(app, ctx)
  const key = ref.trim().replace(/^\/+|\/+$/g, '')
  const id = t.byId.has(baseOf(key)) ? baseOf(key) : [...t.path.entries()].find(([, p]) => p === key)?.[0]
  const d = id ? t.byId.get(id) : undefined
  if (!d || !id) {
    throw new SepareError(404, 'knowledge_entry_not_found', `No entry ${ref} in the knowledge base ${base.id}`, { details: { base: base.id, entry: ref },
      hint: 'Pass an entry id or its outline path (support/returns): get_knowledge_outline lists them, search_knowledge finds them by words' })
  }
  const freshness = freshnessOf(app, access, d, base.dataset)
  const item = itemOf(app, ctx, t, d, freshness.state === 'stale')
  const raw = app.store.load(ctx.ds)
  const status = raw.get(`drafts.${id}`) && raw.get(id) ? 'changed' : raw.get(`drafts.${id}`) ? 'draft' : 'published'
  const locale = ctx.project.settings.i18n.defaultLanguage
  const schema = app.schemas.get(ctx.project.id)
  const titleOf = (r: SourceRef) => {
    const c = readCtx(app, access, r.dataset)
    const doc = c ? app.content.viewFor(c, 'drafts').byId(r.document) : null
    return doc && c && (doc._type === FILE_TYPE || app.content.canRead(c, doc, 'drafts')) ? documentTitle(schema.get(doc._type), doc, locale) || str(doc.originalFilename) || r.document : null
  }
  const p = parentOf(d)
  const parentId = p && t.byId.has(baseOf(p)) ? baseOf(p) : null
  const parent = parentId ? { id: parentId, path: t.path.get(parentId) ?? parentId, title: documentTitle(schema.get(ENTRY_TYPE), t.byId.get(parentId)!, locale) || parentId } : null
  return {
    ...item, dataset: base.dataset, status, updatedAt: str(d._updatedAt) || null,
    body: Array.isArray(d.body) ? blocksToMarkdown(d.body, (rid) => titleOf({ dataset: base.dataset, document: rid }) ?? undefined) : '',
    critical: (Array.isArray(d.critical) ? d.critical : []).filter((x): x is string => typeof x === 'string' && !!x.trim()),
    citations: sourceRefs(d.citations, base.dataset).map((c) => ({ ...c, title: titleOf(c) })),
    // TES-556: a source the caller may not read (a restricted document) is not named, not even by its id.
    builtFrom: sourceRefs(d.builtFrom, base.dataset).filter((r) => !hiddenSource(app, access, r)).map(({ passage: _p, note: _n, ...r }) => r),
    builtAt: str(d.builtAt) || null,
    freshness, parent,
    childEntries: (t.children.get(id) ?? []).map((c) => ({ id: baseOf(c._id), path: t.path.get(baseOf(c._id)) ?? baseOf(c._id), title: documentTitle(schema.get(ENTRY_TYPE), c, locale) || baseOf(c._id) })),
  }
}

/** Words over the base's entries (best first, with the passage that matched); `sources: true` adds hits in its sources. */
export function searchKnowledgeBase(app: App, access: Access, base: KnowledgeBase, q: string, o: { limit?: number; sources?: boolean } = {}): { hits: KnowledgeSearchHit[]; indexing?: true } {
  const limit = Math.min(Math.max(Math.floor(o.limit ?? 10), 1), 25)
  const ctx = targetCtx(app, access, base)
  const t = entryTree(app, ctx)
  const answer = search(app).search(ctx, readSearchInput({ q, types: [ENTRY_TYPE], perspective: 'drafts', pageSize: limit, passages: true }))
  let indexing = !!answer.indexing
  const hits: KnowledgeSearchHit[] = answer.hits.filter((h) => t.byId.has(h.id)).map((h) => {
    const d = t.byId.get(h.id)!
    return { kind: 'entry', id: h.id, dataset: base.dataset, type: ENTRY_TYPE, title: h.title || h.id, path: t.path.get(h.id) ?? h.id, summary: str(d.summary), score: h.score, ...(h.passage ? { passage: h.passage } : {}) }
  })
  if (o.sources) {
    const sources = base.sources.length ? base.sources : [{ dataset: base.dataset }]
    for (const s of sources) {
      const sctx = readCtx(app, access, s.dataset)
      if (!sctx) continue
      const filter = s.filter ? `(${s.filter}) && _type != "${ENTRY_TYPE}"` : `_type != "${ENTRY_TYPE}"`
      let a
      try { a = search(app).search(sctx, readSearchInput({ q, filter, perspective: 'drafts', pageSize: limit, passages: true })) } catch (e) {
        if (e instanceof SepareError && (e.status === 401 || e.status === 403)) continue
        throw e
      }
      if (a.indexing) indexing = true
      for (const h of a.hits) hits.push({ kind: 'source', id: h.id, dataset: s.dataset, type: h.type, title: h.title || h.id, score: h.score, ...(h.passage ? { passage: h.passage } : {}) })
    }
  }
  return { hits, ...(indexing ? { indexing: true as const } : {}) }
}

/**
 * The `knowledge` segment of a prompt (the assistant and custom agents): the outline of the base of the dataset (or the
 * project's only base), capped at KNOWLEDGE_LIMITS.promptChars; null when the module is off, there is no base or the
 * caller reads no entry of it. Never throws: a prompt is built without it then.
 */
export function promptKnowledge(app: App, ctx: Ctx): { text: string; base: string } | null {
  try {
    if (!moduleEnabled(app, 'knowledge', ctx.project.id)) return null
    const base = baseForDataset(app, ctx.project.id, ctx.ds.name)
    if (!base) return null
    const o = knowledgeOutline(app, ctx.access, base)
    return o.total ? { text: outlineText(o), base: base.id } : null
  } catch { return null }
}
