// TES-586: project notes in the Studio (the notes part; server: src/notes/service.ts, src/server/routes/notes.ts):
// types, the API client, query keys and hooks. Notes are documents of the built-in private type separe.note, edited
// with the page editor; their writes go through the notes routes (the document routes refuse them).
import type { QueryClient } from '@tanstack/react-query'
import { api } from './api'
import { teamTrashApi } from './trash'
import type { ExtraProperty, TypeDef } from './types'
import { monthYear } from '@/lib/time'

export const NOTE_TYPE = 'separe.note'
export const NOTEBOOK_TYPE = 'separe.notebook'

export interface PersonRef { id: string; name: string; avatar?: string; former?: true }
export interface Notebook { id: string; title: string; description: string | null; icon: string | null; notes: number; createdAt: string; updatedAt: string; can: { edit: boolean; delete: boolean } }
export interface NoteLink { id: string; type: string; title: string | null; typeTitle: string | null; readable: boolean }
export interface Note {
  id: string; title: string; icon: string | null; excerpt: string; notebook: { id: string; title: string; icon: string | null } | null; visibility: 'personal' | 'shared'; pinned: boolean
  author: PersonRef | null; createdAt: string; updatedAt: string; rev: string
  comments: { open: number; resolved: number; comments: number }; links: NoteLink[]; subscribed: boolean; subscribers: number
  reminder: { next: string | null; pending: number }; studioUrl: string; can: { edit: boolean; delete: boolean; share: boolean; subscribe: boolean }
}
export interface NoteReminder { id: string; at: string; text: string | null; by: PersonRef | null; sentAt: string | null; createdAt: string }
/** The cover as stored (an image value). */
export interface NoteCover { _type?: string; asset?: { _type?: string; _ref: string }; hotspot?: { x: number; y: number; width: number; height: number }; crop?: unknown }
export interface NoteDetail extends Note { body: unknown[]; cover: NoteCover | null; properties: ExtraProperty[]; subscriberList: PersonRef[]; reminders: NoteReminder[] }
/** TES-891: a page the person works with, listed next to their notes (src/notes/pages.ts). */
export interface WorkedOnPage { id: string; type: string; typeTitle: string; title: string; icon: string | null; readers: 'people' | 'project' | 'website'; status: 'draft' | 'changed' | 'published'; editedAt: string; studioUrl: string }
export interface CopyInput { type: string; parent?: string; site?: string; personal?: boolean; leaveOut?: boolean }
/** What a copy of a note into a page would be: who reads it, and what of the note the page type does not take. */
export interface CopyPlan { type: string; typeTitle: string; title: string; parent: { id: string; title: string } | null; readers: WorkedOnPage['readers']; leftOut: { what: string; count: number; how: 'left_out' | 'plain_text' }[] }
export interface NoteList { workedOn?: WorkedOnPage[]; notes: Note[]; total: number; page: number; pageSize: number; pages: number; notebooks: Notebook[] }
export interface NotePatch { title?: string; body?: unknown; icon?: string | null; cover?: NoteCover | string | null; properties?: ExtraProperty[] | null; notebook?: string | null; visibility?: 'personal' | 'shared'; pinned?: boolean; links?: string[]; ifRevisionID?: string }

const enc = encodeURIComponent
export function notesApi(pid: string, ds: string) {
  const base = `/p/${enc(pid)}/v1/notes/${enc(ds)}`
  return {
    list: (q: { notebook?: string; visibility?: string; q?: string; linkedTo?: string; withPages?: 'true'; pageSize?: number } = {}) => api<NoteList>(base, { query: q }),
    get: (id: string) => api<{ note: NoteDetail }>(`${base}/${enc(id)}`).then((r) => r.note),
    create: (input: NotePatch & { subscribers?: string[] }) => api<{ note: NoteDetail }>(base, { method: 'POST', body: input }).then((r) => r.note),
    update: (id: string, patch: NotePatch) => api<{ note: NoteDetail }>(`${base}/${enc(id)}`, { method: 'PATCH', body: patch }).then((r) => r.note),
    checkCopy: (id: string, input: CopyInput) => api<{ page: CopyPlan; needs: ('personal' | 'leaveOut')[] }>(`${base}/${enc(id)}/copy`, { method: 'POST', body: { ...input, dryRun: true } }),
    copy: (id: string, input: CopyInput) => api<{ page: CopyPlan & { id: string } }>(`${base}/${enc(id)}/copy`, { method: 'POST', body: input }).then((r) => r.page),
    remove: (id: string) => api<{ deleted: string; remindersCancelled: number }>(`${base}/${enc(id)}`, { method: 'DELETE' }),
    /** TES-649: back from the one Trash (the Undo of Delete). */
    restore: (id: string) => teamTrashApi(pid, ds).restore('notes', id),
    restoreRevision: (id: string, body: { revision: string; fields?: string[]; block?: { field: string; key: string } }) => api<{ note: NoteDetail }>(`${base}/${enc(id)}/revisions/restore`, { method: 'POST', body }).then((r) => r.note),
    notebooks: () => api<{ notebooks: Notebook[] }>(`${base}/notebooks`).then((r) => r.notebooks),
    createNotebook: (title: string, o: { description?: string; icon?: string | null } = {}) => api<{ notebook: Notebook }>(`${base}/notebooks`, { method: 'POST', body: { title, ...(o.description ? { description: o.description } : {}), ...(o.icon ? { icon: o.icon } : {}) } }).then((r) => r.notebook),
    updateNotebook: (id: string, patch: { title?: string; icon?: string | null }) => api<{ notebook: Notebook }>(`${base}/notebooks/${enc(id)}`, { method: 'PATCH', body: patch }).then((r) => r.notebook),
    deleteNotebook: (id: string) => api<{ deleted: string; notes: number }>(`${base}/notebooks/${enc(id)}`, { method: 'DELETE' }),
    /** Follow (true) or unfollow (false) it yourself, or add or remove `userIds` (TES-649: the shape of discussions). */
    follow: (id: string, following: boolean, userIds?: string[]) => api<{ note: NoteDetail }>(`${base}/${enc(id)}/follow`, { method: 'POST', body: { following, ...(userIds ? { userIds } : {}) } }).then((r) => r.note),
    people: (id: string) => api<{ people: PersonRef[] }>(`${base}/${enc(id)}/people`).then((r) => r.people),
    addReminder: (id: string, at: string, text?: string) => api<{ note: NoteDetail }>(`${base}/${enc(id)}/reminders`, { method: 'POST', body: { at, ...(text ? { text } : {}) } }).then((r) => r.note),
    removeReminder: (id: string, rid: string) => api<{ note: NoteDetail }>(`${base}/${enc(id)}/reminders/${enc(rid)}`, { method: 'DELETE' }).then((r) => r.note),
    /** The note type as the page editor uses it (title, body, icon, cover and properties, with the project's mention targets). */
    type: () => api<{ type: TypeDef }>(`${base}/type`).then((r) => r.type),
    markRead: (id: string) => api<{ read: number }>(`${base}/${enc(id)}/read`, { method: 'POST', body: {} }),
  }
}

export const noteKeys = {
  all: (pid: string, ds: string) => ['notes', pid, ds] as const,
  list: (pid: string, ds: string, q: Record<string, string | undefined>) => ['notes', pid, ds, 'list', q] as const,
  note: (pid: string, ds: string, id: string) => ['notes', pid, ds, 'note', id] as const,
  type: (pid: string, ds: string) => ['notes', pid, ds, 'type'] as const,
}
export const invalidateNotes = (qc: QueryClient, pid: string, ds: string) => qc.invalidateQueries({ queryKey: noteKeys.all(pid, ds) })

/**
 * The page editor's view of a note until GET …/notes/<dataset>/type answers (the resolved type, with the project's
 * mention targets): the title, the body, the icon, the cover and the per-note properties (the note's other fields are
 * edited in the side column).
 */
export const NOTE_TYPEDEF: TypeDef = {
  name: NOTE_TYPE, type: 'document', title: 'Note', visibility: 'private',
  editor: { mode: 'document', title: 'title', body: 'body', properties: [], icon: true, cover: true, noteProperties: true, mentions: true },
  fields: [
    { name: 'title', type: 'string', title: 'Title' },
    { name: 'body', type: 'array', title: 'Body', of: [{ type: 'block', of: [{ type: 'mention', people: true }] }, { type: 'image', options: { hotspot: true } }] },
    { name: 'icon', type: 'string', title: 'Icon', options: { emoji: true } },
    { name: 'cover', type: 'image', title: 'Cover', options: { hotspot: true } },
    { name: 'extraProperties', type: 'array', title: 'Page properties', of: [{ type: 'object', name: 'property' }] },
  ],
} as unknown as TypeDef

/** The note fields of the page editor and their names in the notes API (the stored extraProperties is "properties"). */
export const NOTE_PAGE_FIELDS: Record<string, keyof NotePatch> = { title: 'title', body: 'body', icon: 'icon', cover: 'cover', extraProperties: 'properties' }

/** Groups for the cards: Pinned, Today, Yesterday, This week, This month, then months ("October 2026"). */
export function dateGroup(iso: string, now = new Date()): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return 'Earlier'
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime()
  const diff = Math.round((day(now) - day(d)) / 864e5)
  if (diff <= 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  if (diff < 7) return 'This week'
  if (d.getFullYear() === now.getFullYear() && d.getMonth() === now.getMonth()) return 'This month'
  return monthYear(d)
}
