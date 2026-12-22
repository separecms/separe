// Structure: wire types (mirrors src/structure/types.ts), queries and the document-list hook for structure panes.
import { keepPreviousData, useQuery, type QueryClient } from '@tanstack/react-query'
import type { ProjectCtxValue } from '@/lib/project'
import { api } from '@/lib/api'

export type BadgeTone = 'default' | 'accent' | 'success' | 'warning' | 'danger'
export type BadgeDef = 'count' | { query?: string; filter?: string; from?: string | string[]; params?: Record<string, unknown>; tone?: BadgeTone }
export interface OrderingTerm { field: string; direction?: 'asc' | 'desc' }
export type ItemKind = 'group' | 'type' | 'list' | 'document' | 'dynamic' | 'divider' | 'link' | 'tool' | 'documentTypes'
/** A structure item as stored (loosely typed: the editor edits partial items). */
export interface StructureItem {
  kind: ItemKind
  id?: string
  title?: string
  icon?: string
  description?: string
  badge?: BadgeDef
  roles?: string[]
  hiddenFor?: string[]
  sites?: string[]
  children?: StructureItem[]
  type?: string
  types?: string[]
  filter?: string
  params?: Record<string, unknown>
  ordering?: OrderingTerm[]
  initialValues?: Record<string, unknown>
  documentId?: string
  source?: { query?: string; params?: Record<string, unknown>; taxonomy?: string; sites?: true; distinct?: { type: string; field: string; titleField?: string } }
  child?: StructureItem
  display?: 'inline' | 'folder'
  limit?: number
  url?: string
  plugin?: string
  tool?: string
  exclude?: string[]
}
export interface Structure { title?: string; items: StructureItem[] }
/** TES-343: `code` "unknown_type" (with `type`) marks an item whose document type the schema lacks; `hint` is the next step. */
export interface StructureIssue { path: string; message: string; level?: 'error' | 'warning'; code?: string; type?: string; hint?: string }
/** How a version was written: "code" (schema deploy), "live" (Studio or API on a live schema), "system" (repair reset), "file" (separe.structure.json). */
export type StructureWriteVia = 'code' | 'live' | 'system'
export interface StructureState {
  source: 'custom' | 'default'; version: number; structure: Structure; custom: Structure | null; updatedAt: string | null; updatedBy: string | null
  /** A member's name or email, a token's label or the file; null before the first write. */
  updatedByLabel?: string | null
  updatedVia?: StructureWriteVia | null
}
/** Inspect mode: the document types a Structure reaches (with the item paths) and the ones it does not. */
export interface StructureCoverage {
  documentTypes: number
  reached: { type: string; paths: string[] }[]
  unreached: { type: string; title?: string; singleton: boolean; form: boolean }[]
}
export interface StructureSaveResult { saved: boolean; dryRun: boolean; version: number; source: 'custom' | 'default'; structure: Structure; warnings: StructureIssue[]; problems?: StructureIssue[] }

export interface ResolvedBadge { count: number; tone: BadgeTone }
export interface ResolvedItem {
  id: string
  kind: Exclude<ItemKind, 'documentTypes'>
  title: string
  icon?: string
  description?: string
  badge?: ResolvedBadge
  opens: 'list' | 'documents' | 'document' | 'link' | 'tool' | null
  type?: string
  documentId?: string
  url?: string
  plugin?: string
  tool?: string
  dynamic?: string
  section?: string
  /** 0.54: shows only private documents (a private type, or a list or group of private types only): the lock. */
  private?: true
  /** Inspect mode: the JSON path of the item that produced the row (`items[2].children[0]`, `….child` for generated rows). */
  source?: string
}
export interface DocumentListSpec { types: string[]; filter: string | null; params: Record<string, unknown>; ordering: OrderingTerm[]; initialValues: Record<string, unknown>; /** WS-C site-scoped types to narrow to $site */ siteTypes: string[] }
export type ResolvedPane =
  | { kind: 'list'; path: string; id: string; title: string; icon?: string; items: ResolvedItem[]; /** The document types the list reaches at any depth (TES-883). */ types: string[] }
  | { kind: 'documents'; path: string; id: string; title: string; icon?: string; list: DocumentListSpec }
  | { kind: 'document'; path: string; id: string; title: string; icon?: string; type: string; documentId: string }
export interface ResolveResult { source: 'custom' | 'default'; version: number; panes: ResolvedPane[]; rest: string[]; notFound?: string; redirect?: string; warnings?: StructureIssue[]; /** inspect mode */ coverage?: StructureCoverage }

type P = Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi'>

export const structureKeys = {
  all: (pid: string) => ['structure', pid] as const,
  state: (pid: string) => ['structure', pid, 'state'] as const,
  problems: (pid: string) => ['structure', pid, 'problems'] as const,
  resolve: (pid: string, ds: string, path: string, site?: string) => ['structure', pid, ds, 'resolve', path, site ?? ''] as const,
}

/** Resolve desk panes for a path (dynamic items and badges are computed server-side). */
export function useStructureResolve(p: P, path: string[], opts: { site?: string; enabled?: boolean } = {}) {
  const key = path.map(encodeURIComponent).join('/')
  return useQuery({
    queryKey: structureKeys.resolve(p.pid, p.ds, key, opts.site),
    queryFn: () => fetchResolve(p, key, opts.site),
    placeholderData: keepPreviousData,
    enabled: opts.enabled !== false,
    staleTime: 10_000,
    refetchInterval: 60_000,
  })
}
export function fetchResolve(p: P, encodedPath: string, site?: string) {
  const qs = new URLSearchParams({ path: encodedPath })
  if (site) qs.set('site', site)
  return api<ResolveResult>(`${p.papi.base}/structure/${p.ds}/resolve?${qs}`)
}

/** TES-343: problems of the stored Structure (items pointing at missing document types and other errors). */
export const useStructureProblems = (p: Pick<ProjectCtxValue, 'pid' | 'papi'>, enabled = true) =>
  useQuery({ queryKey: structureKeys.problems(p.pid), queryFn: () => p.papi.get<{ problems: StructureIssue[]; owner: 'code' | 'live' }>('/structure/problems'), enabled, staleTime: 30_000 })

export const useStructureState = (p: Pick<ProjectCtxValue, 'pid' | 'papi'>, enabled = true) =>
  useQuery({ queryKey: structureKeys.state(p.pid), queryFn: () => p.papi.get<StructureState>('/structure'), enabled, staleTime: 30_000 })

/** Refresh desk lists and badge counts after a write (called by the editor and the document list). */
export function invalidateDesk(qc: QueryClient, pid: string, ds: string) {
  qc.invalidateQueries({ queryKey: ['docs', pid, ds, '__multi'] })
  qc.invalidateQueries({ queryKey: ['structure', pid, ds] })
}

/** Type of a document by id (for multi-type lists, where the URL only carries the id). */
export function useDocType(p: P, id: string | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['doctype', p.pid, p.ds, id],
    enabled: enabled && !!id,
    staleTime: Infinity,
    queryFn: () => p.papi.query<string | null>(p.ds, '*[_id in [$id, "drafts." + $id]][0]._type', { id }, 'raw'),
  })
}
