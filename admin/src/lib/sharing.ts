// TES-556: restricted documents (shared with chosen people), the Studio's client of /p/<project>/v1/access/<dataset>.
// Agents use get_document_access, share_document and unshare_document; the rules are the server's (src/sharing/).
import { useQuery } from '@tanstack/react-query'
import { api } from './api'

export type AccessLevel = 'view' | 'comment' | 'edit' | 'full'
export const ACCESS_LEVELS: AccessLevel[] = ['view', 'comment', 'edit', 'full']
export const LEVEL_LABEL: Record<AccessLevel, string> = { view: 'Can view', comment: 'Can comment', edit: 'Can edit', full: 'Full access' }
export const LEVEL_HINT: Record<AccessLevel, string> = {
  view: 'Reads the document and its comments',
  comment: 'Reads it and writes comments',
  edit: 'Changes its content',
  full: 'Also changes who has access',
}

export interface AccessPerson { userId: string; name: string; email?: string; level: AccessLevel }
export interface DocumentAccess {
  id: string
  type: string
  restricted: boolean
  own: boolean
  inheritedFrom: string | null
  people: AccessPerson[]
  level: AccessLevel | null
  admins: string
  canManage: boolean
  canRestrict: boolean
  unavailable?: string
}
export interface RestrictedList { dataset: string; documents: { id: string; type: string; own: boolean; inheritedFrom: string | null; level: AccessLevel }[] }
export interface AccessChange { restricted?: boolean; add?: { user: string; level: AccessLevel }[]; remove?: string[]; dryRun?: boolean }

const enc = encodeURIComponent

export function sharingApi(pid: string, ds: string) {
  const base = `/p/${enc(pid)}/v1/access/${enc(ds)}`
  return {
    key: (...rest: unknown[]) => ['document-access', pid, ds, ...rest],
    list: () => api<RestrictedList>(base),
    get: (id: string) => api<DocumentAccess>(`${base}/${enc(id)}`),
    people: (id: string, q: string) => api<{ people: { id: string; name: string; email?: string }[] }>(`${base}/${enc(id)}/people`, { query: { q } }).then((r) => r.people),
    update: (id: string, body: AccessChange) => api<DocumentAccess & { dryRun: boolean; changed: boolean }>(`${base}/${enc(id)}`, { method: 'PATCH', body }),
  }
}

/** The restricted documents of a dataset the caller opens (base id → how), for the lists' badges. */
export function useRestrictedIds(pid: string, ds: string): Map<string, RestrictedList['documents'][number]> {
  const s = sharingApi(pid, ds)
  const q = useQuery({ queryKey: s.key('list'), queryFn: s.list, staleTime: 30_000 })
  return new Map((q.data?.documents ?? []).map((d) => [d.id, d]))
}
