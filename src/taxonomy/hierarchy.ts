// Term hierarchies over a dataset view: the parent/children index behind separe::descendants(), ::ancestors()
// and ::path(). The index is memoized per (view, taxonomy type). Views are immutable snapshots of one store generation,
// so a WeakMap keyed by the view never goes stale. TES-757: when the views follow a write, the index of a type the write
// did not touch moves to the next view (it reads that type's documents alone).
import type { DatasetView, Doc } from '../query/evaluate.ts'
import { isObj, type Obj } from '../lib/json.ts'
import { carryByType, onViewCarry } from '../query/views.ts'

export interface TermIndex {
  type: string
  parent: Map<string, string | null>
  children: Map<string, string[]>
  /** Memoized results (arrays are shared: callers must not mutate them). */
  descendants: Map<string, string[]>
  ancestors: Map<string, Doc[]>
}

const cache = new WeakMap<DatasetView, Map<string, TermIndex>>()
onViewCarry(carryByType(cache, (type) => type))

/** The parent ref of a term document, or null. */
export const parentOf = (d: Obj): string | null => (isObj(d.parent) && typeof d.parent._ref === 'string' ? d.parent._ref : null)

export function buildIndex(type: string, docs: Iterable<Obj>): TermIndex {
  const parent = new Map<string, string | null>()
  const children = new Map<string, string[]>()
  for (const d of docs) {
    const id = String(d._id)
    const p = parentOf(d)
    parent.set(id, p)
    if (p) {
      const list = children.get(p)
      if (list) list.push(id)
      else children.set(p, [id])
    }
  }
  return { type, parent, children, descendants: new Map(), ancestors: new Map() }
}

export function termIndex(view: DatasetView, type: string): TermIndex {
  let byType = cache.get(view)
  if (!byType) cache.set(view, (byType = new Map()))
  let idx = byType.get(type)
  if (!idx) byType.set(type, (idx = buildIndex(type, view.byType(type))))
  return idx
}

/** Ids from a GROQ argument: an id string, a reference, a document, or an array of those. */
function idsOf(v: unknown): string[] {
  if (typeof v === 'string') return [v]
  if (Array.isArray(v)) return v.flatMap(idsOf)
  if (isObj(v)) {
    if (typeof v._ref === 'string') return [v._ref]
    if (typeof v._id === 'string') return [v._id]
  }
  return []
}

/** The term and all its descendants (breadth-first, cycle-safe). */
export function descendantIds(idx: TermIndex, id: string): string[] {
  const hit = idx.descendants.get(id)
  if (hit) return hit
  const out: string[] = []
  const seen = new Set<string>()
  const queue = [id]
  while (queue.length) {
    const cur = queue.shift()!
    if (seen.has(cur)) continue
    seen.add(cur)
    out.push(cur)
    for (const c of idx.children.get(cur) ?? []) queue.push(c)
  }
  idx.descendants.set(id, out)
  return out
}

/** Ancestor ids, nearest first (cycle-safe). */
export function ancestorIds(idx: TermIndex, id: string): string[] {
  const out: string[] = []
  const seen = new Set([id])
  let cur = idx.parent.get(id) ?? null
  while (cur && !seen.has(cur)) {
    out.push(cur)
    seen.add(cur)
    cur = idx.parent.get(cur) ?? null
  }
  return out
}

/** Height of the subtree under `id` (1 = no children). */
export function subtreeHeight(idx: TermIndex, id: string, seen = new Set<string>()): number {
  if (seen.has(id)) return 0
  seen.add(id)
  let h = 0
  for (const c of idx.children.get(id) ?? []) h = Math.max(h, subtreeHeight(idx, c, seen))
  return h + 1
}

// ------------------------------------------------------------------ GROQ functions

/** separe::descendants(term | id | ref | [..]): ids of the term(s) and every descendant; [] for unknown ids. */
export function groqDescendants(view: DatasetView, arg: unknown): string[] | null {
  if (arg == null) return null
  const ids = idsOf(arg)
  const docs = ids.map((id) => view.byId(id)).filter((d): d is Doc => !!d)
  // One term (the common case inside filters): return the memoized array itself, no copying per evaluation.
  if (docs.length === 1) return descendantIds(termIndex(view, docs[0]._type), docs[0]._id)
  const out = new Set<string>()
  for (const doc of docs) for (const d of descendantIds(termIndex(view, doc._type), doc._id)) out.add(d)
  return [...out]
}

/** separe::ancestors(term): ancestor documents, root first, excluding the term itself (breadcrumbs). */
export function groqAncestors(view: DatasetView, arg: unknown): Doc[] | null {
  const id = idsOf(arg)[0]
  if (!id) return null
  const doc = view.byId(id)
  if (!doc) return []
  const idx = termIndex(view, doc._type)
  const hit = idx.ancestors.get(doc._id)
  if (hit) return hit
  const out = ancestorIds(idx, doc._id).reverse().map((a) => view.byId(a)).filter((d): d is Doc => !!d)
  idx.ancestors.set(doc._id, out)
  return out
}

export function localeValue(v: unknown, lang: unknown, defaultLocale?: string): unknown {
  if (!isObj(v) || v._type) return v ?? null
  if (typeof lang === 'string' && v[lang] != null) return v[lang]
  if (defaultLocale && v[defaultLocale] != null) return v[defaultLocale]
  return Object.values(v).find((x) => x != null) ?? null
}

/** separe::path(term, $lang?, separator?): "Parent / Child" title path. */
export function groqPath(view: DatasetView, arg: unknown, lang: unknown, sep: unknown, defaultLocale?: string): string | null {
  const id = idsOf(arg)[0]
  if (!id) return null
  const doc = view.byId(id)
  if (!doc) return null
  const chain = [...(groqAncestors(view, doc) ?? []), doc]
  return chain.map((d) => String(localeValue(d.title, lang, defaultLocale) ?? d._id)).join(typeof sep === 'string' ? sep : ' / ')
}
