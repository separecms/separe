// TES-586: who follows a note and what they hear (migration 007_notes.sql; docs/guides/notes.md#subscribers).
//
//   - Subscribers: the author follows a new note; people who may read it can be added (by someone who may edit it),
//     and anyone unfollows. A note made personal drops everyone but its author. A person who can no longer read the
//     note hears nothing about it (checked when a notice is written and again when the bell lists it).
//   - Who starts to follow by themselves (`follow`, each only while they may read the note): who comments in the note's
//     discussion, who a comment mentions (also a mention added by an edit), and who a save newly mentions in the title
//     or text (a person mention that no earlier version had). A mention follows again after an unfollow: it asks for the
//     person's attention. They hear about what comes after: the mention notice covers the comment or the save itself.
//   - What they hear, never about their own actions:
//       updated   the page changed (title, text, icon, cover, properties). Saves in a row coalesce into one unread notice (its `count`); the
//                 email (kind notes.updated, Account › Notifications: off, the daily digest or at once) goes out when the
//                 note has been quiet for QUIET_MS, at most once per person and note in EMAIL_WINDOW_MS.
//       comment   someone commented in the note's discussion (people the comment already notified as a mention or a
//                 reply are skipped). Email kind notes.updated, at once or in the digest.
//       reminder  a reminder is due: every subscriber, once. Email kind notes.reminder (never held for the digest).
//   - Reminders are rows of note_reminders, read by the reminder job (app.jobs, every 30 seconds), so they survive a
//     restart. A reminder whose note was deleted is dropped; deleting a note cancels its reminders. While the module is
//     off for a project its reminders wait and nothing is sent.
// The notices join the bell (CommentService.notifications, reason "note") through registerNoticeSource.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { Doc } from '../query/index.ts'
import type { Access } from '../auth/permissions.ts'
import type { Dataset, PreparedWrite, Project, User } from '../store/types.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { SepareError } from '../lib/errors.ts'
import { systemAccess as systemAccessOf } from '../dataops/core.ts' // reminders run without a caller
import { stmt, tx } from '../store/sqlite/db.ts'
import { isObj } from '../lib/json.ts'
import { moduleEnabled } from '../modules.ts'
import { people } from '../content/people.ts'
import { startNotice } from '../email/notices.ts' // TES-671
import { noteEmail } from '../email/templates.ts'
import { EMAIL_WINDOW_MS } from '../comments/email-limits.ts'
import { textMentions } from '../comments/mentions.ts'
import { comments, onCommentAdded, registerNoticeSource, type CommentAuthor, type CommentNotification, type NoticeSource } from '../comments/service.ts'
import { plainText } from '../comments/format.ts'
import { NOTE_TYPE, NOTE_LIMITS, authorOf, iconOf, isNoteDoc, isShared, studioDocPath, type NoteDoc } from './model.ts'
import { canReadNote } from './access.ts'
import { bodyText } from './service.ts'

/** A note must be quiet this long before the email about its changes goes out (rapid edits are one email). */
export const QUIET_MS = 5 * 60_000
const n = (v: number | bigint) => Number(v)

type ReminderRow = { id: string; project_id: string; dataset_id: string; note_id: string; at: string; text: string | null; created_by: string; created_at: string; sent_at: string | null }
type NoticeRow = { id: string; user_id: string; project_id: string; dataset_id: string; note_id: string; note_created_at: string; reason: string; comment_id: string | null; reminder_id: string | null
  actor_kind: string | null; actor_id: string | null; agent: string | null; count: number | bigint; created_at: string; read_at: string | null; emailed_at: string | null }

/** The caller's view of a note's followers and reminders (NotesService.view and get). */
export function noteState(app: App, ctx: Ctx, noteId: string, me: string | null, o: { detail?: boolean } = {}) {
  const db = app.admin.db
  const subs = (stmt(db, 'SELECT user_id FROM note_subscribers WHERE dataset_id = ? AND note_id = ? ORDER BY created_at, user_id').all(ctx.ds.id, noteId) as { user_id: string }[]).map((r) => r.user_id)
  const pending = stmt(db, 'SELECT MIN(at) AS next, COUNT(*) AS k FROM note_reminders WHERE dataset_id = ? AND note_id = ? AND sent_at IS NULL').get(ctx.ds.id, noteId) as { next: string | null; k: number | bigint }
  return {
    subscribed: !!me && subs.includes(me), subscribers: subs.length,
    reminder: { next: pending.next ?? null, pending: n(pending.k) },
    ...(o.detail ? { list: subs, reminders: stmt(db, 'SELECT * FROM note_reminders WHERE dataset_id = ? AND note_id = ? ORDER BY (sent_at IS NOT NULL), at').all(ctx.ds.id, noteId) as ReminderRow[] } : {}),
  }
}

const createdAtOf = (d: Doc) => String(d._createdAt ?? '')
const actorOf = (a: Access): { kind: 'user' | 'token' | 'system'; id: string; agent: string | null } => {
  const p = a.principal
  const tag = a.agent ?? (p.kind === 'user' ? p.agent : undefined)
  const agent = tag ? JSON.stringify({ label: (tag as { label?: string }).label ?? 'Agent', via: (tag as { via?: string }).via ?? null }) : null
  if (p.kind === 'user' || p.kind === 'personal') return { kind: 'user', id: p.user.id, agent }
  if (p.kind === 'token') return p.token.userId ? { kind: 'user', id: p.token.userId, agent: agent ?? JSON.stringify({ label: p.token.label, via: p.via ?? 'api' }) } : { kind: 'token', id: p.token.id, agent: JSON.stringify({ label: p.token.label, via: p.via ?? 'api' }) }
  return { kind: 'system', id: 'system', agent: null }
}

export class NotesNotify {
  app: App
  constructor(app: App) { this.app = app }
  get #db() { return this.app.admin.db }

  /** May this person (not the caller) read the note? Their membership, the module, the note's visibility. */
  personReads(project: Project, ds: Dataset, user: User | undefined, d: Doc): boolean {
    if (!user || user.status !== 'active') return false
    const access = this.app.identity.userAccess(project.id, user)
    return !!access && canReadNote(this.app, { project, ds, access }, d)
  }

  /** Project members and organization administrators who may read the note. */
  readers(ctx: Ctx, d: Doc): User[] {
    const users = new Map<string, User>()
    for (const m of this.app.admin.members(ctx.project.id)) users.set(m.id, m)
    const oid = this.app.identity.orgs.ofProject(ctx.project.id)
    if (oid) for (const m of this.app.identity.orgs.members(oid)) {
      if (m.role !== 'administrator' || users.has(m.userId)) continue
      const u = this.app.admin.userById(m.userId)
      if (u) users.set(u.id, u)
    }
    return [...users.values()].filter((u) => this.personReads(ctx.project, ctx.ds, u, d))
  }

  // ---------------------------------------------------------------- subscribers

  /** Add followers. `check`: each must be able to read the note (422 note_subscriber_invalid otherwise). */
  subscribe(ctx: Ctx, d: Doc, ids: string[], by: string | null, o: { check?: boolean } = {}): number {
    const refused = o.check ? ids.filter((id) => !this.personReads(ctx.project, ctx.ds, this.app.admin.userById(id) ?? undefined, d)) : []
    if (refused.length) {
      throw new SepareError(422, 'note_subscriber_invalid', `${refused.length === 1 ? 'This person cannot' : 'These people cannot'} follow the note: only people who may read it can`, { details: { userIds: refused },
        hint: isShared(d) ? 'Add project members from GET …/notes/<dataset>/<id>/people (MCP get_note with people: true)' : 'A personal note is its author\'s alone: share it with the project first' })
    }
    const have = n((stmt(this.#db, 'SELECT COUNT(*) AS k FROM note_subscribers WHERE dataset_id = ? AND note_id = ?').get(ctx.ds.id, d._id) as { k: number | bigint }).k)
    if (have + ids.length > NOTE_LIMITS.subscribers) {
      throw new SepareError(422, 'too_many_subscribers', `A note has at most ${NOTE_LIMITS.subscribers} subscribers`)
    }
    const now = nowIso()
    let added = 0
    tx(this.#db, () => {
      for (const id of ids) added += n(stmt(this.#db, 'INSERT OR IGNORE INTO note_subscribers (project_id, dataset_id, note_id, user_id, added_by, created_at) VALUES (?,?,?,?,?,?)').run(ctx.project.id, ctx.ds.id, d._id, id, by, now).changes)
    })
    return added
  }

  /**
   * People who start to follow by themselves (a comment, a mention): only those who may read the note and do not follow
   * it yet, up to the limit (the rest are skipped, never an error). Returns how many were added.
   */
  follow(ctx: Pick<Ctx, 'project' | 'ds'>, d: Doc, ids: string[], by: string | null): number {
    const want = [...new Set(ids.filter((id) => typeof id === 'string' && id))]
    if (!want.length) return 0
    const have = new Set((stmt(this.#db, 'SELECT user_id FROM note_subscribers WHERE dataset_id = ? AND note_id = ?').all(ctx.ds.id, d._id) as { user_id: string }[]).map((r) => r.user_id))
    const add = want.filter((id) => !have.has(id) && this.personReads(ctx.project, ctx.ds, this.app.admin.userById(id) ?? undefined, d)).slice(0, Math.max(0, NOTE_LIMITS.subscribers - have.size))
    if (!add.length) return 0
    const now = nowIso()
    let added = 0
    tx(this.#db, () => {
      for (const id of add) added += n(stmt(this.#db, 'INSERT OR IGNORE INTO note_subscribers (project_id, dataset_id, note_id, user_id, added_by, created_at) VALUES (?,?,?,?,?,?)').run(ctx.project.id, ctx.ds.id, d._id, id, by, now).changes)
    })
    return added
  }

  unsubscribe(ctx: Ctx, noteId: string, ids: string[]): number {
    if (!ids.length) return 0
    return n(stmt(this.#db, `DELETE FROM note_subscribers WHERE dataset_id = ? AND note_id = ? AND user_id IN (${ids.map(() => '?').join(',')})`).run(ctx.ds.id, noteId, ...ids).changes)
  }

  /** A note made personal: everyone but its author stops following it, and their notices about it go. */
  dropUnreadable(ctx: Ctx, d: Doc) {
    const keep = isShared(d) ? null : authorOf(d)
    stmt(this.#db, 'DELETE FROM note_subscribers WHERE dataset_id = ? AND note_id = ? AND user_id != ?').run(ctx.ds.id, d._id, keep ?? '')
    stmt(this.#db, 'DELETE FROM note_notifications WHERE dataset_id = ? AND note_id = ? AND user_id != ?').run(ctx.ds.id, d._id, keep ?? '')
  }

  #subscribers(ctx: Ctx, d: Doc): User[] {
    const ids = (stmt(this.#db, 'SELECT user_id FROM note_subscribers WHERE dataset_id = ? AND note_id = ?').all(ctx.ds.id, d._id) as { user_id: string }[]).map((r) => r.user_id)
    return ids.map((id) => this.app.admin.userById(id)).filter((u): u is User => !!u && this.personReads(ctx.project, ctx.ds, u, d))
  }

  // ---------------------------------------------------------------- reminders

  pendingReminders(ctx: Ctx, noteId: string): number {
    return n((stmt(this.#db, 'SELECT COUNT(*) AS k FROM note_reminders WHERE dataset_id = ? AND note_id = ? AND sent_at IS NULL').get(ctx.ds.id, noteId) as { k: number | bigint }).k)
  }

  addReminder(ctx: Ctx, d: Doc, r: { at: string; text: string | null; by: string }): string {
    const id = newId('nrm')
    stmt(this.#db, 'INSERT INTO note_reminders (id, project_id, dataset_id, note_id, at, text, created_by, created_at) VALUES (?,?,?,?,?,?,?,?)').run(id, ctx.project.id, ctx.ds.id, d._id, r.at, r.text, r.by, nowIso())
    return id
  }

  removeReminder(ctx: Ctx, noteId: string, id: string): boolean {
    return n(stmt(this.#db, 'DELETE FROM note_reminders WHERE id = ? AND dataset_id = ? AND note_id = ?').run(id, ctx.ds.id, noteId).changes) > 0
  }

  /** Deleting a note cancels its pending reminders. */
  cancelReminders(ctx: Pick<Ctx, 'ds'>, noteId: string): number {
    return n(stmt(this.#db, 'DELETE FROM note_reminders WHERE dataset_id = ? AND note_id = ? AND sent_at IS NULL').run(ctx.ds.id, noteId).changes)
  }

  /** A note deleted for good (purged from the Trash, its dataset or project deleted): its per-person rows go too. */
  forget(ds: Dataset, ids: string[]) {
    for (let i = 0; i < ids.length; i += 200) {
      const part = ids.slice(i, i + 200)
      const q = part.map(() => '?').join(',')
      for (const t of ['note_subscribers', 'note_reminders', 'note_notifications']) stmt(this.#db, `DELETE FROM ${t} WHERE dataset_id = ? AND note_id IN (${q})`).run(ds.id, ...part)
    }
  }

  /** The reminder job: send what is due (each reminder once). Returns how many were sent. */
  runReminders(now = Date.now()): number {
    const until = new Date(now).toISOString()
    // Security review: only projects where the module is on, so reminders that wait (module off) never fill the batch.
    const projects = (stmt(this.#db, 'SELECT DISTINCT project_id FROM note_reminders WHERE sent_at IS NULL AND at <= ?').all(until) as { project_id: string }[]).map((r) => r.project_id)
    const gone = projects.filter((p) => !this.app.admin.project(p))
    for (const p of gone) stmt(this.#db, 'DELETE FROM note_reminders WHERE project_id = ?').run(p)
    const open = projects.filter((p) => !gone.includes(p) && moduleEnabled(this.app, 'notes', p))
    if (!open.length) return 0
    const due = stmt(this.#db, `SELECT * FROM note_reminders WHERE sent_at IS NULL AND at <= ? AND project_id IN (${open.map(() => '?').join(',')}) ORDER BY at LIMIT 100`).all(until, ...open) as ReminderRow[]
    let sent = 0
    for (const r of due) {
      const project = this.app.admin.project(r.project_id)
      const ds = project ? this.app.admin.datasets(project.id).find((x) => x.id === r.dataset_id) : undefined
      if (!project || !ds) { stmt(this.#db, 'DELETE FROM note_reminders WHERE id = ?').run(r.id); continue }
      if (!moduleEnabled(this.app, 'notes', project.id)) continue // waits until the module is on again
      const d = this.app.store.load(ds).get(r.note_id)
      if (!d || d._type !== NOTE_TYPE) { stmt(this.#db, 'DELETE FROM note_reminders WHERE id = ?').run(r.id); continue }
      // Claim it: two processes never send one reminder twice.
      if (!n(stmt(this.#db, 'UPDATE note_reminders SET sent_at = ? WHERE id = ? AND sent_at IS NULL').run(nowIso(), r.id).changes)) continue
      const ctx = { project, ds, access: systemAccessOf(project.id) }
      const users = this.#subscribers(ctx, d)
      const by = r.created_by
      const rows = tx(this.#db, () => users.map((u) => this.#insert(ctx, d, u.id, 'reminder', { reminderId: r.id, actor: { kind: by.startsWith('usr_') ? 'user' : 'system', id: by, agent: null } })))
      for (const row of rows) if (row) this.#emailNow(project, ds, d, row, { kind: 'reminder', reminder: r.text })
      if (isShared(d)) this.app.activity.record({ action: 'note.reminder_sent', projectId: project.id, dataset: ds.name, category: 'content', docType: NOTE_TYPE,
        target: { type: 'note', id: d._id, label: typeof d.title === 'string' ? d.title || null : null }, summary: `Sent a reminder to ${users.length === 1 ? '1 subscriber' : `${users.length} subscribers`}`, details: { reminderId: r.id, subscribers: users.length } })
      sent++
    }
    return sent
  }

  // ---------------------------------------------------------------- notices

  #insert(ctx: Pick<Ctx, 'project' | 'ds'>, d: Doc, userId: string, reason: 'updated' | 'comment' | 'reminder', o: { commentId?: string; reminderId?: string; actor: { kind: string; id: string; agent: string | null } }): NoticeRow | null {
    const now = nowIso()
    if (reason === 'updated') {
      // Saves in a row: one unread notice whose email has not gone out yet.
      const open = stmt(this.#db, `SELECT * FROM note_notifications WHERE user_id = ? AND dataset_id = ? AND note_id = ? AND reason = 'updated' AND read_at IS NULL AND emailed_at IS NULL ORDER BY created_at DESC LIMIT 1`).get(userId, ctx.ds.id, d._id) as NoticeRow | undefined
      if (open) {
        stmt(this.#db, 'UPDATE note_notifications SET count = count + 1, created_at = ?, actor_kind = ?, actor_id = ?, agent = ? WHERE id = ?').run(now, o.actor.kind, o.actor.id, o.actor.agent, open.id)
        return null
      }
    }
    const id = newId('nnt')
    stmt(this.#db, `INSERT INTO note_notifications (id, user_id, project_id, dataset_id, note_id, note_created_at, reason, comment_id, reminder_id, actor_kind, actor_id, agent, created_at)
      VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(id, userId, ctx.project.id, ctx.ds.id, d._id, createdAtOf(d), reason, o.commentId ?? null, o.reminderId ?? null, o.actor.kind, o.actor.id, o.actor.agent, now)
    return stmt(this.#db, 'SELECT * FROM note_notifications WHERE id = ?').get(id) as NoticeRow
  }

  /**
   * A write changed a note's page (title, text, icon, cover or properties): its subscribers (not the writer) get a notice; emails wait for quiet. Then
   * the people the write newly mentions follow the note: after the notices, so this save is told to them once, by the
   * mention notice (src/comments/mentions.ts), not a second time as a change.
   */
  changed(ctx: Ctx, before: Doc | null, after: Doc, w: PreparedWrite) {
    const actor = actorOf(ctx.access)
    const writer = actor.kind === 'user' ? actor.id : w.author
    const same = (k: string) => !!before && JSON.stringify(before[k] ?? null) === JSON.stringify(after[k] ?? null)
    if (['title', 'body', 'icon', 'cover', 'extraProperties'].every(same)) return // the page: title, text, icon, cover, properties
    if (before) { // a new note: only its author follows it (and the people it mentions, below)
      const users = this.#subscribers(ctx, after).filter((u) => u.id !== writer)
      if (users.length) tx(this.#db, () => { for (const u of users) this.#insert(ctx, after, u.id, 'updated', { actor }) })
    }
    // The writes that notify mentions (an edit; not a template copy, a restore or a duplicate) start following too.
    if (!['edit', 'publish'].includes(w.kinds.get(after._id) ?? 'edit') || w.copied?.has(after._id)) return
    const had = new Set(textMentions(before).map((m) => m.user))
    const fresh = textMentions(after).map((m) => m.user).filter((u) => !had.has(u) && u !== writer)
    if (fresh.length) this.follow(ctx, after, fresh, actor.kind === 'user' ? actor.id : null)
  }

  /** A comment on a note: its subscribers who were not notified by it already (and not its author). */
  commented(ctx: Ctx, c: { id: string; author: { kind: 'user' | 'token'; id: string; agent: string | null } }, d: Doc, notified: Set<string>, o: { emails: boolean }) {
    const users = this.#subscribers(ctx, d).filter((u) => !notified.has(u.id) && !(c.author.kind === 'user' && c.author.id === u.id))
    if (!users.length) return
    const rows = tx(this.#db, () => users.map((u) => this.#insert(ctx, d, u.id, 'comment', { commentId: c.id, actor: c.author })))
    if (o.emails) for (const row of rows) if (row) this.#email(ctx.project, ctx.ds, d, row, { kind: 'comment' })
  }

  /** The email job: change notices whose note has been quiet for QUIET_MS. */
  runEmails(now = Date.now()): number {
    const before = new Date(now - QUIET_MS).toISOString()
    const rows = stmt(this.#db, `SELECT * FROM note_notifications WHERE reason = 'updated' AND emailed_at IS NULL AND read_at IS NULL AND created_at <= ? ORDER BY created_at LIMIT 200`).all(before) as NoticeRow[]
    let sent = 0
    for (const r of rows) {
      const project = this.app.admin.project(r.project_id)
      const ds = project ? this.app.admin.datasets(project.id).find((x) => x.id === r.dataset_id) : undefined
      const d = ds ? this.app.store.load(ds).get(r.note_id) : undefined
      if (!project || !ds || !d || !moduleEnabled(this.app, 'notes', project.id)) { stmt(this.#db, 'UPDATE note_notifications SET emailed_at = ? WHERE id = ?').run(nowIso(), r.id); continue }
      if (this.#email(project, ds, d, r, { kind: 'updated' })) sent++
    }
    return sent
  }

  /** One notice's email, by the person's switches (off, the digest, at once) and the window. Marks the row handled. */
  #email(project: Project, ds: Dataset, d: Doc, row: NoticeRow, o: { kind: 'updated' | 'comment' | 'reminder'; reminder?: string | null }): boolean {
    const db = this.#db
    const user = this.app.admin.userById(row.user_id)
    const kind = o.kind === 'reminder' ? 'notes.reminder' : 'notes.updated'
    const done = () => stmt(db, 'UPDATE note_notifications SET emailed_at = ? WHERE id = ? AND emailed_at IS NULL').run(nowIso(), row.id)
    const access = user ? this.app.identity.userAccess(project.id, user) : null
    if (!user || !access || !this.personReads(project, ds, user, d)) { done(); return false }
    const by = row.actor_kind === 'user' && row.actor_id ? people(this.app, project, access).label(row.actor_id).name : row.actor_kind === 'token' ? (() => { try { return (JSON.parse(row.agent ?? '{}') as { label?: string }).label || 'An agent' } catch { return 'An agent' } })() : null
    const title = (typeof d.title === 'string' && d.title) || 'Untitled note'
    const url = `${this.app.config.publicUrl}/admin${studioDocPath(project.id, ds.name, NOTE_TYPE, d._id)}${row.comment_id ? `?comment=${encodeURIComponent(row.comment_id)}` : ''}`
    // TES-671: sent like every notice (src/email/notices.ts): a person who can get mail, their switch, the digest
    // (changes and comments only: a reminder always goes at once), then this path's limit as the claim.
    const r = startNotice(this.app, { user, kind, projectId: project.id, source: 'notification', key: `${kind}:${row.id}`, digestKey: `${kind}:${row.id}`,
      ref: { dataset: ds.name, type: NOTE_TYPE, documentId: d._id, recipient: user.id },
      digest: kind === 'notes.updated' ? { line: `${by ?? 'Someone'} ${o.kind === 'comment' ? 'commented on' : 'updated'} the note “${title}”`, safeLine: `A note you follow ${o.kind === 'comment' ? 'has a new comment' : 'changed'}`, url, dataset: ds.name, documentId: d._id } : undefined,
      claim: () => {
        // At most one note email per person and note in the window (reminders always go: they are what the person asked for).
        if (o.kind !== 'reminder') {
          const since = new Date(Date.now() - EMAIL_WINDOW_MS).toISOString()
          if (stmt(db, `SELECT 1 AS x FROM note_notifications WHERE user_id = ? AND dataset_id = ? AND note_id = ? AND reason != 'reminder' AND emailed_at >= ? AND id != ? LIMIT 1`).get(user.id, ds.id, d._id, since, row.id)) return false
        }
        return n(done().changes) > 0 // another process took it: it sends
      },
      message: (to, manage) => {
        const excerpt = o.kind === 'comment' && row.comment_id ? commentExcerpt(this.app, row.comment_id) : o.kind === 'updated' ? bodyText((d as NoteDoc).body, 160) : undefined
        return noteEmail({ to, kind: o.kind, by, title, project: project.name, url, excerpt: excerpt || undefined, count: n(row.count), reminder: o.reminder ?? null, manage, brand: this.app.email.brand(project.id) })
      } })
    if (typeof r !== 'string') return true // the email is on its way
    done() // nobody to mail, turned off, held for the digest, or inside the window: handled
    return r === 'digest'
  }

  /** A reminder's email goes at once (the person's switch still decides; never the digest). */
  #emailNow(project: Project, ds: Dataset, d: Doc, row: NoticeRow, o: { kind: 'reminder'; reminder: string | null }) { this.#email(project, ds, d, row, o) }

  // ---------------------------------------------------------------- the bell

  /** A person's notices about notes in a project, newest first, only those they may still read. */
  list(access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): { notices: CommentNotification[]; unread: number } {
    if (!moduleEnabled(this.app, 'notes', project.id)) return { notices: [], unread: 0 }
    const datasets = new Map(this.app.admin.datasets(project.id).map((d) => [d.id, d]))
    const labels = people(this.app, project, access)
    const readable = (r: NoticeRow): Doc | null => {
      const ds = datasets.get(r.dataset_id)
      const d = ds ? this.app.store.load(ds).get(r.note_id) : undefined
      return d && isNoteDoc(d) && createdAtOf(d) === r.note_created_at && canReadNote(this.app, { project, ds: ds!, access }, d) ? d : null
    }
    const unreadRows = stmt(this.#db, 'SELECT * FROM note_notifications WHERE user_id = ? AND project_id = ? AND read_at IS NULL').all(userId, project.id) as NoticeRow[]
    const unread = unreadRows.filter((r) => readable(r)).length
    const rows = stmt(this.#db, `SELECT * FROM note_notifications WHERE user_id = ? AND project_id = ?${o.unread ? ' AND read_at IS NULL' : ''} ORDER BY created_at DESC, id LIMIT ?`).all(userId, project.id, Math.min(o.limit * 2, 400)) as NoticeRow[]
    const out: CommentNotification[] = []
    for (const r of rows) {
      if (out.length >= o.limit) break
      const d = readable(r)
      if (!d) continue
      const ds = datasets.get(r.dataset_id)!
      const author: CommentAuthor | null = !r.actor_id || r.actor_kind === 'system' ? null
        : r.actor_kind === 'token' ? { kind: 'token', id: r.actor_id, name: (() => { try { return (JSON.parse(r.agent ?? '{}') as { label?: string }).label || 'API token' } catch { return 'API token' } })(), agent: null }
        : (() => { const l = labels.label(r.actor_id!); return { kind: 'user' as const, id: r.actor_id!, name: l.name, agent: r.agent ? JSON.parse(r.agent) : null, ...(l.former ? { former: true as const } : {}) } })()
      const kind = r.reason === 'comment' ? 'comment' : r.reason === 'reminder' ? 'reminder' : 'updated'
      const reminderText = kind === 'reminder' && r.reminder_id ? (stmt(this.#db, 'SELECT text, at FROM note_reminders WHERE id = ?').get(r.reminder_id) as { text: string | null; at: string } | undefined) : undefined
      const excerpt = kind === 'comment' && r.comment_id ? commentExcerpt(this.app, r.comment_id) : kind === 'reminder' ? (reminderText?.text ?? '') : bodyText((d as NoteDoc).body, 140)
      const c = kind === 'comment' && r.comment_id ? stmt(this.#db, 'SELECT thread_id, created_at FROM comments WHERE id = ? AND deleted_at IS NULL').get(r.comment_id) as { thread_id: string; created_at: string } | undefined : undefined
      out.push({
        id: r.id, reason: 'note', createdAt: r.created_at, readAt: r.read_at,
        comment: c && author ? { id: r.comment_id!, threadId: c.thread_id, excerpt, author, createdAt: c.created_at } : null,
        note: { kind, excerpt, author, ...(n(r.count) > 1 ? { count: n(r.count) } : {}), ...(reminderText ? { at: reminderText.at } : {}) },
        document: { id: d._id, type: NOTE_TYPE, dataset: ds.name, title: (typeof d.title === 'string' && d.title) || 'Untitled note', ...(iconOf(d) ? { icon: iconOf(d)! } : {}) },
      })
    }
    return { notices: out, unread }
  }

  markRead(userId: string, projectId: string, o: { ids?: string[]; all?: boolean }): number {
    const now = nowIso()
    if (o.all) return n(stmt(this.#db, 'UPDATE note_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL').run(now, userId, projectId).changes)
    const ids = (o.ids ?? []).filter((id) => id.startsWith('nnt_')).slice(0, 500)
    if (!ids.length) return 0
    return n(stmt(this.#db, `UPDATE note_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).run(now, userId, projectId, ...ids).changes)
  }

  /** TES-853: mark the person's notices (nnt_ ids) unread again. */
  markUnread(userId: string, projectId: string, ids: string[]): number {
    const own = ids.filter((id) => id.startsWith('nnt_')).slice(0, 500)
    if (!own.length) return 0
    return n(stmt(this.#db, `UPDATE note_notifications SET read_at = NULL WHERE user_id = ? AND project_id = ? AND read_at IS NOT NULL AND id IN (${own.map(() => '?').join(',')})`).run(userId, projectId, ...own).changes)
  }

  /** Mark the notices about one note read (opening the note). */
  markNoteRead(userId: string, ds: Dataset, noteId: string): number {
    return n(stmt(this.#db, 'UPDATE note_notifications SET read_at = ? WHERE user_id = ? AND dataset_id = ? AND note_id = ? AND read_at IS NULL').run(nowIso(), userId, ds.id, noteId).changes)
  }
}

function commentExcerpt(app: App, id: string): string {
  const r = stmt(app.admin.db, 'SELECT body FROM comments WHERE id = ? AND deleted_at IS NULL').get(id) as { body: string } | undefined
  if (!r) return ''
  const t = plainText(r.body.replace(/<@[A-Za-z0-9_-]{1,64}>/g, '@…')).replace(/\s+/g, ' ').trim()
  return t.length > 160 ? `${t.slice(0, 159)}…` : t
}

const services = new WeakMap<App, NotesNotify>()
export function notesNotify(app: App): NotesNotify {
  let s = services.get(app)
  if (!s) services.set(app, (s = new NotesNotify(app)))
  return s
}

/** The bell's notes source (registered once per process; each call names its App). */
const SOURCE: NoticeSource = {
  list: (app, access, project, userId, o) => notesNotify(app).list(access, project, userId, o),
  markRead: (app, userId, projectId, o) => notesNotify(app).markRead(userId, projectId, o),
  markUnread: (app, userId, projectId, ids) => notesNotify(app).markUnread(userId, projectId, ids),
}

/** App start: the bell source, the comment listener, the commit listener (changes, deletes) and the forget hook. */
export function installNotesNotify(app: App) {
  registerNoticeSource(SOURCE)
  onCommentAdded((ctx, c, doc, notified, o) => {
    if (!isNoteDoc(doc) || doc._type !== NOTE_TYPE) return
    const svc = notesNotify(app)
    // The subscribers hear first; who starts to follow with this comment (its author, the people it mentions) hears
    // only about later activity (a mention has its own notice already).
    if (!o.edited) svc.commented(ctx, c, doc, notified, o)
    const me = c.author.kind === 'user' ? c.author.id : null
    svc.follow(ctx, doc, [...(me && !o.edited ? [me] : []), ...c.mentions.filter((u) => u !== me)], me)
  })
  app.content.listen({ name: 'notes', drafts: true, inTransaction: false, run: (ctx, w) => {
    const svc = notesNotify(app)
    for (const d of w.upserts) {
      if (d._type !== NOTE_TYPE || d._id.startsWith('drafts.')) continue
      const before = w.previous?.get(d._id) ?? null
      try { svc.changed(ctx, before && isObj(before) ? before : null, d, w) } catch (e) { console.error('[separe] note notices failed:', (e as Error).message) }
    }
    for (const id of w.deletes) {
      const before = w.previous?.get(id)
      if (before && before._type === NOTE_TYPE) svc.cancelReminders(ctx, id)
    }
  } })
  // Deleted for good (the Trash emptied, a purge): the comment engine forgets the document's comments; notes follow.
  const svc = comments(app)
  const forget = svc.forgetDocuments.bind(svc)
  svc.forgetDocuments = (ds, ids) => { try { notesNotify(app).forget(ds, ids) } catch { /* best effort */ } return forget(ds, ids) }
}

/** main.ts: the reminder job and the email job of the notes module (app.jobs). */
export function startNotesJobs(app: App) {
  app.jobs.every('note-reminders', { intervalMs: 30_000, firstMs: 10_000, module: 'notes', run: () => notesNotify(app).runReminders() })
  app.jobs.every('note-emails', { intervalMs: 60_000, firstMs: 60_000, module: 'notes', run: () => notesNotify(app).runEmails() })
}
