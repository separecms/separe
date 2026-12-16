// TES-521: comments, the `comments` module (docs/guides/comments.md). Threads on a document of any type except forms
// (TES-623: `options.comments: false` turns them off for a type), on the whole document or anchored to a field, a Portable Text block and a quoted text;
// replies, @mentions of people, resolve and reopen, edit your own, the Trash, in-app notifications and emails.
//
// Comments are private (owner decision 2026-11-20). They live in the admin database (000_baseline.sql: comments,
// comment_notifications), never in a document: GROQ, history, exports, webhooks and the delivery API never see them.
// Emails follow docs/reference/emails.md (kinds comments.mention and comments.reply, wantsEmail). Who may do what:
//   - read, add, reply, resolve and reopen: a person (a Studio session, or an agent credential acting for a person)
//     with content:read in the dataset, or a project token without a person that also holds content:write (a
//     website's read token never reads comments); and in both cases read access to the document (ContentService.canRead:
//     private types and documents, type scopes). Anonymous callers get 401, everyone else who may not read the
//     document 404, as if it did not exist.
//   - edit: only the author (a person's agent credential edits that person's comments). Nobody edits someone else's.
//   - trash: the author, or a project admin for any comment. restore: the same. A trashed comment disappears from
//     lists, counts and notifications; it is kept as long as the Trash (settings.history.days) and then deleted by
//     the retention job (expireTrashedComments). Comments of a document deleted for good (purged from the Trash or
//     expired) are deleted with it (forgetDocumentComments).
//   - mentions (<@user id> in the text): only people who may read the document; anyone else is 422 mention_not_allowed,
//     so a mention never tells someone about a page they cannot open. Notifications are checked again when they are
//     listed: a person who lost access no longer sees them.
//   - "See as another user" cannot write comments (they would carry that person's name).
import { assertNotAiDestroy } from '../ai/runtime/scope.ts' // TES-551 (security review)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { Access } from '../auth/permissions.ts'
import type { Dataset, Project, User } from '../store/types.ts'
import type { TypeDef } from '../schema/types.ts'
import { SepareError, badRequest, unauthorized } from '../lib/errors.ts'
import { canonicalPath } from '../content/paths.ts' // TES-670
import { pageInfo, readPaging, type PageInfo, type SortOrder } from '../lib/paging.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { can, personOf } from '../auth/permissions.ts'
import { commentsEnabled } from '../schema/dates.ts'
import { documentTitle } from '../schema/title.ts'
import { historySettings } from '../content/retention.ts'
import { documentRef } from '../activity/content.ts'
import { moduleEnabled, moduleDisabled } from '../modules.ts'
import { commentEmail } from '../email/templates.ts'
import { startNotice } from '../email/notices.ts' // TES-671: the person's switches, the digest, the unsubscribe link
import { assertDatasetWritable } from '../content/freeze.ts' // TES-538: comment writes respect a frozen dataset
import { deriveKey } from '../lib/secrets.ts' // TES-538: snapshot comment files are signed
import { createHmac, timingSafeEqual } from 'node:crypto'
import { FORMER_MEMBER } from '../content/people.ts' // TES-476
import { notifyTextMentions, textMentionNotices, markTextMentionsRead, markTextMentionsUnread, forgetTextMentions, personMayRead, type TextMentionNotice } from './mentions.ts' // TES-482 (N3)
import { claimCommentEmail } from './email-limits.ts' // TES-482 (N3): the limits, shared with page mention emails
import { attachmentBlobKey, commentAttachments, CommentAttachments, type AttachmentRow, type AttachmentView, type SnapshotAttachment } from './attachments.ts' // feat/comment-attachments
import { plainText } from './format.ts' // feat/comment-attachments: the Markdown subset as plain text (emails, the bell)
import { mentionable, people as peopleLabels } from '../content/people.ts'
import { NOTE_TYPE, isNoteDoc, isShared, studioDocPath } from '../notes/model.ts' // TES-586
import { baseOf } from '../lib/names.ts'
import { parseJsonColumn } from '../lib/json.ts'
import type { ActivityAction } from '../activity/actions.ts'

export const COMMENT_LIMITS = {
  /** Characters of a comment's text. */
  body: 10_000,
  /** Characters of a quoted text in an anchor. */
  quote: 500,
  /** People mentioned in one comment. */
  mentions: 20,
  /** Comments on one document (trashed ones included). */
  perDocument: 2000,
  /** Threads one list returns. */
  threads: 200,
  /** Document ids one count request takes. */
  counts: 500,
  /** Notifications one list returns. */
  notifications: 100,
  /** Comments one author writes in a project within `rateWindowMs` (429 comment_rate_limited beyond). */
  perAuthor: 30,
  rateWindowMs: 10 * 60_000,
  /** Different emoji on one comment (feat/comment-attachments: reactions). */
  reactionEmoji: 20,
  /** Reactions one person adds in a project within `rateWindowMs` (429 comment_rate_limited beyond). */
  reactionsPerWindow: 120,
} as const

/** feat/comment-attachments: one emoji (RGI, with skin tones and sequences), nothing else. */
const EMOJI = new RegExp("^\\p{RGI_Emoji}$", "v")

/** A reaction on a comment: the emoji, how many people, whether the caller is one of them, and who (names, never emails). */
export interface ReactionView { emoji: string; count: number; mine: boolean; people: { id: string; name: string }[] }

/** feat/comment-attachments: why a thread waits for the caller (list with awaiting: "me"). */
export interface WaitingView {
  /** mention: you are mentioned and have not written since; reply: you started the thread and someone else wrote last. */
  reason: 'mention' | 'reply'
  /** The comment that waits for you. */
  commentId: string
  author: CommentAuthor
  excerpt: string
  at: string
  ageSeconds: number
}

export const COMMENT_STATUSES = ['open', 'resolved', 'all'] as const
export type CommentStatus = (typeof COMMENT_STATUSES)[number]
/** The email limits, shared with page mention emails (TES-482 N3): one per person and thread in EMAIL_WINDOW_MS, at most EMAIL_PER_SENDER from one author to one person. */
export { EMAIL_WINDOW_MS, EMAIL_PER_SENDER } from './email-limits.ts'

/** Where a thread points: a field path, a Portable Text block (`_key`) and a quoted text. All optional. */
export interface CommentAnchor { field?: string; block?: string; text?: string }

export interface CommentAuthor {
  kind: 'user' | 'token'
  id: string
  /** The person's current name; "Former member" when the account was deleted (or is not on this server: a restored or copied comment). */
  name: string
  /** Set when an agent wrote it (an agent credential acting for the person, or a project token). */
  agent: { label: string; via: string | null } | null
  /** TES-538: the person's account no longer exists here. No email, no link, never notified. */
  former?: true
}

/** TES-538: what a person whose account is gone is called, as an author, in a mention and as who resolved or trashed (TES-476: one constant with person values). */
export { FORMER_MEMBER }

export interface CommentView {
  id: string
  threadId: string
  documentId: string
  documentType: string
  dataset: string
  /** The text, mentions as <@user id>. Empty for a trashed first comment shown as a placeholder (`trashed`). */
  body: string
  /** The mentioned people with their current names (`former`: the account is gone, shown as "Former member"). */
  mentions: { id: string; name: string; former?: true }[]
  author: CommentAuthor
  createdAt: string
  editedAt: string | null
  /** Set in the Trash list, and on the placeholder of a trashed first comment whose thread has replies. */
  trashed?: { at: string; by: string; expiresAt: string | null } | null
  /** What the caller may do with it. `purge`: delete it for good (project admins, comments in the Trash). `react`: add a reaction (people). */
  can: { edit: boolean; trash: boolean; restore: boolean; purge: boolean; react: boolean }
  /** feat/comment-attachments: the files, in order, with signed URLs (empty on a placeholder). */
  attachments: AttachmentView[]
  /** feat/comment-attachments: emoji reactions, most used first. */
  reactions: ReactionView[]
}

export interface ThreadView {
  id: string
  documentId: string
  documentType: string
  dataset: string
  anchor: CommentAnchor | null
  status: 'open' | 'resolved'
  resolved: { at: string; by: { id: string; name: string } } | null
  comments: CommentView[]
  /** The newest comment's time. */
  lastActivityAt: string
  /** Set on lists across documents: the document's title as the caller sees it. */
  documentTitle?: string
  /** feat/comment-attachments: set by awaiting: "me". */
  waiting?: WaitingView
}

/** feat/comment-attachments: a document with threads waiting for the caller (awaiting: "me"). */
/** TES-638: one page of a list in its natural order (or reversed), with the paging answer. */
type Pager = <T>(all: T[]) => { items: T[]; info: PageInfo }
export interface WaitingDocument { id: string; type: string; title: string; studioUrl: string; threads: number; oldestAt: string }

export interface CommentNotification {
  id: string
  /** A mention in a comment, a reply in a thread, or (TES-482 N3) a mention in the text of a page. */
  reason: 'mention' | 'reply' | 'text_mention' | 'note' | 'inbox'
  createdAt: string
  readAt: string | null
  /** The comment; null for a mention in page text. */
  comment: { id: string; threadId: string; excerpt: string; author: CommentAuthor; createdAt: string } | null
  /** TES-482 (N3), reason text_mention: where the mention is (field, block) and the block's text now. */
  mention?: TextMentionNotice['mention']
  /** TES-586, reason note: a note the person follows changed, was commented on, or reminds them. */
  note?: { kind: 'updated' | 'comment' | 'reminder'; excerpt: string; author: CommentAuthor | null; count?: number; at?: string }
  /** The document of a comment or a page mention; null for a discussion post (TES-585: `discussion` is set instead). */
  document: { id: string; type: string; dataset: string; title: string; /** TES-586: a note's emoji icon */ icon?: string } | null
  /** TES-585: a post in a project discussion: the discussion and the post's number. */
  discussion?: { id: string; title: string; post: number }
  /** TES-771, reason inbox: a notification of the Inbox (src/inbox/notify.ts): its kind, the line, where it leads. */
  inbox?: { kind: string; title: string; text?: string; path: string; taskId?: string; actor: { kind: string; id: string; label: string } | null }
}

/**
 * TES-586: another source of the bell (CommentService.notifications): its notices, newest first, only those the person
 * may still read, and how many are unread; `markRead` takes ids of its own (others are ignored) or all, `markUnread`
 * ids of its own (TES-853: the Inbox's read: false).
 */
export interface NoticeSource {
  list(app: App, access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): { notices: CommentNotification[]; unread: number }
  markRead(app: App, userId: string, projectId: string, o: { ids?: string[]; all?: boolean }): number
  markUnread(app: App, userId: string, projectId: string, ids: string[]): number
}
const noticeSources: NoticeSource[] = []
export function registerNoticeSource(s: NoticeSource) { if (!noticeSources.includes(s)) noticeSources.push(s) }

/**
 * TES-586: told after a comment is added (not a dry run): the comment, its document, the people it already notified.
 * Also after an edit that adds mentions (`edited`): `mentions` is then only the people the edit added (else every
 * person the comment mentions).
 */
export type CommentListener = (ctx: Ctx, comment: { id: string; threadId: string; documentId: string; body: string; mentions: string[]; author: { kind: 'user' | 'token'; id: string; agent: string | null } }, doc: Doc, notified: Set<string>, o: { emails: boolean; edited?: true }) => void
const commentListeners: CommentListener[] = []
export function onCommentAdded(l: CommentListener) { if (!commentListeners.includes(l)) commentListeners.push(l) }

type Row = {
  id: string; project_id: string; dataset_id: string; document_id: string; document_type: string; document_created_at: string; thread_id: string; anchor: string | null
  body: string; mentions: string; author_kind: string; author_id: string; agent: string | null; created_at: string; edited_at: string | null; resolved_at: string | null
  resolved_by: string | null; deleted_at: string | null; deleted_by: string | null; purged_at?: string | null
}

/** TES-538: a comment as a snapshot holds it: its row without the project and the dataset. */
export type SnapshotComment = Omit<Row, 'project_id' | 'dataset_id' | 'purged_at'> & { purged_at: string | null
  /** feat/comment-attachments: the files (their bytes travel as blobs/comment-files/<file>) and the reactions. */
  attachments?: SnapshotAttachment[]; reactions?: { user_id: string; emoji: string; created_at: string }[] }
type ReactionRow = { comment_id: string; user_id: string; emoji: string; created_at: string }
/** TES-585: a row of `comments` (a comment on a document, or a post of a project discussion: dataset_id null). */
export type CommentRow = Row
/** TES-585: what a comment view needs besides the row: the project and the caller (a discussion has no dataset). */
export interface ViewCtx { project: Project; access: Access }
/** TES-850: whether the caller may comment on a document, per request context (CommentService.#mayComment). */
const MAY_COMMENT = new WeakMap<object, Map<string, boolean>>()
/** TES-585: where a comment view is: its dataset name (attachment URLs, `dataset`) and whether the caller moderates there. */
export interface ViewScope { dataset: string; admin: boolean }
/** Attachments and reactions of the comments of one answer, loaded once. */
interface Extras { files: Map<string, AttachmentRow[]>; reactions: Map<string, ReactionRow[]>; label: (id: string) => string }

/** The documents of a set by base id: the type and creation time of the version comments see (the draft, else the published one). */
function identities(docs: Iterable<Doc>): Map<string, { type: string; createdAt: string }> {
  const drafts = new Map<string, Doc>(), published = new Map<string, Doc>()
  for (const d of docs) {
    if (typeof d._id !== 'string' || typeof d._type !== 'string') continue
    if (d._id.startsWith('drafts.')) drafts.set(d._id.slice(7), d)
    else if (!d._id.includes('.')) published.set(d._id, d) // not `versions.…` or dotted system ids
  }
  const out = new Map<string, { type: string; createdAt: string }>()
  for (const [id, d] of published) out.set(id, { type: d._type, createdAt: createdAtOf(d) })
  for (const [id, d] of drafts) out.set(id, { type: d._type, createdAt: createdAtOf(d) })
  return out
}

const ID = /^[A-Za-z0-9_-]{1,64}$/
const DOC = /^[A-Za-z0-9_-]{1,200}$/
const TYPE = /^[A-Za-z_][A-Za-z0-9_.-]{0,127}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/
/** Clocks of two servers differ a little: a time up to this far ahead of ours is accepted from a snapshot. */
const CLOCK_SKEW_MS = 5 * 60_000
/**
 * TES-538: the author or actor id of a person this server cannot vouch for (a comment restored from a file it did not
 * sign). Shown as "Former member"; `~` is in no id, so it never matches a user or a token, and no mention parses it.
 */
export const FORMER_ID = '~former'
const str = (v: unknown, max: number): v is string => typeof v === 'string' && v.length <= max
const actorId = (v: unknown): v is string => typeof v === 'string' && (v === FORMER_ID || ID.test(v))
const parse = (v: string): unknown => { try { return JSON.parse(v) } catch { return undefined } }

/** An anchor as the write path accepts it (#anchor, without the field's existence: a later schema may have dropped it); the normalized JSON, null, or false when invalid. */
function anchorJson(v: unknown): string | null | false {
  if (v === null || v === undefined) return null
  const a = typeof v === 'string' ? parse(v) : undefined
  if (a === null) return null
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false
  const o = a as Record<string, unknown>
  if (Object.keys(o).some((k) => !['field', 'block', 'text'].includes(k))) return false
  const out: CommentAnchor = {}
  if (o.field !== undefined) { if (!str(o.field, 200) || !fieldPath(o.field)) return false; out.field = o.field }
  if (o.block !== undefined) { if (!str(o.block, 64) || !BLOCK_KEY.test(o.block) || !out.field) return false; out.block = o.block }
  if (o.text !== undefined) { if (!str(o.text, COMMENT_LIMITS.quote) || !o.text.trim()) return false; out.text = o.text }
  return Object.keys(out).length ? JSON.stringify(out) : null
}

/** An agent tag ({ label, via? }); the normalized JSON, null, or false when invalid. */
function agentJson(v: unknown): string | null | false {
  if (v === null || v === undefined) return null
  const a = typeof v === 'string' ? parse(v) : undefined
  if (!a || typeof a !== 'object' || Array.isArray(a)) return false
  const o = a as Record<string, unknown>
  if (!str(o.label, 200) || !o.label.trim() || !(o.via === undefined || o.via === null || str(o.via, 64))) return false
  return JSON.stringify({ label: o.label, via: o.via ?? null })
}

/**
 * A record of a snapshot's comments file, checked like the write path checks a comment (a target is not trusted to
 * hold what we wrote): ids, the document, the text and its limit, mentions (an array of at most 20 ids), the anchor,
 * the agent tag, and every time an ISO time that is not in the future. null when it is not one.
 */
function snapshotRecord(v: unknown, now: number): SnapshotComment | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  if (!str(r.id, 64) || !ID.test(r.id) || !str(r.thread_id, 64) || !ID.test(r.thread_id) || !str(r.document_id, 200) || !DOC.test(r.document_id)) return null
  if (!str(r.document_type, 128) || !TYPE.test(r.document_type) || !str(r.document_created_at, 64)) return null
  if (!str(r.body, COMMENT_LIMITS.body)) return null
  if ((r.author_kind !== 'user' && r.author_kind !== 'token') || !actorId(r.author_id)) return null
  for (const k of ['resolved_by', 'deleted_by'] as const) if (r[k] !== null && r[k] !== undefined && !actorId(r[k])) return null
  const time = (t: unknown, required: boolean) => (t === null || t === undefined ? !required : str(t, 40) && ISO.test(t) && Number.isFinite(Date.parse(t)) && Date.parse(t) <= now + CLOCK_SKEW_MS)
  if (!time(r.created_at, true)) return null
  for (const k of ['edited_at', 'resolved_at', 'deleted_at', 'purged_at'] as const) if (!time(r[k], false)) return null
  const mentions = typeof r.mentions === 'string' ? parse(r.mentions) : undefined
  if (!Array.isArray(mentions) || mentions.length > COMMENT_LIMITS.mentions || !mentions.every((m) => typeof m === 'string' && ID.test(m))) return null
  const anchor = anchorJson(r.anchor)
  const agent = agentJson(r.agent)
  if (anchor === false || agent === false) return null
  const ok = (s: unknown) => (s ?? null) as string | null
  return {
    id: r.id, thread_id: r.thread_id, document_id: r.document_id, document_type: r.document_type, document_created_at: r.document_created_at,
    anchor, body: r.body, mentions: JSON.stringify([...new Set(mentions as string[])]), author_kind: r.author_kind, author_id: r.author_id, agent,
    created_at: r.created_at as string, edited_at: ok(r.edited_at), resolved_at: ok(r.resolved_at), resolved_by: ok(r.resolved_by), deleted_at: ok(r.deleted_at), deleted_by: ok(r.deleted_by), purged_at: ok(r.purged_at),
  }
}

/** The document comments are about: its base id, the version the caller reads, its type and its creation time. */
interface Target { id: string; doc: Doc; type: TypeDef | undefined; createdAt: string }

/** A document's creation time: kept by drafts, publishing, edits and a Trash restore; new on a new document with a reused id. */
const createdAtOf = (doc: Doc) => (typeof doc._createdAt === 'string' ? doc._createdAt : '')
/** Was the comment written on this very document (not on an earlier one with the same id, or of another type)? */
const belongs = (r: { document_type: string; document_created_at: string }, d: Target) => r.document_type === d.doc._type && r.document_created_at === d.createdAt

/** "See as another user" reads comments but writes nothing in that person's name. */
function seeAsWrite(a: Access) {
  if (a.principal.kind === 'user' && a.principal.seeAs) {
    throw new SepareError(403, 'comments_see_as', 'Comments cannot be written while you see the Studio as another user', { hint: 'Exit "See as another user" first: a comment carries its author\'s name' })
  }
}

const MENTION = /<@([A-Za-z0-9_-]{1,64})>/g
/** A mention as page text writes it: @[Name](user:<id>) (src/content/markdown.ts). */
const PAGE_MENTION = /@\[(?:\\.|[^\[\]\\])*\]\(user:([A-Za-z0-9_-]{1,64})\)/g
const BLOCK_KEY = /^[A-Za-z0-9_-]{1,64}$/
/** TES-670: an anchor's field path is the strict path of paths.ts (`seo.title`, `title.pt-BR`, `body[_key=="a1"]`), up to 200 characters. */
const fieldPath = (v: unknown): v is string => canonicalPath(v, 200) !== null && !(v as string).includes("[-") // an anchor names an item by key or position, not from the end
const n = (v: unknown) => Number(v ?? 0)

/** The mentioned user ids of a text, in order, once each. */
export function mentionsOf(body: string): string[] {
  return [...new Set([...body.matchAll(MENTION)].map((m) => m[1]))]
}

/** The text of a comment write (TES-585: also of a discussion post); empty is allowed when it carries files (`files`). */
export function commentBody(v: unknown, files = false): string {
  if (files && (v === undefined || v === null || (typeof v === 'string' && !v.trim()))) return ''
  if (typeof v !== 'string' || !v.trim()) throw badRequest('body is required: the comment\'s text', undefined, 'Mention a person with <@user id> (GET …/comments/<dataset>/people?documentId=… lists who you may mention)')
  // 0.121: a mention written the way page text and notes write it, @[Name](user:<id>), is stored as <@id> too, so one
  // mention syntax works in comments, discussions, notes and pages.
  const body = v.trim().replace(/\r\n?/g, '\n').replace(PAGE_MENTION, '<@$1>')
  if (body.length > COMMENT_LIMITS.body) throw new SepareError(422, 'comment_too_long', `A comment has at most ${COMMENT_LIMITS.body} characters (${body.length} given)`, { hint: 'Split it into several comments' })
  return body
}

/** Who writes a comment (TES-585: also a discussion post): the person (also through an agent credential, `agent` tagged), else the project token. */
export function commentAuthorOf(a: Access): { kind: 'user' | 'token'; id: string; agent: string | null } {
  const person = personOf(a)
  const tag = a.agent ?? (a.principal.kind === 'user' ? a.principal.agent : undefined)
  const agent = tag ? JSON.stringify({ label: (tag as { label?: string }).label ?? 'Agent', via: (tag as { via?: string }).via ?? null }) : null
  if (person) return { kind: 'user', id: person, agent }
  if (a.principal.kind === 'token') return { kind: 'token', id: a.principal.token.id, agent: JSON.stringify({ label: a.principal.token.label, via: a.principal.via ?? 'api' }) }
  throw new SepareError(403, 'comments_forbidden', 'This credential cannot write comments')
}

/** The per-author rate limit of comments in a project (TES-585: discussion posts count with them): 429 comment_rate_limited. */
export function assertCommentRate(app: App, projectId: string, authorId: string, now = nowIso()): void {
  const since = new Date(Date.parse(now) - COMMENT_LIMITS.rateWindowMs).toISOString()
  // Rows from the future (a clock that ran ahead) never count: nobody is locked out by them.
  const recent = stmt(app.admin.db, 'SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND author_id = ? AND created_at >= ? AND created_at <= ?').get(projectId, authorId, since, now) as { n: number | bigint }
  if (n(recent.n) >= COMMENT_LIMITS.perAuthor) {
    throw new SepareError(429, 'comment_rate_limited', `At most ${COMMENT_LIMITS.perAuthor} comments in ${COMMENT_LIMITS.rateWindowMs / 60_000} minutes per author and project`, {
      details: { retryAfterSeconds: Math.ceil(COMMENT_LIMITS.rateWindowMs / 1000) }, hint: 'Wait a few minutes, or put several points into one comment',
    })
  }
}

/**
 * TES-585: more notifications of a person in a project, merged into the bell's list (CommentService.notifications):
 * the discussions module registers its posts' notifications here (src/discussions/service.ts), so this file needs no
 * import of it. Each provider checks its own module switch and access.
 */
export type NotificationProvider = (access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }) => { notices: CommentNotification[]; unread: number }


/** The pending (or own) attachment ids of a write: undefined when the field is absent. */
function attachmentIds(v: unknown): string[] | undefined {
  if (v === undefined || v === null) return undefined
  if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw badRequest('attachments must be an array of attachment ids', undefined, '["catt_…"]: upload each file first with POST …/comments/<dataset>/attachments')
  return v as string[]
}

const notEnabled = (type: string) => new SepareError(422, 'comments_not_enabled', `Documents of the type "${type}" have no comments`, {
  details: { type },
  hint: `Turn on comments for this type in the schema: options.comments = true (Studio: Schema › ${type} › Comments; MCP upsert_type)`,
})
const commentNotFound = (id: string) => new SepareError(404, 'comment_not_found', `Comment ${id.slice(0, 80)} not found`, {
  hint: 'List the comments of the document (GET …/comments/<dataset>?documentId=<id>, MCP list_comments); trashed comments are in the Trash (GET …/trash/<dataset>?kind=comments, MCP list_deleted_documents { kind: "comments" })',
})

/** When a trashed comment or discussion post is deleted for good: the project's history retention, null when it keeps everything. */
export function trashExpiry(project: Project, deletedAt: string): string | null {
  const hs = historySettings(project.settings)
  return hs.retention ? new Date(Date.parse(deletedAt) + hs.days * 864e5).toISOString() : null
}

export class CommentService {
  app: App
  /** TES-585: notifications of other modules the bell merges in (installDiscussions registers the discussion posts'). */
  noticeProviders: NotificationProvider[] = []
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }

  // ================================================================ access

  /**
   * Who may use comments in this dataset at all (each document is checked on its own): see the header. `write`
   * also refuses "See as another user".
   */
  check(ctx: Ctx, o: { write?: boolean } = {}): void {
    const a = ctx.access
    if (a.principal.kind === 'anonymous') throw unauthorized('Comments are private: sign in to the Studio or send a token', 'Send Authorization: Bearer <token> (a person\'s agent credential, or a project token with content:write)')
    if (!can(a, 'content:read', ctx.ds.name)) {
      throw new SepareError(403, 'comments_forbidden', 'Comments need read access to the dataset', { hint: 'Ask a project admin for a role (or a token) with content:read in this dataset' })
    }
    if (!personOf(a) && !can(a, 'content:write', ctx.ds.name)) {
      throw new SepareError(403, 'comments_forbidden', 'Comments are private: a project token reads and writes them only with content:write', {
        hint: 'Website tokens never read comments. Use a token with content:write (an editorial or agent token), or a person\'s agent credential (MCP OAuth or a personal agent token)',
      })
    }
    if (o.write) {
      seeAsWrite(a)
      // TES-538: a frozen dataset (a restore, a copy, a promotion, a manual freeze) refuses comment writes too, so none
      // is written between a restore's safety snapshot and its comments step.
      assertDatasetWritable(this.app.admin, ctx.project.id, ctx.ds.name)
    }
  }

  /** The document a comment belongs to, as the caller may read it (its draft, else the published version). */
  document(ctx: Ctx, id: unknown): Target {
    if (typeof id !== 'string' || !id || id.length > 200 || /\s/.test(id)) throw badRequest('documentId must be a document id', undefined, 'e.g. "documentId": "handbook-onboarding"')
    const base = baseOf(id)
    const raw = this.app.store.load(ctx.ds)
    const doc = raw.get(`drafts.${base}`) ?? raw.get(base)
    if (!doc || !this.app.content.canRead(ctx, doc)) {
      throw new SepareError(404, 'not_found', `Document ${base} not found`, {
        details: { documentId: base },
        hint: 'Check the id. A document in the Trash has no comments until it is restored; documents the credential may not read do not exist for it.',
      })
    }
    // TES-586: a note's discussion belongs to the notes module (canRead refuses notes while it is off); every other
    // document's comments to the comments module. The comment routes are open while either is on (src/modules.ts).
    if (!isNoteDoc(doc) && !this.enabled(ctx.project.id)) throw moduleDisabled('comments', ctx.project.id)
    return { id: base, doc, type: this.app.schemas.get(ctx.project.id).get(doc._type), createdAt: createdAtOf(doc) }
  }

  /** The document of a comment write or list: readable, of a type with comments. */
  #commentable(ctx: Ctx, id: unknown, write = false): Target {
    const d = this.document(ctx, id)
    if (!commentsEnabled(d.type)) throw notEnabled(d.doc._type)
    // TES-556: on a restricted document, writing a comment takes the comment level (view reads the discussion only).
    // TES-852: on a locked one too: its general access "view" reads the discussion, "comment" also writes in it.
    if (write) { const no = this.app.sharing.refusal(ctx, d.doc, 'comment'); if (no) throw no }
    return d
  }

  /** feat/comment-attachments: before an upload, may the caller comment on this document at all? */
  assertCanComment(ctx: Ctx, documentId: unknown): void {
    this.check(ctx, { write: true })
    this.#commentable(ctx, documentId, true)
  }

  /**
   * feat/comment-attachments: may the caller fetch this attachment without a signed URL? A pending upload: only its
   * uploader. A sent one: whoever may read its comment (the document's read access and comments; a comment in the Trash
   * only its author or a project admin; a purged one nobody). 404 otherwise, as if it did not exist.
   */
  assertCanSeeAttachment(ctx: Ctx, a: AttachmentRow): void {
    this.check(ctx)
    const gone = () => new SepareError(404, 'comment_attachment_not_found', 'Attachment not found', { hint: 'List the comment again (its answer carries fresh signed URLs)' })
    if (a.dataset_id !== ctx.ds.id) throw gone()
    if (!a.comment_id) {
      const me = personOf(ctx.access) ?? (ctx.access.principal.kind === 'token' ? ctx.access.principal.token.id : null)
      if (me !== a.uploaded_by) throw gone()
      return
    }
    let r: Row
    try { r = this.#row(ctx, a.comment_id) } catch (e) { if (e instanceof SepareError && e.status === 404) throw gone(); throw e }
    if (r.purged_at) throw gone()
    if (r.deleted_at && !this.#isAuthor(ctx.access, r) && !can(ctx.access, 'admin', ctx.ds.name)) throw gone()
  }

  /** feat/comment-attachments: the document of a comment the caller may read (404 otherwise). */
  documentOfComment(ctx: Ctx, id: unknown): string {
    this.check(ctx)
    return this.#row(ctx, id).document_id
  }

  /**
   * feat/comment-attachments: the state of an attachment's comment for a signed URL: live, in the Trash (then the
   * signature is not enough: only its author and admins see it), or gone (purged, deleted).
   */
  attachmentState(a: AttachmentRow): 'live' | 'trashed' | 'gone' {
    if (!a.comment_id) return 'live'
    const r = stmt(this.#db, 'SELECT purged_at, deleted_at, document_id, document_type, document_created_at FROM comments WHERE id = ?').get(a.comment_id) as
      { purged_at: string | null; deleted_at: string | null; document_id: string; document_type: string; document_created_at: string } | undefined
    if (!r || r.purged_at) return 'gone'
    // Security review: the document must be live too (in the Trash its comments are hidden from everyone, as in lists).
    const ds = this.app.admin.datasets(a.project_id).find((d) => d.id === a.dataset_id)
    const raw = ds ? this.app.store.load(ds) : undefined
    const doc = raw ? (raw.get(`drafts.${r.document_id}`) ?? raw.get(r.document_id)) : undefined
    if (!doc || doc._type !== r.document_type || createdAtOf(doc) !== r.document_created_at) return 'gone'
    return r.deleted_at ? 'trashed' : 'live'
  }

  /**
   * Security review: before a write fetches anything ({ url }, { assetId }): an edit is the author's (`comment_not_yours`)
   * and not in the Trash; a reply's thread is there. Then the same checks run again in the write itself.
   */
  assertCanEdit(ctx: Ctx, id: unknown): void {
    this.check(ctx, { write: true })
    const r = this.#row(ctx, id)
    if (r.deleted_at) throw new SepareError(409, 'comment_trashed', 'This comment is in the Trash', { hint: `Restore it first from the Trash: POST …/trash/<dataset>/restore { "kind": "comments", "id" } (MCP restore_deleted_document { kind: "comments" })` })
    if (!this.#isAuthor(ctx.access, r)) throw new SepareError(403, 'comment_not_yours', 'Only the author can edit a comment', { hint: 'Reply instead. Admins can move someone else\'s comment to the Trash, but nobody edits it' })
    this.#commentable(ctx, r.document_id, true)
  }

  /** Is the caller the author (the person, or the project token itself)? */
  #isAuthor(a: Access, r: Row): boolean {
    const person = personOf(a)
    if (r.author_kind === 'user') return !!person && person === r.author_id
    return !person && a.principal.kind === 'token' && a.principal.token.id === r.author_id
  }

  // ================================================================ views

  #nameOf(kind: string, id: string, agent: string | null): string {
    if (kind === 'token') return parseJsonColumn<{ label?: string }>(agent, {}).label || 'API token'
    const u = this.app.admin.userById(id)
    return u ? (u.name || u.email) : FORMER_MEMBER
  }

  /** Is this a person's id whose account is gone (deleted, or not on this server after a restore or a copy)? */
  #former(id: string): boolean { return !this.app.admin.userById(id) }

  /** Who resolved or trashed: a person's name, "Former member" for a person whose account is gone, else (a project token) "API token". */
  #actorName(id: string): string {
    const u = id ? this.app.admin.userById(id) : undefined
    if (u) return u.name || u.email
    return id.startsWith('usr_') || id === FORMER_ID ? FORMER_MEMBER : 'API token'
  }

  #author(r: Row): CommentAuthor {
    const tag = parseJsonColumn<{ label?: string; via?: string } | null>(r.agent, null)
    const user = r.author_kind !== 'token'
    return { kind: user ? 'user' : 'token', id: r.author_id, name: this.#nameOf(r.author_kind, r.author_id, r.agent), agent: tag ? { label: tag.label ?? 'Agent', via: tag.via ?? null } : null,
      ...(user && this.#former(r.author_id) ? { former: true as const } : {}) }
  }

  /** feat/comment-attachments: the attachments and reactions of these comments, and the people labels of this caller. */
  #extras(ctx: ViewCtx, ids: string[]): Extras {
    const reactions = new Map<string, ReactionRow[]>()
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      if (!part.length) continue
      for (const x of stmt(this.#db, `SELECT comment_id, user_id, emoji, created_at FROM comment_reactions WHERE comment_id IN (${part.map(() => '?').join(',')}) ORDER BY created_at, user_id`).all(...part) as ReactionRow[]) {
        const l = reactions.get(x.comment_id) ?? []
        l.push(x)
        reactions.set(x.comment_id, l)
      }
    }
    const labels = peopleLabels(this.app, ctx.project, ctx.access)
    return { files: commentAttachments(this.app).of(ids), reactions, label: (id) => labels.label(id).name }
  }

  #reactionViews(ctx: ViewCtx, list: ReactionRow[], label: (id: string) => string): ReactionView[] {
    const me = personOf(ctx.access)
    const by = new Map<string, ReactionRow[]>()
    for (const x of list) { const l = by.get(x.emoji) ?? []; l.push(x); by.set(x.emoji, l) }
    return [...by.entries()].map(([emoji, l]) => ({ emoji, count: l.length, mine: !!me && l.some((x) => x.user_id === me), people: l.slice(0, 50).map((x) => ({ id: x.user_id, name: label(x.user_id) })), first: l[0].created_at }))
      .sort((a, b) => b.count - a.count || a.first.localeCompare(b.first)).map(({ first: _f, ...v }) => v)
  }

  #view(ctx: ViewCtx, r: Row, o: { placeholder?: boolean; extras?: Extras; scope?: ViewScope } = {}): CommentView {
    const extras = o.placeholder ? null : (o.extras ?? this.#extras(ctx, [r.id]))
    const mine = this.#isAuthor(ctx.access, r)
    const dataset = o.scope?.dataset ?? (ctx as Ctx).ds.name
    const admin = o.scope ? o.scope.admin : can(ctx.access, 'admin', dataset)
    const trashed = r.deleted_at ? { at: r.deleted_at, by: this.#actorName(r.deleted_by ?? ''), expiresAt: trashExpiry(ctx.project, r.deleted_at) } : null
    const listed = parseJsonColumn<unknown>(r.mentions, [])
    const ids = Array.isArray(listed) ? listed.filter((x): x is string => typeof x === 'string') : []
    return {
      id: r.id, threadId: r.thread_id, documentId: r.document_id, documentType: r.document_type, dataset,
      body: o.placeholder ? '' : r.body, mentions: o.placeholder ? [] : ids.map((id) => ({ id, name: this.#nameOf('user', id, null), ...(this.#former(id) ? { former: true as const } : {}) })),
      author: this.#author(r), createdAt: r.created_at, editedAt: r.edited_at, ...(trashed ? { trashed } : {}),
      can: { edit: !trashed && mine, trash: !trashed && (mine || admin), restore: !!trashed && !r.purged_at && (mine || admin), purge: !!trashed && !r.purged_at && admin,
        react: !trashed && !o.placeholder && !!personOf(ctx.access) && !(ctx.access.principal.kind === 'user' && ctx.access.principal.seeAs) && (!!o.scope || this.#mayComment(ctx as Ctx, r.document_id)) },
      attachments: extras ? (extras.files.get(r.id) ?? []).map((a) => commentAttachments(this.app).view(ctx.project.id, dataset, a)) : [],
      reactions: extras ? this.#reactionViews(ctx, extras.reactions.get(r.id) ?? [], extras.label) : [],
    }
  }

  /** TES-850: may the caller write in this document's discussion (react, resolve)? Memoized per request context. */
  #mayComment(ctx: Ctx, documentId: string): boolean {
    if (!ctx.ds || !this.app.sharing.any(ctx.project.id)) return true
    let memo = MAY_COMMENT.get(ctx)
    if (!memo) MAY_COMMENT.set(ctx, (memo = new Map()))
    let ok = memo.get(documentId)
    if (ok === undefined) {
      const raw = this.app.store.load(ctx.ds)
      const doc = raw.get(`drafts.${documentId}`) ?? raw.get(documentId)
      memo.set(documentId, (ok = !doc || !this.app.sharing.refusal(ctx, doc, 'comment')))
    }
    return ok
  }

  /**
   * TES-585: comment views of rows outside a dataset (the posts of a project discussion, src/discussions/service.ts):
   * the same text, mentions, author, files and reactions, with `scope` for the attachment URLs and moderation.
   */
  views(ctx: ViewCtx, rows: Row[], scope: ViewScope): CommentView[] {
    const extras = this.#extras(ctx, rows.filter((r) => !r.deleted_at).map((r) => r.id))
    return rows.map((r) => this.#view(ctx, r, { extras, scope }))
  }

  /** TES-585: the one-line excerpt of a comment (the bell, emails, waiting lists). */
  excerpt(r: Pick<Row, 'body'>, files: number): string {
    return this.#excerpt(r, (id) => this.#nameOf('user', id, null), files)
  }

  /** TES-585: the author of a comment row as views show it. */
  author(r: Row): CommentAuthor { return this.#author(r) }

  /** Threads of rows (live comments; a trashed first comment with live replies stays as a placeholder). */
  #threads(ctx: Ctx, rows: Row[]): ThreadView[] {
    const byThread = new Map<string, Row[]>()
    for (const r of rows) { const l = byThread.get(r.thread_id) ?? []; l.push(r); byThread.set(r.thread_id, l) }
    const out: ThreadView[] = []
    const extras = this.#extras(ctx, rows.filter((r) => !r.deleted_at).map((r) => r.id))
    for (const [tid, list] of byThread) {
      const root = list.find((r) => r.id === tid)
      if (!root) continue // only written by hand: the first comment is never deleted while replies live (expireTrashed)
      const live = list.filter((r) => !r.deleted_at)
      if (!live.length) continue
      const comments = live.map((r) => this.#view(ctx, r, { extras }))
      if (root.deleted_at) comments.unshift(this.#view(ctx, root, { placeholder: true }))
      comments.sort((a, b) => Number(b.id === tid) - Number(a.id === tid) || a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id)) // the first comment first, also within one millisecond
      out.push({
        id: tid, documentId: root.document_id, documentType: root.document_type, dataset: ctx.ds.name, anchor: parseJsonColumn<CommentAnchor | null>(root.anchor, null),
        status: root.resolved_at ? 'resolved' : 'open',
        resolved: root.resolved_at ? { at: root.resolved_at, by: { id: root.resolved_by ?? '', name: this.#actorName(root.resolved_by ?? '') } } : null,
        comments, lastActivityAt: live.map((r) => r.created_at).sort().at(-1)!,
      })
    }
    return out
  }

  /** The comments of this very document: its id, type and creation time (a new document with a reused id has none). */
  #rowsOf(ds: Dataset, d: Target): Row[] {
    return stmt(this.#db, 'SELECT * FROM comments WHERE dataset_id = ? AND document_id = ? AND document_type = ? AND document_created_at = ? ORDER BY created_at, id')
      .all(ds.id, d.id, d.doc._type, d.createdAt) as Row[]
  }

  /** A comment of the dataset whose document the caller may read, is of a type with comments and is the one it was written on. */
  #row(ctx: Ctx, id: unknown, write = false): Row {
    if (typeof id !== 'string' || !id) throw badRequest('A comment id is required')
    const r = stmt(this.#db, 'SELECT * FROM comments WHERE id = ? AND dataset_id = ?').get(id, ctx.ds.id) as Row | undefined
    if (!r) throw commentNotFound(id)
    let d: Target
    try { d = this.#commentable(ctx, r.document_id, write) } catch (e) {
      if (e instanceof SepareError && e.status === 404) throw commentNotFound(id)
      throw e
    }
    if (!belongs(r, d)) throw commentNotFound(id)
    return r
  }

  /** The first comment of a comment's thread (a reply whose thread start is gone, which only happens by hand, is 404). */
  #root(r: Row): Row {
    const root = (r.id === r.thread_id ? r : stmt(this.#db, 'SELECT * FROM comments WHERE id = ? AND dataset_id = ?').get(r.thread_id, r.dataset_id)) as Row | undefined // TES-585 review: never a row of another dataset or a discussion
    if (!root) throw commentNotFound(r.id)
    return root
  }

  // ================================================================ reads

  /**
   * The threads of one document, or (without `documentId`) of every document in the dataset the caller may read,
   * newest activity first. `status`: open (default), resolved or all. `trashed: true` lists the caller's trashed
   * comments instead (an admin's: everyone's), each with when it leaves the Trash. TES-638: `page` and `pageSize`
   * (default and max 200) page through them, with the paging contract's answer (src/lib/paging.ts). The one sort is
   * `time`: within one document the thread's start (oldest first), across documents its last activity (newest first),
   * in the Trash when it was deleted (newest first), waiting for you since when (oldest first); `order` reverses it.
   */
  list(ctx: Ctx, q: { documentId?: unknown; status?: unknown; trashed?: boolean; awaiting?: unknown; page?: unknown; pageSize?: unknown; sort?: unknown; order?: unknown }): ({ threads: ThreadView[]; documents?: WaitingDocument[] } | { trashed: CommentView[] }) & PageInfo {
    this.check(ctx)
    if (q.awaiting !== undefined && q.awaiting !== '' && q.awaiting !== null && q.awaiting !== 'me') throw badRequest('awaiting must be "me": the open threads that wait for your answer', undefined, 'GET …/comments/<dataset>?awaiting=me (MCP list_comments { awaiting: "me" })')
    const status = (q.status ?? 'open') as CommentStatus
    if (!COMMENT_STATUSES.includes(status)) throw badRequest(`status must be one of ${COMMENT_STATUSES.join(', ')}`)
    const one = q.documentId !== undefined && q.documentId !== '' ? this.#commentable(ctx, q.documentId) : null
    const natural: SortOrder = q.trashed ? 'desc' : q.awaiting === 'me' || one ? 'asc' : 'desc'
    const paging = readPaging(q, { sorts: ['time'] as const, defaultOrder: natural, defaultPageSize: COMMENT_LIMITS.threads, maxPageSize: COMMENT_LIMITS.threads })
    const page: Pager = <T>(all: T[]) => ({ items: (paging.order === natural ? all : [...all].reverse()).slice(paging.offset, paging.offset + paging.pageSize), info: pageInfo(paging, all.length) })
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    // Across documents: each document once, readable by the caller, of a type with comments, and the very document
    // the comments were written on.
    const targets = new Map<string, Target | null>()
    const targetOf = (r: { document_id: string; document_type: string; document_created_at: string }): Target | null => {
      if (one) return belongs(r, one) ? one : null
      if (!targets.has(r.document_id)) {
        let d: Target | null = null
        try { const x = this.document(ctx, r.document_id); d = commentsEnabled(x.type) ? x : null } catch { d = null }
        targets.set(r.document_id, d)
      }
      const d = targets.get(r.document_id)!
      return d && belongs(r, d) ? d : null
    }

    if (q.trashed) {
      const admin = can(ctx.access, 'admin', ctx.ds.name)
      // A purged first comment (its text gone, kept as its thread's placeholder) is no longer in the Trash.
      const rows = (one ? this.#rowsOf(ctx.ds, one).filter((r) => r.deleted_at && !r.purged_at)
        : stmt(this.#db, 'SELECT * FROM comments WHERE dataset_id = ? AND deleted_at IS NOT NULL AND purged_at IS NULL').all(ctx.ds.id) as Row[])
        .filter((r) => targetOf(r) && (admin || this.#isAuthor(ctx.access, r)))
        .sort((a, b) => b.deleted_at!.localeCompare(a.deleted_at!) || a.id.localeCompare(b.id))
      const p = page(rows)
      const extras = this.#extras(ctx, p.items.map((r) => r.id))
      return { trashed: p.items.map((r) => this.#view(ctx, r, { extras })), ...p.info }
    }
    if (q.awaiting === 'me') return this.#awaiting(ctx, one, targetOf, page)

    if (one) {
      const threads = this.#threads(ctx, this.#rowsOf(ctx.ds, one)).filter((t) => status === 'all' || t.status === status)
        .sort((a, b) => a.comments[0].createdAt.localeCompare(b.comments[0].createdAt) || a.id.localeCompare(b.id))
      const p = page(threads)
      return { threads: p.items, ...p.info }
    }
    // Every thread with a live comment, newest activity first; then the page's threads in full.
    const heads = stmt(this.#db, `SELECT c.thread_id AS threadId, r.document_id AS document_id, r.document_type AS document_type, r.document_created_at AS document_created_at,
        r.resolved_at AS resolvedAt, MAX(c.created_at) AS lastAt
      FROM comments c JOIN comments r ON r.id = c.thread_id WHERE c.dataset_id = ? AND c.deleted_at IS NULL
      GROUP BY c.thread_id, r.document_id, r.document_type, r.document_created_at, r.resolved_at`).all(ctx.ds.id) as
      { threadId: string; document_id: string; document_type: string; document_created_at: string; resolvedAt: string | null; lastAt: string }[]
    const shown = heads.filter((t) => (status === 'all' || (status === 'resolved') === !!t.resolvedAt) && targetOf(t))
      .sort((a, b) => b.lastAt.localeCompare(a.lastAt) || a.threadId.localeCompare(b.threadId))
    const p = page(shown)
    const ids = p.items.map((t) => t.threadId)
    const rows = ids.length ? stmt(this.#db, `SELECT * FROM comments WHERE dataset_id = ? AND thread_id IN (${ids.map(() => '?').join(',')})`).all(ctx.ds.id, ...ids) as Row[] : [] // TES-585 review: this dataset's rows only
    const byId = new Map(this.#threads(ctx, rows).map((t) => [t.id, t]))
    const threads = ids.map((id) => byId.get(id)).filter((t): t is ThreadView => !!t)
      .map((t) => ({ ...t, documentTitle: documentTitle(schema.get(t.documentType), targets.get(t.documentId)?.doc, locale) || t.documentId }))
    return { threads, ...p.info }
  }

  /**
   * feat/comment-attachments: the open threads that wait for the caller (docs/guides/comments.md#waiting-for-me), oldest
   * waiting first, each with `waiting`, and the documents they are on. A thread waits for you when
   *   - a live comment by someone else mentions you, and you have written nothing in the thread since (reason mention), or
   *   - you started the thread and the newest live comment is someone else's (reason reply).
   * Resolved threads, trashed comments and documents you may not read never count. "You" is the person (also through
   * their agent credential), or the project token itself.
   */
  #awaiting(ctx: Ctx, one: Target | null, targetOf: (r: Row) => Target | null, page: Pager) {
    const person = personOf(ctx.access)
    const me = person ?? (ctx.access.principal.kind === 'token' ? ctx.access.principal.token.id : null)
    if (!me) return { threads: [], documents: [], ...page([]).info }
    const doc = one ? ' AND c.document_id = ?' : ''
    const args: string[] = [ctx.ds.id, ...(one ? [one.id] : []), `%"${me}"%`, me]
    const tids = (stmt(this.#db, `SELECT DISTINCT c.thread_id AS t FROM comments c JOIN comments r ON r.id = c.thread_id
      WHERE c.dataset_id = ?${doc} AND r.resolved_at IS NULL AND c.deleted_at IS NULL AND (c.mentions LIKE ? OR r.author_id = ?)`).all(...args) as { t: string }[]).map((x) => x.t)
    const rows: Row[] = []
    for (let i = 0; i < tids.length; i += 200) {
      const part = tids.slice(i, i + 200)
      rows.push(...stmt(this.#db, `SELECT * FROM comments WHERE dataset_id = ? AND thread_id IN (${part.map(() => '?').join(',')})`).all(ctx.ds.id, ...part) as Row[]) // TES-585 review
    }
    const byThread = new Map<string, Row[]>()
    for (const r of rows) { const l = byThread.get(r.thread_id) ?? []; l.push(r); byThread.set(r.thread_id, l) }
    const mine = (r: Row) => this.#isAuthor(ctx.access, r)
    const now = Date.now()
    const waiting: { tid: string; row: Row; reason: 'mention' | 'reply' }[] = []
    for (const [tid, list] of byThread) {
      const root = list.find((r) => r.id === tid)
      if (!root || root.resolved_at || !targetOf(root)) continue
      const live = list.filter((r) => !r.deleted_at).sort((a, b) => Number(b.id === tid) - Number(a.id === tid) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id)) // the first comment first, also within one millisecond
      if (!live.length) continue
      const lastMine = [...live].reverse().find(mine)
      const at = new Map(live.map((r, i) => [r.id, i]))
      const after = (r: Row) => !lastMine || at.get(r.id)! > at.get(lastMine.id)!
      const mention = person ? [...live].reverse().find((r) => !mine(r) && after(r) && parseJsonColumn<string[]>(r.mentions, []).includes(person)) : undefined
      if (mention) { waiting.push({ tid, row: mention, reason: 'mention' }); continue }
      const last = live[live.length - 1]
      if (mine(root) && !mine(last)) waiting.push({ tid, row: last, reason: 'reply' })
    }
    waiting.sort((a, b) => a.row.created_at.localeCompare(b.row.created_at) || a.tid.localeCompare(b.tid))
    const p = page(waiting)
    const threads = this.#threads(ctx, p.items.flatMap((w) => byThread.get(w.tid) ?? []))
    const byId = new Map(threads.map((t) => [t.id, t]))
    const schema = this.app.schemas.get(ctx.project.id)
    const locale = ctx.project.settings.i18n.defaultLanguage
    const nameOf = (id: string) => this.#nameOf('user', id, null)
    const out: ThreadView[] = []
    const docs = new Map<string, WaitingDocument>()
    for (const w of p.items) {
      const t = byId.get(w.tid)
      const d = targetOf(w.row)
      if (!t || !d) continue
      const title = documentTitle(schema.get(d.doc._type), d.doc, locale) || d.id
      const excerpt = this.#excerpt(w.row, nameOf, commentAttachments(this.app).of([w.row.id]).get(w.row.id)?.length ?? 0)
      out.push({ ...t, documentTitle: title, waiting: { reason: w.reason, commentId: w.row.id, author: this.#author(w.row), excerpt, at: w.row.created_at, ageSeconds: Math.max(0, Math.round((now - Date.parse(w.row.created_at)) / 1000)) } })
      const g = docs.get(d.id)
      if (g) g.threads++
      else docs.set(d.id, { id: d.id, type: d.doc._type, title, threads: 1, oldestAt: w.row.created_at,
        studioUrl: `${this.app.config.publicUrl}/admin${studioDocPath(ctx.project.id, ctx.ds.name, d.doc._type, d.id)}?comment=${encodeURIComponent(w.row.id)}` })
    }
    return { threads: out, documents: [...docs.values()], ...p.info }
  }

  /** A comment as one line of plain text (the bell, emails' digest lines, the waiting list): mentions as @Name, formatting removed, "1 attachment". */
  #excerpt(r: Pick<Row, 'body'>, nameOf: (id: string) => string, files: number): string {
    const text = plainText(r.body.replace(MENTION, (_, id: string) => `@${nameOf(id)}`))
    const more = files ? `${text ? ' ' : ''}(${files} attachment${files === 1 ? '' : 's'})` : ''
    const all = `${text}${more}`
    return all.length > 200 ? `${all.slice(0, 199)}…` : all
  }

  /** One thread (by the id of any of its comments). */
  thread(ctx: Ctx, id: unknown): ThreadView {
    this.check(ctx)
    const r = this.#row(ctx, id)
    const rows = stmt(this.#db, 'SELECT * FROM comments WHERE thread_id = ? AND dataset_id = ? ORDER BY created_at, id').all(r.thread_id, ctx.ds.id) as Row[]
    const t = this.#threads(ctx, rows)[0]
    if (!t) throw commentNotFound(String(id))
    return t
  }

  /**
   * Open and resolved threads and live comments per document, for lists and cards (ids the caller may not read, of
   * types without comments, or without comments are left out).
   */
  counts(ctx: Ctx, ids: string[]): Record<string, { open: number; resolved: number; comments: number }> {
    this.check(ctx)
    const bases = [...new Set(ids.map((x) => baseOf(String(x))))].filter(Boolean)
    if (bases.length > COMMENT_LIMITS.counts) throw new SepareError(413, 'too_large', `At most ${COMMENT_LIMITS.counts} ids per request`, { hint: 'Ask for the documents on screen' })
    const out: Record<string, { open: number; resolved: number; comments: number }> = {}
    const targets = new Map<string, Target>()
    for (const id of bases) { try { const d = this.document(ctx, id); if (commentsEnabled(d.type)) targets.set(id, d) } catch { /* not readable */ } }
    if (!targets.size) return out
    const ok = [...targets.keys()]
    const rows = stmt(this.#db, `SELECT r.document_id AS document_id, r.document_type AS document_type, r.document_created_at AS document_created_at, c.thread_id AS threadId,
        r.resolved_at AS resolvedAt, COUNT(*) AS n FROM comments c JOIN comments r ON r.id = c.thread_id
      WHERE c.dataset_id = ? AND c.deleted_at IS NULL AND c.document_id IN (${ok.map(() => '?').join(',')})
      GROUP BY r.document_id, r.document_type, r.document_created_at, c.thread_id, r.resolved_at`).all(ctx.ds.id, ...ok) as
      { document_id: string; document_type: string; document_created_at: string; threadId: string; resolvedAt: string | null; n: number | bigint }[]
    for (const r of rows) {
      const d = targets.get(r.document_id)
      if (!d || !belongs(r, d)) continue
      const c = (out[r.document_id] ??= { open: 0, resolved: 0, comments: 0 })
      if (r.resolvedAt) c.resolved++; else c.open++
      c.comments += n(r.n)
    }
    return out
  }

  /**
   * The people the caller may mention in a comment on this document: project members, and administrators of the
   * project's organization, who may read it. Emails only for a Studio session; agent credentials and tokens get ids
   * and the names of src/content/people.ts (never an email: "Member" for an unnamed person, the public profile for a token).
   */
  people(ctx: Ctx, documentId: unknown): { id: string; name: string; email?: string }[] {
    this.check(ctx)
    const d = this.#commentable(ctx, documentId)
    return mentionable(this.app, ctx.project, ctx.access, (u) => personMayRead(this.app, ctx.project, ctx.ds, u, d.doc))
  }

  // ================================================================ writes

  /** The text; empty is allowed when the comment carries files (`files`). */
  #body(v: unknown, files = false): string { return commentBody(v, files) }

  #anchor(v: unknown, type: TypeDef | undefined): CommentAnchor | null {
    if (v === undefined || v === null) return null
    const hint = '{ "field"?: "body", "block"?: "<_key of a Portable Text block>", "text"?: "the quoted words" }'
    if (typeof v !== 'object' || Array.isArray(v)) throw badRequest('anchor must be an object', undefined, hint)
    const a = v as Record<string, unknown>
    const unknown = Object.keys(a).filter((k) => !['field', 'block', 'text'].includes(k))
    if (unknown.length) throw badRequest(`anchor takes field, block and text (not ${unknown.join(', ')})`, undefined, hint)
    const out: CommentAnchor = {}
    if (a.field !== undefined && a.field !== null && a.field !== '') {
      if (!fieldPath(a.field)) throw new SepareError(422, 'invalid_anchor', 'anchor.field must be a field path, e.g. "body" or "seo.title"', { hint })
      const top = a.field.split(/[.[]/)[0]
      if (!type?.fields.some((f) => f.name === top)) {
        throw new SepareError(422, 'invalid_anchor', `anchor.field: "${top}" is not a field of the type ${type?.name ?? ''}`.trim(), { details: { fields: (type?.fields ?? []).map((f) => f.name) }, hint: 'Use a field name from get_schema' })
      }
      out.field = a.field
    }
    if (a.block !== undefined && a.block !== null && a.block !== '') {
      if (typeof a.block !== 'string' || !BLOCK_KEY.test(a.block)) throw new SepareError(422, 'invalid_anchor', 'anchor.block must be the _key of a block', { hint })
      if (!out.field) throw new SepareError(422, 'invalid_anchor', 'anchor.block needs anchor.field: the Portable Text field the block is in', { hint })
      out.block = a.block
    }
    if (a.text !== undefined && a.text !== null && a.text !== '') {
      if (typeof a.text !== 'string') throw new SepareError(422, 'invalid_anchor', 'anchor.text must be a string', { hint })
      const text = a.text.replace(/\s+/g, ' ').trim()
      if (text.length > COMMENT_LIMITS.quote) throw badRequest(`anchor.text quotes at most ${COMMENT_LIMITS.quote} characters (${text.length} given)`, undefined, 'Quote the words the comment is about, not the whole block')
      if (text) out.text = text
    }
    return Object.keys(out).length ? out : null
  }

  /** Checks mentions: project members (or organization administrators) who may read the document (422 mention_not_allowed otherwise). */
  #checkMentions(ctx: Ctx, ids: string[], doc: Doc) {
    if (ids.length > COMMENT_LIMITS.mentions) throw new SepareError(422, 'too_many_mentions', `A comment mentions at most ${COMMENT_LIMITS.mentions} people`, { hint: 'Mention fewer people, or write a reply for the others' })
    const refused = ids.filter((id) => !personMayRead(this.app, ctx.project, ctx.ds, this.app.admin.userById(id) ?? undefined, doc))
    if (refused.length) {
      throw new SepareError(422, 'mention_not_allowed', `${refused.length === 1 ? 'This person cannot' : 'These people cannot'} be mentioned: only project members who may read this document can`, {
        details: { userIds: refused },
        hint: 'Mention only people from GET …/comments/<dataset>/people?documentId=<id> (MCP list_comments with people: true); a mention never tells someone about a document they cannot open',
      })
    }
  }

  #authorOf(a: Access): { kind: 'user' | 'token'; id: string; agent: string | null } { return commentAuthorOf(a) }

  /** The activity log's view of the document: its type, and its title only when it is not private (like content events). */
  #record(ctx: Ctx, action: ActivityAction, r: { document_id: string; document_type: string }, summary: string, details: Record<string, unknown>) {
    // TES-586: a personal note's discussion leaves no trace in the activity log (the note is its author's alone).
    if (r.document_type === NOTE_TYPE) { const raw = this.app.store.load(ctx.ds); const d = raw.get(r.document_id); if (!d || !isShared(d)) return }
    const ref = documentRef(this.app, ctx, r.document_id)
    this.app.activity.record({ action, projectId: ctx.project.id, dataset: ctx.ds.name, actor: ctx.access, docType: ref.type ?? r.document_type,
      target: { type: 'document', id: r.document_id, label: ref.label }, summary: ref.label ? `${summary} on “${ref.label}”` : summary, details })
  }

  /**
   * A new thread (`anchor` optional), or a reply (`threadId`: the id of any comment of the thread; a reply to a
   * resolved thread reopens it). `dryRun` runs every check and writes nothing. The comment, the reopening and the
   * notifications are written in one transaction; the activity event and the emails follow it.
   */
  add(ctx: Ctx, input: { documentId?: unknown; body?: unknown; anchor?: unknown; threadId?: unknown; /** pending attachment ids (CommentAttachments.resolve) */ attachments?: unknown }, o:  { dryRun?: boolean; /** false: in-app notifications only (the demo seed) */ emails?: boolean } = {}): { comment: CommentView; thread: ThreadView | null; dryRun?: boolean } {
    this.check(ctx, { write: true })
    let d: Target
    let root: Row | null = null
    if (input.threadId !== undefined && input.threadId !== null && input.threadId !== '') {
      const r = this.#row(ctx, input.threadId)
      root = this.#root(r)
      const live = stmt(this.#db, 'SELECT COUNT(*) AS n FROM comments WHERE thread_id = ? AND dataset_id = ? AND deleted_at IS NULL').get(root.id, ctx.ds.id) as { n: number | bigint }
      if (!n(live.n)) throw commentNotFound(String(input.threadId))
      if (input.documentId !== undefined && input.documentId !== '' && baseOf(String(input.documentId)) !== root.document_id) throw badRequest('threadId belongs to another document')
      if (input.anchor !== undefined && input.anchor !== null) throw badRequest('A reply has no anchor: the thread keeps the anchor of its first comment')
      d = this.#commentable(ctx, root.document_id, true)
    } else d = this.#commentable(ctx, input.documentId, true)
    const files = attachmentIds(input.attachments) ?? []
    const body = this.#body(input.body, files.length > 0)
    const anchor = root ? null : this.#anchor(input.anchor, d.type)
    const mentions = mentionsOf(body)
    this.#checkMentions(ctx, mentions, d.doc)
    const count = stmt(this.#db, 'SELECT COUNT(*) AS n FROM comments WHERE dataset_id = ? AND document_id = ?').get(ctx.ds.id, d.id) as { n: number | bigint }
    if (n(count.n) >= COMMENT_LIMITS.perDocument) throw new SepareError(409, 'too_many_comments', `A document keeps at most ${COMMENT_LIMITS.perDocument} comments`, { hint: 'Resolve and trash old threads; trashed comments count until the Trash empties' })
    const author = this.#authorOf(ctx.access)
    let now = nowIso()
    assertCommentRate(this.app, ctx.project.id, author.id, now)
    // Replies list by created_at, then the random id: two replies in the same millisecond must not swap places.
    if (root) {
      const last = (stmt(this.#db, 'SELECT MAX(created_at) AS m FROM comments WHERE thread_id = ?').get(root.id) as { m: string | null } | undefined)?.m
      if (last && now <= last) now = new Date(Date.parse(last) + 1).toISOString()
    }
    const id = newId('cmt')
    const row: Row = {
      id, project_id: ctx.project.id, dataset_id: ctx.ds.id, document_id: d.id, document_type: d.doc._type, document_created_at: d.createdAt, thread_id: root?.id ?? id,
      anchor: anchor ? JSON.stringify(anchor) : null, body, mentions: JSON.stringify(mentions), author_kind: author.kind, author_id: author.id, agent: author.agent,
      created_at: now, edited_at: null, resolved_at: null, resolved_by: null, deleted_at: null, deleted_by: null,
    }
    const plan = commentAttachments(this.app).plan(ctx, files, null)
    if (o.dryRun) return { comment: { ...this.#view(ctx, row, { extras: { files: new Map([[row.id, plan.add]]), reactions: new Map(), label: (x) => x } }) }, thread: null, dryRun: true }
    const reopened = !!root?.resolved_at
    const notified = tx(this.#db, () => {
      stmt(this.#db, `INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, anchor, body, mentions, author_kind, author_id, agent, created_at)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(row.id, row.project_id, row.dataset_id, row.document_id, row.document_type, row.document_created_at, row.thread_id, row.anchor, row.body, row.mentions,
        row.author_kind, row.author_id, row.agent, row.created_at)
      if (files.length) commentAttachments(this.app).apply(row.id, files, plan)
      if (reopened) stmt(this.#db, 'UPDATE comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').run(root!.id)
      return this.#notifyRows(ctx, row, d, mentions, root)
    })
    this.#record(ctx, 'comment.created', row, root ? 'Replied to a comment' : 'Commented',
      { commentId: id, threadId: row.thread_id, reply: !!root, mentions: mentions.length, ...(files.length ? { attachments: files.length } : {}), ...(anchor ? { anchor: { field: anchor.field ?? null, block: anchor.block ?? null } } : {}), ...(reopened ? { reopened: true } : {}) })
    if (o.emails !== false) this.#email(ctx, row, d, notified)
    // TES-586: others who follow the document hear about it (a note's subscribers); never the people notified above.
    for (const l of commentListeners) { try { l(ctx, { id: row.id, threadId: row.thread_id, documentId: row.document_id, body: row.body, mentions, author }, d.doc, new Set(notified.map((x) => x.user.id)), { emails: o.emails !== false }) } catch (e) { console.error('[separe] comment listener failed:', (e as Error).message) } }
    return { comment: this.#view(ctx, row), thread: this.thread(ctx, id) }
  }

  /** Change the text of your own comment. New mentions are checked and notified; earlier ones are not checked or notified again. */
  edit(ctx: Ctx, id: unknown, input: { body?: unknown; /** the comment's attachments after the edit: its own ids to keep and pending ids to add; undefined keeps them */ attachments?: unknown }, o: { dryRun?: boolean } = {}): { comment: CommentView; dryRun?: boolean } {
    this.check(ctx, { write: true })
    const r = this.#row(ctx, id)
    if (r.deleted_at) throw new SepareError(409, 'comment_trashed', 'This comment is in the Trash', { hint: `Restore it first from the Trash: POST …/trash/<dataset>/restore { "kind": "comments", "id" } (MCP restore_deleted_document { kind: "comments" })` })
    if (!this.#isAuthor(ctx.access, r)) {
      throw new SepareError(403, 'comment_not_yours', 'Only the author can edit a comment', { hint: 'Reply instead. Admins can move someone else\'s comment to the Trash, but nobody edits it' })
    }
    const d = this.#commentable(ctx, r.document_id, true)
    const att = commentAttachments(this.app)
    const files = attachmentIds(input.attachments)
    const plan = files ? att.plan(ctx, files, r.id) : null
    const kept = plan ? plan.keep.length + plan.add.length : (att.of([r.id]).get(r.id)?.length ?? 0)
    const body = input.body === undefined && files ? r.body : this.#body(input.body, kept > 0)
    if (!body && !kept) throw badRequest('A comment needs text or an attachment', undefined, 'Keep the text, or keep at least one file')
    const mentions = mentionsOf(body)
    const before = new Set(parseJsonColumn<string[]>(r.mentions, []))
    const added = mentions.filter((m) => !before.has(m))
    if (mentions.length > COMMENT_LIMITS.mentions) throw new SepareError(422, 'too_many_mentions', `A comment mentions at most ${COMMENT_LIMITS.mentions} people`, { hint: 'Mention fewer people, or write a reply for the others' })
    this.#checkMentions(ctx, added, d.doc) // only the new ones: earlier mentions were checked when they were written
    const next: Row = { ...r, body, mentions: JSON.stringify(mentions), edited_at: nowIso() }
    const filesChanged = !!plan && (plan.add.length > 0 || plan.remove.length > 0 || plan.keep.some((x, i) => x.id !== files![i]))
    if (o.dryRun) return { comment: this.#view(ctx, next, plan ? { extras: { files: new Map([[r.id, [...plan.keep, ...plan.add]]]), reactions: new Map(), label: (x) => x } } : {}), dryRun: true }
    if (body === r.body && !filesChanged) return { comment: this.#view(ctx, r) }
    let dropped: string[] = []
    const notified = tx(this.#db, () => {
      stmt(this.#db, 'UPDATE comments SET body = ?, mentions = ?, edited_at = ? WHERE id = ?').run(next.body, next.mentions, next.edited_at, r.id)
      if (plan && filesChanged) dropped = att.apply(r.id, files!, plan)
      return added.length ? this.#notifyRows(ctx, next, d, added, null, { mentionsOnly: true }) : []
    })
    att.dropLater(ctx.project.id, dropped)
    this.#record(ctx, 'comment.edited', r, 'Edited a comment', { commentId: r.id, threadId: r.thread_id, ...(filesChanged ? { attachments: plan!.keep.length + plan!.add.length } : {}) })
    this.#email(ctx, next, d, notified)
    if (added.length) {
      const author = { kind: r.author_kind as 'user' | 'token', id: r.author_id, agent: r.agent }
      for (const l of commentListeners) { try { l(ctx, { id: r.id, threadId: r.thread_id, documentId: r.document_id, body: next.body, mentions: added, author }, d.doc, new Set(notified.map((x) => x.user.id)), { emails: true, edited: true }) } catch (e) { console.error('[separe] comment listener failed:', (e as Error).message) } }
    }
    return { comment: this.#view(ctx, next) }
  }

  /** Resolve (true) or reopen (false) the thread of a comment. */
  resolve(ctx: Ctx, id: unknown, resolved: boolean): ThreadView {
    this.check(ctx, { write: true })
    const root = this.#root(this.#row(ctx, id, true)) // TES-850: resolving takes the comment level, like writing in the thread
    const t = this.thread(ctx, root.id) // 404 when nothing of the thread is left
    if ((t.status === 'resolved') === resolved) return t
    const by = personOf(ctx.access) ?? ctx.access.author
    if (resolved) stmt(this.#db, 'UPDATE comments SET resolved_at = ?, resolved_by = ? WHERE id = ?').run(nowIso(), by, root.id)
    else stmt(this.#db, 'UPDATE comments SET resolved_at = NULL, resolved_by = NULL WHERE id = ?').run(root.id)
    this.#record(ctx, resolved ? 'comment.resolved' : 'comment.reopened', root, `${resolved ? 'Resolved' : 'Reopened'} a comment thread`, { threadId: root.id, comments: t.comments.length })
    return this.thread(ctx, root.id)
  }

  /** Move a comment to the Trash: your own, or any as a project admin. */
  trash(ctx: Ctx, id: unknown): CommentView {
    assertNotAiDestroy('delete a comment', { id: String(id) }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    this.check(ctx, { write: true })
    const r = this.#row(ctx, id)
    if (r.deleted_at) throw new SepareError(409, 'comment_trashed', 'This comment is already in the Trash', { hint: `Restore it from the Trash: POST …/trash/<dataset>/restore { "kind": "comments", "id" } (MCP restore_deleted_document { kind: "comments" })` })
    const admin = can(ctx.access, 'admin', ctx.ds.name)
    if (!this.#isAuthor(ctx.access, r) && !admin) throw new SepareError(403, 'comment_not_yours', 'Only the author or a project admin can move a comment to the Trash', { hint: 'Ask the author or a project admin' })
    const at = nowIso()
    const by = personOf(ctx.access) ?? ctx.access.author
    stmt(this.#db, 'UPDATE comments SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(at, by, r.id)
    this.#record(ctx, 'comment.trashed', r, 'Moved a comment to the Trash', { commentId: r.id, threadId: r.thread_id, own: this.#isAuthor(ctx.access, r) })
    return this.#view(ctx, { ...r, deleted_at: at, deleted_by: by })
  }

  /** Take a comment back from the Trash: its author, or a project admin. */
  restore(ctx: Ctx, id: unknown): CommentView {
    this.check(ctx, { write: true })
    const r = this.#row(ctx, id)
    if (!r.deleted_at) throw new SepareError(409, 'comment_not_trashed', 'This comment is not in the Trash')
    if (!this.#isAuthor(ctx.access, r) && !can(ctx.access, 'admin', ctx.ds.name)) throw new SepareError(403, 'comment_not_yours', 'Only the author or a project admin can restore a comment', { hint: 'Ask the author or a project admin' })
    if (r.purged_at) throw new SepareError(409, 'comment_purged', 'This comment was deleted for good; only its place in the thread is kept', { hint: 'Write a new comment instead' })
    stmt(this.#db, 'UPDATE comments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(r.id)
    this.#record(ctx, 'comment.restored', r, 'Restored a comment from the Trash', { commentId: r.id, threadId: r.thread_id })
    return this.#view(ctx, { ...r, deleted_at: null, deleted_by: null })
  }

  /**
   * Delete a trashed comment for good (project admins). A first comment whose thread still has replies keeps its
   * place as an empty placeholder: its text and mentions are deleted, the row goes when the replies do.
   */
  purge(ctx: Ctx, id: unknown, o: { dryRun?: boolean } = {}): { purged: string; placeholder: boolean; dryRun?: boolean } {
    assertNotAiDestroy('delete a comment for good', { id: String(id) }) // TES-551 (security review): outside the content write pipeline, so the floor is checked here
    this.check(ctx, { write: true })
    if (!can(ctx.access, 'admin', ctx.ds.name)) throw new SepareError(403, 'forbidden', 'Deleting a comment for good needs admin', { hint: 'Move it to the Trash instead; the retention job empties the Trash' })
    const r = this.#row(ctx, id)
    if (!r.deleted_at) throw new SepareError(409, 'comment_not_trashed', 'Only a comment in the Trash can be deleted for good', { hint: 'Move it to the Trash first (DELETE …/comments/<dataset>/<id>)' })
    if (r.purged_at) throw new SepareError(409, 'comment_purged', 'This comment was already deleted for good; only its place in the thread is kept', { hint: 'Nothing left to delete: the placeholder goes with the last reply' })
    const replies = r.id === r.thread_id ? n((stmt(this.#db, 'SELECT COUNT(*) AS n FROM comments WHERE thread_id = ? AND dataset_id = ? AND id != ?').get(r.id, ctx.ds.id, r.id) as { n: number | bigint }).n) : 0
    if (o.dryRun) return { purged: r.id, placeholder: replies > 0, dryRun: true }
    const at = nowIso()
    const att = commentAttachments(this.app)
    const files = att.filesOf([r.id])
    tx(this.#db, () => {
      // feat/comment-attachments: its files and reactions go with the text (a placeholder keeps neither).
      stmt(this.#db, 'DELETE FROM comment_attachments WHERE comment_id = ?').run(r.id)
      stmt(this.#db, 'DELETE FROM comment_reactions WHERE comment_id = ?').run(r.id)
      if (replies) stmt(this.#db, "UPDATE comments SET body = '', mentions = '[]', purged_at = ? WHERE id = ?").run(at, r.id)
      else stmt(this.#db, 'DELETE FROM comments WHERE id = ?').run(r.id)
      stmt(this.#db, 'DELETE FROM comment_notifications WHERE comment_id = ?').run(r.id)
      // TES-538: a later restore (or a copy from another server) never brings the text back.
      stmt(this.#db, 'INSERT INTO comment_purges (project_id, comment_id, purged_at) VALUES (?,?,?) ON CONFLICT (project_id, comment_id) DO NOTHING').run(ctx.project.id, r.id, at)
    })
    att.dropLater(ctx.project.id, files)
    this.#record(ctx, 'comment.purged', r, 'Deleted a comment for good', { commentId: r.id, threadId: r.thread_id, placeholder: replies > 0 })
    return { purged: r.id, placeholder: replies > 0 }
  }

  /**
   * feat/comment-attachments: add (`on`) or remove the caller's reaction with one emoji. People only (a project token
   * has no person to show); a person reacts with each emoji once; at most COMMENT_LIMITS.reactionEmoji different emoji
   * on a comment. No notification or email. Returns the comment.
   */
  react(ctx: Ctx, id: unknown, emoji: unknown, on: boolean): CommentView {
    this.check(ctx, { write: true })
    const person = this.#reactor(ctx.access, emoji)
    const r = this.#row(ctx, id, true) // TES-850: reacting takes the comment level (view reads the discussion only)
    this.reactRow(ctx, r, person, emoji as string, on)
    return this.#view(ctx, r)
  }

  /** The person who reacts (people only) with a valid emoji. */
  #reactor(access: Access, emoji: unknown): string {
    const person = personOf(access)
    if (!person) throw new SepareError(403, 'comments_people_only', 'Reactions belong to a person', { hint: 'Use a Studio session or a person\'s agent credential (MCP OAuth or a personal agent token); a project token can comment but not react' })
    if (typeof emoji !== 'string' || emoji.length > 32 || !EMOJI.test(emoji)) {
      throw new SepareError(422, 'invalid_reaction', 'A reaction is one emoji', { hint: 'Send one emoji, e.g. { "emoji": "👍" } (skin tones are part of the emoji)' })
    }
    return person
  }

  /**
   * TES-585: add or remove a reaction on a row the caller may read (checked by the caller: a comment by #row, a
   * discussion post by src/discussions/service.ts). `person` is null to check the person and the emoji here.
   */
  reactRow(ctx: ViewCtx, r: Row, who: string | null, emoji: unknown, on: boolean): void {
    const person = who ?? this.#reactor(ctx.access, emoji)
    if (typeof emoji !== 'string') throw new SepareError(422, 'invalid_reaction', 'A reaction is one emoji')
    if (r.deleted_at) throw new SepareError(409, 'comment_trashed', 'This comment is in the Trash', { hint: 'Restore it first' })
    if (on) {
      const have = stmt(this.#db, 'SELECT 1 AS x FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?').get(r.id, person, emoji)
      if (!have) {
        const kinds = (stmt(this.#db, 'SELECT DISTINCT emoji FROM comment_reactions WHERE comment_id = ?').all(r.id) as { emoji: string }[]).map((x) => x.emoji)
        if (!kinds.includes(emoji) && kinds.length >= COMMENT_LIMITS.reactionEmoji) {
          throw new SepareError(422, 'too_many_reactions', `A comment has at most ${COMMENT_LIMITS.reactionEmoji} different reactions`, { hint: 'React with one of the emoji already there' })
        }
        const now = nowIso()
        const since = new Date(Date.parse(now) - COMMENT_LIMITS.rateWindowMs).toISOString()
        const recent = n((stmt(this.#db, 'SELECT COUNT(*) AS n FROM comment_reactions WHERE project_id = ? AND user_id = ? AND created_at >= ? AND created_at <= ?').get(ctx.project.id, person, since, now) as { n: unknown }).n)
        if (recent >= COMMENT_LIMITS.reactionsPerWindow) {
          throw new SepareError(429, 'comment_rate_limited', `At most ${COMMENT_LIMITS.reactionsPerWindow} reactions in ${COMMENT_LIMITS.rateWindowMs / 60_000} minutes per person and project`, { details: { retryAfterSeconds: Math.ceil(COMMENT_LIMITS.rateWindowMs / 1000) }, hint: 'Wait a few minutes' })
        }
        stmt(this.#db, 'INSERT INTO comment_reactions (comment_id, user_id, emoji, project_id, created_at) VALUES (?,?,?,?,?) ON CONFLICT (comment_id, user_id, emoji) DO NOTHING').run(r.id, person, emoji, ctx.project.id, now)
      }
    } else stmt(this.#db, 'DELETE FROM comment_reactions WHERE comment_id = ? AND user_id = ? AND emoji = ?').run(r.id, person, emoji)
  }

  // ================================================================ notifications

  /**
   * In the write's transaction: the notification rows of a new comment (mentioned people, reason mention) or reply
   * (the people who wrote in the thread before, reason reply), never for the author, each only while the person may
   * read the document. Returns who was notified, for the emails after the commit.
   */
  #notifyRows(ctx: Ctx, row: Row, d: Target, mentions: string[], root: Row | null, o: { mentionsOnly?: boolean } = {}): { user: User; reason: 'mention' | 'reply' }[] {
    const me = row.author_kind === 'user' ? row.author_id : null
    const to = new Map<string, 'mention' | 'reply'>()
    for (const id of mentions) if (id !== me) to.set(id, 'mention')
    if (root && !o.mentionsOnly) {
      const authors = stmt(this.#db, "SELECT DISTINCT author_id AS id FROM comments WHERE thread_id = ? AND dataset_id = ? AND author_kind = 'user' AND deleted_at IS NULL AND id != ?").all(root.id, ctx.ds.id, row.id) as { id: string }[]
      for (const a of authors) if (a.id !== me && !to.has(a.id)) to.set(a.id, 'reply')
    }
    const at = nowIso() // an edit notifies new mentions now, not at the comment's first time
    const out: { user: User; reason: 'mention' | 'reply' }[] = []
    for (const [userId, reason] of to) {
      const user = this.app.admin.userById(userId)
      if (!user || !personMayRead(this.app, ctx.project, ctx.ds, user, d.doc)) continue
      const r = stmt(this.#db, 'INSERT OR IGNORE INTO comment_notifications (id, user_id, project_id, comment_id, reason, created_at) VALUES (?,?,?,?,?,?)')
        .run(newId('cnt'), userId, ctx.project.id, row.id, reason, at)
      if (n(r.changes)) out.push({ user, reason })
    }
    return out
  }

  /**
   * After the commit: the emails of new notifications, by each person's switches (wantsEmail), at most one per person
   * and thread in 15 minutes and at most EMAIL_PER_SENDER from one author to one person in that window. The check and
   * the mark are one conditional UPDATE in a write transaction, so two comments at once never both send.
   */
  #email(ctx: Ctx, row: Row, d: Target, notified: { user: User; reason: 'mention' | 'reply' }[]) {
    if (!notified.length) return
    const by = this.#nameOf(row.author_kind, row.author_id, row.agent)
    const title = documentTitle(d.type, d.doc, ctx.project.settings.i18n.defaultLanguage) || d.id
    const what = d.type?.title ?? d.type?.name ?? d.doc._type
    const url = `${this.app.config.publicUrl}/admin${studioDocPath(ctx.project.id, ctx.ds.name, d.doc._type, d.id)}?comment=${encodeURIComponent(row.id)}` // TES-586: a note opens on the Notes screen
    for (const { user, reason } of notified) {
      const kind = reason === 'mention' ? 'comments.mention' : 'comments.reply'
      const person = this.app.admin.userById(user.id) // read again at send time: the account and what it may read
      if (!personMayRead(this.app, ctx.project, ctx.ds, person ?? undefined, d.doc)) continue
      // TES-671: the one way to send a notice (src/email/notices.ts): a person who can get mail, their switch (off, the
      // daily digest, now), the unsubscribe link. Every comment is listed in a digest; the limits are for emails.
      void startNotice(this.app, { user: person, kind, projectId: ctx.project.id, source: 'notification', key: `${kind}:${row.id}`, digestKey: `${kind}:${row.id}`,
        ref: { dataset: ctx.ds.name, type: d.doc._type, documentId: d.id, commentId: row.id, recipient: user.id },
        digest: { line: `${by} ${reason === 'mention' ? 'mentioned you in a comment on' : 'replied in a thread on'} “${title}” (${what})`,
          safeLine: `${by} ${reason === 'mention' ? 'mentioned you in a comment' : 'replied in a comment thread'}`, url, dataset: ctx.ds.name, documentId: d.id },
        claim: () => claimCommentEmail(this.#db, { userId: user.id, commentId: row.id, threadId: row.thread_id, authorId: row.author_id }),
        message: (to, manage) => commentEmail({ to, reason, by, what, title, project: ctx.project.name, url, manage, brand: this.app.email.brand(ctx.project.id) }) })
    }
  }

  /**
   * A person's notifications in a project, newest first, only those they may still read; `unread` counts all of them.
   * TES-482 (N3): page mentions always; comment notifications only while the comments module is on.
   */
  notifications(access: Access, project: Project, o: { unread?: boolean; limit?: number } = {}): { notifications: CommentNotification[]; unread: number } {
    const userId = this.#person(access)
    const datasets = new Map(this.app.admin.datasets(project.id).map((d) => [d.id, d]))
    const schema = this.app.schemas.get(project.id)
    const locale = project.settings.i18n.defaultLanguage
    const targets = new Map<string, Target | null>()
    const targetOf = (r: Row): Target | null => {
      const ds = datasets.get(r.dataset_id)
      if (!ds || !can(access, 'content:read', ds.name)) return null
      const k = `${ds.id}\u0000${r.document_id}`
      if (!targets.has(k)) {
        let d: Target | null = null
        try { const x = this.document({ project, ds, access }, r.document_id); d = commentsEnabled(x.type) ? x : null } catch { d = null }
        targets.set(k, d)
      }
      const d = targets.get(k)!
      return d && belongs(r, d) ? d : null
    }
    type NRow = Row & { nid: string; reason: string; ncreated: string; readAt: string | null }
    const base = `SELECT n.id AS nid, n.reason AS reason, n.created_at AS ncreated, n.read_at AS readAt, c.* FROM comment_notifications n JOIN comments c ON c.id = n.comment_id
      WHERE n.user_id = ? AND n.project_id = ? AND c.deleted_at IS NULL AND c.dataset_id IS NOT NULL`
    // TES-482 (N3): this list is core. While the comments module is off it holds page mentions only.
    const commentsOn = this.enabled(project.id) || moduleEnabled(this.app, 'notes', project.id) // TES-586: comments on notes (targetOf keeps only those while comments are off)
    const unread = commentsOn ? (stmt(this.#db, `${base} AND n.read_at IS NULL`).all(userId, project.id) as NRow[]).filter((r) => targetOf(r)).length : 0
    const max = Math.min(o.limit ?? COMMENT_LIMITS.notifications, COMMENT_LIMITS.notifications)
    const out: CommentNotification[] = []
    // Newest first, a page at a time, until the page is full of readable ones.
    for (let offset = 0; commentsOn && out.length < max; offset += 200) {
      const rows = stmt(this.#db, `${base}${o.unread ? ' AND n.read_at IS NULL' : ''} ORDER BY n.created_at DESC, n.id LIMIT 200 OFFSET ?`).all(userId, project.id, offset) as NRow[]
      const files = commentAttachments(this.app).of(rows.map((r) => r.id))
      for (const r of rows) {
        if (out.length >= max) break
        const d = targetOf(r)
        if (!d) continue
        const excerpt = this.#excerpt(r, (id) => this.#nameOf('user', id, null), files.get(r.id)?.length ?? 0)
        out.push({
          id: r.nid, reason: r.reason === 'mention' ? 'mention' : 'reply', createdAt: r.ncreated, readAt: r.readAt,
          comment: { id: r.id, threadId: r.thread_id, excerpt, author: this.#author(r), createdAt: r.created_at },
          document: { id: d.id, type: d.doc._type, dataset: datasets.get(r.dataset_id)!.name, title: documentTitle(schema.get(d.doc._type), d.doc, locale) || d.id },
        })
      }
      if (rows.length < 200) break
    }
    // TES-482 (N3): mentions in page text, merged in by time (the newest `max` of both lists).
    const text = textMentionNotices(this.app, access, project, userId, { unread: o.unread, limit: max })
    // TES-585: and the notifications of other modules (discussion posts), the same way; TES-586: notes (noticeSources).
    const more = [...this.noticeProviders.map((f) => f(access, project, userId, { unread: o.unread, limit: max })),
      ...noticeSources.map((src) => src.list(this.app, access, project, userId, { unread: o.unread, limit: max }))]
    const extra = more.flatMap((x) => x.notices)
    const extraUnread = more.reduce((k, x) => k + x.unread, 0)
    if (!text.notices.length && !extra.length) return { notifications: out, unread: unread + text.unread + extraUnread }
    const merged: CommentNotification[] = [...out, ...text.notices.map((t) => ({ id: t.id, reason: 'text_mention' as const, createdAt: t.createdAt, readAt: t.readAt, comment: null, mention: t.mention, document: t.document })), ...extra]
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || a.id.localeCompare(b.id)).slice(0, max)
    return { notifications: merged, unread: unread + text.unread + extraUnread }
  }

  /** Mark a person's notifications read: `ids`, or all of them in the project. "See as another user" cannot. */
  markRead(access: Access, projectId: string, o: { ids?: string[]; all?: boolean }): number {
    const userId = this.#person(access)
    seeAsWrite(access)
    const now = nowIso()
    const others = (q: { ids?: string[]; all?: boolean }) => noticeSources.reduce((k, src) => k + src.markRead(this.app, userId, projectId, q), 0) // TES-586
    if (o.all) return n(stmt(this.#db, 'UPDATE comment_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL').run(now, userId, projectId).changes) + markTextMentionsRead(this.app, userId, projectId, { all: true }) + others({ all: true })
    const ids = (o.ids ?? []).slice(0, 500)
    if (!ids.length) throw badRequest('Pass ids (notification ids) or all: true')
    return n(stmt(this.#db, `UPDATE comment_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).run(now, userId, projectId, ...ids).changes)
      + markTextMentionsRead(this.app, userId, projectId, { ids }) // TES-482 (N3): mnt_ ids
      + others({ ids })
  }

  /**
   * TES-853: mark the caller's notifications unread again, of every source (comments and discussion posts, text
   * mentions, notes, the Inbox's own). Only the caller's rows change: someone else's ids change nothing.
   */
  markUnread(access: Access, projectId: string, ids: string[]): number {
    const userId = this.#person(access)
    seeAsWrite(access)
    const own = ids.slice(0, 500)
    if (!own.length) return 0
    return n(stmt(this.#db, `UPDATE comment_notifications SET read_at = NULL WHERE user_id = ? AND project_id = ? AND read_at IS NOT NULL AND id IN (${own.map(() => '?').join(',')})`).run(userId, projectId, ...own).changes)
      + markTextMentionsUnread(this.app, userId, projectId, own)
      + noticeSources.reduce((k, src) => k + src.markUnread(this.app, userId, projectId, own), 0)
  }

  #person(access: Access): string {
    const id = personOf(access)
    if (!id) throw new SepareError(403, 'comments_people_only', 'Notifications belong to a person', { hint: 'Use a Studio session or a person\'s agent credential (MCP OAuth or a personal agent token); project tokens have no notifications' })
    return id
  }

  // ================================================================ retention

  /**
   * The retention job: comments trashed before `before` are deleted for good (dry run: how many would be). A first
   * comment stays (as the thread's placeholder) while its thread has live replies; it goes once they are gone.
   */
  expireTrashed(ds: Dataset, before: string, dryRun: boolean): number {
    const where = `dataset_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?
      AND NOT (id = thread_id AND EXISTS (SELECT 1 FROM comments r WHERE r.thread_id = comments.id AND r.id != comments.id AND r.deleted_at IS NULL))`
    if (dryRun) return n((stmt(this.#db, `SELECT COUNT(*) AS n FROM comments WHERE ${where}`).get(ds.id, before) as { n: number | bigint }).n)
    const files = this.#filesOfWhere(where, ds.id, before)
    const k = n(stmt(this.#db, `DELETE FROM comments WHERE ${where}`).run(ds.id, before).changes)
    commentAttachments(this.app).dropLater(ds.projectId, files)
    return k
  }

  /** feat/comment-attachments: the attachment files of the comments `where` selects, before they are deleted (rows go by the foreign key). */
  #filesOfWhere(where: string, ...params: string[]): string[] {
    const ids = (stmt(this.#db, `SELECT id FROM comments WHERE ${where}`).all(...params) as { id: string }[]).map((r) => r.id)
    return ids.length ? commentAttachments(this.app).filesOf(ids) : []
  }

  /** A document deleted for good takes its comments with it. */
  forgetDocuments(ds: Dataset, ids: string[]): number {
    let total = 0
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200).map(baseOf)
      const where = `dataset_id = ? AND document_id IN (${part.map(() => '?').join(',')})`
      const files = this.#filesOfWhere(where, ds.id, ...part)
      total += n(stmt(this.#db, `DELETE FROM comments WHERE ${where}`).run(ds.id, ...part).changes)
      commentAttachments(this.app).dropLater(ds.projectId, files)
    }
    forgetTextMentions(this.app, ds, ids) // TES-482 (N3)
    return total
  }

  /**
   * Comments whose document is gone for good: neither in the dataset nor in its Trash (or there, but another document
   * than the one they were written on). Deleted. Runs after paths that replace or erase documents without the write
   * pipeline (a dataset replaced by an import or a snapshot) and with the retention job, as a safety net.
   */
  forgetMissing(ds: Dataset): number {
    const raw = this.app.store.load(ds)
    const docs = stmt(this.#db, 'SELECT DISTINCT document_id AS id, document_type AS type, document_created_at AS createdAt FROM comments WHERE dataset_id = ?').all(ds.id) as { id: string; type: string; createdAt: string }[]
    const gone = new Set<string>()
    for (const c of docs) {
      const doc = raw.get(`drafts.${c.id}`) ?? raw.get(c.id)
      const trashed = !doc ? this.app.store.trashItem(ds, c.id) : null
      const was = doc ?? trashed?.draft ?? trashed?.published ?? null
      if (!was) { gone.add(c.id); continue }
      if (was._type !== c.type || createdAtOf(was) !== c.createdAt) {
        const where = 'dataset_id = ? AND document_id = ? AND document_type = ? AND document_created_at = ?'
        const files = this.#filesOfWhere(where, ds.id, c.id, c.type, c.createdAt)
        stmt(this.#db, `DELETE FROM comments WHERE ${where}`).run(ds.id, c.id, c.type, c.createdAt)
        commentAttachments(this.app).dropLater(ds.projectId, files)
      }
    }
    return this.forgetDocuments(ds, [...gone])
  }

  /**
   * What retention does with comments in a project (the revision retention run and the scheduled job, also
   * while the module is off): the comment Trash empties past `before` (null: retention keeps everything), and
   * comments of documents gone for good are deleted.
   */
  retain(projectId: string, before: string | null, dryRun: boolean): number {
    let total = 0
    if (!dryRun) void commentAttachments(this.app).expirePending(projectId).catch(() => 0) // feat/comment-attachments: unsent uploads after a day
    for (const ds of this.app.admin.datasets(projectId)) {
      if (before) total += this.expireTrashed(ds, before, dryRun)
      if (!dryRun) this.forgetMissing(ds)
    }
    return total
  }

  // ================================================================ snapshots (TES-538)

  /**
   * The comments of a dataset for a snapshot: those of the captured documents (`docs`), and those of documents in the
   * Trash, so a safety snapshot keeps everything a restore could remove. Trashed comments and placeholders included;
   * without the project and dataset ids, so a restore can put them into any dataset.
   */
  snapshotOf(ds: Dataset, docs: Iterable<Doc>): SnapshotComment[] {
    const ids = identities(docs)
    const rows = stmt(this.#db, 'SELECT * FROM comments WHERE dataset_id = ? ORDER BY created_at, id').all(ds.id) as Row[]
    const trash = new Map<string, { type: string; createdAt: string } | null>()
    const trashed = (id: string) => {
      if (!trash.has(id)) {
        const t = this.app.store.trashItem(ds, id)
        const was = t?.draft ?? t?.published ?? null
        trash.set(id, was ? { type: was._type, createdAt: createdAtOf(was) } : null)
      }
      return trash.get(id)!
    }
    const kept = rows.filter((r) => {
      const d = ids.get(r.document_id) ?? (ids.has(r.document_id) ? null : trashed(r.document_id))
      return !!d && d.type === r.document_type && d.createdAt === r.document_created_at
    })
    // feat/comment-attachments: each comment's files (metadata; the bytes are blobs/comment-files/<file>) and reactions.
    const files = commentAttachments(this.app).snapshotOf(kept.map((r) => r.id))
    const reactions = new Map<string, ReactionRow[]>()
    for (let i = 0; i < kept.length; i += 200) {
      const part = kept.slice(i, i + 200).map((r) => r.id)
      for (const x of stmt(this.#db, `SELECT comment_id, user_id, emoji, created_at FROM comment_reactions WHERE comment_id IN (${part.map(() => '?').join(',')}) ORDER BY created_at`).all(...part) as ReactionRow[]) {
        const l = reactions.get(x.comment_id) ?? []; l.push(x); reactions.set(x.comment_id, l)
      }
    }
    return kept.map(({ project_id: _p, dataset_id: _d, ...rest }) => ({ ...rest, purged_at: rest.purged_at ?? null,
      ...(files.get(rest.id)?.length ? { attachments: files.get(rest.id) } : {}),
      ...(reactions.get(rest.id)?.length ? { reactions: reactions.get(rest.id)!.map(({ comment_id: _c, ...x }) => x) } : {}) }))
  }

  /** feat/comment-attachments: the attachment files a snapshot's comment records name (valid records only), for the restore to fetch. */
  static snapshotFiles(records: unknown[]): string[] {
    const out = new Set<string>()
    for (const x of records) {
      const list = x && typeof x === 'object' ? (x as { attachments?: unknown }).attachments : undefined
      if (Array.isArray(list)) for (const a of list.slice(0, 10)) { const v = CommentAttachments.record(a); if (v) out.add(v.file) }
    }
    return [...out]
  }

  /** The signature of a snapshot's comments file (its SHA-256) for a project, from SEPARE_SECRET_KEY; null without a key. */
  sign(projectId: string, sha256: string): string | null {
    let key: Buffer
    try { key = deriveKey('snapshot-comments') } catch { return null }
    return createHmac('sha256', key).update(`${projectId}\n${sha256}`).digest('hex')
  }

  /** Did this server sign this comments file for this project? Only then are its author and actor ids trusted. */
  signedHere(projectId: string, sha256: string | undefined, hmac: string | undefined): boolean {
    if (!sha256 || !hmac || !/^[a-f0-9]{64}$/.test(hmac)) return false
    const want = this.sign(projectId, sha256)
    return !!want && timingSafeEqual(Buffer.from(want, 'hex'), Buffer.from(hmac, 'hex'))
  }

  /**
   * A restore (or a copy from another server) puts a snapshot's comments back into `ds`. `docs` are the dataset's
   * documents after the restore, `before` those before it. Owner default 2026-11-20 with the review of TES-538
   * (docs/self-hosting/backups-and-migration.md § Comments in a restore):
   *   - The comments of the restored documents are replaced, as the documents are: the scope is the comments whose
   *     document was live before the restore (its draft or published version, the same type and creation time) and is
   *     restored (`only`: one of the selected base ids). Comments of a document in the Trash, or of another document
   *     with the id, are never touched. The safety snapshot taken before holds every comment the restore removes.
   *   - A comment comes back only onto its very document: the same id, type and creation time (else it is skipped). A
   *     comment whose id is already in the dataset outside the scope stays as it is there.
   *   - Every record is checked like a write (snapshotRecord); a bad one is skipped and never stored.
   *   - `trusted` (a file this server signed for this project): authors and actors stay user ids, and a person the
   *     server no longer knows shows as "Former member". Otherwise every author and actor becomes FORMER_ID ("Former
   *     member"; a member's id too: the file could be written by anyone with admin), and mentions that are not in the
   *     text or name non-members are dropped.
   *   - A comment purged in this project (comment_purges) never comes back: a first comment with replies returns as
   *     its thread's empty placeholder, any other is skipped.
   *   - A comment id used by another dataset or project here gets a new id (its thread follows).
   *   - Notifications are not restored, nothing is notified or emailed; restored while the module is off, they stay
   *     hidden until it is on.
   * Returns how many were restored, skipped (of the restored documents) and removed (`dryRun`: would be; `ds` null:
   * the dataset does not exist yet).
   */
  restoreSnapshot(projectId: string, ds: Dataset | null, docs: Iterable<Doc>, records: unknown[], o: { before?: Iterable<Doc>; only?: Set<string>; trusted?: boolean; dryRun?: boolean; /** attachment files the restore has (default: those in the blob store) */ files?: Set<string> } = {}): { restored: number; skipped: number; removed: number; attachments?: number } {
    const now = Date.now()
    const ids = identities(docs)
    const before = identities(o.before ?? [])
    const selected = (documentId: string) => (o.only ? o.only.has(documentId) : ids.has(documentId))
    // Records of documents that are not selected (a restore of some documents) are neither restored nor skipped.
    const counted = records.filter((x) => {
      if (!o.only) return true
      const d = x && typeof x === 'object' ? (x as { document_id?: unknown }).document_id : undefined
      return typeof d === 'string' && o.only.has(d)
    })
    const purged = new Set((stmt(this.#db, 'SELECT comment_id AS id FROM comment_purges WHERE project_id = ?').all(projectId) as { id: string }[]).map((r) => r.id))
    const member = new Map<string, boolean>()
    const isMember = (id: string) => {
      if (!member.has(id)) member.set(id, !!this.app.admin.userById(id) && !!this.app.identity.grantFor(projectId, id))
      return member.get(id)!
    }
    // Without this server's signature no author or actor id is taken on the file's word, a member's included (anyone
    // with admin could write the file); mentions of members stay, as they only name people.
    const vouch = (id: string | null) => (id === null || o.trusted ? id : FORMER_ID)
    let kept: SnapshotComment[] = []
    // feat/comment-attachments: the files and reactions of each record (checked on their own; a bad one is skipped).
    const extra = new Map<string, { files: SnapshotAttachment[]; reactions: { user_id: string; emoji: string; created_at: string }[] }>()
    for (const x of counted) {
      const r = snapshotRecord(x, now)
      if (r) {
        const raw = x as { attachments?: unknown; reactions?: unknown }
        const files = (Array.isArray(raw.attachments) ? raw.attachments.slice(0, 10) : []).map((a) => CommentAttachments.record(a)).filter((a): a is SnapshotAttachment => !!a)
          .map((a) => (o.trusted ? a : { ...a, uploaded_by: FORMER_ID }))
        // Reactions name people: only from a file this server signed for this project.
        const reactions = !o.trusted || !Array.isArray(raw.reactions) ? [] : (raw.reactions.slice(0, 2000) as Record<string, unknown>[]).filter((y) => !!y && typeof y === 'object'
          && typeof y.user_id === 'string' && ID.test(y.user_id) && typeof y.emoji === 'string' && EMOJI.test(y.emoji) && typeof y.created_at === 'string' && ISO.test(y.created_at)) as { user_id: string; emoji: string; created_at: string }[]
        extra.set(r.id, { files, reactions })
      }
      if (!r || !selected(r.document_id)) continue
      const d = ids.get(r.document_id)
      if (!d || d.type !== r.document_type || d.createdAt !== r.document_created_at) continue
      if (!o.trusted) {
        // A file this server did not sign: nobody's name is taken on its word.
        const author = vouch(r.author_id)!
        const said = new Set(mentionsOf(r.body))
        const mentions = parseJsonColumn<string[]>(r.mentions, []).filter((m) => said.has(m) && isMember(m))
        Object.assign(r, { author_kind: 'user', author_id: author, agent: author === r.author_id ? r.agent : null, mentions: JSON.stringify(mentions),
          resolved_by: vouch(r.resolved_by), deleted_by: vouch(r.deleted_by) })
      }
      if (purged.has(r.id)) {
        if (r.id !== r.thread_id) continue
        Object.assign(r, { body: '', mentions: '[]', purged_at: r.purged_at ?? new Date(now).toISOString(), deleted_at: r.deleted_at ?? new Date(now).toISOString() })
      }
      kept.push(r)
    }
    // A purged first comment comes back only as the placeholder of a thread with replies; a thread comes back with its
    // first comment, which holds its anchor and state.
    const replied = new Set(kept.filter((r) => r.id !== r.thread_id).map((r) => r.thread_id))
    kept = kept.filter((r) => !(purged.has(r.id) && !replied.has(r.id)))
    const roots = new Set(kept.filter((r) => r.id === r.thread_id).map((r) => r.id))
    kept = kept.filter((r) => roots.has(r.thread_id))
    // The scope: comments of the dataset whose document was live before and is restored.
    const rows = ds ? stmt(this.#db, 'SELECT id, document_id, document_type, document_created_at FROM comments WHERE dataset_id = ?').all(ds.id) as { id: string; document_id: string; document_type: string; document_created_at: string }[] : []
    const inScope = (r: { document_id: string; document_type: string; document_created_at: string }) => {
      const b = before.get(r.document_id)
      return selected(r.document_id) && !!b && b.type === r.document_type && b.createdAt === r.document_created_at
    }
    const scope = rows.filter(inScope)
    const scopeIds = new Set(scope.map((r) => r.id))
    const outside = new Set(rows.filter((r) => !scopeIds.has(r.id)).map((r) => r.id))
    const restore = kept.filter((r) => !outside.has(r.id)) // in the dataset outside the scope: that comment stays as it is
    const keep = new Set(restore.map((r) => r.id))
    const result: { restored: number; skipped: number; removed: number; attachments?: number } = { restored: restore.length, skipped: counted.length - restore.length, removed: scope.filter((r) => !keep.has(r.id)).length }
    if (o.dryRun || !ds) return result
    // Ids taken by a comment of another dataset or project get new ones.
    const taken = new Set<string>()
    for (let i = 0; i < restore.length; i += 200) {
      const part = restore.slice(i, i + 200).map((r) => r.id).filter((id) => !scopeIds.has(id))
      if (part.length) for (const r of stmt(this.#db, `SELECT id FROM comments WHERE id IN (${part.map(() => '?').join(',')})`).all(...part) as { id: string }[]) taken.add(r.id)
    }
    const rename = new Map([...taken].map((id) => [id, newId('cmt')]))
    const to = (id: string) => rename.get(id) ?? id
    const att = commentAttachments(this.app)
    const removedFiles = att.filesOf(scope.filter((r) => !keep.has(r.id)).map((r) => r.id))
    const present = (file: string) => (o.files ? o.files.has(file) : this.app.privateBlobs.exists(attachmentBlobKey(projectId, file)))
    let attached = 0
    tx(this.#db, () => {
      for (const r of scope) if (!keep.has(r.id)) stmt(this.#db, 'DELETE FROM comments WHERE id = ?').run(r.id)
      for (const r of restore) {
        stmt(this.#db, `INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, anchor, body, mentions, author_kind, author_id, agent,
            created_at, edited_at, resolved_at, resolved_by, deleted_at, deleted_by, purged_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
          ON CONFLICT (id) DO UPDATE SET project_id = excluded.project_id, dataset_id = excluded.dataset_id, document_id = excluded.document_id, document_type = excluded.document_type,
            document_created_at = excluded.document_created_at, thread_id = excluded.thread_id, anchor = excluded.anchor, body = excluded.body, mentions = excluded.mentions,
            author_kind = excluded.author_kind, author_id = excluded.author_id, agent = excluded.agent, created_at = excluded.created_at, edited_at = excluded.edited_at,
            resolved_at = excluded.resolved_at, resolved_by = excluded.resolved_by, deleted_at = excluded.deleted_at, deleted_by = excluded.deleted_by, purged_at = excluded.purged_at`)
          .run(to(r.id), ds.projectId, ds.id, r.document_id, r.document_type, r.document_created_at, to(r.thread_id), r.anchor, r.body, r.mentions, r.author_kind, r.author_id, r.agent,
            r.created_at, r.edited_at, r.resolved_at, r.resolved_by, r.deleted_at, r.deleted_by, r.purged_at)
        // feat/comment-attachments: the comment's files and reactions as the snapshot has them (a purged text keeps neither).
        const x = extra.get(r.id)
        const purgedText = !!r.purged_at
        attached += att.restoreRows(projectId, ds.id, to(r.id), purgedText ? [] : (x?.files ?? []), present)
        stmt(this.#db, 'DELETE FROM comment_reactions WHERE comment_id = ?').run(to(r.id))
        if (!purgedText) for (const y of x?.reactions ?? []) {
          if (!this.app.admin.userById(y.user_id)) continue
          stmt(this.#db, 'INSERT INTO comment_reactions (comment_id, user_id, emoji, project_id, created_at) VALUES (?,?,?,?,?) ON CONFLICT (comment_id, user_id, emoji) DO NOTHING').run(to(r.id), y.user_id, y.emoji, projectId, y.created_at)
        }
      }
    })
    att.dropLater(projectId, removedFiles)
    if (attached) result.attachments = attached
    return result
  }

  /** Whether the project has any comment (the Data retention page lists comments then, also while the module is off). */
  hasAny(projectId: string): boolean {
    return !!stmt(this.#db, 'SELECT 1 AS x FROM comments WHERE project_id = ? LIMIT 1').get(projectId)
  }

  /** Is the module on for this project? */
  enabled(projectId: string): boolean { return moduleEnabled(this.app, 'comments', projectId) }
}

/**
 * feat/comment-attachments: an export with comments (`comments: true`, off by default) needs the comments module and a
 * caller who may read comments in every exported dataset (a person, or a token with content:write; never a website's
 * read token, never anonymous).
 */
export function assertCommentsExport(app: App, access: Access, datasets: string[]): void {
  if (!moduleEnabled(app, 'comments', access.projectId)) throw moduleDisabled('comments', access.projectId)
  const project = app.project(access.projectId)
  for (const name of datasets) comments(app).check({ project, ds: app.dataset(project, name), access } as Ctx)
}

const services = new WeakMap<App, CommentService>()
export function comments(app: App): CommentService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new CommentService(app)))
  return s
}

/**
 * Comments go with the documents they were written on (App start): a write that deletes a document for good (no
 * Trash entry: a private type's erasure, a draft-only document discarded) deletes its comments. Documents
 * moved to the Trash keep theirs until the Trash lets them go (src/content/trash.ts removeForGood). TES-482 (N3): the
 * same listener notifies the people a write newly mentions in page text (src/comments/mentions.ts).
 */
export function installComments(app: App) {
  // feat/comment-attachments (GDPR): a deleted account's unsent uploads go with it; its reactions go by the foreign key.
  const deleteUser = app.admin.deleteUser.bind(app.admin)
  app.admin.deleteUser = (id) => { void commentAttachments(app).forgetUploader(id).catch(() => {}); deleteUser(id) }
  // Security review: a deleted dataset or project takes its comment files with it (the rows go by the foreign key).
  const dropFiles = (files: { projectId: string; file: string }[]) => {
    const byProject = new Map<string, string[]>()
    for (const f of files) byProject.set(f.projectId, [...(byProject.get(f.projectId) ?? []), f.file])
    for (const [pid, list] of byProject) commentAttachments(app).dropLater(pid, list)
  }
  const deleteDataset = app.admin.deleteDataset.bind(app.admin)
  app.admin.deleteDataset = (id) => { const files = commentAttachments(app).filesOfScope({ datasetId: id }); deleteDataset(id); dropFiles(files) }
  const deleteProject = app.admin.deleteProject.bind(app.admin)
  app.admin.deleteProject = (id) => { const files = commentAttachments(app).filesOfScope({ projectId: id }); deleteProject(id); dropFiles(files) }
  app.content.listen({ name: 'comments', drafts: true, inTransaction: false, run: (ctx, w) => {
    notifyTextMentions(app, ctx, w)
    if (!w.deletes.length) return
    const trashed = new Set((w.trash ?? []).map((t) => t.id))
    const raw = app.store.load(ctx.ds)
    const gone = [...new Set(w.deletes.map(baseOf))].filter((id) => !trashed.has(id) && !raw.has(id) && !raw.has(`drafts.${id}`))
    if (gone.length) comments(app).forgetDocuments(ctx.ds, gone)
  } })
}
