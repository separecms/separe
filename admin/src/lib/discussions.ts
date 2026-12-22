// TES-585: project discussions in the Studio (server: src/discussions/service.ts, src/server/routes/discussions.ts):
// types, the API client, query keys and hooks. A post is a comment of the comments engine, so the screens reuse the
// comment components (CommentItem, CommentComposer) through CommentApiCtx with discussionCommentApi below.
// Live updates: lists and threads refetch every 20 seconds and on focus, like comments; every write invalidates the
// discussions and the bell.
import { useQuery, type QueryClient } from '@tanstack/react-query'
import { api } from './api'
import { teamTrashApi } from './trash'
import { inboxKeys } from './inbox' // TES-879
import { uploadAttachment, type Attachment, type Comment, type CommentApi, type CommentAuthor, type Person, type Reaction, type Waiting } from './comments'
import { useOptionalProject } from './project'

export const CATEGORY_COLORS = ['gray', 'blue', 'green', 'amber', 'red', 'purple', 'pink', 'teal'] as const
export type CategoryColor = (typeof CATEGORY_COLORS)[number]
export const DISCUSSION_FILTERS = ['all', 'unread', 'mine', 'following', 'answered', 'unanswered', 'waiting'] as const
export type DiscussionFilter = (typeof DISCUSSION_FILTERS)[number]
export const FILTER_LABELS: Record<DiscussionFilter, string> = { all: 'All', unread: 'Unread', mine: 'Mine', following: 'Following', answered: 'Answered', unanswered: 'Unanswered', waiting: 'Waiting for me' }

export interface Who { id: string; name: string }
export interface Category { id: string; name: string; description: string; color: CategoryColor; position: number; discussions: number }
export interface DiscussionSummary {
  id: string; title: string; category: { id: string; name: string; color: CategoryColor } | null; author: CommentAuthor; createdAt: string; editedAt: string | null
  lastActivityAt: string; replies: number; participants: Who[]; participantCount: number
  pinned: { at: string; by: Who } | null; locked: { at: string; by: Who } | null; answered: { postId: string; number: number; at: string; by: Who } | null
  excerpt: string; following: boolean; unread: boolean; waiting?: Waiting; trashed?: { at: string; by: string; expiresAt: string | null }; studioUrl: string
}
/** A post: a comment, with its number (0: the first post; replies from #1), its discussion and whether it is the answer. */
export type PostView = Comment & { number: number; discussionId: string; answer: boolean; attachments: Attachment[]; reactions: Reaction[] }
export interface DiscussionView extends DiscussionSummary {
  posts: PostView[]; followers: Who[]
  can: { reply: boolean; edit: boolean; answer: boolean; moderate: boolean; trash: boolean; restore: boolean; follow: boolean }
}
export type DiscussionCounts = Record<Exclude<DiscussionFilter, 'all'>, number> & { all: number }
export interface DiscussionList { discussions: DiscussionSummary[]; total: number; page: number; pageSize: number; pages: number; unread: number; counts: DiscussionCounts; can?: { start: boolean } }
export interface HistoryEvent { id: string; action: string; at: string; actor: string; summary: string }

const enc = encodeURIComponent
export function discussionsApi(pid: string) {
  const base = `/v1/projects/${enc(pid)}/discussions`
  return {
    list: (q: { filter?: DiscussionFilter; category?: string; q?: string; pageSize?: number }) => api<DiscussionList>(base, { query: { filter: q.filter && q.filter !== 'all' ? q.filter : undefined, category: q.category || undefined, q: q.q || undefined, pageSize: q.pageSize ?? 100 } }),
    get: (id: string) => api<{ discussion: DiscussionView }>(`${base}/${enc(id)}`).then((r) => r.discussion),
    start: (input: { title: string; body: string; categoryId?: string | null; attachments?: string[] }) => api<{ discussion: DiscussionView }>(base, { method: 'POST', body: input }).then((r) => r.discussion),
    reply: (id: string, body: string, attachments: string[]) => api<{ post: PostView; discussion: DiscussionView }>(`${base}/${enc(id)}/replies`, { method: 'POST', body: { body, ...(attachments.length ? { attachments } : {}) } }),
    update: (id: string, patch: { title?: string; categoryId?: string | null; pinned?: boolean; locked?: boolean; answerId?: string | null }) => api<{ discussion: DiscussionView; changes: string[] }>(`${base}/${enc(id)}`, { method: 'PATCH', body: patch }),
    trash: (id: string) => api<{ discussion: DiscussionView }>(`${base}/${enc(id)}`, { method: 'DELETE' }),
    /** TES-649: back from the one Trash (discussions are the project's: any dataset's Trash holds them). */
    restore: (id: string, ds: string) => teamTrashApi(pid, ds).restore('discussions', id),
    follow: (id: string, following: boolean) => api<{ following: boolean; followers: Who[] }>(`${base}/${enc(id)}/follow`, { method: 'POST', body: { following } }),
    read: (id: string) => api<{ readAt: string }>(`${base}/${enc(id)}/read`, { method: 'POST', passive: true }),
    history: (id: string) => api<{ events: HistoryEvent[] }>(`${base}/${enc(id)}/history`).then((r) => r.events),
    people: () => api<{ people: Person[] }>(`${base}/people`).then((r) => r.people),
    categories: () => api<{ categories: Category[] }>(`${base}/categories`).then((r) => r.categories),
    createCategory: (c: { name: string; description?: string; color?: CategoryColor }) => api<{ category: Category }>(`${base}/categories`, { method: 'POST', body: c }).then((r) => r.category),
    updateCategory: (id: string, c: { name?: string; description?: string; color?: CategoryColor; position?: number }) => api<{ category: Category }>(`${base}/categories/${enc(id)}`, { method: 'PATCH', body: c }).then((r) => r.category),
    deleteCategory: (id: string) => api<{ deleted: string; discussions: number }>(`${base}/categories/${enc(id)}`, { method: 'DELETE' }),
    // Posts
    editPost: (id: string, body: string, attachments?: string[]) => api<{ post: PostView }>(`${base}/posts/${enc(id)}`, { method: 'PATCH', body: { body, ...(attachments ? { attachments } : {}) } }),
    trashPost: (id: string) => api<{ post: PostView }>(`${base}/posts/${enc(id)}`, { method: 'DELETE' }),
    restorePost: (id: string, ds: string) => teamTrashApi(pid, ds).restore('discussions', id),
    react: (id: string, emoji: string, on: boolean) => (on
      ? api<{ post: PostView }>(`${base}/posts/${enc(id)}/reactions`, { method: 'POST', body: { emoji } })
      : api<{ post: PostView }>(`${base}/posts/${enc(id)}/reactions`, { method: 'DELETE', query: { emoji } })),
    upload: (file: File, onProgress: (p: number) => void, signal?: AbortSignal) => uploadAttachment(`${base}/attachments?filename=${enc(file.name || 'pasted-image.png')}`, file, onProgress, signal),
    removeUpload: (id: string) => api<{ removed: string }>(`${base}/attachments/${enc(id)}`, { method: 'DELETE' }),
  }
}

export const discussionKeys = {
  all: (pid: string) => ['discussions', pid] as const,
  list: (pid: string, q: unknown) => ['discussions', pid, 'list', q] as const,
  one: (pid: string, id: string) => ['discussions', pid, 'one', id] as const,
  categories: (pid: string) => ['discussions', pid, 'categories'] as const,
  people: (pid: string) => ['discussions', pid, 'people'] as const,
  unread: (pid: string) => ['discussions', pid, 'unread'] as const,
  history: (pid: string, id: string) => ['discussions', pid, 'history', id] as const,
}

/** What the shared comment components call for a discussion's posts (CommentApiCtx); `documentId` is the discussion id. */
export function discussionCommentApi(pid: string, ds: string): CommentApi {
  const d = discussionsApi(pid)
  return {
    people: () => d.people(), peopleKey: () => discussionKeys.people(pid),
    upload: (_id, file, onProgress, signal) => d.upload(file, onProgress, signal), removeUpload: (id) => d.removeUpload(id),
    edit: (id, body, attachments) => d.editPost(id, body, attachments), trash: (id) => d.trashPost(id), restore: (id) => d.restorePost(id, ds), react: (id, emoji, on) => d.react(id, emoji, on),
  }
}

/** After any discussion write: the lists, the open thread, the unread count and the Inbox. */
export const invalidateDiscussions = (qc: QueryClient, pid: string) => Promise.all([
  qc.invalidateQueries({ queryKey: discussionKeys.all(pid) }), qc.invalidateQueries({ queryKey: inboxKeys.all(pid) }),
])

const LIVE = { refetchInterval: 20_000, refetchOnWindowFocus: true, retry: false } as const

export function useDiscussions(q: { filter: DiscussionFilter; category?: string; q?: string }) {
  const p = useOptionalProject()
  return useQuery({ queryKey: discussionKeys.list(p?.pid ?? '', q), enabled: !!p, placeholderData: (prev) => prev, ...LIVE, queryFn: () => discussionsApi(p!.pid).list(q) })
}
export function useDiscussion(id: string) {
  const p = useOptionalProject()
  return useQuery({ queryKey: discussionKeys.one(p?.pid ?? '', id), enabled: !!p && !!id, ...LIVE, queryFn: () => discussionsApi(p!.pid).get(id) })
}
export function useDiscussionCategories() {
  const p = useOptionalProject()
  return useQuery({ queryKey: discussionKeys.categories(p?.pid ?? ''), enabled: !!p, staleTime: 60_000, retry: false, queryFn: () => discussionsApi(p!.pid).categories() })
}
/** The number of discussions the person has not read (the sidebar's badge); only while the module is on and they may read them. */
export function useUnreadDiscussions() {
  const p = useOptionalProject()
  const on = !!p && p.moduleOn('workspace.discussions') && p.can('discussions:read')
  const q = useQuery({ queryKey: discussionKeys.unread(p?.pid ?? ''), enabled: on, refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false, queryFn: () => api<{ unread: number }>(`/v1/projects/${encodeURIComponent(p!.pid)}/discussions/unread-count`).then((r) => r.unread) }) // TES-585 review: one cheap query
  return on ? q.data ?? 0 : 0
}

/** Tailwind classes of a category badge, by its colour. */
export const CATEGORY_CLASS: Record<CategoryColor, string> = {
  gray: 'border-border bg-muted text-foreground',
  blue: 'border-blue-500/30 bg-blue-500/10 text-blue-700 dark:text-blue-300',
  green: 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-300',
  amber: 'border-amber-500/30 bg-amber-500/10 text-amber-800 dark:text-amber-300',
  red: 'border-red-500/30 bg-red-500/10 text-red-700 dark:text-red-300',
  purple: 'border-violet-500/30 bg-violet-500/10 text-violet-700 dark:text-violet-300',
  pink: 'border-pink-500/30 bg-pink-500/10 text-pink-700 dark:text-pink-300',
  teal: 'border-teal-500/30 bg-teal-500/10 text-teal-700 dark:text-teal-300',
}
/** A swatch of the colour (the colour picker). */
export const CATEGORY_SWATCH: Record<CategoryColor, string> = {
  gray: 'bg-zinc-400', blue: 'bg-blue-500', green: 'bg-emerald-500', amber: 'bg-amber-500', red: 'bg-red-500', purple: 'bg-violet-500', pink: 'bg-pink-500', teal: 'bg-teal-500',
}
