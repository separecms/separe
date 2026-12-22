// TES-911: the relation graph of a dataset. Documents (or their types) and the relations between them, the
// neighbourhood of one document, and what stands out: documents nothing points at, the most linked ones, relations to a
// document that is missing or not published. Read with the one walker of relations (src/content/relations.ts).
//
// Access: only for callers with content:read. Every document comes out of the caller's own view
// (ContentService.viewFor), so private types and documents, restricted documents, read scopes, templates, notes and
// private fields behave as for a query. A relation is counted and shown only when both of its ends are in that view: a
// target the caller cannot read leaves no point, no id and no count. "The target is missing" is said only to callers
// who read every document of the dataset (`missing.checked`): to anyone else a hidden target and a missing one would
// have to look different, so they get neither (the rule of the data integrity check, src/content/integrity.ts).
//
// Nothing is stored or cached: the documents are in memory, and reading 10,000 of them with 50,000 relations takes tens
// of milliseconds.
// Route: GET /p/:projectId/v1/data/graph/:dataset (src/server/routes/data.ts); MCP: get_backlinks { map }.
import type { ContentService, Ctx } from './service.ts'
import type { Doc, DatasetView } from '../query/index.ts'
import type { TypeDef } from '../schema/types.ts'
import { isSystemType, assertCan } from '../auth/permissions.ts'
import { SepareError, documentNotFound } from '../lib/errors.ts'
import { baseOf } from '../lib/names.ts'
import { documentTitle } from '../schema/title.ts'
import { eachRelation, RELATION_KINDS, type RelationKind } from './relations.ts'

export const GRAPH_LIMITS = { documents: 500, maxDocuments: 2000, relations: 10_000, maxDepth: 2, findings: 50, mostLinked: 20 } as const

/** The kinds in the graph: a note's own properties are not among them, as notes are not in it. */
export const GRAPH_KINDS = RELATION_KINDS.filter((k) => k !== 'extra')

export interface GraphDocument {
  id: string
  type: string
  title: string
  icon: string | null
  status: 'draft' | 'changed' | 'published'
  /** Documents that point at it, and documents it points at (of those the caller reads, of the chosen kinds). */
  in: number
  out: number
  /** The neighbourhood of a document: 0 for the document itself, else how many relations away it is. */
  step?: number
}
export interface GraphRelation { from: string; to: string; kind: RelationKind; /** The top-level field. */ field: string; title: string; /** Places in the field, when more than one. */ count?: number }
export interface GraphType { type: string; title: string; documents: number }
export interface GraphTypeRelation { from: string; to: string; relations: number; fields: { field: string; title: string; kind: RelationKind; relations: number }[] }
export interface FindingRelation { from: { id: string; type: string; title: string }; kind: RelationKind; field: string; title: string; /** The id it names; `to` when it is a document the caller reads. */ target: string; to?: { id: string; type: string; title: string } }
export interface GraphFindings {
  unlinked: { total: number; documents: { id: string; type: string; title: string }[] }
  mostLinked: { id: string; type: string; title: string; links: number }[]
  /** checked: false: the caller does not read every document, so a missing target cannot be told from a hidden one. */
  missing: { checked: boolean; total: number; relations: FindingRelation[] }
  unpublished: { total: number; relations: FindingRelation[] }
}
export interface GraphAnswer {
  dataset: string
  perspective: 'drafts' | 'published'
  by: 'type' | 'document'
  /** Every type with documents the caller reads, and the relations per kind, before the filters. */
  types: GraphType[]
  kinds: Partial<Record<RelationKind, number>>
  /** After the filters, before the limit. */
  total: { documents: number; relations: number }
  truncated: boolean
  documents?: GraphDocument[]
  relations?: GraphRelation[] | GraphTypeRelation[]
  findings?: GraphFindings
}
export interface GraphOptions {
  /** type (the default) or document; with `id` or `focus` always document. */
  by?: unknown
  /** The neighbourhood of this document, `depth` relations away (1, the default, or 2). */
  id?: unknown
  depth?: unknown
  /** The documents of this type and what they relate to. */
  focus?: unknown
  /** Only documents of these types. */
  types?: unknown
  /** Only relations of these kinds. */
  kinds?: unknown
  perspective?: unknown
  /** The most documents in the answer; the most linked ones stay. */
  limit?: unknown
  findings?: unknown
}

const bad = (message: string, hint: string, details?: Record<string, unknown>) => new SepareError(400, 'bad_request', message, { hint, ...(details ? { details } : {}) })
const given = (v: unknown) => v !== undefined && v !== null && v !== ''
const names = (v: unknown): string[] => (given(v) ? (Array.isArray(v) ? v : String(v).split(',')).map((x) => String(x).trim()).filter(Boolean) : [])

function whole(v: unknown, name: string, def: number, max: number, clamp: boolean): number {
  if (!given(v)) return def
  const n = typeof v === 'number' ? v : /^\d+$/.test(String(v).trim()) ? Number(v) : NaN
  if (!Number.isInteger(n) || n < 1 || (!clamp && n > max)) throw bad(`${name} must be a whole number from 1 to ${max}`, `Leave ${name} out for ${def}`, { [name]: v })
  return Math.min(n, max)
}

function readOptions(o: GraphOptions) {
  const perspective = given(o.perspective) ? o.perspective : 'drafts'
  if (perspective !== 'drafts' && perspective !== 'published') throw bad('perspective must be drafts or published', 'drafts: the draft when one exists, else the published version; published: published documents only', { perspective })
  const kinds = names(o.kinds)
  const unknown = kinds.filter((k) => !(GRAPH_KINDS as readonly string[]).includes(k))
  if (unknown.length) throw bad(`Unknown relation kind: ${unknown.join(', ')}`, `kinds are ${GRAPH_KINDS.join(', ')}`, { kinds })
  const id = given(o.id) ? baseOf(String(o.id)) : null
  const focus = given(o.focus) ? String(o.focus) : null
  if (id && focus) throw bad('Pass id or focus, not both', 'id: the neighbourhood of one document; focus: the documents of one type and what they relate to')
  if (given(o.by) && o.by !== 'type' && o.by !== 'document') throw bad('by must be type or document', 'type: the types and the number of relations between them; document: the documents', { by: o.by })
  if (o.by === 'type' && (id || focus)) throw bad('by "type" takes no id or focus', 'Leave out by: id and focus answer documents')
  if (given(o.depth) && !id) throw bad('depth needs id', 'Pass the id of the document whose neighbourhood you want')
  const types = names(o.types)
  return { perspective: perspective as 'drafts' | 'published', id, focus, byType: !id && !focus && o.by !== 'document', depth: whole(o.depth, 'depth', 1, GRAPH_LIMITS.maxDepth, false),
    types: types.length ? new Set(types) : null, kinds: kinds.length ? new Set(kinds as RelationKind[]) : null,
    limit: whole(o.limit, 'limit', GRAPH_LIMITS.documents, GRAPH_LIMITS.maxDocuments, true), findings: o.findings === true || o.findings === 'true' || o.findings === '1' }
}

// ------------------------------------------------------------------ the relations of a document

interface Edge { target: string; kind: RelationKind; field: string; title: string; count: number }

/** The relations of a document, one per target, kind and field. */
function edgesOf(doc: Doc, type: TypeDef | undefined): readonly Edge[] {
  const out = new Map<string, Edge>()
  const self = baseOf(doc._id)
  eachRelation(doc, type, (r) => {
    if (r.target === self) return
    const key = `${r.target}\0${r.kind}\0${r.field}`
    const e = out.get(key)
    if (e) e.count++; else out.set(key, { target: r.target, kind: r.kind, field: r.field, title: r.title, count: 1 })
  })
  return [...out.values()]
}

/** Ids of uploaded files (src/media/): a file is not a relation, whether it exists or not. */
const FILE_ID = /^(private-)?(image|file)-/
const inView = (view: DatasetView, base: string): Doc | undefined => view.byId(base) ?? view.byId(`drafts.${base}`)

// ------------------------------------------------------------------ the graph

/** The relation graph of a dataset for this caller; see the header for what a caller sees. */
export function relationGraph(svc: ContentService, ctx: Ctx, options: GraphOptions = {}): GraphAnswer {
  assertCan(ctx.access, 'content:read', ctx.ds.name)
  const o = readOptions(options)
  const schema = svc.schemas.get(ctx.project.id)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const view = svc.viewFor(ctx, o.perspective)
  const raw = svc.store.load(ctx.ds)

  const docs = new Map<string, Doc>()
  for (const d of view.all()) if (!isSystemType(d._type)) docs.set(baseOf(d._id), d)
  if (o.id && !docs.has(o.id)) throw documentNotFound(o.id)

  const titles = new Map<string, string>()
  const title = (id: string): string => {
    let t = titles.get(id)
    if (t === undefined) { const d = docs.get(id)!; titles.set(id, (t = documentTitle(schema.get(d._type), d, locale) || id)) }
    return t
  }
  const typeTitle = (t: string) => schema.get(t)?.title ?? t
  const status = (id: string): GraphDocument['status'] => (o.perspective === 'published' ? 'published' : raw.has(`drafts.${id}`) ? (raw.has(id) ? 'changed' : 'draft') : 'published')

  // ---- every relation with both ends in the view, once; the counts before the filters
  const perType = new Map<string, number>()
  const kinds: Partial<Record<RelationKind, number>> = {}
  const passes = (id: string) => !o.types || o.types.has(docs.get(id)!._type) || id === o.id
  const relations: { from: string; edge: Edge }[] = []
  for (const [from, d] of docs) {
    perType.set(d._type, (perType.get(d._type) ?? 0) + 1)
    for (const edge of edgesOf(d, schema.get(d._type))) {
      if (!docs.has(edge.target)) continue
      kinds[edge.kind] = (kinds[edge.kind] ?? 0) + 1
      if ((!o.kinds || o.kinds.has(edge.kind)) && passes(from) && passes(edge.target)) relations.push({ from, edge })
    }
  }
  const answer: GraphAnswer = {
    dataset: ctx.ds.name, perspective: o.perspective, by: o.byType ? 'type' : 'document',
    types: [...perType].map(([type, documents]) => ({ type, title: typeTitle(type), documents })).sort((a, b) => b.documents - a.documents || a.type.localeCompare(b.type)),
    kinds, total: { documents: 0, relations: 0 }, truncated: false,
  }
  if (o.findings) answer.findings = findingsOf(svc, ctx, o, { docs, title, status })

  if (o.byType) {
    const pairs = new Map<string, GraphTypeRelation>()
    for (const { from, edge } of relations) {
      const a = docs.get(from)!._type, b = docs.get(edge.target)!._type
      const key = `${a}\0${b}`
      let p = pairs.get(key)
      if (!p) pairs.set(key, (p = { from: a, to: b, relations: 0, fields: [] }))
      p.relations++
      const f = p.fields.find((x) => x.field === edge.field && x.kind === edge.kind)
      if (f) f.relations++; else p.fields.push({ field: edge.field, title: edge.title, kind: edge.kind, relations: 1 })
    }
    for (const p of pairs.values()) p.fields.sort((a, b) => b.relations - a.relations)
    const shown = answer.types.filter((t) => !o.types || o.types.has(t.type))
    answer.total = { documents: shown.reduce((n, t) => n + t.documents, 0), relations: relations.length }
    answer.relations = [...pairs.values()].sort((a, b) => b.relations - a.relations || a.from.localeCompare(b.from) || a.to.localeCompare(b.to))
    return answer
  }

  // ---- which documents
  const steps = new Map<string, number>()
  if (o.id) {
    const near = new Map<string, string[]>()
    const add = (a: string, b: string) => { const l = near.get(a); if (l) l.push(b); else near.set(a, [b]) }
    for (const { from, edge } of relations) { add(from, edge.target); add(edge.target, from) }
    let ring = [o.id]
    steps.set(o.id, 0)
    for (let s = 1; s <= o.depth; s++) {
      const next: string[] = []
      for (const a of ring) for (const b of near.get(a) ?? []) if (!steps.has(b)) { steps.set(b, s); next.push(b) }
      ring = next
    }
  } else if (o.focus) {
    for (const [id, d] of docs) if (d._type === o.focus && passes(id)) steps.set(id, 0)
    for (const { from, edge } of relations) {
      const a = steps.get(from) === 0, b = steps.get(edge.target) === 0
      if (a && !b) steps.set(edge.target, 1); else if (b && !a) steps.set(from, 1)
    }
  } else for (const id of docs.keys()) if (passes(id)) steps.set(id, 0)
  // Around one type, relations between two of the documents next to it are not about that type.
  const among = relations.filter(({ from, edge }) => steps.has(from) && steps.has(edge.target) && !(o.focus && steps.get(from) === 1 && steps.get(edge.target) === 1))

  // ---- how linked each one is: distinct documents, in both directions
  const into = new Map<string, number>(), outOf = new Map<string, number>()
  let source = '', seen = new Set<string>()
  for (const { from, edge } of relations) { // grouped by source
    if (from !== source) { source = from; seen = new Set() }
    if (seen.has(edge.target)) continue
    seen.add(edge.target)
    into.set(edge.target, (into.get(edge.target) ?? 0) + 1)
    outOf.set(from, (outOf.get(from) ?? 0) + 1)
  }
  const degree = (id: string) => (into.get(id) ?? 0) + (outOf.get(id) ?? 0)
  const order = [...steps.keys()].sort((a, b) => steps.get(a)! - steps.get(b)! || degree(b) - degree(a) || (a < b ? -1 : 1))
  const kept = new Set(order.slice(0, o.limit))
  const lines = among.filter(({ from, edge }) => kept.has(from) && kept.has(edge.target))
  answer.total = { documents: order.length, relations: among.length }
  answer.truncated = kept.size < order.length || lines.length > GRAPH_LIMITS.relations
  answer.documents = [...kept].map((id) => {
    const d = docs.get(id)!
    return { id, type: d._type, title: title(id), icon: typeof d.icon === 'string' && d.icon ? d.icon : null, status: status(id), in: into.get(id) ?? 0, out: outOf.get(id) ?? 0, ...(o.id ? { step: steps.get(id)! } : {}) }
  })
  answer.relations = lines.slice(0, GRAPH_LIMITS.relations).map(({ from, edge }): GraphRelation => ({ from, to: edge.target, kind: edge.kind, field: edge.field, title: edge.title, ...(edge.count > 1 ? { count: edge.count } : {}) }))
  return answer
}

// ------------------------------------------------------------------ findings

/** What stands out in the whole dataset, whatever the kinds shown (`types`: only documents of those types). */
function findingsOf(svc: ContentService, ctx: Ctx, o: ReturnType<typeof readOptions>, g: { docs: Map<string, Doc>; title: (id: string) => string; status: (id: string) => GraphDocument['status'] }): GraphFindings {
  const schema = svc.schemas.get(ctx.project.id)
  const raw = svc.store.load(ctx.ds)
  const published = svc.viewFor(ctx, 'published')
  const drafts = o.perspective === 'drafts' ? null : svc.viewFor(ctx, 'drafts')
  // Who reads every document, templates included. Whether the dataset holds hidden documents is not asked: that would tell.
  const checked = svc.readsEverything(ctx) && schema.documentTypes().every((t) => svc.readsTemplates(ctx, t.name))
  const named = (id: string) => ({ id, type: g.docs.get(id)!._type, title: g.title(id) })
  const wanted = (id: string) => !o.types || o.types.has(g.docs.get(id)!._type)

  const links = new Map<string, number>()
  const reached = new Set<string>()
  const missing: FindingRelation[] = [], unpublished: FindingRelation[] = []
  for (const [from, d] of g.docs) {
    const type = schema.get(d._type)
    const seen = new Set<string>()
    let live: readonly Edge[] | undefined
    /** Is the relation in the published version? A draft may point at another draft: both can go live together. */
    const isLive = (e: Edge): boolean => {
      if (!live) { const p = published.byId(from); live = p ? edgesOf(p, type) : [] }
      return live.some((x) => x.target === e.target && x.kind === e.kind && x.field === e.field)
    }
    for (const e of edgesOf(d, type)) {
      const target = g.docs.get(e.target)
      if (target) {
        reached.add(e.target)
        if (e.kind === 'parent') reached.add(from) // a page with a parent is found through the tree
        else if (!seen.has(e.target)) { seen.add(e.target); links.set(e.target, (links.get(e.target) ?? 0) + 1) }
        if (wanted(from) && g.status(e.target) === 'draft' && isLive(e)) unpublished.push({ from: named(from), kind: e.kind, field: e.field, title: e.title, target: e.target, to: named(e.target) })
        continue
      }
      if (!wanted(from) || FILE_ID.test(e.target)) continue
      const draft = drafts && inView(drafts, e.target)
      if (draft && !isSystemType(draft._type)) unpublished.push({ from: named(from), kind: e.kind, field: e.field, title: e.title, target: e.target, to: { id: e.target, type: draft._type, title: documentTitle(schema.get(draft._type), draft, ctx.project.settings.i18n.defaultLanguage) || e.target } })
      // A document that exists but is in no view (a note) is not said to be missing.
      else if (checked && !raw.has(e.target) && !raw.has(`drafts.${e.target}`)) missing.push({ from: named(from), kind: e.kind, field: e.field, title: e.title, target: e.target })
    }
  }
  const unlinked: string[] = []
  for (const [id, d] of g.docs) {
    if (reached.has(id) || !wanted(id)) continue
    const t = schema.get(d._type)
    // Documents nothing is expected to point at: a singleton, a form's submissions, a translation (reached with its original).
    if (t?.singleton || t?.form || (typeof d._translationOf === 'string' && g.docs.has(d._translationOf))) continue
    unlinked.push(id)
  }
  const byTitle = (a: string, b: string) => g.title(a).localeCompare(g.title(b)) || (a < b ? -1 : 1)
  const bySource = (a: FindingRelation, b: FindingRelation) => a.from.title.localeCompare(b.from.title) || (a.from.id < b.from.id ? -1 : a.from.id > b.from.id ? 1 : 0)
  return {
    unlinked: { total: unlinked.length, documents: unlinked.sort(byTitle).slice(0, GRAPH_LIMITS.findings).map(named) },
    mostLinked: [...links].filter(([id]) => wanted(id)).sort((a, b) => b[1] - a[1] || byTitle(a[0], b[0])).slice(0, GRAPH_LIMITS.mostLinked).map(([id, n]) => ({ ...named(id), links: n })),
    missing: { checked, total: missing.length, relations: missing.sort(bySource).slice(0, GRAPH_LIMITS.findings) },
    unpublished: { total: unpublished.length, relations: unpublished.sort(bySource).slice(0, GRAPH_LIMITS.findings) },
  }
}
