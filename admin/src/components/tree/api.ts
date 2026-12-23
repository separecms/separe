// 0.37 (K1, TES-375): page trees (document types with the `tree` option). The API client of /p/:pid/v1/tree/:dataset/:type,
// the query hooks shared by the desk tree view, the editor's breadcrumbs and child pages list and the tree picker, and
// small helpers. TES-411: trees over LAZY_ABOVE pages load one level at a time and search on the server (the taxonomy
// pattern). TES-412: a translatable tree type has one tree per language (`lang`).
import { useEffect, useMemo, useState } from 'react'
import { keepPreviousData, useQueries, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import type { ProjectApi } from '@/lib/api'
import type { TypeDef, WriteResult } from '@/lib/types'
import { isSiteScoped } from '@/lib/sites'
import { mediaRef, previewExprs } from '@/lib/preview'

export interface PageNode {
  id: string
  title: string
  parent: string | null
  order: number | null
  /** Absolute depth (0 = top level). */
  depth: number
  /** Ancestor ids, root first. */
  path: string[]
  /** Number of child pages. */
  children: number
  status?: 'draft' | 'changed' | 'published'
  /** Its parent is missing or unreadable: shown at the top level. */
  orphan?: true
  /** TES-410: outside the reference field's filter (cannot be picked). */
  selectable?: false
  /** Search answers: true on the matching pages (their ancestors come without it). */
  match?: true
  /** TES-412: the page's language and the languages its translation group has. */
  lang?: string
  translations?: string[]
}
export interface PageTreeData {
  type: { name: string; title: string; maxDepth: number | null; orderable: boolean; i18n?: 'document' }
  /** TES-412: the language of this tree (translatable tree types). */
  lang?: string
  /** All pages of the tree (also when only a level or a search came back). */
  count: number
  nodes: PageNode[]
  truncated: boolean
  /** Only one level or a search result came back (the tree is larger than fullUpTo). */
  partial?: boolean
  /** Level answers: the level's size and where the next part starts. */
  total?: number
  nextOffset?: number
}
export interface TreeQuery { /** TES-482: the templates' own tree */ templates?: 'true'; parent?: string; fullUpTo?: number; q?: string; ids?: string; limit?: number; offset?: number; lang?: string; site?: string; filter?: string; [param: `$${string}`]: string }
export interface StructureSyncResult {
  dryRun: boolean; from: string; to: string[]; changed: number; skipped: number; untranslated: number; truncated: boolean
  changes: { id: string; lang: string; source: string; parent?: { from: string | null; to: string | null }; order?: { from: number | null; to: number | null } }[]
  skips: { id: string; lang: string; source: string; code: string; parent: string; message: string }[]
  transactionIds: string[]
  validation: { id: string; valid: boolean; errors: { message: string }[] }[]
}

/** Above this many pages the Studio loads a page tree one level at a time and searches on the server (as taxonomies do). */
export const LAZY_ABOVE = 1000
/** Pages per level request (the server's maximum); longer levels load in parts of this size. */
export const LEVEL_LIMIT = 5000

// Under the desk's ['docs', pid, ds, type] prefix, so saving a page in the editor refreshes the tree, breadcrumbs and children.
export const pageTreeKey = (pid: string, ds: string, type: string) => ['docs', pid, ds, type, 'page-tree'] as readonly unknown[]

export function treeApi(papi: ProjectApi, ds: string, type: string) {
  const base = `${papi.base}/tree/${encodeURIComponent(ds)}/${encodeURIComponent(type)}`
  return {
    /** No query: the whole tree. { parent }: one level; { q } or { ids }: matches plus ancestors; { fullUpTo }: the whole tree up to that size, else the top level. */
    tree: (query?: TreeQuery) => api<PageTreeData>(base, query ? { query: query as Record<string, string | number> } : {}),
    move: (body: { id: string; parent?: string | null; before?: string; after?: string; index?: number }) => api<WriteResult & { order: string[] }>(`${base}/move`, { body }),
    remove: (body: { id: string; children?: 'reparent'; reviewException?: { reason: string } }) => api<WriteResult & { reparented: string[] }>(`${base}/delete`, { body }),
    syncStructure: (body: { from: string; to?: string[]; ids?: string[]; dryRun?: boolean }) => api<StructureSyncResult>(`${base}/sync-structure`, { body }),
  }
}

export interface PageIndex {
  byId: Map<string, PageNode>
  /** Child pages per parent id (null: the top level), in display order. */
  children: Map<string | null, PageNode[]>
}

/** The tree's nodes indexed by id and parent (orphans count as top level). */
export function indexPages(nodes: PageNode[]): PageIndex {
  const byId = new Map(nodes.map((n) => [n.id, n]))
  const children = new Map<string | null, PageNode[]>()
  for (const n of nodes) {
    const key = n.depth === 0 ? null : n.parent
    const list = children.get(key)
    if (list) list.push(n)
    else children.set(key, [n])
  }
  return { byId, children }
}

/** A reference field's filter as tree query parameters (filter + $params). */
export function filterQuery(filter: string | undefined, params: Record<string, unknown> | undefined): Partial<TreeQuery> {
  if (!filter) return {}
  const out: Record<string, string> = { filter }
  for (const [k, v] of Object.entries(params ?? {})) out[`$${k}`] = JSON.stringify(v)
  return out as Partial<TreeQuery>
}

export interface PageTreeState {
  /** The whole tree, or (partial) the loaded levels in display order. */
  data: PageTreeData | undefined
  partial: boolean
  isLoading: boolean
  error: unknown
  refetch: () => Promise<unknown>
  /** Ids whose child pages are loading (also when more of a long level loads; '' is the top level). */
  loadingLevels: Set<string>
  /** Partial trees with a search: the server's matches (match: true) plus their ancestors. */
  searchResult: PageNode[] | undefined
  searching: boolean
  /** Partial trees: the `ids` lookup is running. */
  lookingUp: boolean
  /** Every page known on the client: loaded levels, search results and looked-up ids. */
  byId: Map<string, PageNode>
  /** Long levels with more pages on the server: parent id ('' for the top level) → pages loaded and the level's size. */
  more: Map<string, { loaded: number; total: number }>
  /** Load the next LEVEL_LIMIT pages of a long level (parent id, '' for the top level). */
  loadMore: (level: string) => void
  /** Changes when the tree's content was read again (the first answer's time): caches of page data key on it. */
  stamp: number
}

const NONE: ReadonlySet<string> = new Set()

/**
 * The pages of a tree type (one language of a translatable one). Small trees (up to LAZY_ABOVE pages) arrive whole.
 * Larger ones arrive one level at a time: the top level first, then the child pages of each id in `opened`; a level
 * longer than LEVEL_LIMIT pages arrives in parts (`more`, `loadMore`). `search` runs on the server, and `ids` looks up
 * pages that are not loaded (the open page, selected chips) with their ancestors. `filter` (a reference field's GROQ
 * filter) marks the pages that cannot be picked. `site` (0.43): one site's pages of a site-scoped type.
 */
export function usePageNodes(p: { papi: ProjectApi; pid: string; ds: string }, type: string | undefined,
  opts: { lang?: string; site?: string | null; opened?: ReadonlySet<string>; search?: string; ids?: string[]; filter?: Partial<TreeQuery>; enabled?: boolean } = {}): PageTreeState {
  const qc = useQueryClient()
  const enabled = !!type && opts.enabled !== false
  const extra = { ...(opts.lang ? { lang: opts.lang } : {}), ...(opts.site ? { site: opts.site } : {}), ...(opts.filter ?? {}) } as Partial<TreeQuery>
  const key = [...pageTreeKey(p.pid, p.ds, type ?? ''), opts.lang ?? '', opts.site ?? '', opts.filter ? JSON.stringify(opts.filter) : '']
  const tapi = treeApi(p.papi, p.ds, type ?? '')
  // Extra parts loaded per long level ('' = the top level), reset when the tree changes (another language, site or type).
  const [parts, setParts] = useState<Record<string, number>>({})
  const keyStr = JSON.stringify(key)
  useEffect(() => setParts({}), [keyStr])
  const root = useQuery({ queryKey: [...key, 'root'], enabled, queryFn: () => tapi.tree({ fullUpTo: LAZY_ABOVE, limit: LEVEL_LIMIT, ...extra }), staleTime: 10_000 })
  const partial = !!root.data?.partial
  const opened = partial ? [...(opts.opened ?? NONE)].sort() : []
  // One query per part: the first part of each opened level, then the parts asked for with loadMore. The top level's
  // first part is the root answer; its further parts come with fullUpTo=0 (the top level) and an offset.
  const chunks: { level: string; offset: number }[] = []
  if (partial) for (let i = 1; i <= (parts[''] ?? 0); i++) chunks.push({ level: '', offset: i * LEVEL_LIMIT })
  for (const id of opened) for (let i = 0; i <= (parts[id] ?? 0); i++) chunks.push({ level: id, offset: i * LEVEL_LIMIT })
  const levels = useQueries({ queries: chunks.map((c) => ({
    queryKey: [...key, 'level', c.level, c.offset], enabled, staleTime: 10_000,
    queryFn: () => tapi.tree(c.level ? { parent: c.level, offset: c.offset, limit: LEVEL_LIMIT, ...extra } : { fullUpTo: 0, offset: c.offset, limit: LEVEL_LIMIT, ...extra }),
  })) })
  const q = partial ? (opts.search ?? '').trim() : ''
  const search = useQuery({ queryKey: [...key, 'search', q], enabled: enabled && q.length > 0, queryFn: () => tapi.tree({ q, limit: 200, ...extra }), staleTime: 10_000, placeholderData: keepPreviousData })
  const ids = partial ? [...new Set((opts.ids ?? []).filter(Boolean))].sort() : []
  const lookup = useQuery({ queryKey: [...key, 'ids', ids.join(',')], enabled: enabled && ids.length > 0, queryFn: () => tapi.tree({ ids: ids.join(','), ...extra }), staleTime: 10_000, placeholderData: keepPreviousData })
  const stamp = `${root.dataUpdatedAt}|${levels.map((l) => l.dataUpdatedAt).join(',')}|${chunks.map((c) => `${c.level}@${c.offset}`).join(',')}`
  const { data, more } = useMemo(() => {
    const more = new Map<string, { loaded: number; total: number }>()
    if (!root.data || !root.data.partial) return { data: root.data, more }
    // Each level's pages in offset order (parts arrive in order: chunks are built level by level, offsets ascending).
    const kids = new Map<string, PageNode[]>([['', [...root.data.nodes]]])
    const totals = new Map<string, number>([['', root.data.total ?? root.data.nodes.length]])
    levels.forEach((l, i) => {
      if (!l.data) return
      const c = chunks[i]
      kids.set(c.level, [...(kids.get(c.level) ?? []), ...l.data.nodes])
      if (l.data.total !== undefined) totals.set(c.level, l.data.total)
    })
    for (const [level, list] of kids) { const total = totals.get(level) ?? list.length; if (list.length < total) more.set(level, { loaded: list.length, total }) }
    const out: PageNode[] = []
    const seen = new Set<string>()
    const walk = (list: PageNode[]) => { for (const n of list) { if (seen.has(n.id)) continue; seen.add(n.id); out.push(n); const k = kids.get(n.id); if (k) walk(k) } }
    walk(kids.get('')!)
    return { data: { ...root.data, nodes: out }, more }
  }, [stamp]) // eslint-disable-line react-hooks/exhaustive-deps
  const byId = useMemo(() => {
    const m = new Map<string, PageNode>()
    for (const n of [...(lookup.data?.nodes ?? []), ...(search.data?.nodes ?? []), ...(data?.nodes ?? [])]) m.set(n.id, n)
    return m
  }, [data, lookup.data, search.data])
  return {
    data, partial, isLoading: root.isLoading, error: root.error ?? levels.find((l) => l.error)?.error ?? null,
    refetch: () => qc.invalidateQueries({ queryKey: pageTreeKey(p.pid, p.ds, type ?? '') }),
    loadingLevels: new Set(chunks.filter((_, i) => levels[i]?.isLoading).map((c) => c.level)),
    searchResult: q ? search.data?.nodes : undefined, searching: !!q && search.isFetching, lookingUp: ids.length > 0 && lookup.isFetching,
    byId, more, stamp: root.dataUpdatedAt,
    loadMore: (level) => setParts((cur) => ({ ...cur, [level]: (cur[level] ?? 0) + 1 })),
  }
}

/** The whole tree of a type, or for large trees the levels needed around `focus` (the open page): its ancestors and its children. */
export function usePageTree(p: { papi: ProjectApi; pid: string; ds: string; site?: string | null }, typeDef: TypeDef | undefined, opts: { lang?: string; focus?: string } = {}) {
  const type = typeDef?.tree ? typeDef.name : ''
  // 0.43: a site-scoped tree (the demo's pages) shows the selected site's pages, like the document lists.
  const site = treeSite(typeDef, p.site)
  // Large trees: the levels from the top down to the open page's children (its path comes with the id lookup).
  const [path, setPath] = useState<string[]>([])
  const opened = useMemo(() => new Set(opts.focus ? [...path, opts.focus] : []), [opts.focus, path])
  const q = usePageNodes(p, type, { lang: opts.lang, site, opened, ids: opts.focus ? [opts.focus] : [] })
  const found = opts.focus ? q.byId.get(opts.focus)?.path.join('/') : undefined
  useEffect(() => { if (found !== undefined && found !== path.join('/')) setPath(found ? found.split('/') : []) }, [found]) // eslint-disable-line react-hooks/exhaustive-deps
  const idx = useMemo(() => indexPages(q.data?.nodes ?? []), [q.data])
  return { ...q, idx }
}

/** 0.43: the site a site-scoped tree type shows (the Studio's selected site), else null. */
export const treeSite = (t: TypeDef | undefined, site: string | null | undefined): string | null => (isSiteScoped(t) ? site ?? null : null)

export const invalidatePageTree = (qc: QueryClient, pid: string, ds: string, type: string) => qc.invalidateQueries({ queryKey: pageTreeKey(pid, ds, type) })

/** The field a new page's title goes in (a string field: title, name, …) and whether it is localized. */
export function titleFieldOf(t: TypeDef): { name: string; localized: boolean } | null {
  const sel = t.preview?.select?.title?.trim()
  const named = (sel && /^[a-zA-Z_]\w*$/.test(sel) ? sel : sel?.match(/^separe::locale\(\s*([a-zA-Z_]\w*)/)?.[1]) ?? ['title', 'name', 'label', 'heading'].find((n) => t.fields.some((f) => f.name === n))
  const f = named ? t.fields.find((x) => x.name === named && x.type === 'string') : undefined
  return f ? { name: f.name, localized: !!f.localized } : null
}

/**
 * Attributes of a new page under `parent`, placed last among its siblings (`siblings`: the loaded child pages of the
 * parent). `lang`: the language of a translatable tree (the new page starts in that language's tree). `site` (0.43): a new
 * page of a site-scoped tree belongs to the selected site.
 */
export function newPageAttributes(t: TypeDef, siblings: PageNode[], parent: string | null, title: string, locale: string, lang?: string, site?: string | null): Record<string, unknown> {
  const tf = titleFieldOf(t)
  const last = siblings.reduce((m, s) => Math.max(m, s.order ?? 0), 0)
  return {
    ...(tf && title.trim() ? { [tf.name]: tf.localized ? { [locale]: title.trim() } : title.trim() } : {}),
    ...(parent ? { parent: { _type: 'reference', _ref: parent } } : {}),
    ...(t.tree?.orderable !== false ? { order: last + 10 } : {}),
    ...(t.i18n === 'document' && lang ? { _lang: lang } : {}),
    ...(site && isSiteScoped(t) ? { _sites: [site] } : {}),
  }
}

export type PageMedia = { ref?: string; url?: string } | null

/**
 * 0.43 (TES-413): the media of tree pages (the type's preview.select.media, else its featured image or first image
 * field, as in the other lists), read for the given ids as they appear and cached until the tree is read again
 * (`stamp`). `enabled` is false for types without media: their rows show no thumbnail.
 */
export function usePageMedia(p: { papi: ProjectApi; pid: string; ds: string }, typeDef: TypeDef | undefined, ids: string[], opts: { lang?: string; stamp?: number } = {}) {
  const expr = typeDef ? previewExprs(typeDef).media : undefined
  const [known, setKnown] = useState<Map<string, PageMedia>>(() => new Map())
  useEffect(() => setKnown(new Map()), [opts.stamp, expr, opts.lang, typeDef?.name])
  const missing = expr ? [...new Set(ids)].filter((id) => !known.has(id)).sort().slice(0, 1000) : []
  const q = useQuery({
    queryKey: ['docs', p.pid, p.ds, typeDef?.name, 'page-media', opts.lang ?? '', opts.stamp ?? 0, missing.join(',')],
    enabled: missing.length > 0, staleTime: 30_000,
    queryFn: async () => ({ ids: missing, rows: await p.papi.query<{ _id: string; media?: unknown }[]>(p.ds, `*[_id in $ids]{_id, "media": ${expr}}`, { ids: missing, lang: opts.lang ?? '' }, 'drafts', 'studio.tree.media') }),
  })
  useEffect(() => {
    if (!q.data) return
    setKnown((prev) => {
      const next = new Map(prev)
      const found = new Map((q.data.rows ?? []).map((r) => [r._id, mediaRef(r.media)]))
      for (const id of q.data.ids) next.set(id, found.get(id) ?? null)
      return next
    })
  }, [q.data])
  return { enabled: !!expr, media: known }
}
