// TES-192: lazy dataset views. A view is valid for one store generation. Instead of copying the whole dataset into new
// arrays and maps on every generation, views delegate to the store's live document map and build per-type lists only
// when a query asks for that type. Results and their order are the same as the materialized views they replace:
// everything follows the iteration order of the store's map.
//
// TES-735: incremental views. After a commit the content service does not build the views of the new generation from
// scratch: advancePerspectives() makes the next views from the previous ones and what the commit changed. Lists that
// were built are patched (a changed type's list is copied and patched, other lists are shared), and each view that can
// follow a change (the three perspectives, pure filters, public values) is advanced through advanceView(). The new
// views are new objects, so everything keyed by a view (result cache ids, indexes nobody carries) starts empty, and an
// old view is never changed under a caller that still holds it. Order: every list is in the order of the store's map,
// which a sequence number per raw id tracks (Map semantics: an update keeps its place, a new id goes last).
import type { DatasetView, Doc } from './evaluate.ts'
import { isDraftId } from '../lib/names.ts'


/** Group documents by `_type`, keeping their order. */
function groupByType(docs: Iterable<Doc>): Map<string, Doc[]> {
  const m = new Map<string, Doc[]>()
  for (const d of docs) {
    let l = m.get(d._type)
    if (!l) m.set(d._type, (l = []))
    l.push(d)
  }
  return m
}

/** A view over a fixed list of documents; the id and type indexes are built on first use. */
export function viewFromDocs(docs: Doc[]): DatasetView {
  let byId: Map<string, Doc> | undefined
  let byType: Map<string, Doc[]> | undefined
  return {
    all: () => docs,
    byType: (t) => (byType ??= groupByType(docs)).get(t) ?? [],
    byId: (id) => {
      if (!byId) { byId = new Map(); for (const d of docs) byId.set(d._id, d) }
      return byId.get(id)
    },
  }
}

// ------------------------------------------------------------------ TES-735: advancing views

/**
 * What a change did to one view: the elements that left it or changed (the old objects) and the elements that came or
 * changed (the new objects). A changed document is in both. Elements a view never held may be listed as removed.
 */
export interface ViewDelta { removed: Doc[]; added: Doc[] }
/**
 * A view of the next generation and what changed in it. `order` (TES-757): the position of an element of this view
 * when it is not the store's (a release overlay: versions and documents only the release has); views built on it
 * order by it too. Default: the step's order.
 */
export interface ViewStep { view: DatasetView; delta: ViewDelta; order?: (d: Doc) => number }
/** One advance of a dataset's views: the perspectives' steps, the order of the new elements, and the views advanced so far. */
export interface AdvanceStep {
  raw: ViewStep; published: ViewStep; drafts: ViewStep
  /** The position of an element of a new view in the store's order (raises IncrementalMiss when it has none). */
  order: (d: Doc) => number
  done: Map<DatasetView, ViewStep | null>
  /** TES-757: release overlays may follow this step (the content service decides: see ContentViews). */
  overlays?: boolean
}

/** A view could not follow a change exactly: the caller builds the views again. */
export class IncrementalMiss extends Error {}

const advancers = new WeakMap<DatasetView, (s: AdvanceStep) => ViewStep | null>()
/**
 * Where an element of a view comes from when the view made it (a draft overlay from its draft, a public value from
 * the stored document): the order of an element is the order of the raw document at the end of this chain.
 */
const origin = new WeakMap<Doc, Doc>()

/**
 * TES-757: what a cache keyed by a view does when the view advances: hand its entries, patched or as they are, to the
 * next version (`to`), or drop them. `delta` and `order` as for carryIndexes (src/query/evaluate.ts). A carrier may
 * raise IncrementalMiss: the views are then built again, and so is the cache.
 */
export type ViewCarrier = (from: DatasetView, to: DatasetView, delta: ViewDelta, order: (d: Doc) => number) => void
const carriers: ViewCarrier[] = []
/** TES-757: register a cache keyed by a view (the tree, term hierarchies, translation groups, scoped counts, memos). */
export function onViewCarry(c: ViewCarrier): void { carriers.push(c) }
/** TES-757: run every registered carrier for one advanced view (the content service calls it with carryIndexes). */
export function carryViewCaches(from: DatasetView, to: DatasetView, delta: ViewDelta, order: (d: Doc) => number): void {
  if (from === to) return
  for (const c of carriers) c(from, to, delta, order)
}

/** The `_type`s a delta touches (a document that changed type: both). */
export function deltaTypes(delta: ViewDelta): Set<string> {
  const out = new Set<string>()
  for (const d of delta.removed) out.add(d._type)
  for (const d of delta.added) out.add(d._type)
  return out
}

/**
 * TES-757: a carrier for the common shape, a map of entries per view where each entry is computed from the documents
 * of one type (`typeOf(key, entry)`; null: from more than one type, never carried). Entries of types the delta does
 * not touch move to the next view as they are; the rest are dropped and built again when read.
 */
export function carryByType<T>(cache: WeakMap<DatasetView, Map<string, T>>, typeOf: (key: string, entry: T) => string | null): ViewCarrier {
  return (from, to, delta) => {
    const m = cache.get(from)
    if (!m) return
    cache.delete(from)
    const touched = deltaTypes(delta)
    const next = new Map<string, T>()
    for (const [k, v] of m) { const t = typeOf(k, v); if (t !== null && !touched.has(t)) next.set(k, v) }
    if (next.size) cache.set(to, next)
  }
}

/** The next version of `v` for this step, or null when `v` cannot follow a change (it is then built again). */
export function advanceView(v: DatasetView, s: AdvanceStep): ViewStep | null {
  const hit = s.done.get(v)
  if (hit !== undefined) return hit
  const f = advancers.get(v)
  const out = f ? f(s) : null
  s.done.set(v, out)
  return out
}

/** Elements by type (old and new objects keep their `_type`; a document that changes type is in two groups). */
function byTypeOf(docs: Doc[]): Map<string, Doc[]> {
  const m = new Map<string, Doc[]>()
  for (const d of docs) {
    let l = m.get(d._type)
    if (!l) m.set(d._type, (l = []))
    l.push(d)
  }
  return m
}

/** The index at which an element of position `pos` goes in `list` (ordered by `order`). */
function insertAt(list: Doc[], pos: number, order: (d: Doc) => number): number {
  let lo = 0, hi = list.length
  while (lo < hi) {
    const mid = (lo + hi) >> 1
    if (order(list[mid]) < pos) lo = mid + 1
    else hi = mid
  }
  return lo
}

/**
 * `list` (in store order) without `removed` and with `added` in their places: a new array (callers may hold the old
 * one), or the same one when nothing changes. Few changes are spliced in; many are merged in one pass.
 */
export function patchList(list: Doc[], removed: Doc[], added: Doc[], order: (d: Doc) => number): Doc[] {
  if (!removed.length && !added.length) return list
  if (removed.length + added.length <= 32) {
    const out = list.slice()
    for (const r of removed) { const i = out.indexOf(r); if (i >= 0) out.splice(i, 1) }
    for (const a of added) out.splice(insertAt(out, order(a), order), 0, a)
    return out
  }
  const gone = new Set(removed)
  const kept = gone.size ? list.filter((d) => !gone.has(d)) : list
  const add = added.map((d) => ({ d, pos: order(d) })).sort((a, b) => a.pos - b.pos)
  const out: Doc[] = []
  let j = 0
  for (const d of kept) {
    const p = order(d)
    while (j < add.length && add[j].pos < p) out.push(add[j++].d)
    out.push(d)
  }
  while (j < add.length) out.push(add[j++].d)
  return out
}

/**
 * A view that hides the documents `keep` rejects. `typeFiltered(type) === false` promises that every document of that
 * type passes (the base list is returned as is, no copy); otherwise the type list is filtered once and memoized.
 * `pure` (TES-735): `keep` depends on the document alone, so the view can follow a change of the documents
 * (advanceView); without it the view is built again after every change.
 */
export function filterView(base: DatasetView, keep: (d: Doc) => boolean, typeFiltered: (type: string) => boolean = () => true, opts: { pure?: boolean } = {}): DatasetView {
  return makeFilterView(base, keep, typeFiltered, opts.pure === true, undefined, new Map())
}

function makeFilterView(base: DatasetView, keep: (d: Doc) => boolean, typeFiltered: (type: string) => boolean, pure: boolean, all: Doc[] | undefined, types: Map<string, Doc[]>): DatasetView {
  const view: DatasetView = {
    all: () => (all ??= base.all().filter(keep)),
    byType: (t) => {
      if (!typeFiltered(t)) return base.byType(t)
      let l = types.get(t)
      if (!l) types.set(t, (l = base.byType(t).filter(keep)))
      return l
    },
    byId: (id) => { const d = base.byId(id); return d && keep(d) ? d : undefined },
  }
  if (pure) advancers.set(view, (s) => {
    const b = advanceView(base, s)
    if (!b) return null
    const order = b.order ?? s.order
    const delta = { removed: b.delta.removed.filter(keep), added: b.delta.added.filter(keep) }
    const removedBy = byTypeOf(delta.removed), addedBy = byTypeOf(delta.added)
    const next = new Map<string, Doc[]>()
    for (const [t, l] of types) next.set(t, patchList(l, removedBy.get(t) ?? [], addedBy.get(t) ?? [], order))
    const nextAll = all && patchList(all, delta.removed, delta.added, order)
    return { view: makeFilterView(b.view, keep, typeFiltered, true, nextAll, next), delta, order: b.order }
  })
  return view
}

/**
 * TES-735: a view whose elements are `map` of the base view's elements (one object per base element: `map` must be
 * memoized by element and keep `_id` and `_type`). Advances with its base.
 */
export function mappedView(base: DatasetView, map: (d: Doc) => Doc): DatasetView {
  const traced = (d: Doc): Doc => { const m = map(d); if (m !== d && !origin.has(m)) origin.set(m, d); return m }
  return makeMappedView(base, traced, undefined, new Map())
}

function makeMappedView(base: DatasetView, map: (d: Doc) => Doc, all: Doc[] | undefined, byType: Map<string, Doc[]>): DatasetView {
  const view: DatasetView = {
    all: () => (all ??= base.all().map(map)),
    byType: (t) => {
      let l = byType.get(t)
      if (!l) byType.set(t, (l = base.byType(t).map(map)))
      return l
    },
    byId: (id) => { const d = base.byId(id); return d ? map(d) : undefined },
  }
  advancers.set(view, (s) => {
    const b = advanceView(base, s)
    if (!b) return null
    const delta = { removed: b.delta.removed.map(map), added: b.delta.added.map(map) }
    const removedBy = byTypeOf(delta.removed), addedBy = byTypeOf(delta.added)
    // A mapped element takes its base element's place (`origin` leads there for the store's order).
    const order = b.order ? ((d: Doc) => b.order!(origin.get(d) ?? d)) : s.order
    const next = new Map<string, Doc[]>()
    for (const [t, l] of byType) next.set(t, patchList(l, removedBy.get(t) ?? [], addedBy.get(t) ?? [], order))
    const nextAll = all && patchList(all, delta.removed, delta.added, order)
    return { view: makeMappedView(b.view, map, nextAll, next), delta, order: b.order && order }
  })
  return view
}

/**
 * TES-010: a view of `base` where `overrides` replace documents by base id: a document replaces the base version (or is
 * added), null hides it (a release that unpublishes the document). Order follows the base view; added documents come
 * last. TES-757: it advances with its base as long as the change names none of the overridden ids (the release
 * perspective's views are then carried over the write; a change of a document the release holds builds them again).
 */
export function overlayView(base: DatasetView, overrides: Map<string, Doc | null>): DatasetView {
  if (!overrides.size) return base
  const added = [...overrides].filter(([id, d]) => d && !base.byId(id)).map(([, d]) => d!)
  return makeOverlay(base, overrides, added, undefined, new Map())
}

function makeOverlay(base: DatasetView, overrides: Map<string, Doc | null>, added: Doc[], all: Doc[] | undefined, types: Map<string, Doc[]>): DatasetView {
  const swap = (list: Doc[]) => {
    const out: Doc[] = []
    for (const d of list) {
      if (!overrides.has(d._id)) out.push(d)
      else { const o = overrides.get(d._id); if (o) out.push(o) }
    }
    return out
  }
  const view: DatasetView = {
    all: () => (all ??= [...swap(base.all()), ...added]),
    byType: (t) => {
      let l = types.get(t)
      if (!l) types.set(t, (l = [...swap(base.byType(t)).filter((d) => d._type === t), ...added.filter((d) => d._type === t)]))
      return l
    },
    byId: (id) => (overrides.has(id) ? overrides.get(id) ?? undefined : base.byId(id)),
  }
  advancers.set(view, (s) => {
    if (!s.overlays) return null
    const b = advanceView(base, s)
    if (!b) return null
    const named = (d: Doc) => overrides.has(d._id)
    if (b.delta.removed.some(named) || b.delta.added.some(named)) return null
    // Elements of the change are base documents the overrides leave alone. A version takes its base document's
    // place; the added documents stay last, in their order.
    const addedAt = new Map(added.map((d, i) => [d, i]))
    const pos = (d: Doc): number => {
      const i = addedAt.get(d)
      if (i !== undefined) return Number.MAX_SAFE_INTEGER - added.length + i
      const order = b.order ?? s.order
      if (overrides.has(d._id)) { const at = b.view.byId(d._id); if (!at) throw new IncrementalMiss(d._id); return order(at) }
      return order(d)
    }
    const removedBy = byTypeOf(b.delta.removed), addedBy = byTypeOf(b.delta.added)
    const next = new Map<string, Doc[]>()
    for (const [t, l] of types) next.set(t, patchList(l, removedBy.get(t) ?? [], addedBy.get(t) ?? [], pos))
    const nextAll = all && patchList(all, b.delta.removed, b.delta.added, pos)
    return { view: makeOverlay(b.view, overrides, added, nextAll, next), delta: b.delta, order: pos }
  })
  return view
}

export interface PerspectiveViews {
  raw: DatasetView; published: DatasetView; drafts: DatasetView
  /** Documents per `_type` in a perspective, without building the views (memoized). */
  counts(perspective: 'raw' | 'published' | 'drafts'): Record<string, number>
  /** TES-735: the store's document map these views read. */
  readonly source: Map<string, Doc>
  /**
   * TES-735: the views after one or more commits that changed `source` in place. `changes`: per commit, oldest first,
   * each id it wrote with the document it had before (undefined: absent), in the order the commit wrote them (the
   * store's `changesSince`). Null when the change is too large to patch (build the views again).
   */
  advance(changes: ReadonlyMap<string, Doc | undefined>[]): PerspectiveAdvance | null
}

/** The result of PerspectiveViews.advance: the new views and the step to advance views built on the old ones. */
export interface PerspectiveAdvance { views: PerspectiveViews; step: AdvanceStep; changed: ReadonlyMap<string, { before: Doc | undefined; after: Doc | undefined }> }

/** What the views of one generation memoize; advance() carries it to the next. */
interface PerspectiveState {
  raw: Map<string, Doc>
  /** Raw documents by type, and how many documents of each type each perspective has (built together, in one pass). */
  rawTypes?: Map<string, Doc[]>
  /**
   * TES-854: documents per type in each perspective. advance() moves the counts along each change: a write costs the
   * types it touches, not a copy of every draft (that copy grew with the drafts and slowed every write).
   */
  tally?: Tally
  rawAll?: Doc[]
  pubAll?: Doc[]
  pubTypes: Map<string, Doc[]>
  draftsAll?: Doc[]
  draftsTypes: Map<string, Doc[]>
  /** The position of each raw id in the store's map (built on the first advance). */
  seq?: { pos: Map<string, number>; next: number }
}

/**
 * The three perspectives over a store's live document map (raw ids: `x` and `drafts.x`). Equivalent to:
 *  - raw:       every document
 *  - published: documents whose id is not a draft id
 *  - drafts:    drafts overlaid on published: a draft replaces its published version, with `_id` set to the base id
 *               and `_originalId` to the draft id
 */
export function perspectiveViews(raw: Map<string, Doc>): PerspectiveViews {
  return makePerspectives({ raw, pubTypes: new Map(), draftsTypes: new Map() })
}

/**
 * The drafts perspective's version of a stored draft: `_id` set to the base id, `_originalId` to the draft id. One object
 * per stored draft (stored documents are never changed in place), so `->`, byType and all() return the same objects, in
 * every generation that holds the draft (TES-735: the lists of the next generation find them to replace them).
 */
const overlays = new WeakMap<Doc, Doc>()
function overlay(d: Doc): Doc {
  let o = overlays.get(d)
  if (!o) {
    overlays.set(d, (o = { ...d, _id: d._id.slice(7), _originalId: d._id }))
    origin.set(o, d)
  }
  return o
}

/** TES-854: documents per type in each perspective (zeros allowed; counts() leaves them out). */
type Tally = Record<'raw' | 'published' | 'drafts', Map<string, number>>

const bump = (m: Map<string, number>, type: string, n: number) => m.set(type, (m.get(type) ?? 0) + n)

/** TES-854: `t` after a change: per perspective, the elements that left it and those that came (the types they count in). */
function moveTally(t: Tally, deltas: Record<keyof Tally, ViewDelta>): Tally {
  const out = {} as Tally
  for (const p of ['raw', 'published', 'drafts'] as const) {
    const m = new Map(t[p])
    for (const d of deltas[p].removed) bump(m, d._type, -1)
    for (const d of deltas[p].added) bump(m, d._type, 1)
    out[p] = m
  }
  return out
}

function makePerspectives(st: PerspectiveState): PerspectiveViews {
  const raw = st.raw
  // One pass per generation: documents by type (raw order) and how many each perspective has.
  const typesOf = () => {
    if (!st.rawTypes) {
      const types = new Map<string, Doc[]>()
      const tally: Tally = { raw: new Map(), published: new Map(), drafts: new Map() }
      for (const d of raw.values()) {
        let l = types.get(d._type)
        if (!l) types.set(d._type, (l = []))
        l.push(d)
        // published: every document but the drafts; drafts overlay: minus the published version each draft replaces.
        if (isDraftId(d._id)) {
          bump(tally.published, d._type, -1)
          const pub = raw.get(d._id.slice(7))
          if (pub) bump(tally.drafts, pub._type, -1)
        }
      }
      for (const [t, list] of types) for (const p of ['raw', 'published', 'drafts'] as const) bump(tally[p], t, list.length)
      st.rawTypes = types
      st.tally = tally
    }
    return st.rawTypes
  }
  const rawView: DatasetView = {
    all: () => (st.rawAll ??= [...raw.values()]),
    byType: (t) => typesOf().get(t) ?? [],
    byId: (id) => raw.get(id),
  }

  const published: DatasetView = {
    all: () => (st.pubAll ??= rawView.all().filter((d) => !isDraftId(d._id))),
    byType: (t) => {
      let l = st.pubTypes.get(t)
      if (!l) st.pubTypes.set(t, (l = (typesOf().get(t) ?? []).filter((d) => !isDraftId(d._id))))
      return l
    },
    byId: (id) => (isDraftId(id) ? undefined : raw.get(id)),
  }

  const overlaid = (list: Iterable<Doc>): Doc[] => {
    const out: Doc[] = []
    for (const d of list) {
      if (isDraftId(d._id)) out.push(overlay(d))
      else if (!raw.has(`drafts.${d._id}`)) out.push(d)
    }
    return out
  }
  const drafts: DatasetView = {
    all: () => (st.draftsAll ??= overlaid(raw.values())),
    byType: (t) => {
      let l = st.draftsTypes.get(t)
      if (!l) st.draftsTypes.set(t, (l = overlaid(typesOf().get(t) ?? [])))
      return l
    },
    byId: (id) => {
      if (isDraftId(id)) return undefined
      const dr = raw.get(`drafts.${id}`)
      return dr ? overlay(dr) : raw.get(id)
    },
  }
  const countMemo = new Map<string, Record<string, number>>()
  const counts = (perspective: 'raw' | 'published' | 'drafts') => {
    let c = countMemo.get(perspective)
    if (c) return c
    typesOf()
    const m = st.tally![perspective]
    // TES-757: in type name order, so the same counts read the same however the lists were reached (built or patched).
    c = {}
    for (const t of [...m.keys()].sort()) { const n = m.get(t)!; if (n) c[t] = n }
    countMemo.set(perspective, c)
    return c
  }
  const views: PerspectiveViews = { raw: rawView, published, drafts, counts, source: raw, advance: (changes) => advancePerspectives(st, views, changes) }
  advancers.set(rawView, (s) => s.raw)
  advancers.set(published, (s) => s.published)
  advancers.set(drafts, (s) => s.drafts)
  return views
}

/** Past this share of the dataset, a change is not patched: the views are built again (bulk writes, imports). */
const PATCH_SHARE = 0.25

function advancePerspectives(st: PerspectiveState, old: PerspectiveViews, changes: ReadonlyMap<string, Doc | undefined>[]): PerspectiveAdvance | null {
  const raw = st.raw
  // Each id the commits wrote: before the first of them, and now.
  const changed = new Map<string, { before: Doc | undefined; after: Doc | undefined }>()
  for (const c of changes) for (const [id, before] of c) if (!changed.has(id)) changed.set(id, { before, after: undefined })
  if (changed.size > Math.max(64, raw.size * PATCH_SHARE)) return null
  for (const [id, c] of changed) c.after = raw.get(id)

  // Positions in the store's map: built from the map as it is now (ids written since keep their places, see below), then
  // moved along each commit: an id that was absent and is present after the commit went last, a deleted id left.
  let seq = st.seq
  if (!seq) {
    seq = { pos: new Map(), next: 0 }
    for (const id of raw.keys()) seq.pos.set(id, seq.next++)
  } else {
    changes.forEach((c, i) => {
      // Present after commit i: as the next commit that wrote the id found it, else as the map holds it now.
      const after = (id: string) => { for (let j = i + 1; j < changes.length; j++) if (changes[j].has(id)) return changes[j].get(id); return raw.get(id) }
      for (const [id, before] of c) {
        const now = after(id)
        if (!before && now) seq!.pos.set(id, seq!.next++)
        else if (before && !now) seq!.pos.delete(id)
      }
    })
  }
  const pos = seq.pos
  // A list holds only ids present now, so every element has a position; a missing one means the map changed in a way
  // the commits do not explain (the caller builds the views again).
  const rawOrder = (d: Doc) => {
    let e = d
    for (let o = origin.get(e); o; o = origin.get(e)) e = o
    const p = pos.get(e._id)
    if (p === undefined || raw.get(e._id) !== e) throw new IncrementalMiss(e._id)
    return p
  }

  const removedRaw: Doc[] = [], addedRaw: Doc[] = []
  for (const { before, after } of changed.values()) {
    if (before === after) continue
    if (before) removedRaw.push(before)
    if (after) addedRaw.push(after)
  }
  const isPub = (d: Doc) => !isDraftId(d._id)
  const pubDelta: ViewDelta = { removed: removedRaw.filter(isPub), added: addedRaw.filter(isPub) }

  // The drafts overlay: the element of each base id the commits touched, before and now.
  const next: PerspectiveState = { raw, pubTypes: new Map(), draftsTypes: new Map(), seq }
  const was = (id: string) => (changed.has(id) ? changed.get(id)!.before : raw.get(id))
  const draftsDelta: ViewDelta = { removed: [], added: [] }
  // TES-854: the same change by stored document, for the counts (an overlay the old views never made counts too).
  const draftsCounted: ViewDelta = { removed: [], added: [] }
  const bases = new Set<string>()
  for (const id of changed.keys()) bases.add(isDraftId(id) ? id.slice(7) : id)
  for (const b of bases) {
    // A draft that stays as it was hides any change of its published version: the element is the same overlay.
    if (raw.has(`drafts.${b}`) && !changed.has(`drafts.${b}`)) continue
    // Before: the overlay of the old draft (only one the old views made can be in their lists), else the published version.
    const oldDraft = was(`drafts.${b}`)
    const d = raw.get(`drafts.${b}`)
    const counted = oldDraft ?? was(b), countedNow = d ?? raw.get(b)
    if (counted !== countedNow) { if (counted) draftsCounted.removed.push(counted); if (countedNow) draftsCounted.added.push(countedNow) }
    const before = oldDraft ? overlays.get(oldDraft) : was(b)
    const now = d ? overlay(d) : raw.get(b)
    if (before === now) continue
    if (before) draftsDelta.removed.push(before)
    if (now) draftsDelta.added.push(now)
  }

  // Patch what the old views built; lists of types nothing changed in are shared.
  const rawBy = { removed: byTypeOf(removedRaw), added: byTypeOf(addedRaw) }
  const pubBy = { removed: byTypeOf(pubDelta.removed), added: byTypeOf(pubDelta.added) }
  const draftsBy = { removed: byTypeOf(draftsDelta.removed), added: byTypeOf(draftsDelta.added) }
  if (st.rawTypes) {
    const types = new Map<string, Doc[]>()
    for (const [t, l] of st.rawTypes) {
      const p = patchList(l, rawBy.removed.get(t) ?? [], rawBy.added.get(t) ?? [], rawOrder)
      if (p.length) types.set(t, p)
    }
    // A type with no list yet: its documents are all new.
    for (const [t, l] of rawBy.added) if (!st.rawTypes.has(t)) types.set(t, patchList([], [], l, rawOrder))
    next.rawTypes = types
    next.tally = moveTally(st.tally!, { raw: { removed: removedRaw, added: addedRaw }, published: pubDelta, drafts: draftsCounted })
  }
  if (st.rawAll) next.rawAll = patchList(st.rawAll, removedRaw, addedRaw, rawOrder)
  if (st.pubAll) next.pubAll = patchList(st.pubAll, pubDelta.removed, pubDelta.added, rawOrder)
  for (const [t, l] of st.pubTypes) next.pubTypes.set(t, patchList(l, pubBy.removed.get(t) ?? [], pubBy.added.get(t) ?? [], rawOrder))
  for (const [t, l] of st.draftsTypes) next.draftsTypes.set(t, patchList(l, draftsBy.removed.get(t) ?? [], draftsBy.added.get(t) ?? [], rawOrder))
  if (st.draftsAll) next.draftsAll = patchList(st.draftsAll, draftsDelta.removed, draftsDelta.added, rawOrder)

  const views = makePerspectives(next)
  const step: AdvanceStep = {
    raw: { view: views.raw, delta: { removed: removedRaw, added: addedRaw } },
    published: { view: views.published, delta: pubDelta },
    drafts: { view: views.drafts, delta: draftsDelta },
    order: rawOrder,
    done: new Map(),
  }
  step.done.set(old.raw, step.raw)
  step.done.set(old.published, step.published)
  step.done.set(old.drafts, step.drafts)
  return { views, step, changed }
}
