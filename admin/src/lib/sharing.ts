// TES-556: restricted documents (shared with chosen people), the Studio's client of /p/<project>/v1/access/<dataset>.
// TES-852: and locked documents (everyone reads them, only the people on the list with edit or full change them).
// Agents use get_document_access, share_document and unshare_document; the rules are the server's (src/sharing/).
import { useMemo } from 'react'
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

/** TES-852: what everyone not on the list may do. */
export type GeneralAccess = 'restricted' | 'view' | 'comment'
export const GENERAL_ACCESS: GeneralAccess[] = ['restricted', 'view', 'comment']
export const GENERAL_LABEL: Record<GeneralAccess, string> = { restricted: 'Restricted', view: 'Can view', comment: 'Can comment' }
export const GENERAL_HINT: Record<GeneralAccess, string> = {
  restricted: 'Only the people above and project admins can open it.',
  view: 'Everyone in the project can open it; only the people above with Can edit or Full access change it.',
  comment: 'Everyone in the project can open it and comment; only the people above with Can edit or Full access change it.',
}

export interface AccessPerson { userId: string; name: string; email?: string; level: AccessLevel }
export interface DocumentAccess {
  id: string
  type: string
  restricted: boolean
  /** TES-852: everyone reads it, only the list (edit, full) and project admins change it. */
  locked: boolean
  generalAccess: GeneralAccess | null
  own: boolean
  inheritedFrom: string | null
  people: AccessPerson[]
  level: AccessLevel | null
  /** Your level lets you change it (your role decides the rest). */
  canEdit: boolean
  admins: string
  canManage: boolean
  canRestrict: boolean
  canLock: boolean
  unavailable?: string
  /** Why it cannot be restricted (it can still be locked). */
  restrictUnavailable?: string
}
export interface ListedDocument { id: string; type: string; own: boolean; inheritedFrom: string | null; level: AccessLevel; restricted: boolean; locked: boolean; generalAccess: GeneralAccess; canEdit: boolean }
export interface RestrictedList { dataset: string; documents: ListedDocument[] }
export interface AccessChange { restricted?: boolean; generalAccess?: GeneralAccess; add?: { user: string; level: AccessLevel }[]; remove?: string[]; dryRun?: boolean }
/** TES-852: who edits a document again when it is unlocked. */
export interface EditBack { count: number; names: string[] }

const enc = encodeURIComponent

export function sharingApi(pid: string, ds: string) {
  const base = `/p/${enc(pid)}/v1/access/${enc(ds)}`
  return {
    key: (...rest: unknown[]) => ['document-access', pid, ds, ...rest],
    list: () => api<RestrictedList>(base),
    get: (id: string) => api<DocumentAccess>(`${base}/${enc(id)}`),
    people: (id: string, q: string) => api<{ people: { id: string; name: string; email?: string }[] }>(`${base}/${enc(id)}/people`, { query: { q } }).then((r) => r.people),
    update: (id: string, body: AccessChange) => api<DocumentAccess & { dryRun: boolean; changed: boolean; editBack?: EditBack }>(`${base}/${enc(id)}`, { method: 'PATCH', body }),
  }
}

const NO_MARKS = new Map<string, ListedDocument>()

/** The restricted and locked documents of a dataset the caller opens (base id → how), for the lists' and the page tree's marks. */
export function useRestrictedIds(pid: string, ds: string): Map<string, ListedDocument> {
  const s = sharingApi(pid, ds)
  const q = useQuery({ queryKey: s.key('list'), queryFn: s.list, staleTime: 30_000 })
  return useMemo(() => (q.data?.documents.length ? new Map(q.data.documents.map((d) => [d.id, d])) : NO_MARKS), [q.data])
}

/** A short first name for sentences ("Mira" for "Mira Novak"; an email stays as it is). */
const shortName = (name: string) => (name.includes('@') ? name : name.split(/\s+/)[0] || name)

/**
 * TES-852: who may edit a locked document, as one phrase: "Mira and 2 others can edit", "Only you can edit" (`me`: the
 * signed-in user, named "you"). Project admins always may and are not counted.
 */
export function editorsPhrase(people: AccessPerson[], me?: string | null): string {
  const editors = people.filter((p) => p.level === 'edit' || p.level === 'full')
  if (!editors.length) return 'Only project admins can edit'
  const mine = editors.some((p) => p.userId === me)
  const others = editors.filter((p) => p.userId !== me)
  if (mine && !others.length) return 'Only you can edit'
  const first = mine ? 'You' : shortName(others[0].name)
  const rest = editors.length - 1
  return `${first}${rest ? ` and ${rest} other${rest === 1 ? '' : 's'}` : ''} can edit`
}
