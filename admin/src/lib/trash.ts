// 0.40 (TES-387): the Trash (deleted documents and media of a dataset). API in src/server/routes/trash.ts.
// TES-649: and the team's deleted things (comments, notes, discussions) with `kind` (src/content/team-trash.ts).
import { toast } from 'sonner'
import type { QueryClient } from '@tanstack/react-query'
import { api, describeError, rememberOwnTransaction } from './api'
import type { Doc } from './types'

export interface TrashItem {
  id: string
  type: string
  title: string | null
  kind: 'document' | 'asset'
  deletedAt: string
  /** null while revision retention is off (kept until someone empties it). */
  expiresAt: string | null
  deletedBy: { id: string; label: string }
  via: string | null
  transactionId: string
  published: boolean
  draft: boolean
  /** What Restore does for this person: published again, or a draft. */
  restoreAs: 'published' | 'draft'
}
export interface TrashList {
  keptDays: number | null
  items: TrashItem[]
  total: number
  page: number
  pageSize: number
  pages: number
  facets: { types: { type: string; count: number }[]; deletedBy: { id: string; label: string; count: number }[] }
}
export interface TrashDetail extends TrashItem {
  document: Doc | null
  versions: { published: Doc | null; draft: Doc | null }
  /** 0.43 (TES-389): child pages its deletion moved up; `back` = Restore moves it back under this page. */
  children?: { id: string; title: string | null; state: 'back' | 'moved' | 'missing' }[]
}
export interface TrashResult {
  id: string
  ok: boolean
  restoredAs?: 'published' | 'draft'
  transactionId?: string
  /** 0.43 (TES-389): a tree page's child pages: moved back, or left where they are now. */
  children?: { movedBack: string[]; skipped: { id: string; reason: 'moved' | 'missing' }[] }
  /** TES-620: published_version_not_restored (a draft restore left the published version in History), release_versions_not_restored. */
  warnings?: { code: string; message: string; hint?: string; details?: unknown }[]
  error?: { status: number; code: string; message: string; hint?: string; details?: unknown }
}

/** TES-620: what a restore that came back as a draft left behind (shown with the toast), or null. */
export function restoreWarning(r: TrashResult): string | null {
  const w = r.warnings?.find((x) => x.code === 'published_version_not_restored')
  return w ? `${w.message}. ${w.hint ?? ''}`.trim() : null
}
export interface TrashFilters { q?: string; type?: string; deletedBy?: string; from?: string }

/** TES-649: the team's kinds in the Trash, beside documents and media. */
export type TeamKind = 'comments' | 'notes' | 'discussions'
export interface TeamTrashItem {
  id: string
  kind: 'comment' | 'note' | 'discussion' | 'post'
  title: string
  on: { id: string; type?: string; title: string } | null
  author: string | null
  deletedAt: string
  deletedBy: string
  expiresAt: string | null
  can: { restore: boolean; purge: boolean }
}
export interface TeamTrashList { kind: TeamKind; items: TeamTrashItem[]; total: number; page: number; pageSize: number; pages: number }
export interface TeamResult { id: string; ok: boolean; error?: TrashResult['error'] }

/** The team's Trash routes (the same root as documents, with `kind`). */
export function teamTrashApi(pid: string, ds: string) {
  const base = `/p/${pid}/v1/trash/${encodeURIComponent(ds)}`
  return {
    list: (kind: TeamKind, f: { q?: string; page?: number; pageSize?: number; order?: string }) =>
      api<TeamTrashList>(base, { query: { kind, q: f.q || undefined, page: f.page, pageSize: f.pageSize, order: f.order }, tag: 'studio.trash.list' }),
    restore: (kind: TeamKind, id: string) => api<TeamResult>(`${base}/restore`, { body: { kind, id } }),
    restoreMany: (kind: TeamKind, ids: string[]) => api<{ results: TeamResult[] }>(`${base}/restore`, { body: { kind, ids } }),
    purge: (kind: TeamKind, id: string) => api<TeamResult>(`${base}/purge`, { body: { kind, id } }),
  }
}

export function trashApi(pid: string, ds: string) {
  const base = `/p/${pid}/v1/trash/${encodeURIComponent(ds)}`
  const own = <T extends { transactionId?: string; results?: { transactionId?: string }[] }>(r: T) => {
    rememberOwnTransaction(r.transactionId)
    for (const x of r.results ?? []) rememberOwnTransaction(x.transactionId)
    return r
  }
  return {
    list: (f: TrashFilters & { page?: number; pageSize?: number; sort?: string; order?: string }) =>
      api<TrashList>(base, { query: { q: f.q || undefined, type: f.type || undefined, deletedBy: f.deletedBy || undefined, from: f.from || undefined, page: f.page, pageSize: f.pageSize, sort: f.sort, order: f.order }, tag: 'studio.trash.list' }),
    item: (id: string) => api<TrashDetail>(`${base}/${encodeURIComponent(id)}`, { tag: 'studio.trash.item' }),
    restore: (id: string, as?: 'auto' | 'draft') => api<TrashResult>(`${base}/restore`, { body: { id, as } }).then(own),
    restoreMany: (ids: string[], as?: 'auto' | 'draft') => api<{ restored: number; failed: number; results: TrashResult[] }>(`${base}/restore`, { body: { ids, as } }).then(own),
    purge: (id: string) => api<TrashResult>(`${base}/purge`, { body: { id } }),
    purgeMany: (ids: string[]) => api<{ purged: number; failed: number; results: TrashResult[] }>(`${base}/purge`, { body: { ids } }),
  }
}

export const trashKey = (pid: string, ds: string) => ['trash', pid, ds] as const
/** A deleted media file's preview image (its public URLs stop working in the Trash); 404 when it has none. */
export const trashPreviewUrl = (pid: string, ds: string, id: string) => `/p/${pid}/v1/trash/${encodeURIComponent(ds)}/${encodeURIComponent(id)}/preview`

/**
 * "Moved to Trash" with Undo, after a document or an asset was deleted. Undo restores it as it was (published again
 * when it was published); `onRestored` refreshes the screen that deleted it.
 */
export function movedToTrash(o: { pid: string; ds: string; id: string; title?: string | null; qc?: QueryClient; onRestored?: () => void; what?: string }) {
  o.qc?.invalidateQueries({ queryKey: trashKey(o.pid, o.ds) })
  toast.success('Moved to Trash', {
    description: o.title || undefined,
    duration: 8000,
    action: {
      label: 'Undo',
      onClick: async () => {
        try {
          const r = await trashApi(o.pid, o.ds).restore(o.id)
          const left = restoreWarning(r)
          toast[left ? 'warning' : 'success'](r.restoredAs === 'draft' ? `${o.what ?? 'Document'} restored as a draft` : `${o.what ?? 'Document'} restored`, { description: left ?? (o.title || undefined), ...(left ? { duration: 12_000 } : {}) })
          o.qc?.invalidateQueries({ queryKey: trashKey(o.pid, o.ds) })
          o.onRestored?.()
        } catch (e) {
          const d = describeError(e)
          toast.error(d.title, { description: d.description })
        }
      },
    },
  })
}
