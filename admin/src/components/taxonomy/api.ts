// Taxonomy API client + tree helpers shared by the tree manager and the terms field (WS-H).
import { useMemo } from 'react'
import { keepPreviousData, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api, studioHeaders } from '@/lib/api'
import type { ProjectApi } from '@/lib/api'
import type { WriteResult } from '@/lib/types'
import { display } from '@/lib/preview'
import { saveResponse } from '@/lib/download'

export interface TermNode {
  id: string
  title: unknown
  slug: string | null
  code: string | null
  description: unknown
  parent: string | null
  order: number | null
  depth: number
  path: string[]
  status: 'draft' | 'changed' | 'published'
  children: number
  usage: number
  mergedInto: string | null
  fields: Record<string, unknown>
  /** Search answers: true on the matching terms (their ancestors come without it). */
  match?: boolean
}
export interface TermTree {
  taxonomy: { name: string; title: string; description: string | null; hierarchical: boolean; maxDepth: number | null; fields: string[] }
  /** All terms of the taxonomy (also when only a level or a search came back). */
  count: number
  /** Redirect aliases (merged terms) among them. */
  aliases?: number
  /** Only one level or a search result came back (the taxonomy is larger than fullUpTo). */
  partial?: boolean
  /** A search hit its limit. */
  truncated?: boolean
  terms: TermNode[]
}
/** Above this many terms the Studio loads a taxonomy one level at a time and searches on the server. */
export const LAZY_ABOVE = 1000
export interface MergeResult extends WriteResult {
  source: string; target: string; mode: 'delete' | 'redirect'
  summary: { documents: number; published: number; drafts: number; childTerms: number; references: number }
  rewritten: { id: string; refs: number }[]; deleted: string[]; redirected: string[]
}
export interface ImportReport {
  dryRun: boolean; transactionId: string | null
  created: number; updated: number; unchanged: number; skipped: number
  rows: { row: number; action: 'create' | 'update' | 'unchanged' | 'skip'; id: string | null; code?: string; slug?: string; title?: string; parent?: string | null }[]
  errors: { row: number; column?: string; message: string }[]
  warnings: { row: number; column?: string; message: string }[]
}
export interface UsageReport { id: string; total: number; documents: { id: string; type: string; title: string; status: string }[] }

// Under the desk's ['docs', pid, ds, type] prefix, so the editor's own invalidation after saving a term refreshes the tree.
export const termsKey = (pid: string, ds: string, tax: string | undefined) => ['docs', pid, ds, tax, 'tree'] as readonly unknown[]

export function taxonomyApi(papi: ProjectApi, ds: string, tax: string) {
  const base = `${papi.base}/taxonomies/${ds}/${tax}`
  return {
    /** No query: the whole tree. { parent: id }: one level; { q } or { ids }: matches plus ancestors; { fullUpTo }: the whole tree up to that size, else the roots. */
    tree: (query?: { parent?: string; fullUpTo?: number; q?: string; ids?: string; limit?: number }) => api<TermTree>(base, query ? { query } : {}),
    usage: (id: string) => api<UsageReport>(`${base}/usage/${encodeURIComponent(id)}`),
    move: (body: { id: string; parent?: string | null; before?: string; after?: string; index?: number }) => api<WriteResult & { order: string[] }>(`${base}/move`, { body }),
    merge: (body: { source: string; target: string; mode: 'delete' | 'redirect'; dryRun?: boolean }) => api<MergeResult>(`${base}/merge`, { body }),
    import: (body: { csv?: string; rows?: unknown[]; dryRun?: boolean; publish?: boolean; skipErrors?: boolean }) => api<ImportReport>(`${base}/import`, { body }),
    exportUrl: (format: 'csv' | 'json') => `${base}/export?format=${format}`,
  }
}

export interface TermTreeState {
  /** The whole tree, or (partial) the loaded levels in display order. */
  data: TermTree | undefined
  partial: boolean
  isLoading: boolean
  error: unknown
  refetch: () => Promise<unknown>
  /** Ids whose children are loading. */
  loadingLevels: Set<string>
  /** Partial trees with a search: the server's matches (match: true) plus their ancestors. */
  searchResult: TermNode[] | undefined
  searching: boolean
  /** Partial trees: the search on the server failed (the loaded levels are still good). */
  searchError: unknown
  /** Partial trees: the `ids` lookup is running. */
  lookingUp: boolean
  /** Every term known on the client: loaded levels, search results and looked-up ids (chips, crumbs). */
  byId: Map<string, TermNode>
}

const NONE: ReadonlySet<string> = new Set()

/**
 * The terms of a taxonomy. Small taxonomies (up to LAZY_ABOVE terms) arrive whole, as before. Larger ones arrive one
 * level at a time: the roots first, then the children of each id in `opened`; `search` runs on the server, and `ids`
 * looks up terms that are not loaded (selected chips) with their ancestors.
 */
export function useTermTree(papi: ProjectApi, pid: string, ds: string, tax: string | undefined, opts: { opened?: ReadonlySet<string>; search?: string; ids?: string[] } = {}): TermTreeState {
  const qc = useQueryClient()
  const key = termsKey(pid, ds, tax)
  const tapi = taxonomyApi(papi, ds, tax ?? '')
  const root = useQuery({ queryKey: [...key, 'root'], enabled: !!tax, queryFn: () => tapi.tree({ fullUpTo: LAZY_ABOVE }), staleTime: 10_000 })
  const partial = !!root.data?.partial
  const opened = partial ? [...(opts.opened ?? NONE)].sort() : []
  const levels = useQueries({ queries: opened.map((id) => ({ queryKey: [...key, 'level', id], queryFn: () => tapi.tree({ parent: id }), staleTime: 10_000 })) })
  const q = partial ? (opts.search ?? '').trim() : ''
  const search = useQuery({ queryKey: [...key, 'search', q], enabled: !!tax && q.length > 0, queryFn: () => tapi.tree({ q }), staleTime: 10_000, placeholderData: keepPreviousData })
  const ids = partial ? [...new Set((opts.ids ?? []).filter(Boolean))].sort() : []
  const lookup = useQuery({ queryKey: [...key, 'ids', ids.join(',')], enabled: !!tax && ids.length > 0, queryFn: () => tapi.tree({ ids: ids.join(',') }), staleTime: 10_000, placeholderData: keepPreviousData })
  const stamp = `${root.dataUpdatedAt}|${levels.map((l) => l.dataUpdatedAt).join(',')}|${opened.join(',')}`
  const data = useMemo((): TermTree | undefined => {
    if (!root.data || !root.data.partial) return root.data
    const kids = new Map<string, TermNode[]>()
    levels.forEach((l, i) => { if (l.data) kids.set(opened[i], l.data.terms) })
    const out: TermNode[] = []
    const seen = new Set<string>()
    const walk = (list: TermNode[]) => { for (const t of list) { if (seen.has(t.id)) continue; seen.add(t.id); out.push(t); const k = kids.get(t.id); if (k) walk(k) } }
    walk(root.data.terms)
    return { ...root.data, terms: out }
  }, [stamp]) // eslint-disable-line react-hooks/exhaustive-deps
  const byId = useMemo(() => {
    const m = new Map<string, TermNode>()
    for (const t of [...(lookup.data?.terms ?? []), ...(search.data?.terms ?? []), ...(data?.terms ?? [])]) m.set(t.id, t)
    return m
  }, [data, lookup.data, search.data])
  return {
    data, partial, isLoading: root.isLoading, error: root.error,
    refetch: () => qc.invalidateQueries({ queryKey: key }),
    loadingLevels: new Set(opened.filter((_, i) => levels[i]?.isLoading)),
    searchResult: q ? search.data?.terms : undefined, searching: !!q && search.isFetching, searchError: q ? search.error : null, lookingUp: ids.length > 0 && lookup.isFetching,
    byId,
  }
}

/** After any term change: the tree, document lists and open editors may all be stale. */
export function invalidateTerms(qc: QueryClient, pid: string, ds: string, _tax: string) {
  qc.invalidateQueries({ queryKey: ['docs', pid, ds] }) // includes every term tree (termsKey)
  qc.invalidateQueries({ queryKey: ['info', pid, ds] })
  qc.invalidateQueries({ queryKey: ['ref', pid, ds] })
}

export const termLabel = (t: Pick<TermNode, 'title' | 'id'> | undefined, locale: string) => (t ? display(t.title, locale) || t.id : '')

export interface TreeIndex {
  byId: Map<string, TermNode>
  children: Map<string | null, TermNode[]>
  /** Root-first titles of a term's ancestors. */
  crumbs: (id: string, locale: string) => string[]
  isLeaf: (id: string) => boolean
  /** The term and all its descendants. */
  subtree: (id: string) => Set<string>
}

/** `partial`: children may not be loaded, so leaves are the terms the server counts no children for. `known` resolves crumbs. */
export function indexTree(terms: TermNode[], opts: { partial?: boolean; known?: Map<string, TermNode> } = {}): TreeIndex {
  const byId = new Map(terms.map((t) => [t.id, t]))
  const children = new Map<string | null, TermNode[]>()
  for (const t of terms) {
    const key = t.depth === 0 ? null : t.parent
    const list = children.get(key)
    if (list) list.push(t)
    else children.set(key, [t])
  }
  const find = (id: string) => byId.get(id) ?? opts.known?.get(id)
  return {
    byId, children,
    crumbs: (id, locale) => (find(id)?.path ?? []).map((a) => termLabel(find(a), locale)),
    isLeaf: (id) => (opts.partial ? !(byId.get(id)?.children) : !(children.get(id)?.length)),
    subtree: (id) => {
      const out = new Set<string>()
      const walk = (x: string) => { if (out.has(x)) return; out.add(x); for (const c of children.get(x) ?? []) walk(c.id) }
      walk(id)
      return out
    },
  }
}

/** Download an export through the session (cookie auth), keeping the server's filename. */
export async function downloadExport(url: string, fallbackName: string) {
  const res = await fetch(url, { credentials: 'same-origin', headers: studioHeaders(url) })
  if (!res.ok) throw new Error(`Export failed (${res.status})`)
  await saveResponse(res, fallbackName)
}
