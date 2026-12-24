// 0.37 (K1, TES-375): page trees on top of the ordinary write pipeline. The tree of a type in display order (Studio tree
// view, breadcrumbs, child pages), moving a page (re-parent and/or reorder; its subtree follows because children point
// at it) and deleting a page with its child pages moved up one level. Every write goes through ContentService.mutate /
// actions, so validation (tree_cycle, tree_max_depth), history, webhooks and caches apply. The move core is shared with
// taxonomies (src/taxonomy/service.ts move()).
import { isTemplate } from '../content/templates.ts' // TES-482 (N1)
import { filterView } from '../query/index.ts'
import { carryByType, onViewCarry } from '../query/views.ts'
import type { App } from '../server/context.ts'
import type { Ctx, Mutation, WriteResult } from '../content/service.ts'
import type { ReviewOptions } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { DatasetView } from '../query/evaluate.ts'
import type { TypeDef } from '../schema/types.ts'
import { SepareError, notFound, forbidden, badRequest } from '../lib/errors.ts'
import { can, assertCan } from '../auth/permissions.ts'
import { hasWriteScope } from '../content/write-scope.ts' // TES-583
import { isObj, type Obj } from '../lib/json.ts'
import { buildIndex, ancestorIds, descendantIds, parentOf } from '../taxonomy/hierarchy.ts'
import { canReadPrivate, privacyOf, isPrivateDoc } from '../content/visibility.ts'
import { documentTitle } from '../schema/title.ts'
import { treeOptions } from './expand.ts'
import { pageLang, structurePatches, translationIndex, type StructureChange, type StructureSkip } from './i18n.ts'
import { baseOf, draftOf } from '../lib/names.ts'


/** At most this many pages in one tree answer (larger trees: one level at a time with `parent`, or root + depth). */
export const MAX_TREE_NODES = 5000
/** At most this many search hits (`q`) in one answer. */
export const MAX_SEARCH_HITS = 500
/** Levels with more siblings than this are not renumbered on every move: only the pages whose order must change are. */
const RENUMBER_UP_TO = 200
/** Structure sync writes at most this many pages per transaction (a transaction takes at most 1000 mutations). */
const SYNC_CHUNK = 450

/** Options of TreeService.tree(): see the method. */
export interface TreeQuery {
  perspective?: 'drafts' | 'published'
  /** TES-412: the language of a translatable tree type (default: the project's default locale). */
  lang?: string
  /** 0.43: the pages of one site of a site-scoped type. */
  site?: string | null
  root?: string | null
  depth?: number
  parent?: string | null
  q?: string
  ids?: string[]
  fullUpTo?: number
  limit?: number
  offset?: number
  filter?: string
  params?: Obj
  /** TES-482 (N1): the tree of the type's templates instead of its pages (content:write; their editor's child pages). */
  templates?: boolean
}

export type Patch = { id: string; set: Obj; unset: string[] }
interface TreeEntry { d: Doc; depth: number; orphan: boolean }
interface BuiltTree {
  /** Every page in display order (depth-first), with its absolute depth. */
  order: TreeEntry[]
  entries: Map<string, TreeEntry>
  /** Child pages per parent id (null: the top level, orphans included), sorted. */
  kids: Map<string | null, Doc[]>
  titles: Map<string, string>
  top: TreeEntry[]
  /** Ancestor ids, root first. */
  path: (id: string) => string[]
}
const builtCache = new WeakMap<DatasetView, Map<string, BuiltTree>>()
// TES-757: a built tree reads the documents of its type alone (key: `<type>|…`): it follows the views over a write that
// leaves that type alone.
onViewCarry(carryByType(builtCache, (key) => key.slice(0, key.indexOf('|'))))

export interface TreeNode {
  id: string
  title: string
  parent: string | null
  order: number | null
  /** 0 = top level (relative to `root` when one is given: its children are depth 0). */
  depth: number
  /** Ancestor ids, root first (absolute, also with `root`). */
  path: string[]
  /** Number of child pages. */
  children: number
  /** Omitted for readers without content:read on the dataset. */
  status?: 'draft' | 'changed' | 'published'
  /** The page's parent is missing or unreadable, or it sits in a (pre-existing, invalid) cycle: listed at the top level. */
  orphan?: true
  /** TES-410: with a `filter`, the page does not match it (a reference may not point at it). */
  selectable?: false
  /** Search answers (q / ids): true on the pages that matched; their ancestors come without it. */
  match?: true
  /** TES-412, translatable tree types: the page's language and the languages its translation group has. */
  lang?: string
  translations?: string[]
  /** TES-477, tree types with per-document visibility: the page is private (its own setting, or inherited from a parent page). */
  private?: true
}

export interface MoveInput { id: string; parent?: string | null; index?: number; before?: string; after?: string; dryRun?: boolean; /** TES-450: the type the route names; another type's page is not found */ type?: string }

/**
 * The shared move core of trees and taxonomies: re-parent `cur` (base id `id`) under `parent` and place it among its new
 * siblings (before / after a sibling id, or at `index`; default last). Siblings are renumbered with gaps of 10 when the
 * type is orderable. TES-583: for a caller with a write limit only the pages that must change get a number, because the
 * others may be outside the limit; without a position the page goes last of the numbered ones. Structure is applied to every existing version when the caller can publish (the published tree and
 * pending drafts agree); otherwise to drafts through edit actions.
 */
export function moveWithin(app: App, ctx: Ctx, o: MoveInput & { type: string; cur: Doc; docs: Doc[]; parent: string | null; sort: (a: Doc, b: Doc) => number
  noun: string; cycleCode: string; orderable?: boolean
  /** TES-450: the validation code of a maxDepth violation; such a move is refused for draft-only writers too. */
  depthCode?: string
  /** TES-412: more patches written in the same transaction (the structure of translations that follow this move). */
  also?: (patches: Patch[]) => Patch[] }): WriteResult & { order: string[] } {
  const id = baseOf(o.id)
  const raw = app.store.load(ctx.ds)
  const byId = new Map(o.docs.map((d) => [d._id, d]))
  const parent = o.parent
  if (parent && !byId.has(parent)) throw notFound(`Parent ${o.noun} ${parent}`)
  if (parent && descendantIds(buildIndex(o.type, o.docs), id).includes(parent)) {
    throw new SepareError(422, o.cycleCode, `Cannot move ${id} under its own descendant ${parent}`, {
      details: [{ path: 'parent', code: o.cycleCode, message: `Parent is inside this ${o.noun}'s subtree` }], hint: `Pick a parent outside the subtree of ${id}` })
  }
  // An orphan (its parent is missing or not readable) is listed at the top level, so it is a top-level sibling here too.
  const levelOf = (d: Doc) => { const p = parentOf(d); return p && byId.has(p) ? p : null }
  const siblings = o.docs.filter((d) => d._id !== id && levelOf(d) === parent).sort(o.sort).map((d) => d._id)
  // TES-531: a position that does not fit is refused instead of silently placing the item last.
  const where = parent ? `under ${parent}` : 'at the top level'
  for (const key of ['before', 'after'] as const) {
    const v = o[key] as unknown
    if (v === undefined || v === null || v === '') continue
    if (typeof v !== 'string' || !siblings.includes(baseOf(v))) {
      throw badRequest(`${key} must be the id of a sibling ${o.noun} ${where}`, [{ path: key, code: 'not_a_sibling', message: `${String(v)} is not a sibling of ${id} ${where}` }],
        `Pass the id of a ${o.noun} that has the same parent (${parent ?? 'none'}), or use index, or omit the position to place it last`)
    }
  }
  if (o.index !== undefined && o.index !== null && (typeof o.index !== 'number' || !Number.isFinite(o.index))) {
    throw badRequest('index must be a number', [{ path: 'index', code: 'not_a_number', message: `Got ${JSON.stringify(o.index)}` }],
      `Pass index as a number (0 = first among the siblings ${where}), or omit it to place the ${o.noun} last`)
  }
  const limited = hasWriteScope(ctx.access)
  const numbered = (tid: string) => Number.isFinite(byId.get(tid)?.order)
  const free = limited && o.orderable !== false ? siblings.findIndex((s) => !numbered(s)) : -1
  let at = free < 0 ? siblings.length : free
  if (o.before) at = siblings.indexOf(baseOf(o.before))
  else if (o.after) at = siblings.indexOf(baseOf(o.after)) + 1
  else if (typeof o.index === 'number') at = Math.max(0, Math.min(siblings.length, Math.floor(o.index)))
  const order = [...siblings.slice(0, at), id, ...siblings.slice(at)]
  const orderable = o.orderable !== false
  const patches: Patch[] = []
  const orders = orderable ? newOrders(order, (tid) => (tid === id ? undefined : byId.get(tid)?.order), new Set([id]), limited) : new Map<string, number>()
  order.forEach((tid) => {
    const doc = byId.get(tid) ?? o.cur
    const set: Obj = {}
    const unset: string[] = []
    const n = orders.get(tid)
    if (n !== undefined && doc.order !== n) set.order = n
    if (tid === id && parentOf(doc) !== parent) {
      if (parent) set.parent = { _type: 'reference', _ref: parent }
      else unset.push('parent')
    }
    if (Object.keys(set).length || unset.length) patches.push({ id: tid, set, unset })
  })
  if (!patches.length) return { transactionId: '', dryRun: !!o.dryRun, results: [], validation: [], order }
  const following = o.also?.(patches) ?? []
  const all = [...patches, ...following], follows = new Set(following.map((p) => p.id))
  // TES-450: a draft-only writer moves drafts, which may be invalid; a move that breaks the tree (maxDepth) is refused
  // all the same, as it is for publishers (the published tree must stay valid), instead of leaving an invalid draft.
  if (o.depthCode && !can(ctx.access, 'content:publish', ctx.ds.name)) {
    const plan = applyPatches(app, ctx, raw, all, [], true, undefined, follows)
    type Issue = { code?: string; hint?: string }
    const errors = plan.validation.filter((v) => baseOf(v.id) === id)
      .flatMap((v) => (v.errors as Issue[]).filter((e) => e.code === o.depthCode).map((e) => ({ documentId: id, ...e })))
    if (errors.length) {
      throw new SepareError(422, 'validation_failed', `${id} has ${errors.length} error(s)`, { details: errors, hint: errors[0].hint ?? `Pick a ${o.noun} higher up in the tree` })
    }
    if (o.dryRun) return { ...plan, order }
  }
  return { ...applyPatches(app, ctx, raw, all, [], o.dryRun, undefined, follows), order }
}

/**
 * The `order` values of a level after a move (ids in their new order; the `placed` pages have no order yet). Small levels
 * are renumbered with gaps of 10. TES-411: in long levels (and with `few`) only the placed pages get a number between
 * their neighbours, and the pages after them shift only as far as needed, so a move in a level of thousands of pages stays
 * a handful of writes. Pages without a number after the last one stay without: they are listed after the numbered ones.
 */
function newOrders(ids: string[], orderOf: (id: string) => unknown, placed: Set<string>, few = false): Map<string, number> {
  const out = new Map<string, number>()
  const end = Math.max(ids.findLastIndex((id) => placed.has(id)), ids.findLastIndex((id) => Number.isFinite(orderOf(id))))
  if (!few && ids.length <= RENUMBER_UP_TO) { ids.forEach((id, i) => out.set(id, (i + 1) * 10)); return out }
  let last = -Infinity
  ids.forEach((id, i) => {
    if (i > end) return
    const cur = orderOf(id)
    if (typeof cur === 'number' && Number.isFinite(cur) && cur > last) { out.set(id, (last = cur)); return }
    const next = orderOf(ids[i + 1] ?? '')
    const n = typeof next === 'number' && Number.isFinite(next) && next > last
      ? (last === -Infinity ? Math.floor(next) - 10 : next - last >= 2 ? Math.floor((last + next) / 2) : last + 1)
      : last === -Infinity ? 10 : Math.floor(last) + 10
    out.set(id, (last = n))
  })
  return out
}

/** Patches (and deletes) applied to every existing version (can publish) or to drafts through edit actions. */
export function applyPatches(app: App, ctx: Ctx, raw: Map<string, Doc>, patches: Patch[], deletes: string[], dryRun?: boolean, review?: ReviewOptions, /** Translations that follow (WriteOptions.follows). */ follows?: ReadonlySet<string>): WriteResult {
  const spec = (p: { set: Obj; unset: string[] }) => ({ ...(Object.keys(p.set).length ? { set: p.set } : {}), ...(p.unset.length ? { unset: p.unset } : {}) })
  // TES-584: pages a review rule covers change in their drafts, as for someone who may not publish.
  const reviewed = patches.some((p) => { const d = raw.get(p.id); return !!d && app.reviews.covering(ctx, d._type).length > 0 })
  if ((can(ctx.access, 'content:publish', ctx.ds.name) && !reviewed) || deletes.length) {
    const mutations: Mutation[] = []
    for (const p of patches) {
      if (raw.has(p.id)) mutations.push({ patch: { id: p.id, ...spec(p) } })
      if (raw.has(draftOf(p.id))) mutations.push({ patch: { id: draftOf(p.id), ...spec(p) } })
    }
    for (const id of deletes) {
      if (raw.has(id)) mutations.push({ delete: { id } })
      if (raw.has(draftOf(id))) mutations.push({ delete: { id: draftOf(id) } })
    }
    return app.content.mutate(ctx, mutations, { dryRun, follows, ...(review ? { review } : {}) })
  }
  return app.content.actions(ctx, patches.map((p) => ({ actionType: 'edit', id: p.id, patch: spec(p) })) as never, { dryRun, follows })
}

class TreeService {
  app: App
  constructor(app: App) { this.app = app }

  /** The expanded tree type, or 404 (unknown or unreadable) / 422 not_a_tree with the tree types. */
  treeType(ctx: Ctx, name: string): TypeDef {
    const schema = this.app.schemas.get(ctx.project.id)
    const t = schema.get(name)
    if (!t || t.type !== 'document' || !this.app.content.canReadType(ctx, name) || !can(ctx.access, 'content:read', ctx.ds.name, name)) throw notFound(`Type ${name}`)
    if (!t.tree) {
      const trees = schema.documentTypes().filter((x) => x.tree).map((x) => x.name)
      throw new SepareError(422, 'not_a_tree', `"${name}" is not a tree type`, { hint: trees.length ? `Tree types: ${trees.join(', ')}` : 'Add the tree option to a document type: { "type": "document", "tree": {} }' })
    }
    return t
  }

  /** Sibling order: `order` (when set) then title. */
  sortKey(ctx: Ctx, type: TypeDef) {
    const loc = ctx.project.settings.i18n.defaultLanguage
    return (a: Doc, b: Doc) => {
      const oa = typeof a.order === 'number' ? a.order : Infinity, ob = typeof b.order === 'number' ? b.order : Infinity
      if (oa !== ob) return oa - ob
      return documentTitle(type, a, loc).localeCompare(documentTitle(type, b, loc)) || a._id.localeCompare(b._id)
    }
  }

  /** TES-412: the language a request reads in a translatable tree type (default locale when left out); null for other types. */
  lang(ctx: Ctx, t: TypeDef, lang?: string | null): string | null {
    if (t.i18n !== 'document') return null
    const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
    if (lang && !locales.includes(lang)) throw new SepareError(422, 'unknown_locale', `Unknown locale "${lang}"`, { hint: `Project locales: ${locales.join(', ')}` })
    return lang || ctx.project.settings.i18n.defaultLanguage
  }

  /** The current pages a move or delete works on: every page of the type, or (translatable types) the ones in `cur`'s language. */
  pagesLike(ctx: Ctx, t: TypeDef, cur: Doc): Doc[] {
    // TES-482 (N1): a template's pages move among templates, a page among pages (a move never renumbers the other kind).
    // TES-556: restricted pages the caller is not invited to are not among them (a move never names or renumbers them).
    const hidden = this.app.content.hiddenIn(ctx)
    const docs = this.app.content.view(ctx.ds, 'drafts').byType(t.name).filter((d) => isTemplate(d) === isTemplate(cur) && !hidden.has(baseOf(d._id)))
    if (t.i18n !== 'document') return docs
    const loc = ctx.project.settings.i18n.defaultLanguage
    const lang = pageLang(cur, loc)
    return docs.filter((d) => pageLang(d, loc) === lang)
  }

  /**
   * The pages of a tree type in display order (depth-first, siblings by order then title), with depth, ancestor path,
   * child counts and status. `root` limits the answer to the pages below it (its children are depth 0) and adds the root
   * with its ancestors; `depth` limits how many levels are returned (1 = children only). 0.43: `site` narrows a
   * site-scoped type to the pages of that site, like the Studio's lists (a page whose parent is on another site is listed
   * at the top level).
   *
   * TES-411, large trees (the taxonomy pattern): `parent` returns one level (null = the top level; `offset` / `limit`
   * page through a long level), `q` / `ids` return the matching pages plus their ancestors (hits carry `match: true`),
   * and `fullUpTo` returns the whole tree when the type has at most that many pages, otherwise the top level. These
   * answers carry `partial: true` and absolute depths. TES-410: `filter` (a GROQ filter, with `params`) marks the pages
   * a reference may not point at `selectable: false` and leaves them out of the search hits, evaluated exactly like a
   * query of the caller (same view, same read scope). TES-412: a translatable tree type answers the tree of one
   * language (`lang`, default the project's default locale); each page carries its language and its group's languages.
   */
  tree(ctx: Ctx, name: string, opts: TreeQuery = {}) {
    const t = this.treeType(ctx, name)
    const perspective = opts.perspective ?? 'drafts'
    const lang = this.lang(ctx, t, opts.lang)
    // TES-482 (N1): templates are in no page tree; `templates` asks for the tree of the templates alone.
    if (opts.templates && !this.app.content.readsTemplates(ctx, t.name)) throw forbidden('content:write')
    const view = opts.templates ? filterView(this.app.content.viewFor(ctx, perspective, { templates: true }), isTemplate) : this.app.content.viewFor(ctx, perspective)
    const b = this.#built(ctx, t, view, lang, opts.site && t.siteScoped ? opts.site : null)
    const raw = this.app.store.load(ctx.ds)
    const showStatus = canReadPrivate(ctx.access, ctx.ds.name)
    const allowed = opts.filter ? this.#filtered(ctx, name, opts.filter, opts.params ?? {}, perspective) : null
    const groups = lang ? translationIndex(view.byType(name), ctx.project.settings.i18n.defaultLanguage) : null
    const privacy = privacyOf(this.app.schemas.get(ctx.project.id))
    const perDocument = privacy.perDocument.has(name)
    const status = (id: string) => {
      const pub = raw.has(id), draft = raw.has(draftOf(id))
      return pub && draft ? 'changed' as const : draft ? 'draft' as const : 'published' as const
    }
    const node = (d: Doc, depth: number, orphan: boolean, match?: boolean): TreeNode => ({
      id: d._id, title: b.titles.get(d._id) || d._id, parent: parentOf(d), order: typeof d.order === 'number' ? d.order : null, depth,
      path: orphan ? [] : b.path(d._id), children: b.kids.get(d._id)?.length ?? 0,
      ...(showStatus ? { status: status(d._id) } : {}), ...(orphan ? { orphan: true as const } : {}),
      ...(allowed && !allowed.has(d._id) ? { selectable: false as const } : {}), ...(match ? { match: true as const } : {}),
      ...(groups && lang ? { lang, translations: groups.languagesOf(d) } : {}),
      ...(perDocument && isPrivateDoc(d, privacy) ? { private: true as const } : {}),
    })
    const entry = (e: TreeEntry, match?: boolean) => node(e.d, e.depth, e.orphan, match)
    const head = { type: { name: t.name, title: t.title ?? t.name, ...treeOptions(t), ...(lang ? { i18n: 'document' as const } : {}) }, ...(lang ? { lang } : {}), count: b.order.length }

    // Search: the hits (title, slug or id contains q; or listed in ids) plus their ancestors, in display order.
    if (opts.q !== undefined || opts.ids !== undefined) {
      const limit = Math.min(opts.limit ?? 100, MAX_SEARCH_HITS)
      const hits = new Set<string>()
      for (const id of opts.ids ?? []) if (b.entries.has(baseOf(id))) hits.add(baseOf(id))
      let truncated = false
      const needle = opts.q?.trim().toLowerCase()
      if (needle) {
        for (const e of b.order) {
          const id = e.d._id
          if (hits.has(id) || (allowed && !allowed.has(id))) continue
          const slug = isObj(e.d.slug) && typeof e.d.slug.current === 'string' ? e.d.slug.current : ''
          if (!`${b.titles.get(id) ?? ''}\u0000${slug}\u0000${id}`.toLowerCase().includes(needle)) continue
          if (hits.size >= limit) { truncated = true; break }
          hits.add(id)
        }
      }
      const keep = new Set(hits)
      for (const h of hits) if (!b.entries.get(h)?.orphan) for (const a of b.path(h)) keep.add(a)
      return { ...head, partial: true as const, truncated, nodes: b.order.filter((e) => keep.has(e.d._id)).map((e) => entry(e, hits.has(e.d._id))) }
    }

    // One level: the top level, or the child pages of `parent`, `limit` at a time from `offset`.
    const parent = opts.parent !== undefined ? (opts.parent ? baseOf(opts.parent) : null) : opts.fullUpTo !== undefined && b.order.length > opts.fullUpTo ? null : undefined
    if (parent !== undefined) {
      if (parent && !b.entries.has(parent)) throw notFound(`Page ${parent}`)
      const level = parent === null ? b.top : (b.kids.get(parent) ?? []).map((d) => b.entries.get(d._id)!).filter((e) => !e.orphan)
      const offset = opts.offset ?? 0
      const limit = Math.min(opts.limit ?? MAX_TREE_NODES, MAX_TREE_NODES)
      const page = level.slice(offset, offset + limit)
      const more = offset + page.length < level.length
      return { ...head, partial: true as const, parent, total: level.length, nodes: page.map((e) => entry(e)), truncated: more, ...(more ? { nextOffset: offset + page.length } : {}) }
    }

    // The whole tree (or the subtree below `root`, `depth` levels deep), at most MAX_TREE_NODES pages.
    const out: TreeNode[] = []
    const seen = new Set<string>()
    let truncated = false
    const maxDepth = opts.depth && opts.depth > 0 ? opts.depth : Infinity
    const walk = (p: string | null, depth: number) => {
      for (const d of b.kids.get(p) ?? []) {
        if (seen.has(d._id)) continue
        if (out.length >= MAX_TREE_NODES) { truncated = true; return }
        seen.add(d._id)
        out.push(node(d, depth, depth === 0 && p === null && !!parentOf(d)))
        if (depth + 1 < maxDepth) walk(d._id, depth + 1)
      }
    }
    if (opts.root) {
      const root = b.entries.get(baseOf(opts.root))?.d
      if (!root) throw notFound(`Page ${baseOf(opts.root)}`)
      seen.add(root._id)
      walk(root._id, 0)
      const ancestors = b.path(root._id).map((a) => ({ id: a, title: b.titles.get(a) || a }))
      return { ...head, partial: false as const, root: { ...node(root, 0, false), ancestors }, nodes: out, truncated }
    }
    walk(null, 0)
    // Pages caught in a pre-existing (invalid) cycle are unreachable from the top level; list them there.
    if (maxDepth === Infinity) for (const e of b.order) if (!seen.has(e.d._id) && out.length < MAX_TREE_NODES) { seen.add(e.d._id); out.push(entry(e)) }
    if (maxDepth === Infinity && seen.size < b.order.length) truncated = true
    return { ...head, partial: false as const, root: null, nodes: out, truncated }
  }

  /**
   * The display order of a tree type (one language of a translatable one) in one view: titles, child pages per parent
   * (sorted), each page's place and its ancestor path. Memoized per view (a write makes new views; TES-757: the tree moves
   * to them when the write left its type alone),
   * language, locale and schema version, so paging through a large tree level by level costs one walk, not one per request.
   */
  #built(ctx: Ctx, t: TypeDef, view: DatasetView, lang: string | null, site: string | null): BuiltTree {
    const loc = ctx.project.settings.i18n.defaultLanguage
    const key = `${t.name}|${lang ?? ''}|${site ?? ''}|${loc}|${this.app.schemas.get(ctx.project.id).version}`
    let byKey = builtCache.get(view)
    if (!byKey) builtCache.set(view, (byKey = new Map()))
    const hit = byKey.get(key)
    if (hit) return hit
    const docs = view.byType(t.name).filter((d) => (!lang || pageLang(d, loc) === lang) && (!site || (Array.isArray(d._sites) && (d._sites as unknown[]).includes(site))))
    const titles = new Map(docs.map((d) => [d._id, documentTitle(t, d, lang ?? loc)]))
    const byId = new Map(docs.map((d) => [d._id, d]))
    const kids = new Map<string | null, Doc[]>()
    for (const d of docs) {
      const p = parentOf(d)
      const k = p && byId.has(p) ? p : null
      const list = kids.get(k)
      if (list) list.push(d)
      else kids.set(k, [d])
    }
    const sort = (a: Doc, b: Doc) => {
      const oa = typeof a.order === 'number' ? a.order : Infinity, ob = typeof b.order === 'number' ? b.order : Infinity
      if (oa !== ob) return oa - ob
      return (titles.get(a._id) ?? '').localeCompare(titles.get(b._id) ?? '') || a._id.localeCompare(b._id)
    }
    for (const list of kids.values()) list.sort(sort)
    const order: TreeEntry[] = []
    const entries = new Map<string, TreeEntry>()
    const add = (e: TreeEntry) => { entries.set(e.d._id, e); order.push(e) }
    const walk = (p: string | null, depth: number) => {
      for (const d of kids.get(p) ?? []) {
        if (entries.has(d._id)) continue
        add({ d, depth, orphan: depth === 0 && p === null && !!parentOf(d) })
        walk(d._id, depth + 1)
      }
    }
    walk(null, 0)
    // Pages caught in a pre-existing (invalid) cycle are unreachable from the top level; list them there.
    for (const d of docs) if (!entries.has(d._id)) add({ d, depth: 0, orphan: true })
    const idx = buildIndex(t.name, docs)
    const paths = new Map<string, string[]>()
    const path = (id: string) => {
      let p = paths.get(id)
      if (!p) paths.set(id, (p = ancestorIds(idx, id).reverse()))
      return p
    }
    const built: BuiltTree = { order, entries, kids, titles, top: order.filter((e) => e.depth === 0), path }
    if (byKey.size > 16) byKey.clear()
    byKey.set(key, built)
    return built
  }

  /** TES-410: the page ids of a type that match a reference field's GROQ filter, read as the caller (like its own query). */
  #filtered(ctx: Ctx, name: string, filter: string, params: Obj, perspective: 'drafts' | 'published'): Set<string> {
    const r = this.app.content.query(ctx, `*[_type == ${JSON.stringify(name)} && (${filter})]._id`, params, perspective).result
    return new Set((Array.isArray(r) ? r : []).filter((x): x is string => typeof x === 'string').map(baseOf))
  }

  /**
   * Re-parent and/or reorder a page; its subtree moves with it. Cycles and maxDepth are refused (422). TES-412: in a
   * translatable tree the page moves within its language's tree, and with `translationSync` a move in the default
   * locale moves the translations the same way (same transaction) where their parent is translated.
   */
  move(ctx: Ctx, input: MoveInput): WriteResult & { order: string[] } {
    const id = baseOf(String(input.id ?? ''))
    const raw = this.app.store.load(ctx.ds)
    const cur = raw.get(draftOf(id)) ?? raw.get(id)
    if (!cur || !this.app.content.canRead(ctx, cur) || (input.type && cur._type !== input.type)) throw notFound(`Page ${id}`)
    const t = this.treeType(ctx, cur._type)
    assertCan(ctx.access, 'content:write', ctx.ds.name, t.name)
    const docs = this.pagesLike(ctx, t, cur)
    const parent = input.parent === undefined ? parentOf(cur) : input.parent ? baseOf(input.parent) : null
    const loc = ctx.project.settings.i18n.defaultLanguage
    if (t.i18n === 'document' && parent && !docs.some((d) => d._id === parent)) {
      const other = this.app.content.view(ctx.ds, 'drafts').byId(parent)
      if (other && other._type === t.name && this.app.content.canRead(ctx, other)) {
        throw new SepareError(422, 'tree_parent_language', `Page ${parent} is in "${pageLang(other, loc)}"; ${id} is in "${pageLang(cur, loc)}"`, {
          hint: `Each language has its own page tree: pick a parent in "${pageLang(cur, loc)}", or translate ${parent} first` })
      }
    }
    // TES-482 (N1): a page never goes under a template, nor a template's page under a page.
    const target = parent ? this.app.content.view(ctx.ds, 'drafts').byId(parent) : undefined
    if (target && target._type === t.name && isTemplate(target) !== isTemplate(cur)) {
      throw new SepareError(422, 'template_parent', isTemplate(cur) ? `Template ${id} cannot sit under the page ${parent}` : `Page ${id} cannot sit under the template ${parent}`, {
        details: { id, parent, template: isTemplate(cur) }, hint: isTemplate(cur) ? 'A template\'s pages sit under the template' : 'Pick a parent page that is not a template' })
    }
    const orderable = treeOptions(t).orderable
    const follow = t.i18n === 'document' && t.translationSync === true && pageLang(cur, loc) === loc
    const also = follow ? (patches: Patch[]) => {
      const hidden = this.app.content.hiddenIn(ctx) // TES-556
      const all = this.app.content.view(ctx.ds, 'drafts').byType(t.name).filter((d) => !hidden.has(baseOf(d._id)))
      const overlay = new Map(patches.map((p) => [p.id, p]))
      const to = ctx.project.settings.i18n.languages.map((l) => l.id).filter((l) => l !== loc)
      return structurePatches(all, { from: loc, to, only: new Set(overlay.keys()), overlay, orderable, defaultLocale: loc }).patches
    } : undefined
    return moveWithin(this.app, ctx, { ...input, id, type: t.name, cur, docs, parent, sort: this.sortKey(ctx, t), noun: 'page', cycleCode: 'tree_cycle', depthCode: 'tree_max_depth', orderable, also })
  }

  /**
   * TES-412: copy the structure (parent and order) of the pages in `from` onto their translations in `to` (default:
   * every other project locale). A translation moves under the translation of its source's parent; one whose source
   * parent has no translation in that language is skipped and reported. Pages without a source in `from` are left alone.
   * `ids` limits the sync to these source pages. Large syncs are written in several transactions.
   */
  syncStructure(ctx: Ctx, name: string, input: { from?: string; to?: string[]; ids?: string[]; dryRun?: boolean }) {
    const t = this.treeType(ctx, name)
    if (t.i18n !== 'document') throw new SepareError(422, 'not_translatable', `"${name}" does not use document-level i18n`, { hint: 'Structure sync is for tree types with "i18n": "document"; other tree types have one tree' })
    assertCan(ctx.access, 'content:write', ctx.ds.name, t.name)
    const loc = ctx.project.settings.i18n.defaultLanguage
    const locales = ctx.project.settings.i18n.languages.map((l) => l.id)
    const from = input.from || loc
    for (const l of [from, ...(input.to ?? [])]) if (!locales.includes(l)) throw new SepareError(422, 'unknown_locale', `Unknown locale "${l}"`, { hint: `Project locales: ${locales.join(', ')}` })
    const to = (input.to?.length ? input.to : locales).filter((l) => l !== from)
    const hidden = this.app.content.hiddenIn(ctx) // TES-556: restricted pages the caller is not invited to are left alone
    const all = this.app.content.view(ctx.ds, 'drafts').byType(t.name).filter((d) => !hidden.has(baseOf(d._id)))
    const r = structurePatches(all, { from, to, only: input.ids?.length ? new Set(input.ids.map(baseOf)) : undefined, orderable: treeOptions(t).orderable, defaultLocale: loc })
    const raw = this.app.store.load(ctx.ds)
    const writes: WriteResult[] = []
    for (let i = 0; i < r.patches.length; i += SYNC_CHUNK) writes.push(applyPatches(this.app, ctx, raw, r.patches.slice(i, i + SYNC_CHUNK), [], input.dryRun))
    const LIST = 1000
    return {
      dryRun: !!input.dryRun, from, to,
      changed: r.changes.length, skipped: r.skipped.length, untranslated: r.untranslated,
      changes: r.changes.slice(0, LIST) as StructureChange[], skips: r.skipped.slice(0, LIST) as StructureSkip[], truncated: r.changes.length > LIST || r.skipped.length > LIST,
      transactionIds: writes.map((w) => w.transactionId).filter(Boolean),
      validation: writes.flatMap((w) => w.validation.filter((v) => !v.valid)),
    }
  }

  /**
   * Delete a page (both versions). With child pages it is refused (409 page_has_children) unless `children` is
   * "reparent": the children then take the page's place among its siblings, in their order, in the same transaction.
   */
  remove(ctx: Ctx, input: { id: string; children?: 'reparent'; dryRun?: boolean; /** TES-973 */ review?: ReviewOptions }): WriteResult & { reparented: string[] } {
    const id = baseOf(String(input.id ?? ''))
    const raw = this.app.store.load(ctx.ds)
    const cur = raw.get(draftOf(id)) ?? raw.get(id)
    if (!cur || !this.app.content.canRead(ctx, cur)) throw notFound(`Page ${id}`)
    const t = this.treeType(ctx, cur._type)
    if (input.children !== undefined && input.children !== 'reparent') throw new SepareError(400, 'bad_request', 'children must be "reparent" (or left out)', { hint: 'Leave it out to refuse deleting a page with child pages; "reparent" moves them up one level' })
    const docs = this.pagesLike(ctx, t, cur) // TES-412: siblings in the page's own language
    const kids = docs.filter((d) => parentOf(d) === id)
    // Child versions (draft or published) that still point here, also when the other version moved elsewhere.
    const pointing = new Set<string>()
    const hidden = this.app.content.hiddenIn(ctx) // TES-556
    for (const d of this.app.content.view(ctx.ds, 'raw').byType(t.name)) if (parentOf(d) === id && baseOf(d._id) !== id && !hidden.has(baseOf(d._id))) pointing.add(baseOf(d._id))
    if (input.children !== 'reparent' || !pointing.size) {
      return { ...applyPatches(this.app, ctx, raw, [], [id], input.dryRun, input.review), reparented: [] }
    }
    const up = parentOf(cur)
    const sort = this.sortKey(ctx, t)
    const orderable = treeOptions(t).orderable
    const siblings = docs.filter((d) => parentOf(d) === up && d._id !== id).sort(sort)
    const at = [...docs.filter((d) => parentOf(d) === up)].sort(sort).findIndex((d) => d._id === id)
    const moved = [...kids.sort(sort).map((d) => d._id), ...[...pointing].filter((k) => !kids.some((d) => d._id === k))]
    const order = [...siblings.slice(0, Math.max(at, 0)).map((d) => d._id), ...moved, ...siblings.slice(Math.max(at, 0)).map((d) => d._id)]
    const byId = new Map(docs.map((d) => [d._id, d]))
    const placed = new Set(moved), orders = orderable ? newOrders(order, (cid) => (placed.has(cid) ? undefined : byId.get(cid)?.order), placed, hasWriteScope(ctx.access)) : new Map<string, number>()
    const patches: { id: string; set: Obj; unset: string[] }[] = []
    order.forEach((cid) => {
      const set: Obj = {}
      const unset: string[] = []
      const n = orders.get(cid)
      if (n !== undefined && byId.get(cid)?.order !== n) set.order = n
      if (placed.has(cid)) { if (up) set.parent = { _type: 'reference', _ref: up }; else unset.push('parent') }
      if (Object.keys(set).length || unset.length) patches.push({ id: cid, set, unset })
    })
    return { ...applyPatches(this.app, ctx, raw, patches, [id], input.dryRun, input.review), reparented: moved }
  }
}

const services = new WeakMap<App, TreeService>()
export function treeService(app: App): TreeService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new TreeService(app)))
  return s
}
