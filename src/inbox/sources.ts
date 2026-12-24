// TES-879: the one registry of the Inbox's Updates. Every kind of notice a person gets in a project is a source that
// registers here: comment mentions and replies (src/comments/service.ts), mentions in page text (src/workspace/mentions.ts),
// discussion posts (src/discussions/service.ts), note notices (src/notes/notify.ts) and the Inbox's own notifications
// (./notify.ts). The Inbox (./service.ts) lists them as one list, newest first, and marks them read or unread; nothing
// else does. Each source checks its own module switch and the person's read access every time it lists.
//
// Ids say which source owns a row: its prefix (cnt_, mnt_, nnt_, inb_). Marking read or unread goes only to the source
// whose prefix the id has. A source whose rows live in another source's table (discussion posts are rows of
// comment_notifications) lists them and leaves marking to that source.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import type { CommentAuthor } from '../comments/service.ts'
import type { TextMentionNotice } from '../workspace/mentions.ts'

/** One notice of a person's Updates. */
export interface UpdateNotice {
  id: string
  /** A mention in a comment, a reply in a thread, a mention in the text of a page, a note notice, or an Inbox notification. */
  reason: 'mention' | 'reply' | 'text_mention' | 'note' | 'inbox'
  createdAt: string
  readAt: string | null
  /** The comment; null for a mention in page text and an Inbox notification. */
  comment: { id: string; threadId: string; excerpt: string; author: CommentAuthor; createdAt: string } | null
  /** Reason text_mention: where the mention is (field, block) and the block's text then. */
  mention?: TextMentionNotice['mention']
  /** Reason note: a note the person follows changed, was commented on, or reminds them. */
  note?: { kind: 'updated' | 'comment' | 'reminder'; excerpt: string; author: CommentAuthor | null; count?: number; at?: string }
  /** The document of a comment or a page mention; null for a discussion post (`discussion` is set instead). */
  document: { id: string; type: string; dataset: string; title: string; /** a note's emoji icon */ icon?: string } | null
  /** A post in a project discussion: the discussion and the post's number. */
  discussion?: { id: string; title: string; post: number }
  /** Reason inbox: an Inbox notification (./notify.ts): its kind, the line, where it leads. */
  inbox?: { kind: string; title: string; text?: string; path: string; taskId?: string; actor: { kind: string; id: string; label: string } | null }
}

/** What a source answers: its notices of the person, newest first, only those they may still read. */
export interface InboxSource {
  /** Its name (one registration per name). */
  id: string
  /** The prefix of its ids; absent when its rows are another source's (that source marks them). */
  prefix?: string
  list(app: App, access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): UpdateNotice[]
  /** `access` is the request's, as in list(): what it does not list, it does not mark. The project is access.projectId. */
  markRead?(app: App, access: Access, userId: string, o: { ids?: string[]; all?: boolean }): number
  markUnread?(app: App, access: Access, userId: string, ids: string[]): number
}

const sources: InboxSource[] = []
/** Register a source (once per name; sources are process-wide, each call names its App). */
export function registerInboxSource(s: InboxSource): void { if (!sources.some((x) => x.id === s.id)) sources.push(s) }

/** A person's Updates from every source, newest first, at most `limit`. */
export function listUpdates(app: App, access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): UpdateNotice[] {
  return sources.flatMap((s) => s.list(app, access, project, userId, o))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).slice(0, o.limit)
}

/** The ids of `ids` a source owns. */
const owned = (s: InboxSource, ids: string[]) => (s.prefix ? ids.filter((x) => x.startsWith(s.prefix!)).slice(0, 500) : [])

/** Mark a person's updates read: these ids (each by the source that owns it) or all of them in the project. */
export function markUpdatesRead(app: App, access: Access, userId: string, o: { ids?: string[]; all?: boolean }): number {
  let k = 0
  for (const s of sources) {
    if (!s.markRead || !s.prefix) continue
    if (o.all) { k += s.markRead(app, access, userId, { all: true }); continue }
    const ids = owned(s, o.ids ?? [])
    if (ids.length) k += s.markRead(app, access, userId, { ids })
  }
  return k
}

/** Mark a person's updates unread again (each id by the source that owns it); someone else's ids change nothing. */
export function markUpdatesUnread(app: App, access: Access, userId: string, ids: string[]): number {
  let k = 0
  for (const s of sources) {
    const own = owned(s, ids)
    if (s.markUnread && own.length) k += s.markUnread(app, access, userId, own)
  }
  return k
}
