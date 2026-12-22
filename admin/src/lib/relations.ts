// TES-911: the relation map. The graph of the open dataset as this person may read it (GET /data/graph/:dataset,
// src/content/graph.ts): the types and the relations between them, documents and theirs, the neighbourhood of one
// document, and the findings. The words of the kinds, the map's URL and its colours live here too.
// Queries sit under linksKey, so useLinksLive refreshes the map when documents change.
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import { api } from './api'
import { linksKey, type DocStatus } from './links'
import { sentenceCase } from './labels'
import { useProject, type ProjectCtxValue } from './project'

export type RelationKind = 'field' | 'mention' | 'link' | 'extra' | 'parent' | 'synced'
export interface GraphDocument { id: string; type: string; title: string; icon: string | null; status: DocStatus; in: number; out: number; step?: number }
export interface GraphRelation { from: string; to: string; kind: RelationKind; field: string; title: string; count?: number }
export interface GraphTypeRelation { from: string; to: string; relations: number; fields: { field: string; title: string; kind: RelationKind; relations: number }[] }
interface Named { id: string; type: string; title: string }
export interface FindingRelation { from: Named; kind: RelationKind; field: string; title: string; target: string; to?: Named }
export interface GraphFindings {
  unlinked: { total: number; documents: Named[] }
  mostLinked: (Named & { links: number })[]
  missing: { checked: boolean; total: number; relations: FindingRelation[] }
  unpublished: { total: number; relations: FindingRelation[] }
}
interface Graph { types: { type: string; title: string; documents: number }[]; kinds: Partial<Record<RelationKind, number>>; total: { documents: number; relations: number }; truncated: boolean }
export interface TypeGraph extends Graph { relations: GraphTypeRelation[]; findings: GraphFindings }
export interface DocumentGraph extends Graph { documents: GraphDocument[]; relations: GraphRelation[] }

/** The most documents the map draws: at first, and when a person asks for more (the server's own limit). */
export const MAP_DOCUMENTS = 500
export const MAP_MORE = 2000
/** A dataset up to this size opens as documents, a larger one as types. */
export const OPENS_AS_DOCUMENTS = 300

type Params = Record<string, string | number | undefined>
function useGraph<T>(params: Params, enabled = true, keep = true) {
  const p = useProject()
  return useQuery({
    // '' in the place of a document's id: any changed document refreshes the map (useLinksLive).
    queryKey: [...linksKey(p.pid, p.ds), 'graph', '', params],
    queryFn: () => api<T>(`${p.papi.base}/data/graph/${encodeURIComponent(p.ds)}`, { query: params, tag: 'studio.relations' }),
    enabled, staleTime: 15_000, placeholderData: keep ? keepPreviousData : undefined,
    retry: (n, e) => n < 1 && !(e && typeof e === 'object' && 'status' in e && (e as { status: number }).status < 500),
  })
}
const list = (l: readonly string[]) => (l.length ? l.join(',') : undefined)

export const useTypeGraph = (f: { types: string[]; kinds: string[] }) => useGraph<TypeGraph>({ by: 'type', findings: 'true', types: list(f.types), kinds: list(f.kinds) })
export const useDocumentGraph = (f: { id?: string; depth?: number; focus?: string; types: string[]; kinds: string[]; limit: number }, enabled: boolean) =>
  useGraph<DocumentGraph>({ by: 'document', id: f.id, depth: f.id ? f.depth : undefined, focus: f.id ? undefined : f.focus, types: list(f.types), kinds: list(f.kinds), limit: f.limit }, enabled)
/** What one document points at and what points at it, whatever the map shows. */
export const useNeighbours = (id: string | null) => useGraph<DocumentGraph>({ by: 'document', id: id ?? undefined, depth: 1, limit: MAP_DOCUMENTS }, !!id, false)

// ---------------------------------------------------------------- words

/** The kinds of relation, in the order the filter lists them. */
export const KINDS: { kind: RelationKind; label: string }[] = [
  { kind: 'field', label: 'Relation fields' },
  { kind: 'mention', label: 'Mentions in text' },
  { kind: 'link', label: 'Links in text' },
  { kind: 'synced', label: 'Synced blocks' },
  { kind: 'extra', label: 'Page properties' },
  { kind: 'parent', label: 'Parent pages' },
]
/** How a relation is said next to a document: the field's name, or where in the text it is. */
export const relationWords = (r: { kind: RelationKind; field: string; title: string }): string =>
  r.kind === 'mention' ? 'Mention' : r.kind === 'link' ? 'Link in text' : r.kind === 'synced' ? 'Synced block' : r.kind === 'parent' ? 'Parent page' : r.title === r.field ? sentenceCase(r.field) : r.title
export const plural = (n: number, one: string, many = `${one}s`) => `${n.toLocaleString('en')} ${n === 1 ? one : many}`

// ---------------------------------------------------------------- the map's URL

/** The map around one document (from the editor, a finding, a link). */
export const mapPath = (to: ProjectCtxValue['to'], id: string) => `${to('relations')}?doc=${encodeURIComponent(id.replace(/^drafts\./, ''))}`

// ---------------------------------------------------------------- colours

/**
 * Six colours that stay apart in pairs, for full and for colour-blind vision, on the Studio's light and dark ground;
 * every other type is grey. Identity is never the colour alone: names, the panel and the list say the type.
 */
const COLOURS = { light: ['#2b3fd8', '#00a386', '#d9601a', '#a77bf3', '#b3256b', '#cfa300'], dark: ['#5457f8', '#00abb1', '#c44332', '#a884ef', '#a82e95', '#a9a30c'] }
/** The colour of every type without one of its own. */
export const OTHER = { light: '#8a90a6', dark: '#7c7c88' }
/** The colour of each type: the six with the most documents, in the schema's order, so a filter never repaints them. */
export function typeColours(types: { type: string }[], order: string[], theme: 'light' | 'dark'): (type: string) => string {
  const top = new Set(types.slice(0, COLOURS.light.length).map((t) => t.type))
  const slots = new Map(order.filter((t) => top.has(t)).map((t, i) => [t, i]))
  return (type) => { const i = slots.get(type); return i === undefined ? OTHER[theme] : COLOURS[theme][i] }
}
