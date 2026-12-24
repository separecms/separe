// TES-561: preview links: the Studio's client of /v1/projects/<project>/preview-links. A link shows a document's draft,
// a release or files of the media library to someone without an account, on a read-only page of the server. TES-888: who may make one is the
// project's Who can share (share: nobody, editors with preview:share, or project admins only).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import { useOptionalProject } from './project'

export type PreviewLinkStatus = 'active' | 'expiring' | 'expired' | 'revoked' | 'suspended'
export type PreviewTargetKind = 'document' | 'release' | 'files'
export interface PreviewTarget { kind: PreviewTargetKind; id: string; title?: string; type?: string | null
  /** Files (kind "files"): their ids, how many are private, and how many a browser cannot show. */
  files?: { ids: string[]; private: number; noPreview: number }
}

export interface PreviewLink {
  id: string
  dataset: string
  target: { kind: PreviewTargetKind; id: string; type: string | null; title: string }
  label: string
  status: PreviewLinkStatus
  createdBy: { id: string; userId: string | null; name: string }
  createdAt: string
  updatedAt: string
  expiresAt: string
  revokedAt: string | null
  revokedReason: string | null
  lastOpenedAt: string | null
  openCount: number
  files: { shared: number; count: number; private: number; ids?: string[] } | null
  allowDownload: boolean | null
  downloadCount: number | null
  url: string | null
  urlState: 'available' | 'not_stored' | 'not_yours'
}

/** TES-888: who may make preview links in the project. */
export type PreviewShare = 'nobody' | 'editors' | 'admins'
export const PREVIEW_SHARE: { value: PreviewShare; label: string; hint: string }[] = [
  { value: 'editors', label: 'Editors', hint: 'Everyone whose role shares previews: owners, admins, developers and editors, and custom roles with preview:share' },
  { value: 'admins', label: 'Project admins only', hint: 'Only project admins make links; the others still see and revoke the links of the project' },
  { value: 'nobody', label: 'Nobody', hint: 'No new links, and the links already made do not open until sharing is allowed again' },
]

export interface PreviewLinkSettingsView {
  settings: { share?: PreviewShare; defaultExpiryDays?: number; maxExpiryDays?: number; releases?: boolean; retentionDays?: number }
  effective: { share: PreviewShare; defaultExpiryDays: number; maxExpiryDays: number; releases: boolean; retentionDays: number }
  defaults: { share: PreviewShare; defaultExpiryDays: number; maxExpiryDays: number; releases: boolean; retentionDays: number }
  ranges: Record<'defaultExpiryDays' | 'maxExpiryDays' | 'retentionDays', [number, number]>
  limits: { perTarget: number; perProject: number; label: number; files: number }
  canCopy: boolean
  canManage: boolean
  /** TES-888: whether this person may make a link now (Who can share). */
  canShare: boolean
}

export interface PreviewLinkPage { links: PreviewLink[]; page: number; pageSize: number; total: number; pages: number; canCopy: boolean }
export type PreviewLinkSort = 'createdAt' | 'expiresAt' | 'lastOpenedAt' | 'openCount' | 'label' | 'target' | 'status'

export const PREVIEW_STATUS: Record<PreviewLinkStatus, { label: string; dot: string; hint: string }> = {
  active: { label: 'Active', dot: 'bg-emerald-500', hint: 'The link opens' },
  expiring: { label: 'Expires soon', dot: 'bg-amber-500', hint: 'The link stops within 24 hours' },
  expired: { label: 'Expired', dot: 'bg-muted-foreground/50', hint: 'The link no longer opens; extend it to use it again' },
  revoked: { label: 'Revoked', dot: 'bg-destructive', hint: 'The link was turned off for good' },
  suspended: { label: 'Creator lost access', dot: 'bg-amber-500', hint: 'The person who made the link no longer reads this content, so the link does not open' },
}
export const PREVIEW_STATUSES = Object.keys(PREVIEW_STATUS) as PreviewLinkStatus[]

const DAY = 86_400_000
/** The expiry choices of the dialogs: the usual lengths within the project's maximum, the default among them. */
export function expiryPresets(s: { defaultExpiryDays: number; maxExpiryDays: number }): number[] {
  return [...new Set([1, 3, 7, 14, 30, 90, s.defaultExpiryDays, s.maxExpiryDays])].filter((d) => d <= s.maxExpiryDays).sort((a, b) => a - b)
}
export const daysLabel = (d: number) => (d === 1 ? '1 day' : `${d} days`)
const pad = (n: number) => String(n).padStart(2, '0')
/** YYYY-MM-DD of a local day, `days` from today. */
export function localDay(days: number, now = Date.now()): string {
  const d = new Date(now + days * DAY)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}
/** The end of a local day as the link's expiry, never past the project's maximum. */
export function endOfLocalDay(day: string, maxExpiryDays: number, now = Date.now()): string {
  const [y, m, d] = day.split('-').map(Number)
  const end = new Date(y, m - 1, d, 23, 59, 0).getTime()
  return new Date(Math.min(end, now + maxExpiryDays * DAY - 60_000)).toISOString()
}

export function previewLinksApi(pid: string) {
  const base = `/v1/projects/${encodeURIComponent(pid)}/preview-links`
  return {
    key: (...rest: unknown[]) => ['preview-links', pid, ...rest],
    list: (query: { dataset?: string; document?: string; release?: string; file?: string; status?: string; q?: string; sort?: PreviewLinkSort; order?: 'asc' | 'desc'; page?: number; pageSize?: number }) => api<PreviewLinkPage>(base, { query }),
    create: (body: { dataset: string; document?: string; release?: string; files?: string[]; allowDownload?: boolean; label?: string; expiresInDays?: number; expiresAt?: string }) => api<{ link: PreviewLink; url: string; shownOnce: boolean }>(base, { method: 'POST', body }),
    update: (id: string, body: { label?: string; expiresInDays?: number; expiresAt?: string; allowDownload?: boolean }) => api<{ link: PreviewLink }>(`${base}/${encodeURIComponent(id)}`, { method: 'PATCH', body }),
    revoke: (ids: string[]) => api<{ revoked: number; links: PreviewLink[] }>(`${base}/revoke`, { method: 'POST', body: { ids } }),
    settings: () => api<PreviewLinkSettingsView>(`${base}/settings`),
    saveSettings: (body: Record<string, unknown>) => api<PreviewLinkSettingsView>(`${base}/settings`, { method: 'PATCH', body }),
  }
}

/**
 * TES-888: the project's preview-link settings for the Share dialog: whether this person may make a link (Who can share)
 * and the expiry choices. Loaded only for people with preview:share; undefined while loading or without it.
 */
export function usePreviewSharing(enabled = true) {
  const p = useOptionalProject()
  const on = !!p && p.can('preview:share') && enabled
  const papi = previewLinksApi(p?.pid ?? '')
  return useQuery({ queryKey: papi.key('settings'), queryFn: papi.settings, enabled: on, staleTime: 30_000 })
}
