// 0.54 (P, TES-447, TES-448): the Studio side of saved database views (src/server/routes/saved-views.ts and views.ts) and the small
// page writes of the Notion-style sidebar and cells. Views add no write path: cells, cards and renames use the
// ordinary document actions, tree moves the tree routes (components/tree/api.ts).
import { useMemo } from 'react'
import { useInfiniteQuery, useQuery, type QueryClient } from '@tanstack/react-query'
import { api } from '@/lib/api'
import { savedViewsApi } from '@/lib/saved-views'
import type { ProjectCtxValue } from '@/lib/project'
import type { DocumentView, TypeDef, ViewHeader, ViewRows } from '@/lib/types'
import { baseId, isObj } from '@/lib/schema'
import { titleFieldOf } from '@/components/tree/api'

type P = Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi'>

import { defOf, sameDef, type LinkedDef, type ViewDef } from './model'
export { defOf, newViewId, sameDef, savedIdOf, type LinkedDef, type ViewDef } from './model'

// Under the desk's ['docs', pid, ds, type] prefix: saving a page in the editor refreshes its rows.
export const viewsKey = (pid: string, ds: string, type: string) => ['docs', pid, ds, type, 'views'] as const
export const rowsKey = (pid: string, ds: string, type: string) => ['docs', pid, ds, type, 'view-rows'] as const
/** TES-522: one view read by id (a linked view in a page, its panel); `id` left out: every one of the dataset. */
export const linkedViewKey = (pid: string, ds: string, id?: string) => (id === undefined ? ['docs', pid, ds, 'linked-view'] as const : ['docs', pid, ds, 'linked-view', id] as const)

export function viewsApi(p: P) {
  const base = `${p.papi.inst}/datasets/${encodeURIComponent(p.ds)}/views` // the rows of a view
  const saved = savedViewsApi<DocumentView>('documents', { scope: `project:${p.pid}`, dataset: p.ds }) // TES-517: /v1/views/documents
  return {
    list: (type: string) => saved.list({ type }),
    get: (id: string) => saved.get(id),
    /** The views of a type and (TES-522, 0.77) its database header, in one request. */
    listWithHeader: (type: string) => saved.listAll({ type }) as Promise<{ views: DocumentView[]; header?: ViewHeader }>,
    /** TES-522 (0.77): change the database header of a type (null removes a part; the other parts are kept). */
    setHeader: (type: string, patch: { cover?: string | null; description?: string | null }) =>
      api<{ type: string; header: ViewHeader; changed: boolean }>(`${base.replace(/\/views$/, '')}/types/${encodeURIComponent(type)}/header`, { method: 'PATCH', body: patch }),
    put: (id: string, body: ViewDef & { type: string; position?: number }, dryRun = false) =>
      saved.put(id, body, dryRun),
    remove: (id: string) => saved.remove(id),
    rows: (id: string, body: { cursor?: string | null; limit?: number; group?: unknown; lang?: string; view?: ViewDef & { type: string }; expand?: string[] | 'all'; collapse?: string[]; range?: ViewRange } & ListWhere) =>
      api<ViewRows>(`${base}/${encodeURIComponent(id)}/rows`, { body }),
  }
}

/** The views of a type (one request with its database header, which useDatabaseHeader reads from the same answer). */
export function useViews(p: P, type: string, enabled = true) {
  return useQuery({ queryKey: viewsKey(p.pid, p.ds, type), queryFn: () => viewsApi(p).listWithHeader(type), staleTime: 30_000, enabled, select: (r) => r.views })
}
/** TES-522 (0.77): the database header of a type: the same in every view. */
export function useDatabaseHeader(p: P, type: string, enabled = true) {
  return useQuery({ queryKey: viewsKey(p.pid, p.ds, type), queryFn: () => viewsApi(p).listWithHeader(type), staleTime: 30_000, enabled, select: (r): ViewHeader => r.header ?? {} })
}

export const ROWS_PAGE = 50

/**
 * C14: what a document list adds to a view's own filters (the rows route's `where`, `params` and `meta`): the search,
 * a structure pane's filter, the site, language, visibility and date filters, and the list's row badges.
 */
export interface ListWhere { where?: string; params?: Record<string, unknown>; meta?: Record<string, string>; /** TES-432: the search box's words (the server's search engine ranks the rows) */ search?: string
  /** TES-522: a linked view's page ("@page" in the filters) and its own filters and sort (the databaseView block's). */
  page?: string; linked?: LinkedDef }
/** TES-522: the days a calendar or timeline shows (inclusive), in a time zone. */
export interface ViewRange { from: string; to: string; tz?: string }

/**
 * The rows of a view, page by page. `draft` (an edited, unsaved definition) runs instead of the stored one; `group`
 * narrows a board to one column (null: "No value"). Nested views (Sub-pages): `toggled` maps page ids to expanded
 * (true) or collapsed (false) against the server's default; the previous rows stay on screen while a toggle loads.
 */
export function useViewRows(p: P, view: DocumentView | undefined, opts: { draft?: ViewDef; group?: { value: unknown }; lang?: string; enabled?: boolean; limit?: number; toggled?: Record<string, boolean>; list?: ListWhere; range?: ViewRange | null } = {}) {
  const type = view?.type ?? ''
  const draft = view && opts.draft && !sameDef(opts.draft, view) ? { ...defOf(opts.draft), type } : undefined
  const nested = (opts.draft ?? view)?.nested && (opts.draft ?? view)?.kind === 'table'
  const toggled = nested ? Object.entries(opts.toggled ?? {}) : []
  const expand = toggled.filter(([, v]) => v).map(([k]) => k).sort()
  const collapse = toggled.filter(([, v]) => !v).map(([k]) => k).sort()
  const tree = { ...(expand.length ? { expand } : {}), ...(collapse.length ? { collapse } : {}) }
  const list: ListWhere = { ...(opts.list?.where ? { where: opts.list.where, params: opts.list.params } : {}), ...(opts.list?.meta ? { meta: opts.list.meta } : {}), ...(opts.list?.search ? { search: opts.list.search } : {}),
    ...(opts.list?.page ? { page: opts.list.page } : {}), ...(opts.list?.linked ? { linked: opts.list.linked } : {}) } // TES-522
  const range = opts.range ?? null
  return useInfiniteQuery({
    queryKey: [...rowsKey(p.pid, p.ds, type), view?.id ?? '', draft ? JSON.stringify(draft) : '', opts.group ? JSON.stringify(opts.group.value ?? null) : '*', opts.lang ?? '', opts.limit ?? ROWS_PAGE, JSON.stringify(tree), JSON.stringify(list), JSON.stringify(range)],
    enabled: !!view && opts.enabled !== false,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => viewsApi(p).rows(view!.id, { cursor: pageParam, limit: opts.limit ?? ROWS_PAGE, ...(opts.group ? { group: opts.group.value ?? null } : {}), ...(opts.lang ? { lang: opts.lang } : {}), ...(draft ? { view: draft } : {}), ...tree, ...list, ...(range ? { range } : {}) }),
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 5_000,
    // Expanding or collapsing a row keeps the table on screen (no skeleton) until the new rows arrive.
    // C14: a new search or list filter keeps the rows on screen too (the list shows its own busy state).
    // TES-522: another month, week or zoom of a calendar or timeline keeps the previous one on screen while it loads.
    placeholderData: (prev, prevQ) => (prevQ?.queryKey[5] === (view?.id ?? '') && (nested || prevQ?.queryKey[11] !== JSON.stringify(list) || (!!range && prevQ?.queryKey[12] !== JSON.stringify(range))) ? prev : undefined),
    retry: (n, e) => n < 1 && !(e && typeof e === 'object' && 'status' in e && (e as { status: number }).status < 500),
  })
}

export const invalidateRows = (qc: QueryClient, pid: string, ds: string, type: string) => qc.invalidateQueries({ queryKey: rowsKey(pid, ds, type) })

// ---------------------------------------------------------------- writes (the ordinary document actions)

/** Set (or, for an empty value, unset) top-level fields of a page: one `edit` action, as the editor's autosave sends. */
export async function patchPage(p: P, id: string, set: Record<string, unknown>) {
  const s: Record<string, unknown> = {}
  const unset: string[] = []
  for (const [k, v] of Object.entries(set)) (v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length) ? unset.push(k) : (s[k] = v))
  const patch: Record<string, unknown> = {}
  if (Object.keys(s).length) patch.set = s
  if (unset.length) patch.unset = unset
  return p.papi.actions(p.ds, [{ actionType: 'sanity.action.document.edit', publishedId: baseId(id), patch }])
}

/** The page as the editor sees it (the draft when there is one), for cells that need the whole value. */
export async function readPage(p: P, id: string): Promise<Record<string, any> | null> {
  return p.papi.query<Record<string, any> | null>(p.ds, '*[_id == $id][0]', { id: baseId(id) }, 'drafts', 'studio.pages.cell')
}

/** Rename a page: its title field (a localized title keeps its other languages). */
export async function renamePage(p: P & { defaultLocale: string }, typeDef: TypeDef, id: string, title: string, locale?: string) {
  const tf = titleFieldOf(typeDef)
  if (!tf) return
  if (!tf.localized) return patchPage(p, id, { [tf.name]: title.trim() })
  const doc = await readPage(p, id)
  const cur = isObj(doc?.[tf.name]) ? { ...doc![tf.name] } : {}
  const lang = locale ?? p.defaultLocale
  if (title.trim()) cur[lang] = title.trim()
  else delete cur[lang]
  return patchPage(p, id, { [tf.name]: Object.keys(cur).length ? cur : undefined })
}

/** Duplicate a page (the server copies it as a new draft and keeps slugs unique); returns the new id. */
export async function duplicatePage(p: P, id: string): Promise<string> {
  const r = await p.papi.actions(p.ds, [{ actionType: 'separe.action.document.duplicate', publishedId: baseId(id) }])
  return baseId(r.results.find((x) => x.operation === 'create')?.id ?? r.results[0].id)
}

/** Page icons (the built-in `icon` field) of the given pages, one query for the ids not known yet. */
export function usePageIcons(p: P, typeDef: TypeDef | undefined, ids: string[], stamp?: number) {
  const on = !!typeDef?.editor?.icon
  const key = [...new Set(ids)].sort()
  const q = useQuery({
    queryKey: ['docs', p.pid, p.ds, typeDef?.name ?? '', 'page-icons', stamp ?? 0, key.join(',')],
    enabled: on && key.length > 0, staleTime: 30_000,
    queryFn: () => p.papi.query<{ _id: string; icon?: unknown }[]>(p.ds, '*[_id in $ids]{_id, icon}', { ids: key }, 'drafts', 'studio.pages.icons'),
    placeholderData: (prev) => prev,
  })
  return useMemo(() => {
    const map = new Map<string, string>()
    for (const d of q.data ?? []) if (typeof d.icon === 'string' && d.icon) map.set(baseId(d._id), d.icon)
    return map
  }, [q.data])
}
