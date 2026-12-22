// TES-585: project discussions, the `workspace.discussions` part (docs/guides/discussions.md). A forum per project: a
// discussion has a title and a first post, replies, an optional category, pinned and locked states, an answer, followers
// and a read state per person, and "Waiting for me".
//
// Built on the comments engine, with no second message or attachment store (006_discussions.sql): every post is a row
// of `comments` anchored to the project (dataset_id NULL, document_type DISCUSSION_TYPE, document_id the discussion's
// id), so the text, mentions, files (comment_attachments, the private comment blob store), reactions, notifications
// (comment_notifications, in the bell), the email limits, the rate limit and the Trash rules are the comments' own
// (src/comments/service.ts, src/workspace/attachments.ts). `discussions` adds the title, the category, pinned, locked and
// the answer; `discussion_people` who follows and who read what.
//
// Who may do what (the module on; it does not need the comments part):
//   - read: a person (a Studio session, or an agent credential acting for them) with discussions:read; a project token
//     without a person only with discussions:write (a website's read token never reads discussions). Anonymous 401.
//     Discussions are project-wide: a dataset or type scope does not hide them.
//   - start, reply, edit and trash your own posts, react, follow: discussions:write. Edit: only the author. A locked
//     discussion takes no new replies or edits except from project admins.
//   - title and category of a discussion: its author or a project admin; the answer: the same; pin and lock, categories,
//     trashing other people's posts and discussions: project admins (moderation; for AI agents on the fixed floor).
//   - mentions: only people who may read discussions (422 mention_not_allowed otherwise). A person a post mentions (also
//     a mention added by an edit) follows the discussion, again after an unfollow; the mention notice covers that post.
//   - "See as another user" reads but writes nothing.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Access } from '../auth/permissions.ts'
import type { Project, User } from '../store/types.ts'
import { SepareError, badRequest, unauthorized } from '../lib/errors.ts'
import { pageInfo, readPaging, type SortOrder } from '../lib/paging.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { can, personOf } from '../auth/permissions.ts'
import { moduleEnabled } from '../modules.ts'
import { assertNotAiDestroy, aiCall } from '../ai/runtime/scope.ts'
import { comments, commentBody, commentAuthorOf, assertCommentRate, mentionsOf, trashExpiry, COMMENT_LIMITS, FORMER_ID,
  type CommentAuthor, type CommentRow, type CommentView, type WaitingView } from '../comments/service.ts'
import { installDiscussionLifecycle } from './lifecycle.ts'
import { registerInboxSource, type InboxSource, type UpdateNotice } from '../inbox/sources.ts' // TES-879
import { commentAttachments, discussionScope, CommentAttachments, type SnapshotAttachment } from '../workspace/attachments.ts'
import { claimCommentEmail } from '../workspace/email-limits.ts'
import { mentionable, people as peopleLabels } from '../content/people.ts'
import { startNotice } from '../email/notices.ts' // TES-671
import { discussionEmail } from '../email/templates.ts'
import { parseActivityDims } from '../activity/filters.ts'

import { DISCUSSION_TYPE } from './type.ts'
import { readsDiscussions } from './access.ts'
import { LIKE_ESCAPE, likeEscape } from '../store/like.ts'
import { parseJsonColumn } from '../lib/json.ts'
import type { ActivityAction } from '../activity/actions.ts'
export { DISCUSSION_TYPE }

export const DISCUSSION_LIMITS = {
  /** Characters of a title. */
  title: 200,
  /** Discussions of a project (trashed ones included). */
  perProject: 10_000,
  /** Posts of one discussion (trashed ones included). */
  perDiscussion: 2000, // COMMENT_LIMITS.perDocument (a literal: this module is in an import cycle with the comments service)
  /** Discussions one list returns. */
  list: 100,
  /** Categories of a project. */
  categories: 50,
  categoryName: 60,
  categoryDescription: 300,
  /** Characters of a search. */
  search: 200,
  /** Participants a list shows per discussion. */
  participants: 5,
} as const

/** The colours of a category badge (the Studio's palette). */
/** Discussions one search finds at most (it stops there). */
export const SEARCH_HITS = 500

export const CATEGORY_COLORS = ['gray', 'blue', 'green', 'amber', 'red', 'purple', 'pink', 'teal'] as const
export type CategoryColor = (typeof CATEGORY_COLORS)[number]
export const DISCUSSION_FILTERS = ['unread', 'mine', 'following', 'answered', 'unanswered', 'waiting'] as const
export type DiscussionFilter = (typeof DISCUSSION_FILTERS)[number]

/** A discussion has no dataset: the project and the caller. */
export interface DCtx { project: Project; access: Access }

type DRow = {
  id: string; project_id: string; thread_id: string; title: string; category_id: string | null; author_kind: string; author_id: string; agent: string | null
  created_at: string; edited_at: string | null; last_activity_at: string; pinned_at: string | null; pinned_by: string | null; locked_at: string | null; locked_by: string | null
  answer_id: string | null; answered_at: string | null; answered_by: string | null; deleted_at: string | null; deleted_by: string | null
}
type CatRow = { id: string; project_id: string; name: string; description: string; color: string; position: number; created_at: string; updated_at: string }
type PRow = { discussion_id: string; user_id: string; project_id: string; following: number | bigint; followed_at: string | null; read_at: string | null; posted_at: string | null }
/** The columns of a post the lists need (not the text). */
type Lite = { id: string; document_id: string; author_kind: string; author_id: string; mentions: string; created_at: string }

export interface CategoryView { id: string; name: string; description: string; color: CategoryColor; position: number; discussions: number }
export interface Who { id: string; name: string }
/** A post: a comment view, with its number (the first post 0, replies from #1), its discussion and whether it is the answer. */
export interface PostView extends CommentView { number: number; discussionId: string; answer: boolean }
export interface DiscussionSummary {
  id: string
  title: string
  category: { id: string; name: string; color: CategoryColor } | null
  author: CommentAuthor
  createdAt: string
  editedAt: string | null
  /** The newest live post. */
  lastActivityAt: string
  /** Live replies (the first post not counted). */
  replies: number
  /** The people who wrote in it, the author first (at most 5), and how many in all. */
  participants: Who[]
  participantCount: number
  pinned: { at: string; by: Who } | null
  locked: { at: string; by: Who } | null
  /** The reply marked as the answer, while it is live. */
  answered: { postId: string; number: number; at: string; by: Who } | null
  /** The first post as one line of plain text. */
  excerpt: string
  /** The caller follows it / has not read its newest posts (people only; false for a project token). */
  following: boolean
  unread: boolean
  /** Set by the waiting filter: why it waits for you. */
  waiting?: WaitingView
  /** Set in the Trash list. */
  trashed?: { at: string; by: string; expiresAt: string | null }
  studioUrl: string
}
export interface DiscussionView extends DiscussionSummary {
  /** The first post (number 0), then the live replies, oldest first. */
  posts: PostView[]
  followers: Who[]
  /** What the caller may do. */
  can: { reply: boolean; edit: boolean; answer: boolean; moderate: boolean; trash: boolean; restore: boolean; follow: boolean }
}

const ID = /^[A-Za-z0-9_-]{1,64}$/
const ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/
const n = (v: unknown) => Number(v ?? 0)
const POSTS = `dataset_id IS NULL AND document_type = '${DISCUSSION_TYPE}'`
/** POSTS for the `comments` table under the alias c. */
const CPOSTS = `c.dataset_id IS NULL AND c.document_type = '${DISCUSSION_TYPE}'`
const colorOf = (c: string): CategoryColor => ((CATEGORY_COLORS as readonly string[]).includes(c) ? c as CategoryColor : 'gray')

const notFound = (id: unknown) => new SepareError(404, 'discussion_not_found', `Discussion ${String(id).slice(0, 80)} not found`, {
  hint: 'List the discussions (GET /v1/projects/<project>/discussions, MCP list_discussions); one in the Trash is in the Trash screen (GET /p/<project>/v1/trash/<dataset>?kind=discussions, MCP list_deleted_documents { kind: "discussions" })',
})
const postNotFound = (id: unknown) => new SepareError(404, 'discussion_post_not_found', `Post ${String(id).slice(0, 80)} not found`, {
  hint: 'Read the discussion (GET /v1/projects/<project>/discussions/<id>, MCP get_discussion): its posts carry their ids',
})
const categoryNotFound = (id: unknown) => new SepareError(404, 'discussion_category_not_found', `Category ${String(id).slice(0, 80)} not found`, {
  hint: 'List the categories (GET /v1/projects/<project>/discussions/categories); a project admin creates them',
})
const notYours = (what: string) => new SepareError(403, 'discussion_not_yours', `Only its author or a project admin can ${what}`, { hint: 'Ask the author or a project admin' })
const moderation = (what: string) => new SepareError(403, 'discussions_moderation', `${what} needs a project admin`, {
  hint: 'Pinning, locking, categories and other people\'s posts are moderation: ask a project admin',
})
const peopleOnly = () => new SepareError(403, 'comments_people_only', 'Following and read state belong to a person', {
  hint: 'Use a Studio session or a person\'s agent credential (MCP OAuth or a personal agent token); a project token can post but not follow',
})

/** TES-551: moderation by an AI agent waits for a person (the fixed floor), also when it is reached without the tool's group. */
function assertNotAiModeration(what: string, details: Record<string, unknown>) {
  const run = aiCall()
  if (!run || run.floorApproved) return
  throw new SepareError(403, 'ai_floor', `An AI agent cannot ${what} without a person's approval`, { details: { ...details, runId: run.runId, floor: 'admin' },
    hint: 'Moderation always waits for a person: the run holds the call in the Inbox (kind ai_call) and runs it once someone approves it' })
}

export class DiscussionService {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }
  get #att(): CommentAttachments { return commentAttachments(this.app) }

  // ================================================================ access

  enabled(projectId: string): boolean { return moduleEnabled(this.app, 'workspace.discussions', projectId) }

  /** Who may use discussions at all (see the header). `write` also refuses "See as another user". */
  check(ctx: DCtx, o: { write?: boolean } = {}): void {
    const a = ctx.access
    if (a.principal.kind === 'anonymous') throw unauthorized('Discussions are private: sign in to the Studio or send a token', 'Send Authorization: Bearer <token> (a person\'s agent credential, or a project token with discussions:write)')
    if (!can(a, 'discussions:read')) throw new SepareError(403, 'discussions_forbidden', 'Discussions need discussions:read', { hint: 'Ask a project admin for a role (or a token) with discussions:read; viewers and every other built-in role have it' })
    if (!readsDiscussions(a)) { // the shared rule (./access.ts): a project token without a person needs discussions:write
      throw new SepareError(403, 'discussions_forbidden', 'Discussions are private: a project token reads and writes them only with discussions:write', {
        hint: 'Website tokens never read discussions. Use a token with discussions:write (an editorial or agent token), or a person\'s agent credential (MCP OAuth or a personal agent token)',
      })
    }
    if (o.write) {
      if (!can(a, 'discussions:write')) throw new SepareError(403, 'discussions_forbidden', 'Writing in discussions needs discussions:write', { hint: 'Viewers read discussions; ask a project admin for a role with discussions:write' })
      if (a.principal.kind === 'user' && a.principal.seeAs) {
        throw new SepareError(403, 'discussions_see_as', 'Discussions cannot be written while you see the Studio as another user', { hint: 'Exit "See as another user" first: a post carries its author\'s name' })
      }
    }
  }

  #admin(ctx: DCtx): boolean { return can(ctx.access, 'admin') }
  #me(ctx: DCtx): string | null { return personOf(ctx.access) ?? (ctx.access.principal.kind === 'token' ? ctx.access.principal.token.id : null) }
  #isAuthor(a: Access, r: { author_kind: string; author_id: string }): boolean {
    const person = personOf(a)
    if (r.author_kind === 'user') return !!person && person === r.author_id
    return !person && a.principal.kind === 'token' && a.principal.token.id === r.author_id
  }

  /** May this person (a user, not the caller) read the project's discussions? */
  canPersonRead(project: Project, user: User | undefined | null): boolean {
    if (!user || user.status !== 'active') return false
    const access = this.app.identity.userAccess(project.id, user)
    return !!access && can(access, 'discussions:read')
  }

  /** The context the attachment code takes (a dataset for { assetId } lookups; the files themselves have none). */
  #actx(ctx: DCtx): Ctx {
    return { project: ctx.project, ds: this.app.dataset(ctx.project), access: ctx.access } as Ctx
  }

  #row(ctx: DCtx, id: unknown, o: { trashed?: boolean } = {}): DRow {
    if (typeof id !== 'string' || !ID.test(id)) throw notFound(id)
    const r = stmt(this.#db, 'SELECT * FROM discussions WHERE id = ? AND project_id = ?').get(id, ctx.project.id) as DRow | undefined
    if (!r) throw notFound(id)
    if (r.deleted_at && !(o.trashed && (this.#isAuthor(ctx.access, r) || this.#admin(ctx)))) throw notFound(id)
    return r
  }

  /** A live post of a live discussion of the project. */
  #post(ctx: DCtx, id: unknown): { post: CommentRow; d: DRow } {
    if (typeof id !== 'string' || !ID.test(id)) throw postNotFound(id)
    const post = stmt(this.#db, `SELECT * FROM comments WHERE id = ? AND project_id = ? AND ${POSTS}`).get(id, ctx.project.id) as CommentRow | undefined
    if (!post) throw postNotFound(id)
    const d = stmt(this.#db, 'SELECT * FROM discussions WHERE id = ? AND project_id = ?').get(post.document_id, ctx.project.id) as DRow | undefined
    if (!d || d.deleted_at) throw postNotFound(id)
    return { post, d }
  }

  // ================================================================ views

  #nameOf(id: string | null): string {
    if (!id) return ''
    const u = this.app.admin.userById(id)
    if (u) return u.name || u.email
    return id.startsWith('usr_') || id === FORMER_ID ? 'Former member' : 'API token'
  }
  #who(id: string | null): Who { return { id: id ?? '', name: this.#nameOf(id) } }

  #studioUrl(project: Project, id: string, post?: string): string {
    return `${this.app.config.publicUrl}/admin/p/${encodeURIComponent(project.id)}/${encodeURIComponent(project.settings.defaultDataset)}/discussions/${encodeURIComponent(id)}${post ? `?post=${encodeURIComponent(post)}` : ''}`
  }

  #categories(projectId: string): Map<string, CatRow> {
    return new Map((stmt(this.#db, 'SELECT * FROM discussion_categories WHERE project_id = ? ORDER BY position, name').all(projectId) as CatRow[]).map((c) => [c.id, c]))
  }

  /** The live posts of discussions (lite rows), by discussion, oldest first. */
  #lite(projectId: string, ids?: string[]): Map<string, Lite[]> {
    const out = new Map<string, Lite[]>()
    const q = `SELECT id, document_id, author_kind, author_id, mentions, created_at FROM comments WHERE project_id = ? AND ${POSTS} AND deleted_at IS NULL`
    const rows: Lite[] = []
    if (!ids) rows.push(...stmt(this.#db, `${q} ORDER BY created_at, id`).all(projectId) as Lite[])
    else for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      if (part.length) rows.push(...stmt(this.#db, `${q} AND document_id IN (${part.map(() => '?').join(',')}) ORDER BY created_at, id`).all(projectId, ...part) as Lite[])
    }
    for (const r of rows) { const l = out.get(r.document_id) ?? []; l.push(r); out.set(r.document_id, l) }
    return out
  }

  /** Every post of a discussion (trashed ones too), in order: the first post first. */
  #allPosts(d: DRow): CommentRow[] {
    const rows = stmt(this.#db, `SELECT * FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS} ORDER BY created_at, id`).all(d.project_id, d.id) as CommentRow[]
    return rows.sort((a, b) => Number(b.id === d.thread_id) - Number(a.id === d.thread_id) || a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
  }

  /** A post's number: 0 for the first post, then 1, 2, … for the replies in order (a trashed reply keeps its number). */
  #numbers(d: DRow, rows?: CommentRow[]): Map<string, number> {
    const list = rows ?? this.#allPosts(d)
    return new Map(list.map((r, i) => [r.id, i]))
  }

  #people(ctx: DCtx): Map<string, PRow> {
    const me = personOf(ctx.access)
    if (!me) return new Map()
    return new Map((stmt(this.#db, 'SELECT * FROM discussion_people WHERE user_id = ? AND project_id = ?').all(me, ctx.project.id) as PRow[]).map((p) => [p.discussion_id, p]))
  }

  #mine(ctx: DCtx) { return (r: { author_kind: string; author_id: string }) => this.#isAuthor(ctx.access, r) }

  /** Why a discussion waits for the caller, or null (the comments' rules: docs/guides/discussions.md#waiting-for-me). */
  #waiting(ctx: DCtx, d: DRow, live: Lite[]): { row: Lite; reason: 'mention' | 'reply' } | null {
    if (d.locked_at || this.#answered(d, live) || !live.length) return null
    const person = personOf(ctx.access)
    const mine = this.#mine(ctx)
    let lastMine = -1
    live.forEach((r, i) => { if (mine(r)) lastMine = i })
    if (person) for (let i = live.length - 1; i > lastMine; i--) {
      const r = live[i]
      if (!mine(r) && parseJsonColumn<string[]>(r.mentions, []).includes(person)) return { row: r, reason: 'mention' }
    }
    const first = live.find((r) => r.id === d.thread_id)
    const last = live[live.length - 1]
    if (first && mine(d) && !mine(last)) return { row: last, reason: 'reply' }
    return null
  }

  /** Is the answer a live reply? */
  #answered(d: DRow, live: Lite[]): boolean { return !!d.answer_id && d.answer_id !== d.thread_id && live.some((r) => r.id === d.answer_id) }

  #summary(ctx: DCtx, d: DRow, o: { live: Lite[]; cats: Map<string, CatRow>; mine: Map<string, PRow>; excerpt: string; numbers?: Map<string, number> }): DiscussionSummary {
    const me = personOf(ctx.access)
    const cat = d.category_id ? o.cats.get(d.category_id) : undefined
    const writers: Who[] = []
    const seen = new Set<string>()
    const add = (kind: string, id: string) => { const k = `${kind}:${id}`; if (seen.has(k)) return; seen.add(k); writers.push({ id, name: kind === 'token' ? this.#tokenName(id) : this.#nameOf(id) }) }
    add(d.author_kind, d.author_id)
    for (const r of o.live) add(r.author_kind, r.author_id)
    const p = o.mine.get(d.id)
    // One rule with the list's SQL and the sidebar's count: activity since the person last read it (writing marks it read).
    const unread = !!me && !d.deleted_at && d.last_activity_at > (p?.read_at ?? '')
    const answered = this.#answered(d, o.live)
    const lastAt = o.live.length ? o.live[o.live.length - 1].created_at : d.last_activity_at
    return {
      id: d.id, title: d.title, category: cat ? { id: cat.id, name: cat.name, color: colorOf(cat.color) } : null,
      author: comments(this.app).author({ author_kind: d.author_kind, author_id: d.author_id, agent: d.agent } as CommentRow), createdAt: d.created_at, editedAt: d.edited_at,
      lastActivityAt: lastAt, replies: Math.max(0, o.live.filter((r) => r.id !== d.thread_id).length), participants: writers.slice(0, DISCUSSION_LIMITS.participants), participantCount: writers.length,
      pinned: d.pinned_at ? { at: d.pinned_at, by: this.#who(d.pinned_by) } : null,
      locked: d.locked_at ? { at: d.locked_at, by: this.#who(d.locked_by) } : null,
      answered: answered ? { postId: d.answer_id!, number: (o.numbers ?? this.#numbers(d)).get(d.answer_id!) ?? 0, at: d.answered_at ?? d.created_at, by: this.#who(d.answered_by) } : null,
      excerpt: o.excerpt, following: !!p && n(p.following) === 1, unread,
      ...(d.deleted_at ? { trashed: { at: d.deleted_at, by: this.#nameOf(d.deleted_by), expiresAt: trashExpiry(ctx.project, d.deleted_at) } } : {}),
      studioUrl: this.#studioUrl(ctx.project, d.id),
    }
  }

  #tokenName(id: string): string {
    const t = stmt(this.#db, 'SELECT label FROM api_tokens WHERE id = ?').get(id) as { label?: string } | undefined
    return t?.label || 'API token'
  }

  /** The first posts' excerpts (one line of plain text each). */
  #excerpts(projectId: string, ds: DRow[]): Map<string, string> {
    const out = new Map<string, string>()
    const ids = ds.map((d) => d.thread_id)
    const files = this.#att.of(ids)
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      if (!part.length) continue
      // TES-585 review: only first posts of discussions of this very project (a restored thread_id is checked too).
      for (const r of stmt(this.#db, `SELECT id, document_id, body FROM comments WHERE project_id = ? AND ${POSTS} AND id IN (${part.map(() => '?').join(',')})`).all(projectId, ...part) as { id: string; document_id: string; body: string }[]) {
        out.set(r.document_id, comments(this.app).excerpt(r, files.get(r.id)?.length ?? 0))
      }
    }
    return out
  }

  #postViews(ctx: DCtx, d: DRow, rows: CommentRow[], numbers: Map<string, number>): PostView[] {
    const views = comments(this.app).views(ctx, rows, { dataset: discussionScope.dataset, admin: this.#admin(ctx) })
    const writable = this.#canWrite(ctx)
    const locked = !!d.locked_at && !this.#admin(ctx)
    return views.map((v, i) => {
      const r = rows[i]
      const first = r.id === d.thread_id
      return {
        ...v, documentType: 'discussion', dataset: '', number: numbers.get(r.id) ?? 0, discussionId: d.id, answer: !!d.answer_id && d.answer_id === r.id,
        // The first post goes with its discussion (trash the discussion instead); a locked discussion takes no edits but an admin's.
        can: { ...v.can, edit: v.can.edit && writable && !locked, trash: v.can.trash && writable && !first, restore: v.can.restore && writable, purge: false, react: v.can.react && writable },
      }
    })
  }

  #canWrite(ctx: DCtx): boolean {
    return can(ctx.access, 'discussions:write') && !(ctx.access.principal.kind === 'user' && ctx.access.principal.seeAs)
  }

  #view(ctx: DCtx, d: DRow): DiscussionView {
    const all = this.#allPosts(d)
    const numbers = this.#numbers(d, all)
    const live = all.filter((r) => !r.deleted_at)
    const lite = live.map((r) => ({ id: r.id, document_id: r.document_id, author_kind: r.author_kind, author_id: r.author_id, mentions: r.mentions, created_at: r.created_at }))
    const first = all.find((r) => r.id === d.thread_id)
    const excerpt = first ? comments(this.app).excerpt(first, this.#att.of([first.id]).get(first.id)?.length ?? 0) : ''
    const summary = this.#summary(ctx, d, { live: lite, cats: this.#categories(ctx.project.id), mine: this.#people(ctx), excerpt, numbers })
    const shown = all.filter((r) => !r.deleted_at || r.id === d.thread_id && !r.purged_at)
    const labels = peopleLabels(this.app, ctx.project, ctx.access)
    const followers = (stmt(this.#db, 'SELECT user_id FROM discussion_people WHERE discussion_id = ? AND following = 1 ORDER BY followed_at, user_id').all(d.id) as { user_id: string }[])
      .filter((x) => this.canPersonRead(ctx.project, this.app.admin.userById(x.user_id)))
      .map((x) => ({ id: x.user_id, name: labels.label(x.user_id).name }))
    const write = this.#canWrite(ctx)
    const admin = this.#admin(ctx)
    const own = this.#isAuthor(ctx.access, d)
    const trashed = !!d.deleted_at
    const waiting = this.#waiting(ctx, d, lite)
    return {
      ...summary,
      ...(waiting ? { waiting: this.#waitingView(waiting) } : {}),
      posts: this.#postViews(ctx, d, shown, numbers),
      followers,
      can: {
        // TES-585 review: a locked discussion changes only by project admins (no rename, category or answer by its author).
        reply: write && !trashed && (!d.locked_at || admin), edit: write && !trashed && (admin || (own && !d.locked_at)), answer: write && !trashed && (admin || (own && !d.locked_at)), moderate: write && !trashed && admin,
        trash: write && !trashed && (own || admin), restore: write && trashed && (own || admin), follow: !trashed && !!personOf(ctx.access) && !(ctx.access.principal.kind === 'user' && ctx.access.principal.seeAs),
      },
    }
  }

  #waitingView(w: { row: Lite; reason: 'mention' | 'reply' }): WaitingView {
    const r = stmt(this.#db, `SELECT * FROM comments WHERE id = ? AND document_id = ? AND ${POSTS}`).get(w.row.id, w.row.document_id) as CommentRow
    return { reason: w.reason, commentId: r.id, author: comments(this.app).author(r), excerpt: comments(this.app).excerpt(r, this.#att.of([r.id]).get(r.id)?.length ?? 0), at: r.created_at,
      ageSeconds: Math.max(0, Math.round((Date.now() - Date.parse(r.created_at)) / 1000)) }
  }

  // ================================================================ reads

  /**
   * The discussions of the project, pinned first, then newest activity first. `category`: a category id, or "none".
   * `filter`: unread, mine (you started it or wrote in it), following, answered, unanswered or waiting (it waits for
   * your answer). `q` searches titles and posts. `trashed: true` lists the discussions in the Trash instead (yours; an
   * admin's: all) with your trashed posts. `unread` and `counts` count the live discussions (without filters).
   * TES-638: `page` and `pageSize` (default 50, max 100) with the paging answer. The one sort is `time`: the last
   * activity (newest first; waiting: oldest first), in the Trash when it was deleted; `order` reverses it (pinned stay first).
   */
  list(ctx: DCtx, q: { category?: unknown; filter?: unknown; q?: unknown; trashed?: boolean; page?: unknown; pageSize?: unknown; sort?: unknown; order?: unknown }) {
    this.check(ctx)
    const filter = q.filter === undefined || q.filter === '' || q.filter === null ? null : q.filter
    if (filter !== null && !(DISCUSSION_FILTERS as readonly unknown[]).includes(filter)) throw badRequest(`filter must be one of ${DISCUSSION_FILTERS.join(', ')}`, undefined, 'e.g. ?filter=unread')
    const search = typeof q.q === 'string' ? q.q.trim().toLowerCase().slice(0, DISCUSSION_LIMITS.search) : ''
    const category = typeof q.category === 'string' && q.category ? q.category : null
    const natural: SortOrder = filter === 'waiting' && !q.trashed ? 'asc' : 'desc'
    const paging = readPaging(q, { sorts: ['time'] as const, defaultOrder: natural, defaultPageSize: 50, maxPageSize: DISCUSSION_LIMITS.list })
    const reversed = paging.order !== natural
    const cats = this.#categories(ctx.project.id)
    if (category && category !== 'none' && !cats.has(category)) throw categoryNotFound(category)
    const mine = this.#people(ctx)
    if (q.trashed) {
      const admin = this.#admin(ctx)
      const rows = (stmt(this.#db, 'SELECT * FROM discussions WHERE project_id = ? AND deleted_at IS NOT NULL ORDER BY deleted_at DESC, id').all(ctx.project.id) as DRow[])
        .filter((d) => admin || this.#isAuthor(ctx.access, d))
      const live = this.#lite(ctx.project.id, rows.map((d) => d.id))
      const ex = this.#excerpts(ctx.project.id, rows)
      const page = (reversed ? [...rows].reverse() : rows).slice(paging.offset, paging.offset + paging.pageSize)
      const posts = (stmt(this.#db, `SELECT c.* FROM comments c JOIN discussions d ON d.id = c.document_id WHERE c.project_id = ? AND ${CPOSTS} AND c.deleted_at IS NOT NULL AND c.purged_at IS NULL AND d.deleted_at IS NULL ORDER BY c.deleted_at DESC, c.id`)
        .all(ctx.project.id) as CommentRow[]).filter((r) => admin || this.#isAuthor(ctx.access, r)).slice(0, 200)
      const byD = new Map<string, DRow>()
      for (const r of posts) if (!byD.has(r.document_id)) byD.set(r.document_id, stmt(this.#db, 'SELECT * FROM discussions WHERE id = ?').get(r.document_id) as DRow)
      return {
        discussions: page.map((d) => this.#summary(ctx, d, { live: live.get(d.id) ?? [], cats, mine, excerpt: ex.get(d.id) ?? '' })), ...pageInfo(paging, rows.length),
        posts: posts.map((r) => {
          const d = byD.get(r.document_id)!
          const v = this.#postViews(ctx, d, [r], this.#numbers(d))[0]
          return { ...v, trashed: { at: r.deleted_at!, by: this.#nameOf(r.deleted_by), expiresAt: trashExpiry(ctx.project, r.deleted_at!) }, discussionTitle: d.title }
        }),
      }
    }
    // TES-585 (review): filters, order and paging in SQL; only the page's posts are read. Unread compares the person's
    // read time with the discussion's last activity (their own posts mark it read when they write).
    const pid = ctx.project.id
    const sql = this.#sql(ctx)
    const where = ['d.project_id = ?', 'd.deleted_at IS NULL']
    const args: (string | number)[] = [pid]
    if (category === 'none') where.push('d.category_id IS NULL')
    else if (category) { where.push('d.category_id = ?'); args.push(category) }
    if (filter === 'unread') where.push(sql.unread)
    else if (filter === 'mine') { where.push(sql.mine); args.push(...sql.mineArgs) }
    else if (filter === 'waiting') { where.push(sql.waiting); args.push(...sql.waitingArgs) }
    else if (filter === 'following') where.push('p.following = 1')
    else if (filter === 'answered') where.push(sql.answered)
    else if (filter === 'unanswered') where.push(sql.unanswered)
    if (search) {
      const ids = this.#search(pid, search)
      if (!ids.length) where.push('1 = 0')
      else { where.push(`d.id IN (${ids.map(() => '?').join(',')})`); args.push(...ids) }
    }
    const from = `FROM discussions d LEFT JOIN discussion_people p ON p.discussion_id = d.id AND p.user_id = ?`
    const people = [sql.me ?? '']
    const c = stmt(this.#db, `SELECT COUNT(*) AS total, SUM(CASE WHEN ${sql.unread} THEN 1 ELSE 0 END) AS unread, SUM(CASE WHEN p.following = 1 THEN 1 ELSE 0 END) AS following,
      SUM(CASE WHEN ${sql.answered} THEN 1 ELSE 0 END) AS answered, SUM(CASE WHEN ${sql.unanswered} THEN 1 ELSE 0 END) AS unanswered, SUM(CASE WHEN ${sql.mine} THEN 1 ELSE 0 END) AS mine, SUM(CASE WHEN ${sql.waiting} THEN 1 ELSE 0 END) AS waiting
      ${from} WHERE d.project_id = ? AND d.deleted_at IS NULL`).get(...people, ...sql.mineArgs, ...sql.waitingArgs, pid) as Record<string, unknown>
    const counts = { all: n(c.total), unread: n(c.unread), mine: n(c.mine), following: n(c.following), answered: n(c.answered), unanswered: n(c.unanswered), waiting: n(c.waiting) }
    const total = n((stmt(this.#db, `SELECT COUNT(*) AS k ${from} WHERE ${where.join(' AND ')}`).get(...people, ...args) as { k: unknown }).k)
    // Waiting for me: the oldest activity first (what waits longest); otherwise pinned first, then the newest activity.
    const time = `d.last_activity_at ${(paging.order === 'asc') ? 'ASC' : 'DESC'}, d.id ${reversed ? 'DESC' : 'ASC'}`
    const order = filter === 'waiting' ? time : `CASE WHEN d.pinned_at IS NULL THEN 1 ELSE 0 END, d.pinned_at DESC, ${time}`
    const rows = stmt(this.#db, `SELECT d.* ${from} WHERE ${where.join(' AND ')} ORDER BY ${order} LIMIT ? OFFSET ?`).all(...people, ...args, paging.pageSize, paging.offset) as DRow[]
    const live = this.#lite(pid, rows.map((d) => d.id))
    const ex = this.#excerpts(pid, rows)
    return {
      discussions: rows.map((d) => {
        const s = this.#summary(ctx, d, { live: live.get(d.id) ?? [], cats, mine, excerpt: ex.get(d.id) ?? '' })
        const w = this.#waiting(ctx, d, live.get(d.id) ?? [])
        return w ? { ...s, waiting: this.#waitingView(w) } : s
      }),
      ...pageInfo(paging, total), unread: counts.unread, counts,
      // Whether the caller may start a discussion (discussions:write).
      can: { start: this.canStart(ctx) },
    }
  }

  /** May the caller start a discussion: discussions:write. */
  canStart(ctx: DCtx): boolean {
    return this.#canWrite(ctx)
  }

  /**
   * The SQL of the per-person conditions (the discussion `d`, the caller's discussion_people row `p`), so filters and
   * counts run in the database: unread (activity since they read it), mine (they started it or wrote in it), answered,
   * unanswered (TES-820: open, no answer and no reply from anyone but its author, so announcements and ideas that people
   * replied to do not count), and waiting (open and unanswered; a mention of them after their last post, or, in a discussion they started, a post
   * after their last one).
   */
  #sql(ctx: DCtx) {
    const me = personOf(ctx.access)
    const meId = this.#me(ctx) ?? ''
    const answered = `(d.answer_id IS NOT NULL AND d.answer_id <> d.thread_id AND EXISTS (SELECT 1 FROM comments a WHERE a.id = d.answer_id AND a.document_id = d.id AND a.deleted_at IS NULL))`
    const mention = me ? ` OR EXISTS (SELECT 1 FROM comment_notifications n JOIN comments c ON c.id = n.comment_id WHERE n.user_id = ? AND n.project_id = d.project_id AND n.reason = 'mention'
      AND c.document_id = d.id AND ${CPOSTS} AND c.deleted_at IS NULL AND c.author_id <> ? AND c.created_at > COALESCE(p.posted_at, ''))` : ''
    return {
      me,
      unread: me ? "d.last_activity_at > COALESCE(p.read_at, '')" : '1 = 0',
      answered,
      unanswered: `(d.locked_at IS NULL AND NOT ${answered} AND NOT EXISTS (SELECT 1 FROM comments r WHERE r.document_id = d.id AND r.dataset_id IS NULL AND r.document_type = '${DISCUSSION_TYPE}'
        AND r.deleted_at IS NULL AND r.id <> d.thread_id AND NOT (r.author_kind = d.author_kind AND r.author_id = d.author_id)))`,
      mine: '(d.author_id = ? OR p.posted_at IS NOT NULL)',
      mineArgs: [meId],
      waiting: `(d.locked_at IS NULL AND NOT ${answered} AND ((d.author_id = ? AND d.last_activity_at > COALESCE(p.posted_at, d.created_at))${mention}))`,
      waitingArgs: [meId, ...(me ? [me, me] : [])],
    }
  }

  /**
   * The discussions a search finds: the title or a live post contains the words (any case). At most SEARCH_HITS
   * discussions, so a search over a large forum stops early.
   */
  #search(projectId: string, q: string): string[] {
    const like = `%${likeEscape(q)}%`
    const out = new Set((stmt(this.#db, `SELECT id FROM discussions WHERE project_id = ? AND deleted_at IS NULL AND title LIKE ? ${LIKE_ESCAPE} LIMIT ${SEARCH_HITS}`).all(projectId, like) as { id: string }[]).map((x) => x.id))
    if (out.size < SEARCH_HITS) {
      for (const r of stmt(this.#db, `SELECT DISTINCT document_id AS id FROM comments WHERE project_id = ? AND ${POSTS} AND deleted_at IS NULL AND body LIKE ? ${LIKE_ESCAPE} LIMIT ${SEARCH_HITS}`).all(projectId, like) as { id: string }[]) {
        if (out.size >= SEARCH_HITS) break
        out.add(r.id)
      }
    }
    return [...out]
  }

  /** The sidebar's count: live discussions with activity since the caller last read them (people only; one query). */
  unreadCount(ctx: DCtx): { unread: number } {
    this.check(ctx)
    const me = personOf(ctx.access)
    if (!me) return { unread: 0 }
    const k = stmt(this.#db, `SELECT COUNT(*) AS k FROM discussions d LEFT JOIN discussion_people p ON p.discussion_id = d.id AND p.user_id = ?
      WHERE d.project_id = ? AND d.deleted_at IS NULL AND d.last_activity_at > COALESCE(p.read_at, '')`).get(me, ctx.project.id) as { k: unknown }
    return { unread: n(k.k) }
  }

  /** One discussion with its posts (the first post, then the live replies, numbered), its followers and what the caller may do. */
  get(ctx: DCtx, id: unknown, o: { trashed?: boolean } = {}): DiscussionView {
    this.check(ctx)
    return this.#view(ctx, this.#row(ctx, id, o))
  }

  /**
   * The people the caller may mention: project members, and administrators of the project's organization, who may read
   * discussions. Emails as the members list shows them (src/identity/member-view.ts); others get the names of src/content/people.ts.
   */
  people(ctx: DCtx): { id: string; name: string; email?: string }[] {
    this.check(ctx)
    return mentionable(this.app, ctx.project, ctx.access, (u) => this.canPersonRead(ctx.project, u))
  }

  /** The activity of one discussion, newest first: who started, replied, edited, moved and moderated it (never the texts). */
  history(ctx: DCtx, id: unknown): { events: { id: string; action: string; at: string; actor: string; summary: string }[] } {
    this.check(ctx)
    const d = this.#row(ctx, id)
    const dims = parseActivityDims({ targetType: 'discussion', target: d.id }, { level: 'project' })
    const page = this.app.activity.store.page({ projectId: ctx.project.id }, dims, { from: null, to: null }, { offset: 0, pageSize: 200, sort: 'time', order: 'desc' })
    return { events: page.events.map((e) => ({ id: e.id, action: e.action, at: e.ts, actor: e.actor.label ?? '', summary: e.summary ?? '' })) }
  }

  // ================================================================ categories

  categories(ctx: DCtx): CategoryView[] {
    this.check(ctx)
    const counts = new Map((stmt(this.#db, 'SELECT category_id AS c, COUNT(*) AS k FROM discussions WHERE project_id = ? AND deleted_at IS NULL AND category_id IS NOT NULL GROUP BY category_id').all(ctx.project.id) as { c: string; k: unknown }[]).map((x) => [x.c, n(x.k)]))
    return [...this.#categories(ctx.project.id).values()].map((c) => ({ id: c.id, name: c.name, description: c.description, color: colorOf(c.color), position: n(c.position), discussions: counts.get(c.id) ?? 0 }))
  }

  #category(input: Record<string, unknown>, prev?: CatRow): { name: string; description: string; color: CategoryColor; position: number } {
    const name = input.name === undefined && prev ? prev.name : typeof input.name === 'string' ? input.name.replace(/\s+/g, ' ').trim() : ''
    if (!name) throw badRequest('name is required: the category\'s name', undefined, '{ "name": "Questions", "description"?: "…", "color"?: "blue" }')
    if (name.length > DISCUSSION_LIMITS.categoryName) throw badRequest(`A category name has at most ${DISCUSSION_LIMITS.categoryName} characters`)
    const description = input.description === undefined ? prev?.description ?? '' : typeof input.description === 'string' ? input.description.trim() : ''
    if (description.length > DISCUSSION_LIMITS.categoryDescription) throw badRequest(`A category description has at most ${DISCUSSION_LIMITS.categoryDescription} characters`)
    const color = input.color === undefined ? colorOf(prev?.color ?? 'gray') : input.color
    if (!(CATEGORY_COLORS as readonly unknown[]).includes(color)) throw badRequest(`color must be one of ${CATEGORY_COLORS.join(', ')}`)
    const position = input.position === undefined ? n(prev?.position ?? 0) : input.position
    if (!Number.isInteger(position) || (position as number) < 0 || (position as number) > 1000) throw badRequest('position must be an integer from 0 to 1000')
    return { name, description, color: color as CategoryColor, position: position as number }
  }

  #moderator(ctx: DCtx, what: string, details: Record<string, unknown>) {
    this.check(ctx, { write: true })
    if (!this.#admin(ctx)) throw moderation(what)
    assertNotAiModeration(what.toLowerCase(), details)
  }

  createCategory(ctx: DCtx, input: Record<string, unknown>): CategoryView {
    this.#moderator(ctx, 'Managing categories', { action: 'create_category' })
    const c = this.#category(input)
    const all = [...this.#categories(ctx.project.id).values()]
    if (all.length >= DISCUSSION_LIMITS.categories) throw new SepareError(409, 'too_many_categories', `A project has at most ${DISCUSSION_LIMITS.categories} discussion categories`, { hint: 'Delete or merge categories first' })
    if (all.some((x) => x.name.toLowerCase() === c.name.toLowerCase())) throw new SepareError(409, 'discussion_category_exists', `A category named “${c.name}” exists`, { hint: 'Pick another name, or change that category' })
    const id = newId('dcat')
    const now = nowIso()
    const position = input.position === undefined ? all.length : c.position
    stmt(this.#db, 'INSERT INTO discussion_categories (id, project_id, name, description, color, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, ctx.project.id, c.name, c.description, c.color, position, now, now)
    this.#record(ctx, 'discussion.category_created', { type: 'discussion_category', id, label: c.name }, `Created the discussion category “${c.name}”`, { categoryId: id })
    return this.categories(ctx).find((x) => x.id === id)!
  }

  updateCategory(ctx: DCtx, id: unknown, input: Record<string, unknown>): CategoryView {
    this.#moderator(ctx, 'Managing categories', { action: 'update_category' })
    const prev = typeof id === 'string' ? this.#categories(ctx.project.id).get(id) : undefined
    if (!prev) throw categoryNotFound(id)
    const c = this.#category(input, prev)
    if ([...this.#categories(ctx.project.id).values()].some((x) => x.id !== prev.id && x.name.toLowerCase() === c.name.toLowerCase())) throw new SepareError(409, 'discussion_category_exists', `A category named “${c.name}” exists`, { hint: 'Pick another name' })
    stmt(this.#db, 'UPDATE discussion_categories SET name = ?, description = ?, color = ?, position = ?, updated_at = ? WHERE id = ?').run(c.name, c.description, c.color, c.position, nowIso(), prev.id)
    this.#record(ctx, 'discussion.category_updated', { type: 'discussion_category', id: prev.id, label: c.name }, `Changed the discussion category “${c.name}”`, { categoryId: prev.id })
    return this.categories(ctx).find((x) => x.id === prev.id)!
  }

  /** Delete a category (admins): its discussions stay, without a category. */
  deleteCategory(ctx: DCtx, id: unknown): { deleted: string; discussions: number } {
    assertNotAiDestroy('delete a discussion category', { id: String(id) })
    this.#moderator(ctx, 'Managing categories', { action: 'delete_category' })
    const prev = typeof id === 'string' ? this.#categories(ctx.project.id).get(id) : undefined
    if (!prev) throw categoryNotFound(id)
    const moved = tx(this.#db, () => {
      const k = n(stmt(this.#db, 'UPDATE discussions SET category_id = NULL WHERE project_id = ? AND category_id = ?').run(ctx.project.id, prev.id).changes)
      stmt(this.#db, 'DELETE FROM discussion_categories WHERE id = ?').run(prev.id)
      return k
    })
    this.#record(ctx, 'discussion.category_deleted', { type: 'discussion_category', id: prev.id, label: prev.name }, `Deleted the discussion category “${prev.name}”`, { categoryId: prev.id, discussions: moved })
    return { deleted: prev.id, discussions: moved }
  }

  // ================================================================ writes

  #title(v: unknown): string {
    if (typeof v !== 'string' || !v.trim()) throw badRequest('title is required: what the discussion is about', undefined, '{ "title": "How do we name image files?", "body": "…" }')
    const t = v.replace(/\s+/g, ' ').trim()
    if (t.length > DISCUSSION_LIMITS.title) throw new SepareError(422, 'discussion_title_too_long', `A title has at most ${DISCUSSION_LIMITS.title} characters (${t.length} given)`, { hint: 'Shorten the title; the first post holds the details' })
    return t
  }

  #categoryId(ctx: DCtx, v: unknown): string | null {
    if (v === undefined || v === null || v === '') return null
    if (typeof v !== 'string' || !this.#categories(ctx.project.id).has(v)) throw categoryNotFound(v)
    return v
  }

  #checkMentions(ctx: DCtx, ids: string[]) {
    if (ids.length > COMMENT_LIMITS.mentions) throw new SepareError(422, 'too_many_mentions', `A post mentions at most ${COMMENT_LIMITS.mentions} people`, { hint: 'Mention fewer people, or write a reply for the others' })
    const refused = ids.filter((id) => !this.canPersonRead(ctx.project, this.app.admin.userById(id)))
    if (refused.length) {
      throw new SepareError(422, 'mention_not_allowed', `${refused.length === 1 ? 'This person cannot' : 'These people cannot'} be mentioned: only project members who may read discussions can`, {
        details: { userIds: refused }, hint: 'Mention only people from GET /v1/projects/<project>/discussions/people (MCP get_discussion with people: true)',
      })
    }
  }

  #attachmentIds(v: unknown): string[] {
    if (v === undefined || v === null) return []
    if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw badRequest('attachments must be an array of attachment ids', undefined, '["catt_…"]: upload each file first with POST /v1/projects/<project>/discussions/attachments')
    return v as string[]
  }

  #record(ctx: DCtx, action: ActivityAction, target: { type: string; id: string; label: string }, summary: string, details: Record<string, unknown>) {
    this.app.activity.record({ action, projectId: ctx.project.id, actor: ctx.access, target, summary, details })
  }

  /** May the caller upload a file for a post (before the bytes are read)? */
  assertCanPost(ctx: DCtx): void { this.check(ctx, { write: true }) }

  /** Store an uploaded file as the caller's pending attachment (sent with start, reply or an edit). */
  upload(ctx: DCtx, bytes: Uint8Array, filename: string | undefined) {
    this.check(ctx, { write: true })
    return this.#att.upload(this.#actx(ctx), bytes, filename, discussionScope)
  }
  removeUpload(ctx: DCtx, id: string) {
    this.check(ctx, { write: true })
    return this.#att.removePending(this.#actx(ctx), id, discussionScope)
  }
  /** { assetId } and { url } attachments become pending uploads of the caller (see CommentAttachments.resolve). */
  resolveAttachments(ctx: DCtx, list: unknown, made: string[]) { return this.#att.resolve(this.#actx(ctx), list, made, discussionScope) }
  discardUploads(ctx: DCtx, ids: string[]) { return this.#att.discard(ctx.project.id, ids) }

  /**
   * Start a discussion: its title and first post (text, files or both), an optional category. The author follows it.
   * Mentioned people are notified. `dryRun` checks everything and writes nothing.
   */
  start(ctx: DCtx, input: { title?: unknown; body?: unknown; categoryId?: unknown; attachments?: unknown }, o: { dryRun?: boolean; emails?: boolean; at?: string } = {}): { discussion: DiscussionView; dryRun?: boolean } {
    this.check(ctx, { write: true })
    const title = this.#title(input.title)
    const categoryId = this.#categoryId(ctx, input.categoryId)
    const files = this.#attachmentIds(input.attachments)
    const body = commentBody(input.body, files.length > 0)
    const mentions = mentionsOf(body)
    this.#checkMentions(ctx, mentions)
    const count = n((stmt(this.#db, 'SELECT COUNT(*) AS n FROM discussions WHERE project_id = ?').get(ctx.project.id) as { n: unknown }).n)
    if (count >= DISCUSSION_LIMITS.perProject) throw new SepareError(409, 'too_many_discussions', `A project keeps at most ${DISCUSSION_LIMITS.perProject} discussions`, { hint: 'Move old discussions to the Trash; they count until the Trash empties' })
    const author = commentAuthorOf(ctx.access)
    const now = o.at ?? nowIso()
    if (!o.at) assertCommentRate(this.app, ctx.project.id, author.id, now)
    const plan = this.#att.plan(this.#actx(ctx), files, null, discussionScope)
    const id = newId('dsc')
    const postId = newId('cmt')
    const d: DRow = {
      id, project_id: ctx.project.id, thread_id: postId, title, category_id: categoryId, author_kind: author.kind, author_id: author.id, agent: author.agent,
      created_at: now, edited_at: null, last_activity_at: now, pinned_at: null, pinned_by: null, locked_at: null, locked_by: null, answer_id: null, answered_at: null, answered_by: null, deleted_at: null, deleted_by: null,
    }
    const post = this.#newPost(ctx, d, postId, body, mentions, author, now)
    if (o.dryRun) {
      const preview = { ...this.#summary(ctx, d, { live: [], cats: this.#categories(ctx.project.id), mine: new Map(), excerpt: comments(this.app).excerpt(post, plan.add.length) }), posts: [], followers: [],
        can: { reply: true, edit: true, answer: true, moderate: this.#admin(ctx), trash: true, restore: false, follow: !!personOf(ctx.access) } }
      return { discussion: preview, dryRun: true }
    }
    const notified = tx(this.#db, () => {
      stmt(this.#db, `INSERT INTO discussions (id, project_id, thread_id, title, category_id, author_kind, author_id, agent, created_at, last_activity_at) VALUES (?,?,?,?,?,?,?,?,?,?)`)
        .run(d.id, d.project_id, d.thread_id, d.title, d.category_id, d.author_kind, d.author_id, d.agent, d.created_at, d.last_activity_at)
      this.#insertPost(post)
      if (files.length) this.#att.apply(post.id, files, plan)
      const person = personOf(ctx.access)
      if (person) this.#follow(ctx.project.id, d.id, person, true, now, { read: true, posted: true })
      const out = this.#notifyRows(ctx, d, post, mentions, false, now)
      this.#followMentioned(ctx, d, post, mentions, now)
      return out
    })
    this.#record(ctx, 'discussion.started', { type: 'discussion', id, label: title }, `Started the discussion “${title}”`, { postId, mentions: mentions.length, ...(categoryId ? { categoryId } : {}), ...(files.length ? { attachments: files.length } : {}) })
    if (o.emails !== false) this.#email(ctx, d, post, notified)
    return { discussion: this.#view(ctx, d) }
  }

  #newPost(ctx: DCtx, d: DRow, id: string, body: string, mentions: string[], author: { kind: 'user' | 'token'; id: string; agent: string | null }, now: string): CommentRow {
    return {
      id, project_id: ctx.project.id, dataset_id: null as unknown as string, document_id: d.id, document_type: DISCUSSION_TYPE, document_created_at: d.created_at, thread_id: d.thread_id,
      anchor: null, body, mentions: JSON.stringify(mentions), author_kind: author.kind, author_id: author.id, agent: author.agent, created_at: now, edited_at: null,
      resolved_at: null, resolved_by: null, deleted_at: null, deleted_by: null,
    }
  }

  #insertPost(r: CommentRow) {
    stmt(this.#db, `INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, anchor, body, mentions, author_kind, author_id, agent, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, r.project_id, null, r.document_id, r.document_type, r.document_created_at, r.thread_id, null, r.body, r.mentions, r.author_kind, r.author_id, r.agent, r.created_at)
  }

  /** The discussion's last activity: its newest live post (after a post moves to or from the Trash). */
  #touch(d: DRow) {
    stmt(this.#db, `UPDATE discussions SET last_activity_at = COALESCE((SELECT MAX(created_at) FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS} AND deleted_at IS NULL), created_at) WHERE id = ?`).run(d.project_id, d.id, d.id)
  }

  /** Follow (or unfollow) for a person; `auto` keeps an earlier explicit unfollow; `read` marks it read now. */
  #follow(projectId: string, id: string, userId: string, on: boolean, now: string, o: { auto?: boolean; read?: boolean; /** they wrote a post now */ posted?: boolean } = {}) {
    if (o.auto) stmt(this.#db, 'INSERT INTO discussion_people (discussion_id, user_id, project_id, following, followed_at) VALUES (?,?,?,1,?) ON CONFLICT (discussion_id, user_id) DO NOTHING').run(id, userId, projectId, now)
    else stmt(this.#db, `INSERT INTO discussion_people (discussion_id, user_id, project_id, following, followed_at) VALUES (?,?,?,?,?)
      ON CONFLICT (discussion_id, user_id) DO UPDATE SET following = excluded.following, followed_at = excluded.followed_at`).run(id, userId, projectId, on ? 1 : 0, now)
    if (o.read) stmt(this.#db, 'UPDATE discussion_people SET read_at = ? WHERE discussion_id = ? AND user_id = ?').run(now, id, userId)
    if (o.posted) stmt(this.#db, 'UPDATE discussion_people SET posted_at = ? WHERE discussion_id = ? AND user_id = ?').run(now, id, userId)
  }

  /**
   * The people a post mentions follow the discussion, also after an unfollow (a mention asks for their attention). Called
   * after #notifyRows, so the post itself reaches them once, as a mention; replies after it as followers.
   */
  #followMentioned(ctx: DCtx, d: DRow, post: CommentRow, mentions: string[], now: string) {
    const me = post.author_kind === 'user' ? post.author_id : null
    for (const id of new Set(mentions)) {
      if (id === me || !this.canPersonRead(ctx.project, this.app.admin.userById(id))) continue
      const p = stmt(this.#db, 'SELECT following FROM discussion_people WHERE discussion_id = ? AND user_id = ?').get(d.id, id) as { following: number | bigint } | undefined
      if (!p || n(p.following) !== 1) this.#follow(ctx.project.id, d.id, id, true, now) // who follows already keeps their place in the list
    }
  }

  /**
   * Reply in a discussion (text, files or both). A locked discussion takes replies from project admins only. The
   * replier follows it (unless they unfollowed); followers and mentioned people are notified.
   */
  reply(ctx: DCtx, id: unknown, input: { body?: unknown; attachments?: unknown }, o: { dryRun?: boolean; emails?: boolean; at?: string } = {}): { post: PostView; discussion: DiscussionView | null; dryRun?: boolean } {
    this.check(ctx, { write: true })
    const d = this.#row(ctx, id)
    if (d.locked_at && !this.#admin(ctx)) throw new SepareError(409, 'discussion_locked', 'This discussion is locked: it takes no new replies', { hint: 'A project admin can unlock it (PATCH …/discussions/<id> { "locked": false })' })
    const files = this.#attachmentIds(input.attachments)
    const body = commentBody(input.body, files.length > 0)
    const mentions = mentionsOf(body)
    this.#checkMentions(ctx, mentions)
    const count = n((stmt(this.#db, `SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS}`).get(ctx.project.id, d.id) as { n: unknown }).n)
    if (count >= DISCUSSION_LIMITS.perDiscussion) throw new SepareError(409, 'too_many_comments', `A discussion keeps at most ${DISCUSSION_LIMITS.perDiscussion} posts`, { hint: 'Start a new discussion and link this one' })
    const author = commentAuthorOf(ctx.access)
    const now = o.at ?? nowIso()
    if (!o.at) assertCommentRate(this.app, ctx.project.id, author.id, now)
    const plan = this.#att.plan(this.#actx(ctx), files, null, discussionScope)
    const post = this.#newPost(ctx, d, newId('cmt'), body, mentions, author, now)
    if (o.dryRun) {
      const v = this.#postViews(ctx, d, [post], new Map([[post.id, count]]))[0]
      return { post: { ...v, attachments: plan.add.map((a) => this.#att.view(ctx.project.id, discussionScope.dataset, a)) }, discussion: null, dryRun: true }
    }
    const notified = tx(this.#db, () => {
      this.#insertPost(post)
      if (files.length) this.#att.apply(post.id, files, plan)
      stmt(this.#db, 'UPDATE discussions SET last_activity_at = ? WHERE id = ? AND last_activity_at < ?').run(now, d.id, now)
      const person = personOf(ctx.access)
      if (person) this.#follow(ctx.project.id, d.id, person, true, now, { auto: true, read: true, posted: true })
      const out = this.#notifyRows(ctx, d, post, mentions, true, now)
      this.#followMentioned(ctx, d, post, mentions, now)
      return out
    })
    const number = count
    this.#record(ctx, 'discussion.replied', { type: 'discussion', id: d.id, label: d.title }, `Replied in the discussion “${d.title}”`, { postId: post.id, number, mentions: mentions.length, ...(files.length ? { attachments: files.length } : {}) })
    if (o.emails !== false) this.#email(ctx, d, post, notified)
    const view = this.#view(ctx, this.#row(ctx, d.id))
    return { post: view.posts.find((p) => p.id === post.id)!, discussion: view }
  }

  /** Change your own post (text and files). New mentions are checked and notified. */
  editPost(ctx: DCtx, postId: unknown, input: { body?: unknown; attachments?: unknown }, o: { dryRun?: boolean } = {}): { post: PostView; dryRun?: boolean } {
    this.check(ctx, { write: true })
    const { post: r, d } = this.#post(ctx, postId)
    if (r.deleted_at) throw new SepareError(409, 'comment_trashed', 'This post is in the Trash', { hint: `Restore it first from the Trash: POST /p/<project>/v1/trash/<dataset>/restore { "kind": "discussions", "id" } (MCP restore_deleted_document { kind: "discussions" })` })
    if (!this.#isAuthor(ctx.access, r)) throw new SepareError(403, 'comment_not_yours', 'Only the author can edit a post', { hint: 'Reply instead. Admins can move someone else\'s post to the Trash, but nobody edits it' })
    if (d.locked_at && !this.#admin(ctx)) throw new SepareError(409, 'discussion_locked', 'This discussion is locked: its posts cannot be edited', { hint: 'A project admin can unlock it' })
    const actx = this.#actx(ctx)
    const files = input.attachments === undefined ? undefined : this.#attachmentIds(input.attachments)
    const plan = files ? this.#att.plan(actx, files, r.id, discussionScope) : null
    const kept = plan ? plan.keep.length + plan.add.length : (this.#att.of([r.id]).get(r.id)?.length ?? 0)
    const body = input.body === undefined && files ? r.body : commentBody(input.body, kept > 0)
    if (!body && !kept) throw badRequest('A post needs text or an attachment', undefined, 'Keep the text, or keep at least one file')
    const mentions = mentionsOf(body)
    const before = new Set(parseJsonColumn<string[]>(r.mentions, []))
    const added = mentions.filter((m) => !before.has(m))
    if (mentions.length > COMMENT_LIMITS.mentions) throw new SepareError(422, 'too_many_mentions', `A post mentions at most ${COMMENT_LIMITS.mentions} people`, { hint: 'Mention fewer people' })
    this.#checkMentions(ctx, added)
    const now = nowIso()
    const next: CommentRow = { ...r, body, mentions: JSON.stringify(mentions), edited_at: now }
    const filesChanged = !!plan && (plan.add.length > 0 || plan.remove.length > 0 || plan.keep.some((x, i) => x.id !== files![i]))
    const numbers = this.#numbers(d)
    if (o.dryRun) return { post: this.#postViews(ctx, d, [next], numbers)[0], dryRun: true }
    if (body === r.body && !filesChanged) return { post: this.#postViews(ctx, d, [r], numbers)[0] }
    let dropped: string[] = []
    const notified = tx(this.#db, () => {
      stmt(this.#db, 'UPDATE comments SET body = ?, mentions = ?, edited_at = ? WHERE id = ?').run(next.body, next.mentions, next.edited_at, r.id)
      if (plan && filesChanged) dropped = this.#att.apply(r.id, files!, plan)
      if (!added.length) return []
      const out = this.#notifyRows(ctx, d, next, added, false, now)
      this.#followMentioned(ctx, d, next, added, now)
      return out
    })
    this.#att.dropLater(ctx.project.id, dropped)
    const number = numbers.get(r.id) ?? 0
    this.#record(ctx, 'discussion.post_edited', { type: 'discussion', id: d.id, label: d.title }, number ? `Edited reply #${number} in the discussion “${d.title}”` : `Edited the first post of the discussion “${d.title}”`, { postId: r.id, number })
    this.#email(ctx, d, next, notified)
    return { post: this.#postViews(ctx, d, [next], numbers)[0] }
  }

  /**
   * Change a discussion: its title and category (its author or an admin), pinned and locked (admins), the answer (a live
   * reply, or null; its author or an admin). `dryRun` checks and writes nothing.
   */
  update(ctx: DCtx, id: unknown, input: { title?: unknown; categoryId?: unknown; pinned?: unknown; locked?: unknown; answerId?: unknown }, o: { dryRun?: boolean; /** the demo seed: when it happened */ at?: string } = {}): { discussion: DiscussionView; changes: string[]; dryRun?: boolean } {
    this.check(ctx, { write: true })
    const d = this.#row(ctx, id)
    const admin = this.#admin(ctx)
    const own = this.#isAuthor(ctx.access, d)
    const by = personOf(ctx.access) ?? ctx.access.author
    const now = o.at ?? nowIso()
    const sets: Record<string, unknown> = {}
    const events: { action: ActivityAction; summary: string; details?: Record<string, unknown> }[] = []
    // TES-585 review: a locked discussion takes no rename, category change or answer except from a project admin.
    if (d.locked_at && !admin && (input.title !== undefined || input.categoryId !== undefined || input.answerId !== undefined)) {
      throw new SepareError(409, 'discussion_locked', 'This discussion is locked: only a project admin can change it', { hint: 'A project admin can unlock it (PATCH …/discussions/<id> { "locked": false })' })
    }
    if (input.title !== undefined) {
      if (!own && !admin) throw notYours('rename a discussion')
      const title = this.#title(input.title)
      if (title !== d.title) { sets.title = title; sets.edited_at = now; events.push({ action: 'discussion.updated', summary: `Renamed the discussion “${d.title}” to “${title}”`, details: { title: true } }) }
    }
    if (input.categoryId !== undefined) {
      if (!own && !admin) throw notYours('move a discussion to another category')
      const cat = this.#categoryId(ctx, input.categoryId)
      if (cat !== d.category_id) { sets.category_id = cat; events.push({ action: 'discussion.updated', summary: `Moved the discussion “${d.title}” ${cat ? `to “${this.#categories(ctx.project.id).get(cat)!.name}”` : 'out of its category'}`, details: { categoryId: cat } }) }
    }
    for (const [key, col, verb] of [['pinned', 'pinned', 'Pinned'], ['locked', 'locked', 'Locked']] as const) {
      const v = input[key]
      if (v === undefined) continue
      if (typeof v !== 'boolean') throw badRequest(`${key} must be true or false`)
      if (!admin) throw moderation(`${verb === 'Pinned' ? 'Pinning' : 'Locking'} a discussion`)
      assertNotAiModeration(`${verb === 'Pinned' ? 'pin' : 'lock'} a discussion`, { id: d.id })
      if (v === !!d[`${col}_at`]) continue
      sets[`${col}_at`] = v ? now : null
      sets[`${col}_by`] = v ? by : null
      events.push({ action: v ? `discussion.${col}` : `discussion.un${col}`, summary: `${v ? verb : `Un${verb.toLowerCase()}`} the discussion “${d.title}”` })
    }
    if (input.answerId !== undefined) {
      if (!own && !admin) throw notYours('mark the answer')
      if (input.answerId === null || input.answerId === '') {
        if (d.answer_id) { sets.answer_id = null; sets.answered_at = null; sets.answered_by = null; events.push({ action: 'discussion.unanswered', summary: `Took back the answer of “${d.title}”` }) }
      } else {
        const { post, d: of } = this.#post(ctx, input.answerId)
        if (of.id !== d.id || post.deleted_at) throw postNotFound(input.answerId)
        if (post.id === d.thread_id) throw new SepareError(422, 'discussion_answer_first_post', 'The first post cannot be the answer', { hint: 'Mark a reply as the answer' })
        if (post.id !== d.answer_id) {
          sets.answer_id = post.id; sets.answered_at = now; sets.answered_by = by
          events.push({ action: 'discussion.answered', summary: `Marked reply #${this.#numbers(d).get(post.id) ?? 0} as the answer of “${d.title}”`, details: { postId: post.id } })
        }
      }
    }
    const keys = Object.keys(sets)
    if (o.dryRun) return { discussion: this.#view(ctx, { ...d, ...sets } as DRow), changes: events.map((e) => e.action), dryRun: true }
    if (keys.length) stmt(this.#db, `UPDATE discussions SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ?`).run(...(keys.map((k) => sets[k]) as (string | null)[]), d.id)
    const label = (sets.title as string | undefined) ?? d.title
    for (const e of events) this.#record(ctx, e.action, { type: 'discussion', id: d.id, label }, e.summary, e.details ?? {})
    return { discussion: this.#view(ctx, this.#row(ctx, d.id)), changes: events.map((e) => e.action) }
  }

  /** Move a discussion to the Trash: its author, or a project admin. Its posts and files are kept until the Trash empties. */
  trash(ctx: DCtx, id: unknown): DiscussionView {
    assertNotAiDestroy('delete a discussion', { id: String(id) })
    this.check(ctx, { write: true })
    const d = this.#row(ctx, id)
    const own = this.#isAuthor(ctx.access, d)
    if (!own && !this.#admin(ctx)) throw notYours('move a discussion to the Trash')
    const at = nowIso()
    const by = personOf(ctx.access) ?? ctx.access.author
    stmt(this.#db, 'UPDATE discussions SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(at, by, d.id)
    this.#record(ctx, 'discussion.trashed', { type: 'discussion', id: d.id, label: d.title }, `Moved the discussion “${d.title}” to the Trash`, { own })
    return this.#view(ctx, { ...d, deleted_at: at, deleted_by: by })
  }

  restore(ctx: DCtx, id: unknown): DiscussionView {
    this.check(ctx, { write: true })
    const d = this.#row(ctx, id, { trashed: true })
    if (!d.deleted_at) throw new SepareError(409, 'discussion_not_trashed', 'This discussion is not in the Trash')
    stmt(this.#db, 'UPDATE discussions SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(d.id)
    this.#record(ctx, 'discussion.restored', { type: 'discussion', id: d.id, label: d.title }, `Restored the discussion “${d.title}” from the Trash`, {})
    return this.#view(ctx, { ...d, deleted_at: null, deleted_by: null })
  }

  /** Move a reply to the Trash: your own, or any as a project admin (moderation). The first post goes with its discussion. */
  trashPost(ctx: DCtx, postId: unknown): PostView {
    assertNotAiDestroy('delete a discussion post', { id: String(postId) })
    this.check(ctx, { write: true })
    const { post: r, d } = this.#post(ctx, postId)
    if (r.deleted_at) throw new SepareError(409, 'comment_trashed', 'This post is already in the Trash', { hint: `Restore it from the Trash: POST /p/<project>/v1/trash/<dataset>/restore { "kind": "discussions", "id" } (MCP restore_deleted_document { kind: "discussions" })` })
    if (r.id === d.thread_id) throw new SepareError(409, 'discussion_first_post', 'The first post goes with its discussion', { hint: 'Move the discussion to the Trash instead (DELETE …/discussions/<id>)' })
    const own = this.#isAuthor(ctx.access, r)
    if (!own) {
      if (!this.#admin(ctx)) throw new SepareError(403, 'comment_not_yours', 'Only the author or a project admin can move a post to the Trash', { hint: 'Ask the author or a project admin' })
      assertNotAiModeration('delete another person\'s post', { id: r.id })
    }
    const at = nowIso()
    const by = personOf(ctx.access) ?? ctx.access.author
    tx(this.#db, () => { stmt(this.#db, 'UPDATE comments SET deleted_at = ?, deleted_by = ? WHERE id = ?').run(at, by, r.id); this.#touch(d) })
    const numbers = this.#numbers(d)
    this.#record(ctx, 'discussion.post_trashed', { type: 'discussion', id: d.id, label: d.title }, `Moved reply #${numbers.get(r.id) ?? 0} of “${d.title}” to the Trash`, { postId: r.id, own })
    return this.#postViews(ctx, d, [{ ...r, deleted_at: at, deleted_by: by }], numbers)[0]
  }

  restorePost(ctx: DCtx, postId: unknown): PostView {
    this.check(ctx, { write: true })
    const { post: r, d } = this.#post(ctx, postId)
    if (!r.deleted_at) throw new SepareError(409, 'comment_not_trashed', 'This post is not in the Trash')
    if (!this.#isAuthor(ctx.access, r) && !this.#admin(ctx)) throw new SepareError(403, 'comment_not_yours', 'Only the author or a project admin can restore a post', { hint: 'Ask the author or a project admin' })
    if (r.purged_at) throw new SepareError(409, 'comment_purged', 'This post was deleted for good')
    tx(this.#db, () => { stmt(this.#db, 'UPDATE comments SET deleted_at = NULL, deleted_by = NULL WHERE id = ?').run(r.id); this.#touch(d) })
    const numbers = this.#numbers(d)
    this.#record(ctx, 'discussion.post_restored', { type: 'discussion', id: d.id, label: d.title }, `Restored reply #${numbers.get(r.id) ?? 0} of “${d.title}” from the Trash`, { postId: r.id })
    return this.#postViews(ctx, d, [{ ...r, deleted_at: null, deleted_by: null }], numbers)[0]
  }

  /**
   * TES-660: delete a discussion in the Trash for good, with its replies and their files. The same people as its restore:
   * its author, or a project admin. It cannot be undone.
   */
  purge(ctx: DCtx, id: unknown, o: { dryRun?: boolean } = {}): { purged: string; posts: number; dryRun?: boolean } {
    assertNotAiDestroy('delete a discussion for good', { id: String(id) })
    this.check(ctx, { write: true })
    const d = this.#row(ctx, id, { trashed: true })
    if (!d.deleted_at) throw new SepareError(409, 'discussion_not_trashed', 'Only a discussion in the Trash can be deleted for good', { hint: 'Move it to the Trash first (DELETE /v1/projects/<project>/discussions/<id>)' })
    const posts = n((stmt(this.#db, `SELECT COUNT(*) AS n FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS}`).get(ctx.project.id, d.id) as { n: number | bigint }).n)
    if (o.dryRun) return { purged: d.id, posts, dryRun: true }
    this.#erase(ctx.project.id, [d.id], [])
    this.#record(ctx, 'discussion.purged', { type: 'discussion', id: d.id, label: d.title }, `Deleted the discussion “${d.title}” for good`, { posts })
    return { purged: d.id, posts }
  }

  /** TES-660: delete a reply in the Trash for good: its author, or a project admin (the people who may restore it). */
  purgePost(ctx: DCtx, postId: unknown, o: { dryRun?: boolean } = {}): { purged: string; dryRun?: boolean } {
    assertNotAiDestroy('delete a discussion post for good', { id: String(postId) })
    this.check(ctx, { write: true })
    const { post: r, d } = this.#post(ctx, postId)
    if (!r.deleted_at) throw new SepareError(409, 'comment_not_trashed', 'Only a post in the Trash can be deleted for good', { hint: 'Move it to the Trash first (DELETE /v1/projects/<project>/discussions/posts/<postId>)' })
    if (!this.#isAuthor(ctx.access, r) && !this.#admin(ctx)) throw new SepareError(403, 'comment_not_yours', 'Only the author or a project admin can delete a post for good', { hint: 'Ask the author or a project admin' })
    if (o.dryRun) return { purged: r.id, dryRun: true }
    const numbers = this.#numbers(d)
    this.#erase(ctx.project.id, [], [r.id], () => this.#touch(d))
    this.#record(ctx, 'discussion.post_purged', { type: 'discussion', id: d.id, label: d.title }, `Deleted reply #${numbers.get(r.id) ?? 0} of “${d.title}” for good`, { postId: r.id })
    return { purged: r.id }
  }

  /** Add or remove the caller's reaction on a post (people only; the comments' rules). */
  react(ctx: DCtx, postId: unknown, emoji: unknown, on: boolean): PostView {
    this.check(ctx, { write: true })
    const { post: r, d } = this.#post(ctx, postId)
    comments(this.app).reactRow(ctx, r, null, emoji, on)
    return this.#postViews(ctx, d, [r], this.#numbers(d))[0]
  }

  /** Follow or unfollow a discussion (people only). */
  setFollowing(ctx: DCtx, id: unknown, on: boolean): { following: boolean; followers: Who[] } {
    this.check(ctx) // a viewer follows too: it is the person's own setting
    const person = personOf(ctx.access)
    if (!person) throw peopleOnly()
    if (ctx.access.principal.kind === 'user' && ctx.access.principal.seeAs) throw new SepareError(403, 'discussions_see_as', 'Following cannot change while you see the Studio as another user', { hint: 'Exit "See as another user" first' })
    const d = this.#row(ctx, id)
    this.#follow(ctx.project.id, d.id, person, on, nowIso())
    return { following: on, followers: this.#view(ctx, d).followers }
  }

  /** Mark a discussion read for the caller (people only), and its notifications in the bell. */
  markRead(ctx: DCtx, id: unknown): { readAt: string } {
    this.check(ctx)
    const person = personOf(ctx.access)
    if (!person) throw peopleOnly()
    if (ctx.access.principal.kind === 'user' && ctx.access.principal.seeAs) return { readAt: nowIso() } // seeing as someone changes nothing of theirs
    const d = this.#row(ctx, id)
    const now = nowIso()
    tx(this.#db, () => {
      stmt(this.#db, 'INSERT INTO discussion_people (discussion_id, user_id, project_id, following, read_at) VALUES (?,?,?,0,?) ON CONFLICT (discussion_id, user_id) DO UPDATE SET read_at = excluded.read_at').run(d.id, person, ctx.project.id, now)
      stmt(this.#db, `UPDATE comment_notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND comment_id IN (SELECT id FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS})`).run(now, person, ctx.project.id, d.id)
    })
    return { readAt: now }
  }

  // ================================================================ attachments

  /** May the caller fetch this attachment without a signed URL? Pending: its uploader. Sent: whoever reads its post (trashed: its author and admins). */
  assertCanSeeAttachment(ctx: DCtx, a: { project_id: string; dataset_id: string | null; comment_id: string | null; uploaded_by: string }): void {
    this.check(ctx)
    const gone = () => new SepareError(404, 'comment_attachment_not_found', 'Attachment not found', { hint: 'Read the discussion again (its answer carries fresh signed URLs)' })
    if (a.project_id !== ctx.project.id || a.dataset_id !== null) throw gone()
    if (!a.comment_id) { if (this.#me(ctx) !== a.uploaded_by) throw gone(); return }
    let r: CommentRow
    try { r = this.#post(ctx, a.comment_id).post } catch { throw gone() }
    if (r.purged_at) throw gone()
    if (r.deleted_at && !this.#isAuthor(ctx.access, r) && !this.#admin(ctx)) throw gone()
  }

  /** The state of an attachment's post for a signed URL: live, in the Trash (then only its author and admins), or gone. */
  attachmentState(a: { project_id: string; comment_id: string | null }): 'live' | 'trashed' | 'gone' {
    if (!a.comment_id) return 'live'
    const r = stmt(this.#db, `SELECT c.deleted_at AS post, c.purged_at AS purged, d.deleted_at AS discussion FROM comments c JOIN discussions d ON d.id = c.document_id WHERE c.id = ? AND c.project_id = ? AND ${CPOSTS}`)
      .get(a.comment_id, a.project_id) as { post: string | null; purged: string | null; discussion: string | null } | undefined
    if (!r || r.purged || r.discussion) return 'gone'
    return r.post ? 'trashed' : 'live'
  }

  // ================================================================ notifications

  /**
   * In the write's transaction: the notification rows of a post: mentioned people (mention) and, for a reply, the
   * followers (reply); never the author; each only while the person may read discussions.
   */
  #notifyRows(ctx: DCtx, d: DRow, post: CommentRow, mentions: string[], reply: boolean, at: string): { user: User; reason: 'mention' | 'reply' }[] {
    const me = post.author_kind === 'user' ? post.author_id : null
    const to = new Map<string, 'mention' | 'reply'>()
    for (const id of mentions) if (id !== me) to.set(id, 'mention')
    if (reply) {
      for (const f of stmt(this.#db, 'SELECT user_id FROM discussion_people WHERE discussion_id = ? AND following = 1').all(d.id) as { user_id: string }[]) {
        if (f.user_id !== me && !to.has(f.user_id)) to.set(f.user_id, 'reply')
      }
    }
    const out: { user: User; reason: 'mention' | 'reply' }[] = []
    for (const [userId, reason] of to) {
      const user = this.app.admin.userById(userId)
      if (!user || !this.canPersonRead(ctx.project, user)) continue
      const r = stmt(this.#db, 'INSERT OR IGNORE INTO comment_notifications (id, user_id, project_id, comment_id, reason, created_at) VALUES (?,?,?,?,?,?)').run(newId('cnt'), userId, ctx.project.id, post.id, reason, at)
      if (n(r.changes)) out.push({ user, reason })
    }
    return out
  }

  /** After the commit: the emails (discussions.reply, discussions.mention) by each person's switches and the comments' limits. */
  #email(ctx: DCtx, d: DRow, post: CommentRow, notified: { user: User; reason: 'mention' | 'reply' }[]) {
    if (!notified.length) return
    const by = post.author_kind === 'token' ? (parseJsonColumn<{ label?: string }>(post.agent, {}).label || 'API token') : this.#nameOf(post.author_id)
    const url = this.#studioUrl(ctx.project, d.id, post.id)
    for (const { user, reason } of notified) {
      const kind = reason === 'mention' ? 'discussions.mention' : 'discussions.reply'
      const person = this.app.admin.userById(user.id) // read again at send time
      if (!this.canPersonRead(ctx.project, person)) continue
      // TES-671: sent like every notice (src/email/notices.ts), with the comments' limits as its claim.
      void startNotice(this.app, { user: person, kind, projectId: ctx.project.id, source: 'notification', key: `${kind}:${post.id}`, digestKey: `${kind}:${post.id}`,
        ref: { discussionId: d.id, postId: post.id, recipient: user.id },
        digest: { line: `${by} ${reason === 'mention' ? 'mentioned you in' : 'replied in'} the discussion “${d.title}”`,
          safeLine: `${by} ${reason === 'mention' ? 'mentioned you in' : 'replied in'} a project discussion`, url, discussionId: d.id },
        claim: () => claimCommentEmail(this.#db, { userId: user.id, commentId: post.id, threadId: post.thread_id, authorId: post.author_id }),
        message: (to, manage) => discussionEmail({ to, reason, by, title: d.title, project: ctx.project.name, url, manage, brand: this.app.email.brand(ctx.project.id) }) })
    }
  }

  /** A person's discussion notices for the Inbox's Updates (TES-879, src/inbox/sources.ts): live posts of live discussions. */
  notices(access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): UpdateNotice[] {
    if (!this.enabled(project.id) || !can(access, 'discussions:read')) return []
    const base = `FROM comment_notifications n JOIN comments c ON c.id = n.comment_id JOIN discussions d ON d.id = c.document_id
      WHERE n.user_id = ? AND n.project_id = ? AND c.deleted_at IS NULL AND ${CPOSTS} AND d.deleted_at IS NULL`
    type NRow = CommentRow & { nid: string; reason: string; ncreated: string; readAt: string | null; title: string; first_post: string }
    const rows = stmt(this.#db, `SELECT n.id AS nid, n.reason AS reason, n.created_at AS ncreated, n.read_at AS readAt, d.title AS title, d.thread_id AS first_post, c.* ${base}${o.unread ? ' AND n.read_at IS NULL' : ''}
      ORDER BY n.created_at DESC, n.id LIMIT ?`).all(userId, project.id, o.limit) as NRow[]
    const files = this.#att.of(rows.map((r) => r.id))
    const svc = comments(this.app)
    return rows.map((r) => {
      const number = r.id === r.first_post ? 0 : n((stmt(this.#db, `SELECT COUNT(*) AS k FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS} AND (created_at < ? OR (created_at = ? AND id < ?)) AND id != ?`)
        .get(project.id, r.document_id, r.created_at, r.created_at, r.id, r.first_post) as { k: unknown }).k) + 1
      return {
        id: r.nid, reason: r.reason === 'mention' ? 'mention' as const : 'reply' as const, createdAt: r.ncreated, readAt: r.readAt,
        comment: { id: r.id, threadId: r.thread_id, excerpt: svc.excerpt(r, files.get(r.id)?.length ?? 0), author: svc.author(r), createdAt: r.created_at },
        document: null, discussion: { id: r.document_id, title: r.title, post: number },
      }
    })
  }

  // ================================================================ retention

  /**
   * The retention job (also while the module is off): discussions and posts trashed before `before` are deleted for
   * good with their files, reactions and notifications (null: retention keeps everything). Returns how many.
   */
  retain(projectId: string, before: string | null, dryRun: boolean): number {
    if (!before) return 0
    const ds = (stmt(this.#db, 'SELECT id FROM discussions WHERE project_id = ? AND deleted_at IS NOT NULL AND deleted_at < ?').all(projectId, before) as { id: string }[]).map((x) => x.id)
    const posts = (stmt(this.#db, `SELECT c.id FROM comments c JOIN discussions d ON d.id = c.document_id WHERE c.project_id = ? AND ${CPOSTS} AND c.deleted_at IS NOT NULL AND c.deleted_at < ? AND c.id != d.thread_id AND d.deleted_at IS NULL`)
      .all(projectId, before) as { id: string }[]).map((x) => x.id)
    if (dryRun) return ds.length + posts.length
    this.#erase(projectId, ds, posts)
    return ds.length + posts.length
  }

  /**
   * Delete discussions (with every post) and single posts for good, with their files, reactions and notifications (the
   * retention job, and a purge from the Trash). A later restore of a snapshot never brings their text back (comment_purges).
   */
  #erase(projectId: string, ds: string[], posts: string[], after?: () => void): void {
    const att = this.#att
    const ids: string[] = [...posts]
    for (const id of ds) ids.push(...(stmt(this.#db, `SELECT id FROM comments WHERE project_id = ? AND document_id = ? AND ${POSTS}`).all(projectId, id) as { id: string }[]).map((x) => x.id))
    const files = att.filesOf(ids)
    const at = nowIso()
    tx(this.#db, () => {
      for (let i = 0; i < ids.length; i += 200) {
        const part = ids.slice(i, i + 200)
        if (!part.length) continue
        stmt(this.#db, `DELETE FROM comments WHERE id IN (${part.map(() => '?').join(',')})`).run(...part)
        for (const id of part) stmt(this.#db, 'INSERT INTO comment_purges (project_id, comment_id, purged_at) VALUES (?,?,?) ON CONFLICT (project_id, comment_id) DO NOTHING').run(projectId, id, at)
      }
      for (const id of ds) stmt(this.#db, 'DELETE FROM discussions WHERE id = ?').run(id)
      after?.()
    })
    att.dropLater(projectId, files)
  }

  /** Whether the project has any discussion (the Data retention page lists discussions then, also while the module is off). */
  hasAny(projectId: string): boolean {
    return !!stmt(this.#db, 'SELECT 1 AS x FROM discussions WHERE project_id = ? LIMIT 1').get(projectId)
  }

  // ================================================================ snapshots

  /**
   * The project's discussions for a snapshot: categories, discussions (with their followers) and posts (with their
   * attachments, whose bytes travel as blobs/comment-files/<file>, and reactions), trashed ones included. One record per
   * line, without the project id, so a restore can put them into any project.
   */
  snapshotOf(projectId: string): SnapshotRecord[] {
    const out: SnapshotRecord[] = []
    for (const c of this.#categories(projectId).values()) out.push({ kind: 'category', id: c.id, name: c.name, description: c.description, color: colorOf(c.color), position: n(c.position), created_at: c.created_at, updated_at: c.updated_at })
    const ds = stmt(this.#db, 'SELECT * FROM discussions WHERE project_id = ? ORDER BY created_at, id').all(projectId) as DRow[]
    const followers = new Map<string, string[]>()
    for (const p of stmt(this.#db, 'SELECT discussion_id, user_id FROM discussion_people WHERE project_id = ? AND following = 1 ORDER BY user_id').all(projectId) as { discussion_id: string; user_id: string }[]) {
      followers.set(p.discussion_id, [...(followers.get(p.discussion_id) ?? []), p.user_id])
    }
    for (const d of ds) { const { project_id: _p, ...rest } = d; out.push({ kind: 'discussion', ...rest, followers: followers.get(d.id) ?? [] }) }
    const posts = stmt(this.#db, `SELECT * FROM comments WHERE project_id = ? AND ${POSTS} ORDER BY created_at, id`).all(projectId) as CommentRow[]
    const files = this.#att.snapshotOf(posts.map((p) => p.id))
    const reactions = new Map<string, { user_id: string; emoji: string; created_at: string }[]>()
    for (let i = 0; i < posts.length; i += 200) {
      const part = posts.slice(i, i + 200).map((p) => p.id)
      if (!part.length) continue
      for (const x of stmt(this.#db, `SELECT comment_id, user_id, emoji, created_at FROM comment_reactions WHERE comment_id IN (${part.map(() => '?').join(',')}) ORDER BY created_at, user_id`).all(...part) as { comment_id: string; user_id: string; emoji: string; created_at: string }[]) {
        reactions.set(x.comment_id, [...(reactions.get(x.comment_id) ?? []), { user_id: x.user_id, emoji: x.emoji, created_at: x.created_at }])
      }
    }
    for (const p of posts) {
      out.push({ kind: 'post', id: p.id, discussion_id: p.document_id, body: p.body, mentions: p.mentions, author_kind: p.author_kind, author_id: p.author_id, agent: p.agent, created_at: p.created_at,
        edited_at: p.edited_at, deleted_at: p.deleted_at, deleted_by: p.deleted_by, purged_at: p.purged_at ?? null, attachments: files.get(p.id) ?? [], reactions: reactions.get(p.id) ?? [] })
    }
    return out
  }

  /** The attachment files of snapshot records (the snapshot carries their bytes). */
  static snapshotFiles(records: unknown[]): string[] {
    return records.flatMap((r) => (r && typeof r === 'object' && (r as { kind?: unknown }).kind === 'post' && Array.isArray((r as { attachments?: unknown }).attachments)
      ? ((r as { attachments: unknown[] }).attachments.map((a) => CommentAttachments.record(a)?.file).filter((f): f is string => !!f)) : []))
  }

  /** This server's signature of a discussions file for the project (the comments' key: only a signed file's people are trusted). */
  sign(projectId: string, sha256: string): string | null { return comments(this.app).sign(projectId, `discussions:${sha256}`) }
  signedHere(projectId: string, sha256: string | undefined, hmac: string | undefined): boolean { return comments(this.app).signedHere(projectId, sha256 ? `discussions:${sha256}` : undefined, hmac) }

  /** New ids for the discussions and posts whose id is taken, and for what names them (first post, answer, a post's discussion). */
  #renewIds(records: SnapshotRecord[]) {
    const renew = (kind: 'discussion' | 'post', sql: string, prefix: string) => {
      const ids = new Map<string, string>()
      for (const r of records) if (r.kind === kind && !ids.has(r.id) && stmt(this.#db, sql).get(r.id)) ids.set(r.id, newId(prefix))
      return (id: string) => ids.get(id) ?? id
    }
    const discussion = renew('discussion', 'SELECT 1 AS x FROM discussions WHERE id = ?', 'dsc')
    const post = renew('post', 'SELECT 1 AS x FROM comments WHERE id = ?', 'cmt')
    for (const r of records) {
      if (r.kind === 'discussion') { r.id = discussion(r.id); r.thread_id = post(r.thread_id); if (r.answer_id) r.answer_id = post(r.answer_id) }
      if (r.kind === 'post') { r.id = post(r.id); r.discussion_id = discussion(r.discussion_id) }
    }
  }

  /**
   * Put a snapshot's discussions back into a project, by merging: categories, discussions and posts it holds that are
   * gone come back (with their files when the restore has them, and reactions); nothing newer is removed or changed,
   * and a post deleted for good never returns. `trusted`: the file was signed by this server for this project (else
   * every person in it becomes a former member and follows, reads and reactions are left out). `copy` (TES-925): into a
   * new project next to the one they are of: a discussion or post whose id another project has gets a new one (without
   * it, such a discussion is skipped).
   */
  restoreSnapshot(projectId: string, records: unknown[], o: { trusted?: boolean; dryRun?: boolean; files?: Set<string>; copy?: boolean } = {}): { categories: number; discussions: number; posts: number; skipped: number; attachments: number } {
    const now = Date.now()
    const result = { categories: 0, discussions: 0, posts: 0, skipped: 0, attachments: 0 }
    const valid = records.map((r) => snapshotRecord(r, now)).filter((r): r is SnapshotRecord => !!r)
    result.skipped = records.length - valid.length
    if (o.copy) this.#renewIds(valid)
    const person = (id: string | null) => (id === null ? null : o.trusted ? id : FORMER_ID)
    const known = (id: string) => !!this.app.admin.userById(id)
    const has = (sql: string, ...a: string[]) => !!stmt(this.#db, sql).get(...a)
    const purged = new Set((stmt(this.#db, 'SELECT comment_id FROM comment_purges WHERE project_id = ?').all(projectId) as { comment_id: string }[]).map((x) => x.comment_id))
    const files = o.files
    const present = (f: string) => (files ? files.has(f) : true)
    const run = () => {
      const catIds = new Map<string, string>()
      for (const r of valid) if (r.kind === 'category') {
        const mine = stmt(this.#db, 'SELECT id FROM discussion_categories WHERE project_id = ? AND (id = ? OR lower(name) = lower(?))').get(projectId, r.id, r.name) as { id: string } | undefined
        if (mine) { catIds.set(r.id, mine.id); continue }
        const id = has('SELECT 1 AS x FROM discussion_categories WHERE id = ?', r.id) ? newId('dcat') : r.id
        if (!o.dryRun) stmt(this.#db, 'INSERT INTO discussion_categories (id, project_id, name, description, color, position, created_at, updated_at) VALUES (?,?,?,?,?,?,?,?)').run(id, projectId, r.name, r.description, r.color, r.position, r.created_at, r.updated_at)
        catIds.set(r.id, id)
        result.categories++
      }
      const discussionIds = new Map<string, string>()
      const threadOf = new Map<string, string>()
      // TES-585 review: a discussion's first post (thread_id) and its answer must be posts of that very discussion in
      // this file whose ids are free here: a crafted file never points a discussion at a comment of another project.
      const postsOf = new Map<string, string[]>()
      for (const x of [...valid].sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))) {
        if (x.kind === 'post') postsOf.set(x.discussion_id, [...(postsOf.get(x.discussion_id) ?? []), x.id])
      }
      const free = (id: string) => !has('SELECT 1 AS x FROM comments WHERE id = ?', id)
      for (const r of valid) if (r.kind === 'discussion') {
        const mine = stmt(this.#db, 'SELECT id, project_id FROM discussions WHERE id = ?').get(r.id) as { id: string; project_id: string } | undefined
        if (mine && mine.project_id === projectId) { discussionIds.set(r.id, r.id); continue }
        const own = postsOf.get(r.id) ?? []
        const thread = own.includes(r.thread_id) && free(r.thread_id) ? r.thread_id : own.find(free)
        if (mine || !thread || purged.has(thread)) { result.skipped++; continue }
        r.thread_id = thread
        if (r.answer_id && (!own.includes(r.answer_id) || r.answer_id === thread)) { r.answer_id = null; r.answered_at = null; r.answered_by = null }
        discussionIds.set(r.id, r.id)
        threadOf.set(r.id, r.thread_id)
        if (!o.dryRun) {
          stmt(this.#db, `INSERT INTO discussions (id, project_id, thread_id, title, category_id, author_kind, author_id, agent, created_at, edited_at, last_activity_at, pinned_at, pinned_by, locked_at, locked_by, answer_id, answered_at, answered_by, deleted_at, deleted_by)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, projectId, r.thread_id, r.title, r.category_id ? catIds.get(r.category_id) ?? null : null, o.trusted ? r.author_kind : 'user', person(r.author_id)!, r.agent,
            r.created_at, r.edited_at, r.last_activity_at, r.pinned_at, person(r.pinned_by), r.locked_at, person(r.locked_by), r.answer_id, r.answered_at, person(r.answered_by), r.deleted_at, person(r.deleted_by))
          if (o.trusted) for (const u of r.followers) if (known(u)) this.#follow(projectId, r.id, u, true, r.created_at, { auto: true })
        }
        result.discussions++
      }
      for (const r of valid) if (r.kind === 'post') {
        const did = discussionIds.get(r.discussion_id) ?? (has('SELECT 1 AS x FROM discussions WHERE id = ? AND project_id = ?', r.discussion_id, projectId) ? r.discussion_id : null)
        if (!did || purged.has(r.id) || has('SELECT 1 AS x FROM comments WHERE id = ?', r.id)) { if (!did || purged.has(r.id)) result.skipped++; continue }
        const d = stmt(this.#db, 'SELECT thread_id, created_at FROM discussions WHERE id = ?').get(did) as { thread_id: string; created_at: string } | undefined
        const thread = d?.thread_id ?? threadOf.get(did)
        if (!thread) { result.skipped++; continue }
        if (!o.dryRun) {
          stmt(this.#db, `INSERT INTO comments (id, project_id, dataset_id, document_id, document_type, document_created_at, thread_id, anchor, body, mentions, author_kind, author_id, agent, created_at, edited_at, deleted_at, deleted_by, purged_at)
            VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(r.id, projectId, null, did, DISCUSSION_TYPE, d?.created_at ?? r.created_at, thread, null, r.body, o.trusted ? r.mentions : '[]',
            o.trusted ? r.author_kind : 'user', person(r.author_id)!, r.agent, r.created_at, r.edited_at, r.deleted_at, person(r.deleted_by), r.purged_at)
          result.attachments += this.#att.restoreRows(projectId, null, r.id, r.attachments, present)
          // Who wrote in it (the "Mine" filter and "Waiting for me"), for people this server knows.
          if (o.trusted && r.author_kind === 'user' && known(r.author_id)) {
            stmt(this.#db, `INSERT INTO discussion_people (discussion_id, user_id, project_id, following, posted_at) VALUES (?,?,?,0,?)
              ON CONFLICT (discussion_id, user_id) DO UPDATE SET posted_at = CASE WHEN discussion_people.posted_at IS NULL OR discussion_people.posted_at < excluded.posted_at THEN excluded.posted_at ELSE discussion_people.posted_at END`)
              .run(did, r.author_id, projectId, r.created_at)
          }
          if (o.trusted) for (const y of r.reactions) if (known(y.user_id)) {
            stmt(this.#db, 'INSERT INTO comment_reactions (comment_id, user_id, emoji, project_id, created_at) VALUES (?,?,?,?,?) ON CONFLICT (comment_id, user_id, emoji) DO NOTHING').run(r.id, y.user_id, y.emoji, projectId, y.created_at)
          }
        }
        result.posts++
      }
    }
    if (o.dryRun) run()
    else tx(this.#db, run)
    return result
  }
}

/** A record of a snapshot's discussions file. */
export type SnapshotRecord =
  | { kind: 'category'; id: string; name: string; description: string; color: CategoryColor; position: number; created_at: string; updated_at: string }
  | ({ kind: 'discussion'; followers: string[] } & Omit<DRow, 'project_id'>)
  | { kind: 'post'; id: string; discussion_id: string; body: string; mentions: string; author_kind: string; author_id: string; agent: string | null; created_at: string; edited_at: string | null
      deleted_at: string | null; deleted_by: string | null; purged_at: string | null; attachments: SnapshotAttachment[]; reactions: { user_id: string; emoji: string; created_at: string }[] }

/** A snapshot record checked like the write path checks a write (a target is not trusted to hold what we wrote); null when it is not one. */
function snapshotRecord(v: unknown, now: number): SnapshotRecord | null {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null
  const r = v as Record<string, unknown>
  const str = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max
  const id = (x: unknown): x is string => typeof x === 'string' && ID.test(x)
  const actor = (x: unknown) => x === null || x === undefined || (typeof x === 'string' && (x === FORMER_ID || ID.test(x)))
  const time = (x: unknown, required: boolean) => (x === null || x === undefined ? !required : str(x, 40) && ISO.test(x) && Date.parse(x) <= now + 5 * 60_000)
  const opt = (x: unknown) => (x ?? null) as string | null
  if (r.kind === 'category') {
    if (!id(r.id) || !str(r.name, DISCUSSION_LIMITS.categoryName) || !r.name.trim() || !time(r.created_at, true) || !time(r.updated_at, true)) return null
    return { kind: 'category', id: r.id, name: r.name, description: str(r.description, DISCUSSION_LIMITS.categoryDescription) ? r.description : '', color: colorOf(String(r.color)),
      position: Number.isInteger(r.position) && (r.position as number) >= 0 && (r.position as number) <= 1000 ? r.position as number : 0, created_at: r.created_at as string, updated_at: r.updated_at as string }
  }
  if (r.kind === 'discussion') {
    if (!id(r.id) || !id(r.thread_id) || !str(r.title, DISCUSSION_LIMITS.title) || !r.title.trim() || !(r.category_id === null || r.category_id === undefined || id(r.category_id))) return null
    if ((r.author_kind !== 'user' && r.author_kind !== 'token') || !actor(r.author_id) || r.author_id === null) return null
    for (const k of ['pinned_by', 'locked_by', 'answered_by', 'deleted_by']) if (!actor(r[k])) return null
    if (!time(r.created_at, true) || !time(r.last_activity_at, true)) return null
    for (const k of ['edited_at', 'pinned_at', 'locked_at', 'answered_at', 'deleted_at']) if (!time(r[k], false)) return null
    if (!(r.answer_id === null || r.answer_id === undefined || id(r.answer_id))) return null
    const agent = r.agent === null || r.agent === undefined ? null : str(r.agent, 500) ? r.agent : null
    const followers = Array.isArray(r.followers) ? r.followers.filter(id).slice(0, 5000) : []
    return { kind: 'discussion', id: r.id, thread_id: r.thread_id, title: r.title.replace(/\s+/g, ' ').trim(), category_id: opt(r.category_id), author_kind: r.author_kind, author_id: r.author_id as string, agent,
      created_at: r.created_at as string, edited_at: opt(r.edited_at), last_activity_at: r.last_activity_at as string, pinned_at: opt(r.pinned_at), pinned_by: opt(r.pinned_by), locked_at: opt(r.locked_at), locked_by: opt(r.locked_by),
      answer_id: opt(r.answer_id), answered_at: opt(r.answered_at), answered_by: opt(r.answered_by), deleted_at: opt(r.deleted_at), deleted_by: opt(r.deleted_by), followers }
  }
  if (r.kind === 'post') {
    if (!id(r.id) || !id(r.discussion_id) || !str(r.body, COMMENT_LIMITS.body)) return null
    if ((r.author_kind !== 'user' && r.author_kind !== 'token') || !actor(r.author_id) || r.author_id === null || !actor(r.deleted_by)) return null
    if (!time(r.created_at, true)) return null
    for (const k of ['edited_at', 'deleted_at', 'purged_at']) if (!time(r[k], false)) return null
    const mentions = typeof r.mentions === 'string' ? parseJsonColumn<unknown>(r.mentions, null) : null
    if (!Array.isArray(mentions) || mentions.length > COMMENT_LIMITS.mentions || !mentions.every(id)) return null
    const agent = r.agent === null || r.agent === undefined ? null : str(r.agent, 500) ? r.agent : null
    const attachments = (Array.isArray(r.attachments) ? r.attachments : []).map((a) => CommentAttachments.record(a)).filter((a): a is SnapshotAttachment => !!a).slice(0, 10)
    const reactions = (Array.isArray(r.reactions) ? r.reactions : []).filter((x): x is { user_id: string; emoji: string; created_at: string } =>
      !!x && typeof x === 'object' && id((x as Record<string, unknown>).user_id) && str((x as Record<string, unknown>).emoji, 32) && time((x as Record<string, unknown>).created_at, true)).slice(0, 2000)
    return { kind: 'post', id: r.id, discussion_id: r.discussion_id, body: r.body, mentions: JSON.stringify([...new Set(mentions as string[])]), author_kind: r.author_kind, author_id: r.author_id as string, agent,
      created_at: r.created_at as string, edited_at: opt(r.edited_at), deleted_at: opt(r.deleted_at), deleted_by: opt(r.deleted_by), purged_at: opt(r.purged_at), attachments, reactions }
  }
  return null
}

const services = new WeakMap<App, DiscussionService>()
export function discussions(app: App): DiscussionService {
  let s = services.get(app)
  if (!s) services.set(app, (s = new DiscussionService(app)))
  return s
}

/**
 * TES-879: discussion posts as a source of the Inbox's Updates. Their rows are comment_notifications rows, which the
 * comments source marks read and unread (cnt_ ids), so this one only lists.
 */
const DISCUSSION_SOURCE: InboxSource = { id: 'discussions', list: (app, access, project, userId, o) => discussions(app).notices(access, project, userId, o) }

/** App start: the Inbox's Updates list discussion posts. */
export function installDiscussions(app: App) {
  registerInboxSource(DISCUSSION_SOURCE)
  installDiscussionLifecycle(app)
}
