// TES-482: the web between pages in the Studio. Mentions, internal links, relation chips, backlinks and inverse
// relations all read the documents they point to live (never a stored title), through the reader's own access:
//  - useLinkDocs: the icon, title, type, status and parent of a set of documents, one batched query per set of ids;
//  - useBacklinks: GET /data/backlinks/:dataset/:id, paged with its cursor;
//  - useLinksLive: keeps both fresh from the live stream (a rename shows on every chip that mentions the page);
//  - the Studio's document and block URLs (…/content/<type>/<id>?block=<key>), built and parsed here only.
import { useEffect, useMemo } from 'react'
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query'
import { api } from './api'
import { onLiveEvent } from './live'
import { useOptionalProject, useProject, type ProjectCtxValue } from './project'
import { display, titleSelectExpr } from './preview'
import { documentTypes } from './schema'

const base = (id: string) => id.replace(/^drafts\./, '')

// ---------------------------------------------------------------- URLs

/** The query parameter that names a block of the opened document (`?block=<_key>`). */
export const BLOCK_PARAM = 'block'
/** What a block `_key` looks like (src/schema/fields/types/mention.ts BLOCK_KEY). */
export const BLOCK_KEY = /^[A-Za-z0-9_-]{1,64}$/
const STUDIO_BASE = '/admin'

/** The in-app path of a document, at one of its blocks when `block` is given. */
export const docPath = (to: ProjectCtxValue['to'], type: string, id: string, block?: string | null): string =>
  to('content', type, base(id)) + (block && BLOCK_KEY.test(block) ? `?${BLOCK_PARAM}=${encodeURIComponent(block)}` : '')

/** The absolute Studio URL of a document (or one of its blocks), for the clipboard. */
export const docUrl = (to: ProjectCtxValue['to'], type: string, id: string, block?: string | null): string =>
  `${typeof window === 'undefined' ? '' : window.location.origin}${STUDIO_BASE}${docPath(to, type, id, block)}`

/**
 * A pasted Studio document URL of this project and dataset (`…/admin/p/<pid>/<ds>/content/<type>/<id>`, with an
 * optional `?block=<key>`), or null for anything else (another site, another project). `types`: the schema's document
 * types. The desk's structure paths (`…/content/<pane>/…/<id>`) end with the id too; they come back without a `type`
 * (the caller looks the document up before it links it).
 */
export function parseDocUrl(text: string, pid: string, ds: string, types: readonly string[], origin = typeof window === 'undefined' ? '' : window.location.origin): { type?: string; id: string; block?: string } | null {
  const t = text.trim()
  if (!t || /\s/.test(t)) return null
  let u: URL
  try { u = new URL(t, origin || 'http://studio.invalid') } catch { return null }
  if (/^https?:/i.test(t) && origin && u.origin !== origin) return null
  let segs: string[]
  try { segs = u.pathname.split('/').filter(Boolean).map(decodeURIComponent) } catch { return null }
  if (segs[0] === STUDIO_BASE.slice(1)) segs = segs.slice(1)
  if (segs.length < 6 || segs[0] !== 'p' || segs[1] !== pid || segs[2] !== ds || segs[3] !== 'content') return null
  const id = base(segs[segs.length - 1])
  if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]*$/.test(id)) return null
  const type = segs.length === 6 && types.includes(segs[4]) ? segs[4] : undefined
  const block = u.searchParams.get(BLOCK_PARAM)
  return { ...(type ? { type } : {}), id, ...(block && BLOCK_KEY.test(block) ? { block } : {}) }
}

// ---------------------------------------------------------------- linked documents

export type DocStatus = 'draft' | 'changed' | 'published'
export interface LinkDoc { id: string; type: string; title: string; icon: string | null; status: DocStatus; /** The parent page's title (page trees). */ parent?: string }

export const linksKey = (pid: string, ds: string) => ['links', pid, ds] as const
const docsKey = (pid: string, ds: string, ids: string[], lang: string) => [...linksKey(pid, ds), 'docs', ids.join(','), lang] as const
export const backlinksKey = (pid: string, ds: string, id: string) => [...linksKey(pid, ds), 'backlinks', base(id)] as const
/** TES-482 (N2): a rollup's or formula's value in the editor (under linksKey, so changes to related documents refresh it). */
export const computedKey = (pid: string, ds: string, id: string, field: string, rev: string, groq: string) => [...linksKey(pid, ds), 'computed', base(id), field, rev, groq] as const
export const inverseKey = (pid: string, ds: string, id: string, from?: { type: string; path: string }) => [...linksKey(pid, ds), 'inverse', base(id), ...(from ? [from.type, from.path] : [])] as const

/**
 * The projection of a page's parent title (page trees) in the raw perspective: the parent's draft when it has one,
 * else its published version. `title`: the title expression of the types involved.
 */
export const parentTitleProjection = (title: string) => `"up": coalesce(*[_id == "drafts." + ^.parent._ref][0]{"title": ${title}}, parent->{"title": ${title}})`

interface RawDoc { _id: string; _type: string; _updatedAt?: string; icon?: unknown; title?: unknown; up?: { title?: unknown } | null }

/** Both versions of each document (raw perspective) folded into one row: the draft's title and icon, and the status. */
export function foldVersions(rows: RawDoc[], locale: string): Map<string, LinkDoc> {
  const out = new Map<string, LinkDoc>()
  const seen = new Map<string, { draft?: RawDoc; published?: RawDoc }>()
  for (const r of rows) {
    if (!r || typeof r._id !== 'string' || r._id.startsWith('versions.')) continue // release versions are not what a link opens
    const id = base(r._id)
    const e = seen.get(id) ?? {}
    if (r._id.startsWith('drafts.')) e.draft = r
    else e.published = r
    seen.set(id, e)
  }
  for (const [id, e] of seen) {
    const d = e.draft ?? e.published!
    const parent = display(d.up?.title ?? e.published?.up?.title, locale)
    out.set(id, {
      id, type: d._type, title: display(d.title, locale) || 'Untitled', icon: typeof d.icon === 'string' && d.icon ? d.icon : null,
      status: e.draft && e.published ? 'changed' : e.draft ? 'draft' : 'published', ...(parent ? { parent } : {}),
    })
  }
  return out
}

/**
 * The documents behind a set of ids (mentions, internal links, relation chips): one query for all of them. A document
 * that is missing from the answer is deleted or not readable by this person; the caller shows "No access or deleted".
 */
export function useLinkDocs(ids: string[], locale?: string) {
  const p = useOptionalProject() // a Portable Text input outside a project (a plugin's settings form) links nothing
  const lang = locale ?? p?.defaultLocale ?? ''
  const key = useMemo(() => [...new Set(ids.filter((x) => typeof x === 'string' && x).map(base))].sort(), [ids.join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
  const q = useQuery({
    queryKey: docsKey(p?.pid ?? '', p?.ds ?? '', key, lang),
    enabled: !!p && key.length > 0, staleTime: 15_000,
    placeholderData: (prev) => prev, // a new mention keeps the other chips' titles on screen while the set reloads
    queryFn: async () => {
      if (!p) return EMPTY
      const types = documentTypes(p.schema)
      const title = titleSelectExpr(types)
      const tree = types.some((t) => t.tree)
      const rows = await p.papi.query<RawDoc[]>(p.ds, `*[_id in $ids]{_id, _type, icon, "title": ${title}${tree ? `, ${parentTitleProjection(title)}` : ''}}`,
        { ids: [...key, ...key.map((id) => `drafts.${id}`)], lang }, 'raw', 'studio.editor.links')
      return foldVersions(rows, lang)
    },
  })
  return { docs: q.data ?? EMPTY, loading: q.isLoading, settled: !q.isLoading && !q.isPlaceholderData, error: q.error }
}
const EMPTY = new Map<string, LinkDoc>()

// ---------------------------------------------------------------- backlinks

export interface BacklinkVia {
  kind: 'field' | 'mention' | 'link' | 'extra' | 'parent'
  field: string
  title?: string
  block?: string
  path?: string
  snippet?: string
  targetBlock?: string
}
export interface Backlink { id: string; type: string; title: string; icon: string | null; status: DocStatus; updatedAt: string; via: BacklinkVia[] }
export interface BacklinksPage { id: string; total: number; next: string | null; backlinks: Backlink[] }

export const BACKLINKS_PAGE = 50

/** Documents that link to `id` (reference fields, mentions, internal links, relation properties), newest first. */
export function useBacklinks(id: string, enabled = true) {
  const p = useProject()
  return useInfiniteQuery({
    queryKey: backlinksKey(p.pid, p.ds, id),
    enabled: enabled && !!id,
    initialPageParam: null as string | null,
    queryFn: ({ pageParam }) => api<BacklinksPage>(`${p.papi.base}/data/backlinks/${encodeURIComponent(p.ds)}/${encodeURIComponent(base(id))}`, {
      query: { perspective: 'drafts', limit: BACKLINKS_PAGE, cursor: pageParam ?? undefined }, tag: 'studio.editor.backlinks',
    }),
    getNextPageParam: (last) => last.next ?? undefined,
    staleTime: 15_000,
    retry: (n, e) => n < 1 && !(e && typeof e === 'object' && 'status' in e && (e as { status: number }).status < 500),
  })
}

/**
 * TES-820: how many documents link here, the same number in the header button, the document menu and the delete
 * dialog: the backlinks' total (documents, mentions and links in text included) once loaded, until then the referring
 * documents of the info with a draft and its published version counted once.
 */
export function useReferenceCount(id: string, ids: string[]): number {
  const q = useBacklinks(id)
  return q.data?.pages[0]?.total ?? new Set(ids.map((x) => base(x).replace(/^versions\.[^.]+\./, ''))).size
}

/** How a backlink points here, in a few words: the property's name, or the kind of link in the text. */
export function viaLabel(v: BacklinkVia): string {
  switch (v.kind) {
    case 'field': return v.title || v.field
    case 'extra': return v.title || v.field
    case 'mention': return 'Mention'
    case 'link': return 'Link'
    case 'parent': return 'Parent page'
  }
}

// ---------------------------------------------------------------- live

/**
 * Refresh linked documents, backlinks and inverse relations when documents change (this tab's own saves included).
 * Titles reload only when one of their documents changed; backlinks and inverse relations of a page reload when any
 * other document changed (typing in the open page does not reload its own backlinks).
 */
export function useLinksLive(pid: string, ds: string | undefined, enabled = true) {
  const qc = useQueryClient()
  useEffect(() => {
    if (!enabled || !ds) return
    return onLiveEvent((e) => {
      const changed = e.type === 'change' && e.scope !== 'dataset' ? new Set(e.documentIds.map(base)) : null
      qc.invalidateQueries({
        queryKey: linksKey(pid, ds),
        predicate: (q) => {
          if (!changed) return true
          const [, , , kind, arg] = q.queryKey as unknown[]
          if (kind === 'docs') return String(arg ?? '').split(',').some((id) => changed.has(id))
          return [...changed].some((id) => id !== arg)
        },
      })
    })
  }, [pid, ds, enabled, qc])
}
