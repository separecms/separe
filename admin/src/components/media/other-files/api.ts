// TES-587: Media › Other files, the client. Types of /v1/projects/:pid/files (src/files/service.ts), the filters in the
// URL (prefixed `of.` so they never mix with the library's), TanStack Query hooks and the actions.
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { api, getCsrf, studioHeaders } from '@/lib/api'
import { useProject } from '@/lib/project'
import { saveResponse } from '@/lib/download'
import type { AssetKind } from '@separecms/media-kinds'

export type FileState = 'live' | 'trashed' | 'history' | 'pending' | 'unused'
export interface FileUse { kind: 'comment' | 'submission' | 'document' | 'release' | 'history' | 'discussion' | 'other'; id: string; label: string | null; documentId?: string; documentType?: string; commentId?: string; trashed?: boolean; studioUrl: string | null }
export interface OtherFile {
  id: string; source: string; sourceLabel: string; dataset: string; name: string; mimeType: string; kind: AssetKind; size: number
  width?: number; height?: number; pages?: number; createdAt: string; state: FileState; private: boolean
  uploadedBy: { kind: 'user' | 'token' | 'visitor' | 'system'; id: string | null; name: string } | null
  usedIn: FileUse[]; url: string; thumbUrl?: string; downloadUrl: string; expiresAt: string
  can: { delete: boolean; copyToLibrary: boolean }
}
export interface FileSourceInfo { id: string; label: string; description: string; deleteRule: string | null; delete: boolean; count?: number; plugin?: string }
export interface FileListPage {
  files: OtherFile[]; page: number; pageSize: number; total: number; pages: number; sort: string; order: 'asc' | 'desc'; bytes: number
  sources: FileSourceInfo[]
  facets: { kind: { id: AssetKind; count: number }[]; state: { id: FileState; count: number }[]; uploaders: { id: string; kind: string; name: string; count: number }[]; datasets: string[] }
}
export interface DeleteResult { dryRun: boolean; deleted: { id: string; name: string; size: number; source: string }[]; skipped: { id: string; code: string; reason: string }[]; bytes: number }
export interface Orphan { key: string; group: 'comments' | 'private'; size: number; modifiedAt: string | null }
export interface OrphanState {
  status: 'never' | 'queued' | 'running' | 'done' | 'failed' | 'unsupported'; requestedAt: string | null; startedAt: string | null; finishedAt: string | null; error: string | null
  report: { scannedAt: string; blobs: number; bytes: number; orphans: Orphan[]; orphanCount: number; orphanBytes: number; kept: { recent: number; unknownAge: number; unknownName: number; inTrash: number; elsewhere?: number }; minAgeHours: number } | null
}
export interface SourceUsage { total: number; bySource: { id: string; label: string; bytes: number }[] }

export const STATE_LABELS: Record<FileState, string> = { live: 'In use', trashed: 'In the Trash', history: 'In history', pending: 'Not sent', unused: 'Not used' }
export const STATE_HINTS: Record<FileState, string> = {
  live: 'Used by a comment, a submission or a document',
  trashed: 'Used only by something in a Trash',
  history: 'Only earlier versions use it: the history, a published release or an AI run\'s undo',
  pending: 'Uploaded to a comment that was never sent; removed after a day',
  unused: 'Nothing uses it',
}

// ---------------------------------------------------------------- filters in the URL
export type SizeBucket = '' | 'small' | 'medium' | 'large'
export const SIZE_BUCKETS: { value: Exclude<SizeBucket, ''>; label: string; min?: number; max?: number }[] = [
  { value: 'small', label: 'Under 1 MB', max: 1024 * 1024 - 1 },
  { value: 'medium', label: '1–10 MB', min: 1024 * 1024, max: 10 * 1024 * 1024 },
  { value: 'large', label: 'Over 10 MB', min: 10 * 1024 * 1024 + 1 },
]
export interface OtherFilters {
  source: string[]; kind: AssetKind[]; state: FileState[]; uploader: string[]
  /** "Files of this person": a user id or an email address. */
  person: string
  date: '' | 'today' | '7d' | '30d' | 'year' | 'custom'; from: string; to: string
  size: SizeBucket; q: string
}
export const NO_OTHER_FILTERS: OtherFilters = { source: [], kind: [], state: [], uploader: [], person: '', date: '', from: '', to: '', size: '', q: '' }
const K = 'of.'
const list = (p: URLSearchParams, k: string) => (p.get(K + k) ?? '').split(',').map((x) => x.trim()).filter(Boolean)
export function otherFiltersFrom(p: URLSearchParams): OtherFilters {
  const date = p.get(`${K}date`) ?? ''
  const size = p.get(`${K}size`) ?? ''
  return {
    source: list(p, 'source'), kind: list(p, 'kind') as AssetKind[], state: list(p, 'state') as FileState[], uploader: list(p, 'by'), person: p.get(`${K}person`) ?? '',
    date: (['today', '7d', '30d', 'year', 'custom'].includes(date) ? date : '') as OtherFilters['date'], from: p.get(`${K}from`) ?? '', to: p.get(`${K}to`) ?? '',
    size: (['small', 'medium', 'large'].includes(size) ? size : '') as SizeBucket, q: p.get(`${K}q`) ?? '',
  }
}
export function otherFiltersTo(f: OtherFilters, base: URLSearchParams): URLSearchParams {
  const p = new URLSearchParams(base)
  const set = (k: string, v: string) => { if (v) p.set(K + k, v); else p.delete(K + k) }
  set('source', f.source.join(',')); set('kind', f.kind.join(',')); set('state', f.state.join(',')); set('by', f.uploader.join(',')); set('person', f.person)
  set('date', f.date); set('from', f.date === 'custom' ? f.from : ''); set('to', f.date === 'custom' ? f.to : ''); set('size', f.size); set('q', f.q)
  p.delete(`${K}page`)
  return p
}
export const activeOtherFilters = (f: OtherFilters) => f.source.length + f.kind.length + f.state.length + f.uploader.length + (f.person ? 1 : 0) + (f.date ? 1 : 0) + (f.size ? 1 : 0) + (f.q ? 1 : 0)

const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
function dateQuery(f: OtherFilters): { from?: string; to?: string } {
  const now = new Date()
  const days = (n: number) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() - n))
  if (f.date === 'today') return { from: days(0) }
  if (f.date === '7d') return { from: days(6) }
  if (f.date === '30d') return { from: days(29) }
  if (f.date === 'year') return { from: `${now.getFullYear()}-01-01` }
  if (f.date === 'custom') return { from: f.from || undefined, to: f.to || undefined }
  return {}
}
export function otherQuery(f: OtherFilters, dataset: string, paging: { page: number; pageSize: number; sort?: string; order: string }) {
  const size = SIZE_BUCKETS.find((b) => b.value === f.size)
  return {
    dataset, source: f.source.join(',') || undefined, kind: f.kind.join(',') || undefined, state: f.state.join(',') || undefined, uploader: f.uploader.join(',') || undefined,
    person: f.person || undefined, q: f.q || undefined, ...dateQuery(f), minSize: size?.min, maxSize: size?.max, ...paging,
  }
}

// ---------------------------------------------------------------- hooks
export const fk = {
  all: (pid: string) => ['other-files', pid] as const,
  list: (pid: string, q: unknown) => ['other-files', pid, 'list', q] as const,
  file: (pid: string, id: string) => ['other-files', pid, 'file', id] as const,
  usage: (pid: string) => ['other-files', pid, 'usage'] as const,
  orphans: (pid: string) => ['other-files', pid, 'orphans'] as const,
}
const base = (pid: string) => `/v1/projects/${encodeURIComponent(pid)}/files`

export function useOtherFiles(query: Record<string, unknown>, enabled = true) {
  const p = useProject()
  return useQuery({ queryKey: fk.list(p.pid, query), queryFn: () => api<FileListPage>(base(p.pid), { query, tag: 'studio.media.files' }), enabled, placeholderData: (prev) => prev })
}
export function useOtherFile(id: string | null) {
  const p = useProject()
  return useQuery({ queryKey: fk.file(p.pid, id ?? ''), queryFn: () => api<{ file: OtherFile }>(`${base(p.pid)}/${encodeURIComponent(id!)}`).then((r) => r.file), enabled: !!id })
}
export function useSourceUsage(enabled = true) {
  const p = useProject()
  return useQuery({ queryKey: fk.usage(p.pid), queryFn: () => api<SourceUsage>(`${base(p.pid)}/usage`), enabled })
}
export function useOrphans(enabled = true) {
  const p = useProject()
  return useQuery({
    queryKey: fk.orphans(p.pid), queryFn: () => api<OrphanState>(`${base(p.pid)}/orphans`), enabled,
    refetchInterval: (q) => (q.state.data?.status === 'queued' || q.state.data?.status === 'running' ? 2000 : false),
  })
}
export function useInvalidateOtherFiles() {
  const p = useProject()
  const qc = useQueryClient()
  return () => qc.invalidateQueries({ queryKey: fk.all(p.pid) })
}

export const filesApi = (pid: string) => ({
  delete: (ids: string[], dryRun = false) => api<DeleteResult>(`${base(pid)}/delete`, { body: { ids, ...(dryRun ? { dryRun: true } : {}) } }),
  copy: (body: { id: string; folder?: string; altText?: string; title?: string; visibility: 'private' | 'library' }) => api<{ asset: { _id: string; private?: boolean }; deduplicated: boolean; visibility: string }>(`${base(pid)}/copy-to-library`, { body }),
  scan: () => api<OrphanState>(`${base(pid)}/orphans/scan`, { method: 'POST' }),
  cleanup: (dryRun: boolean) => api<{ dryRun: boolean; deleted: Orphan[]; bytes: number; kept: { key: string; reason: string }[] }>(`${base(pid)}/orphans/cleanup`, { body: dryRun ? { dryRun: true } : {} }),
  async zip(ids: string[]) {
    const res = await fetch(`${base(pid)}/zip`, { method: 'POST', credentials: 'same-origin', headers: { 'content-type': 'application/json', 'x-csrf-token': getCsrf(), ...studioHeaders('', 'studio.media.files.zip') }, body: JSON.stringify({ ids }) })
    if (!res.ok) {
      const e = await res.json().catch(() => null)
      throw new Error(e?.error?.message ?? `Download failed (${res.status})`)
    }
    await saveResponse(res, 'other-files.zip')
  },
})
