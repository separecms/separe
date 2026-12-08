// TES-192: lazy dataset views. A view is valid for one store generation (the content service replaces it after every
// commit). Instead of copying the whole dataset into new arrays and maps on every generation, views delegate to the
// store's live document map and build per-type lists only when a query asks for that type. Results and their order
// are the same as the materialized views they replace: everything follows the iteration order of the store's map.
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

/**
 * A view that hides the documents `keep` rejects. `typeFiltered(type) === false` promises that every document of that
 * type passes (the base list is returned as is, no copy); otherwise the type list is filtered once and memoized.
 */
export function filterView(base: DatasetView, keep: (d: Doc) => boolean, typeFiltered: (type: string) => boolean = () => true): DatasetView {
  let all: Doc[] | undefined
  const types = new Map<string, Doc[]>()
  return {
    all: () => (all ??= base.all().filter(keep)),
    byType: (t) => {
      if (!typeFiltered(t)) return base.byType(t)
      let l = types.get(t)
      if (!l) types.set(t, (l = base.byType(t).filter(keep)))
      return l
    },
    byId: (id) => { const d = base.byId(id); return d && keep(d) ? d : undefined },
  }
}

export interface PerspectiveViews {
  raw: DatasetView; published: DatasetView; drafts: DatasetView
  /** Documents per `_type` in a perspective, without building the views (memoized). */
  counts(perspective: 'raw' | 'published' | 'drafts'): Record<string, number>
}

/**
 * The three perspectives over a store's live document map (raw ids: `x` and `drafts.x`). Equivalent to:
 *  - raw:       every document
 *  - published: documents whose id is not a draft id
 *  - drafts:    drafts overlaid on published: a draft replaces its published version, with `_id` set to the base id
 *               and `_originalId` to the draft id
 */
export function perspectiveViews(raw: Map<string, Doc>): PerspectiveViews {
  let rawTypes: Map<string, Doc[]> | undefined
  const draftDocs: Doc[] = []
  // One pass per generation: documents by type (raw order) and the list of drafts.
  const typesOf = () => {
    if (!rawTypes) {
      rawTypes = new Map()
      for (const d of raw.values()) {
        let l = rawTypes.get(d._type)
        if (!l) rawTypes.set(d._type, (l = []))
        l.push(d)
        if (isDraftId(d._id)) draftDocs.push(d)
      }
    }
    return rawTypes
  }
  let rawAll: Doc[] | undefined
  const rawView: DatasetView = {
    all: () => (rawAll ??= [...raw.values()]),
    byType: (t) => typesOf().get(t) ?? [],
    byId: (id) => raw.get(id),
  }

  let pubAll: Doc[] | undefined
  const pubTypes = new Map<string, Doc[]>()
  const published: DatasetView = {
    all: () => (pubAll ??= rawView.all().filter((d) => !isDraftId(d._id))),
    byType: (t) => {
      let l = pubTypes.get(t)
      if (!l) pubTypes.set(t, (l = (typesOf().get(t) ?? []).filter((d) => !isDraftId(d._id))))
      return l
    },
    byId: (id) => (isDraftId(id) ? undefined : raw.get(id)),
  }

  // Overlay documents are created once per generation, so `->`, byType and all() return the same objects.
  const overlays = new Map<string, Doc>()
  const overlay = (d: Doc): Doc => {
    let o = overlays.get(d._id)
    if (!o) overlays.set(d._id, (o = { ...d, _id: d._id.slice(7), _originalId: d._id }))
    return o
  }
  const overlaid = (list: Iterable<Doc>): Doc[] => {
    const out: Doc[] = []
    for (const d of list) {
      if (isDraftId(d._id)) out.push(overlay(d))
      else if (!raw.has(`drafts.${d._id}`)) out.push(d)
    }
    return out
  }
  let draftsAll: Doc[] | undefined
  const draftsTypes = new Map<string, Doc[]>()
  const drafts: DatasetView = {
    all: () => (draftsAll ??= overlaid(raw.values())),
    byType: (t) => {
      let l = draftsTypes.get(t)
      if (!l) draftsTypes.set(t, (l = overlaid(typesOf().get(t) ?? [])))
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
    c = {}
    for (const [t, l] of typesOf()) c[t] = l.length
    // published: minus every draft; drafts overlay: minus the published version each draft replaces.
    for (const d of draftDocs) {
      const gone = perspective === 'published' ? d._type : perspective === 'drafts' ? raw.get(d._id.slice(7))?._type : undefined
      if (gone !== undefined) c[gone]--
    }
    for (const t of Object.keys(c)) if (!c[t]) delete c[t]
    countMemo.set(perspective, c)
    return c
  }
  return { raw: rawView, published, drafts, counts }
}
