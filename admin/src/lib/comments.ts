// TES-521: comments in the Studio (server: src/comments/service.ts, src/server/routes/comments.ts): types, the API
// client, query keys and hooks. Comments exist when the `comments` module is on for the project and the document's
// type has `options.comments: true` (commentsOn). The panel is components/comments/CommentsPanel.tsx, the
// notifications popover components/comments/CommentNotifications.tsx.
//
// For lists and cards: useCommentCounts(typeDef, ids) answers { [documentId]: { open, resolved, comments } } for the
// documents on screen (one request per page of ids); ViewBody provides it as CommentCountsCtx to every layout, and
// CommentCount renders the open count on list rows, table rows, gallery cards and board cards.
import { createContext, useContext } from 'react'
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api, ApiError, getCsrf, studioHeaders } from './api'
import { countsInChunks } from './comment-counts'
import { teamTrashApi } from './trash'
import { useOptionalProject } from './project'
import type { TypeDef } from './types'

export interface CommentAnchor { field?: string; block?: string; text?: string }
/** `former`: the person's account is gone (TES-538): shown as "Former member", with no avatar of their own. */
export interface CommentAuthor { kind: 'user' | 'token'; id: string; name: string; agent: { label: string; via: string | null } | null; former?: true }
/** feat/comment-attachments: a file on a comment, with signed URLs (valid 30 to 60 minutes; lists refresh them). */
export interface Attachment {
  id: string; name: string; mimeType: string; size: number; kind: 'image' | 'pdf' | 'file'
  width?: number; height?: number; pages?: number; createdAt: string; url: string; thumbUrl?: string; downloadUrl: string; expiresAt: string
}
/** feat/comment-attachments: an emoji reaction: who (names, never emails) and whether you are one of them. */
export interface Reaction { emoji: string; count: number; mine: boolean; people: { id: string; name: string }[] }
export interface Comment {
  id: string; threadId: string; documentId: string; documentType: string; dataset: string
  body: string; mentions: { id: string; name: string; former?: true }[]; author: CommentAuthor; createdAt: string; editedAt: string | null
  trashed?: { at: string; by: string; expiresAt: string | null } | null
  /** `purge`: delete for good from the Trash (project admins). `react`: add a reaction (people). */
  can: { edit: boolean; trash: boolean; restore: boolean; purge: boolean; react?: boolean }
  attachments?: Attachment[]
  reactions?: Reaction[]
}
/** feat/comment-attachments: why a thread waits for you (awaiting: "me"). */
export interface Waiting { reason: 'mention' | 'reply'; commentId: string; author: CommentAuthor; excerpt: string; at: string; ageSeconds: number }
export interface Thread {
  id: string; documentId: string; documentType: string; dataset: string; anchor: CommentAnchor | null
  status: 'open' | 'resolved'; resolved: { at: string; by: { id: string; name: string } } | null; comments: Comment[]; lastActivityAt: string
  documentTitle?: string; waiting?: Waiting
}
export interface WaitingDocument { id: string; type: string; title: string; studioUrl: string; threads: number; oldestAt: string }
export interface Person { id: string; name: string; email?: string }
export interface CommentCounts { open: number; resolved: number; comments: number }
export interface CommentNotification {
  /** TES-482 (N3): text_mention is a mention in the text of a page (comment null, mention set). */
  id: string; reason: 'mention' | 'reply' | 'text_mention' | 'note'; createdAt: string; readAt: string | null
  comment: { id: string; threadId: string; excerpt: string; author: CommentAuthor; createdAt: string } | null
  mention?: { key: string; field: string; block: string | null; excerpt: string; author: CommentAuthor }
  /** TES-586, reason note: a note you follow changed, was commented on, or a reminder of it is due. */
  note?: { kind: 'updated' | 'comment' | 'reminder'; excerpt: string; author: CommentAuthor | null; count?: number; at?: string }
  /** Null for a post in a project discussion (TES-585: `discussion` is set instead). */
  document: { id: string; type: string; dataset: string; title: string; /** a note's emoji icon */ icon?: string } | null
  /** TES-585: a post in a project discussion: the discussion and the post's number (0 = the first post). */
  discussion?: { id: string; title: string; post: number }
}
/** TES-824: the thread a notification belongs to: a discussion, a note (its changes, comments and reminders), a comment thread, or the page a mention is in. */
export function notificationThread(n: CommentNotification): string {
  if (n.discussion) return `discussion:${n.discussion.id}`
  if (n.reason === 'note') return `note:${n.document?.dataset ?? ''}:${n.document?.id ?? n.id}` // a note's changes, comments and reminders
  if (n.comment) return `comment:${n.comment.threadId}`
  return `page:${n.document?.dataset ?? ''}:${n.document?.id ?? n.id}`
}

/** TES-824: notifications grouped per thread, newest thread first; each group's items stay newest first. */
export function groupNotifications(list: CommentNotification[]): { key: string; items: CommentNotification[] }[] {
  const groups = new Map<string, CommentNotification[]>()
  for (const n of list) {
    const k = notificationThread(n)
    const g = groups.get(k)
    if (g) g.push(n); else groups.set(k, [n])
  }
  return [...groups].map(([key, items]) => ({ key, items }))
}

export type CommentStatus = 'open' | 'resolved'

const enc = encodeURIComponent
export function commentsApi(pid: string, ds: string) {
  const base = `/p/${enc(pid)}/v1/comments/${enc(ds)}`
  return {
    threads: (documentId: string, status: CommentStatus | 'all') => api<{ threads: Thread[]; total: number }>(base, { query: { documentId, status } }),
    counts: (ids: string[]) => api<{ counts: Record<string, CommentCounts> }>(`${base}/counts`, { method: 'POST', body: { ids } }).then((r) => r.counts),
    people: (documentId: string) => api<{ people: Person[] }>(`${base}/people`, { query: { documentId } }).then((r) => r.people),
    add: (input: { documentId: string; body: string; anchor?: CommentAnchor | null; threadId?: string; attachments?: string[] }) => api<{ comment: Comment; thread: Thread }>(base, { method: 'POST', body: input }),
    edit: (id: string, body: string, attachments?: string[]) => api<{ comment: Comment }>(`${base}/${enc(id)}`, { method: 'PATCH', body: { body, ...(attachments ? { attachments } : {}) } }),
    /** feat/comment-attachments: the open threads that wait for you, grouped by document. */
    waiting: (documentId?: string) => api<{ threads: Thread[]; total: number; documents: WaitingDocument[] }>(base, { query: { awaiting: 'me', documentId } }),
    react: (id: string, emoji: string, on: boolean) => (on
      ? api<{ comment: Comment }>(`${base}/${enc(id)}/reactions`, { method: 'POST', body: { emoji } })
      : api<{ comment: Comment }>(`${base}/${enc(id)}/reactions`, { method: 'DELETE', query: { emoji } })),
    removeUpload: (id: string) => api<{ removed: string }>(`${base}/attachments/${enc(id)}`, { method: 'DELETE' }),
    /** One file, with upload progress (0..1). Resolves to the pending attachment; `signal` cancels. */
    upload: (documentId: string, file: File, onProgress: (p: number) => void, signal?: AbortSignal) => uploadAttachment(`${base}/attachments?documentId=${enc(documentId)}&filename=${enc(file.name || 'pasted-image.png')}`, file, onProgress, signal),
    resolve: (id: string, resolved: boolean) => api<{ thread: Thread }>(`${base}/${enc(id)}/resolve`, { method: 'POST', body: { resolved } }),
    trash: (id: string) => api<{ comment: Comment }>(`${base}/${enc(id)}`, { method: 'DELETE' }),
    /** TES-649: back from the one Trash (the Undo of Move to Trash). */
    restore: (id: string) => teamTrashApi(pid, ds).restore('comments', id),
  }
}
export const notificationsApi = (pid: string) => ({
  list: () => api<{ notifications: CommentNotification[]; unread: number }>(`/v1/projects/${enc(pid)}/comments/notifications`, { query: { limit: 50 } }),
  read: (body: { ids: string[] } | { all: true }) => api<{ read: number }>(`/v1/projects/${enc(pid)}/comments/notifications/read`, { method: 'POST', body }),
})

export const commentKeys = {
  all: (pid: string) => ['comments', pid] as const,
  doc: (pid: string, ds: string, id: string) => ['comments', pid, ds, 'doc', id] as const,
  counts: (pid: string, ds: string) => ['comments', pid, ds, 'counts'] as const,
  people: (pid: string, ds: string, id: string) => ['comments', pid, ds, 'people', id] as const,
  notifications: (pid: string) => ['comment-notifications', pid] as const,
  waiting: (pid: string, ds: string) => ['comments', pid, ds, 'waiting'] as const,
}

/** feat/comment-attachments: the limits the server enforces (src/comments/attachments.ts ATTACHMENT_LIMITS). */
export const ATTACHMENT_MAX = { files: 10, bytes: 25 * 1024 * 1024 }
/** What the file picker offers (the server checks the bytes, not this list). */
export const ATTACHMENT_ACCEPT = 'image/png,image/jpeg,image/gif,image/webp,image/avif,image/svg+xml,application/pdf,.doc,.docx,.xls,.xlsx,.ppt,.pptx,.odt,.ods,.odp,.rtf,.txt,.csv,.md,.zip,text/plain,text/csv,application/zip'

export function uploadAttachment(url: string, file: File, onProgress: (p: number) => void, signal?: AbortSignal): Promise<Attachment> {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest()
    xhr.open('POST', url)
    for (const [k, v] of Object.entries(studioHeaders(url, 'studio.comments.attach', false))) xhr.setRequestHeader(k, v)
    const csrf = getCsrf()
    if (csrf) xhr.setRequestHeader('x-csrf-token', csrf)
    xhr.setRequestHeader('content-type', 'application/octet-stream')
    xhr.upload.onprogress = (e) => { if (e.lengthComputable) onProgress(e.loaded / e.total) }
    xhr.onload = () => {
      let data: any = null
      try { data = JSON.parse(xhr.responseText) } catch { /* not JSON */ }
      if (xhr.status >= 200 && xhr.status < 300 && data?.attachment) { onProgress(1); resolve(data.attachment as Attachment) }
      else reject(new ApiError(xhr.status, data?.error ?? { message: xhr.statusText || 'Upload failed' }))
    }
    xhr.onerror = () => reject(new ApiError(0, { code: 'network', message: 'Cannot reach the Separe server' }))
    xhr.onabort = () => reject(new ApiError(0, { code: 'aborted', message: 'Upload cancelled' }))
    signal?.addEventListener('abort', () => xhr.abort())
    xhr.send(file)
  })
}

/**
 * TES-585: what the shared comment components (CommentItem, CommentComposer) call for one comment or post. By default
 * the comments of the open dataset (commentsApi); a project discussion provides its own (lib/discussions.ts) with
 * CommentApiCtx, whose `documentId` is the discussion's id.
 */
export interface CommentApi {
  people: (documentId: string) => Promise<Person[]>
  peopleKey: (documentId: string) => readonly unknown[]
  upload: (documentId: string, file: File, onProgress: (p: number) => void, signal?: AbortSignal) => Promise<Attachment>
  removeUpload: (id: string) => Promise<unknown>
  edit: (id: string, body: string, attachments?: string[]) => Promise<unknown>
  trash: (id: string) => Promise<unknown>
  restore: (id: string) => Promise<unknown>
  react: (id: string, emoji: string, on: boolean) => Promise<unknown>
}
export const CommentApiCtx = createContext<CommentApi | null>(null)
/** The comment API of the components below (CommentApiCtx), else the open dataset's comments. */
export function useCommentsApi(): CommentApi {
  const own = useContext(CommentApiCtx)
  const p = useOptionalProject()
  if (own) return own
  const api = commentsApi(p?.pid ?? '', p?.ds ?? '')
  return { ...api, peopleKey: (documentId) => commentKeys.people(p?.pid ?? '', p?.ds ?? '', documentId) }
}

/** feat/comment-attachments: the threads waiting for you in this dataset (the bell's "Waiting for me"). */
export function useWaitingForMe(enabled: boolean) {
  const p = useOptionalProject()
  return useQuery({
    queryKey: commentKeys.waiting(p?.pid ?? '', p?.ds ?? ''), enabled: !!p && enabled, refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false,
    queryFn: () => commentsApi(p!.pid, p!.ds).waiting(),
  })
}

/** feat/comment-attachments: where an anchor stands in the document now: its block is there, its quoted text changed, or its block is gone (detached). */
export function anchorState(doc: Record<string, unknown> | null | undefined, a: CommentAnchor | null): 'ok' | 'text-changed' | 'detached' {
  if (!a?.block || !a.field || !doc) return 'ok'
  let v: unknown = doc
  for (const s of a.field.replace(/\[_key=="([^"]+)"\]/g, '.$1').split(/[.[\]]+/).filter(Boolean)) {
    if (v === null || typeof v !== 'object') return 'detached'
    if (Array.isArray(v)) v = /^\d+$/.test(s) ? v[Number(s)] : v.find((x) => (x as { _key?: string })?._key === s)
    else v = (v as Record<string, unknown>)[s]
  }
  // A localized field ({ en: [...], de: [...] }): the language that has the block.
  if (v && typeof v === 'object' && !Array.isArray(v)) v = Object.values(v).find((x) => Array.isArray(x) && x.some((b) => (b as { _key?: string })?._key === a.block)) ?? []
  if (!Array.isArray(v)) return 'detached'
  const block = v.find((x) => (x as { _key?: string })?._key === a.block) as { children?: { text?: unknown }[] } | undefined
  if (!block) return 'detached'
  if (!a.text) return 'ok'
  const text = (block.children ?? []).map((c) => (typeof c.text === 'string' ? c.text : '')).join('').replace(/\s+/g, ' ')
  return text.includes(a.text.replace(/\s+/g, ' ').replace(/…$/, '')) ? 'ok' : 'text-changed'
}
/** After any comment write: the document's threads, the counts and the notifications. */
export const invalidateComments = (qc: QueryClient, pid: string) => Promise.all([
  qc.invalidateQueries({ queryKey: commentKeys.all(pid) }), qc.invalidateQueries({ queryKey: commentKeys.notifications(pid) }),
])

/**
 * Do documents of this type have comments here? TES-623: with the module on, every document type except forms, unless
 * `options.comments: false`; built-in separe.* types only with `options.comments: true` (as src/schema/dates.ts).
 */
export function commentsOn(typeDef: CommentsTypeDef | undefined, moduleOn: boolean): boolean {
  if (!moduleOn || !typeDef || (typeDef.type !== undefined && typeDef.type !== 'document') || typeDef.form) return false
  const c = typeDef.options?.comments
  return typeDef.name?.startsWith('separe.') ? c === true : c !== false
}
type CommentsTypeDef = Pick<TypeDef, 'options'> & { name?: string; type?: string; form?: unknown }
export function useCommentsOn(typeDef: CommentsTypeDef | undefined): boolean {
  const p = useOptionalProject()
  return commentsOn(typeDef, !!p?.moduleOn('comments'))
}

/**
 * Open, resolved and comment counts of the documents on screen (base ids), refetched every minute. Only for a type
 * with comments; ids outside the caller's reach are simply missing.
 */
export function useCommentCounts(typeDef: CommentsTypeDef | undefined, ids: string[]) {
  const p = useOptionalProject()
  const on = commentsOn(typeDef, !!p?.moduleOn('comments'))
  // TES-538: calendars and timelines show up to 1000 documents; the server takes 500 ids per request.
  const list = [...new Set(ids.map((x) => x.replace(/^drafts\./, '')))].sort().slice(0, 1000)
  return useQuery({
    queryKey: [...commentKeys.counts(p?.pid ?? '', p?.ds ?? ''), list.join(',')], enabled: !!p && on && list.length > 0, staleTime: 30_000, refetchInterval: 60_000, retry: false,
    queryFn: () => countsInChunks(list, (ids) => commentsApi(p!.pid, p!.ds).counts(ids)),
  })
}

/** The person's comment notifications in the project (the bell), every 60 s and on focus. */
export function useCommentNotifications(enabled: boolean) {
  const p = useOptionalProject()
  return useQuery({
    queryKey: commentKeys.notifications(p?.pid ?? ''), enabled: !!p && enabled, refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false,
    queryFn: () => notificationsApi(p!.pid).list(),
  })
}

// ------------------------------------------------------------------------------------------------ mentions in text

const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g
/**
 * The text with mentions as plain "@Name" (for the composer when editing), and the people it mentions. Two people with
 * one name (two former members, TES-538) get "Name (2)", so saving puts each mention back on its own person.
 */
export function toEditable(body: string, names: Map<string, string>): { text: string; mentions: Person[] } {
  const mentions: Person[] = []
  const label = new Map<string, string>()
  const text = body.replace(MENTION, (_, id: string) => {
    let name = label.get(id)
    if (!name) {
      const base = names.get(id) ?? 'someone'
      name = base
      for (let n = 2; mentions.some((m) => m.name === name); n++) name = `${base} (${n})`
      label.set(id, name)
      mentions.push({ id, name })
    }
    return `@${name}`
  })
  return { text, mentions }
}
/** The composer's text back as a comment body: each picked "@Name" still in the text becomes <@id> (longest names first). */
export function toBody(text: string, picked: Person[]): string {
  let out = text
  for (const p of [...picked].sort((a, b) => b.name.length - a.name.length)) out = out.split(`@${p.name}`).join(`<@${p.id}>`)
  return out.trim()
}

// ------------------------------------------------------------------------------------------------ the editor's context

/**
 * The open document's comments, for field labels and the Portable Text editor: `start(anchor)` opens the panel with a
 * new thread on that field or block; `countFor(field)` is the open threads anchored there. Null when the document has
 * no comments.
 */
export interface CommentsContextValue {
  start: (anchor: CommentAnchor) => void
  countFor: (field: string) => number
  open: (threadId?: string) => void
  /** feat/comment-attachments: the open threads anchored to a block (or an array item) of `field`. */
  forBlock?: (field: string, key: string) => Thread[]
  /** The open threads with a quoted text in `field` (for the inline highlights). */
  textThreads?: (field: string) => Thread[]
  /** Can the caller comment (not "See as", not a version)? */
  canComment?: boolean
}

// ------------------------------------------------------------------------------------------------ the active thread
// feat/comment-attachments: the thread hovered or focused in the panel, or under the pointer in the editor. A tiny
// store outside React state, so the editor's blocks re-render only where a marker shows it.
let activeThread: string | null = null
const activeListeners = new Set<() => void>()
export const setActiveThread = (id: string | null) => { if (activeThread !== id) { activeThread = id; activeListeners.forEach((f) => f()) } }
export const getActiveThread = () => activeThread
export const subscribeActiveThread = (f: () => void) => { activeListeners.add(f); return () => { activeListeners.delete(f) } }
export const CommentsCtx = createContext<CommentsContextValue | null>(null)
export const useDocumentComments = () => useContext(CommentsCtx)

/** The comment counts of the documents a view shows (ViewBody provides it; CommentCount reads it). */
export const CommentCountsCtx = createContext<((id: string) => CommentCounts | undefined) | null>(null)
export const useCommentCountOf = (id: string): CommentCounts | undefined => useContext(CommentCountsCtx)?.(id.replace(/^drafts\./, ''))
