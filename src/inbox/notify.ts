// TES-771: the Inbox's own notifications (inbox_notifications, migration 062): what is not a comment, a page mention, a
// discussion post or a note (those keep their own rows and join the same Updates as sources of ./sources.ts).
// TES-879: the notices of tasks (review.waiting when a task opens, review.reminder) send their email and chat message
// but are not listed in Updates: the task itself is in Needs you, and its reminder shows as its expiry there.
// One way in: notify() stores one row per person and event (dedupe_key: a retried event never notifies twice) and sends
// the email of the kind through notifyPerson (src/email/notices.ts), which follows the person's delivery for the kind
// (immediate, daily digest or off; src/email/notifications.ts). The Inbox always shows the row.
//
// Read permissions are checked twice: when the recipients are chosen (the caller passes people who may see it) and every
// time the Inbox lists a row (personSees): a person who lost access to the document, the task, the dataset or the
// automations no longer sees it.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { Project, User } from '../store/types.ts'
import { stmt } from '../store/sqlite/db.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { parseJsonColumn } from '../lib/json.ts'
import { registerInboxSource, type InboxSource, type UpdateNotice } from './sources.ts'
import { notifyPerson, projectUrl } from '../email/notices.ts'
import { inboxEmail } from '../email/templates.ts'
import { getTask } from '../agent/tasks.ts'
import { inboxChanged } from './live.ts'

/** What a notification shows and where it leads. `path` is a Studio path inside the project and dataset (tasks?tab=review, content/post/abc). */
export interface InboxSubject {
  title: string
  text?: string
  path: string
  documentId?: string
  type?: string
  taskId?: string
  runId?: string
  agentId?: string
  automationId?: string
  viewId?: string
}
export interface InboxNotice {
  kind: string
  projectId: string
  /** The dataset it is about (read access is checked); null: the project. */
  dataset: string | null
  /** Unique per person and project: the same key never notifies twice. */
  key: string
  subject: InboxSubject
  actor?: { kind: string; id: string; label: string } | null
  /** false: the Inbox only (another email already covers it: an approval step, a held MCP call). */
  email?: boolean
  /** Ids of people another email already told about it (an automation's alert email): the Inbox row only. */
  noEmail?: Set<string>
}
export interface InboxRow {
  id: string; userId: string; projectId: string; dataset: string | null; kind: string; key: string; subject: InboxSubject; actor: InboxNotice['actor']; createdAt: string; readAt: string | null
}

/** The email words of each Inbox kind. */
const EMAIL: Record<string, { subject: string; heading: string; button: string; footer: string; off: string }> = {
  'review.waiting': { subject: 'Waits for your decision', heading: 'Something waits for your decision', button: 'Open the Inbox', footer: 'You receive this because you may decide it', off: 'Turn off these emails' },
  'review.requested': { subject: 'Review request', heading: 'You are asked to review a document', button: 'Open the document', footer: 'You receive this because someone asked you to review a document', off: 'Turn off review request emails' },
  'review.decided': { subject: 'Review decided', heading: 'Your review request was decided', button: 'Open the document', footer: 'You receive this because you asked for the review', off: 'Turn off review decision emails' }, // TES-584
  'review.reminder': { subject: 'Still waits for you', heading: 'A decision still waits for you', button: 'Open the Inbox', footer: 'You receive this because you may decide it', off: 'Turn off reminder emails' },
  'agents.escalated': { subject: 'An agent asks for you', heading: 'An AI agent asks for a person', button: 'Open the run', footer: 'You receive this because the agent asked you or your role', off: 'Turn off agent question emails' },
  'agents.goals': { subject: 'An agent goal found issues', heading: 'A standing goal found issues', button: 'Open the report', footer: 'You receive this because you set up the goal or administer the project', off: 'Turn off goal report emails' },
  'automations.failed': { subject: 'Automation run failed', heading: 'An automation run failed', button: 'Open the run', footer: 'You receive this because you made the automation or administer the project', off: 'Turn off failed run emails' },
  'automations.message': { subject: 'From an automation', heading: 'An automation notifies you', button: 'Open', footer: 'You receive this because an automation names you or your role', off: 'Turn off automation messages' }, // TES-857
  'views.matched': { subject: 'New in a saved view', heading: 'A document entered a view you follow', button: 'Open the view', footer: 'You receive this because you follow this saved view', off: 'Turn off saved view emails' },
  'agents.run': { subject: 'An agent acted', heading: 'An AI agent acted for you', button: 'Open the run', footer: 'You receive this because you started this agent run', off: 'Turn off agent run emails' },
}

const ROW = (r: Record<string, unknown>): InboxRow => ({
  id: String(r.id), userId: String(r.user_id), projectId: String(r.project_id), dataset: (r.dataset as string | null) ?? null, kind: String(r.kind), key: String(r.dedupe_key),
  subject: parseJsonColumn(r.subject, { title: '', path: '' }) as InboxSubject, actor: parseJsonColumn(r.actor, null), createdAt: String(r.created_at), readAt: (r.read_at as string | null) ?? null,
})

/** TES-833: more places a new row goes (the chat app sends it as a direct message). A sink never throws into notify. */
export type InboxSink = (app: App, project: Project, user: User, row: InboxRow) => void
const sinks: InboxSink[] = []
export function registerInboxSink(sink: InboxSink): void { sinks.push(sink) }

/**
 * Notify these people (callers pass only people who may see it; personSees checks again). Returns the rows stored
 * (people who had it already are skipped). Never throws: a notification never breaks the work that caused it.
 */
export function notify(app: App, users: (User | undefined | null)[], n: InboxNotice): InboxRow[] {
  const out: InboxRow[] = []
  try {
    const project = app.admin.project(n.projectId)
    if (!project) return out
    const seen = new Set<string>()
    for (const u of users) {
      if (!u || u.status !== 'active' || seen.has(u.id)) continue
      seen.add(u.id)
      if (!personSees(app, project, u, n)) continue
      const id = newId('inb')
      const r = stmt(app.admin.db, 'INSERT INTO inbox_notifications (id, user_id, project_id, dataset, kind, dedupe_key, subject, actor, created_at) VALUES (?,?,?,?,?,?,?,?,?) ON CONFLICT DO NOTHING')
        .run(id, u.id, project.id, n.dataset, n.kind, n.key.slice(0, 300), JSON.stringify(n.subject), n.actor ? JSON.stringify(n.actor) : null, nowIso())
      if (!Number(r.changes)) continue
      const row = rowById(app, id)!
      out.push(row)
      if (n.email !== false && !n.noEmail?.has(u.id)) email(app, project, u, row)
      for (const sink of sinks) { try { sink(app, project, u, row) } catch (e) { console.error('[separe] inbox sink failed:', (e as Error).message) } }
    }
    if (out.length) inboxChanged(app, project.id, out.map((r) => r.userId)) // TES-843: their live Inbox
  } catch (e) { console.error('[separe] inbox notification failed:', (e as Error).message) }
  return out
}

function email(app: App, project: Project, user: User, row: InboxRow): void {
  const words = EMAIL[row.kind]
  if (!words) return
  const dataset = row.dataset ?? project.settings.defaultDataset
  const url = projectUrl(app, project.id, dataset, row.subject.path)
  void notifyPerson(app, { user, kind: row.kind, projectId: project.id, source: 'notification', ref: { notificationId: row.id }, key: `inbox:${row.key}`,
    message: (to, manage) => inboxEmail({ to, kind: row.kind, subject: row.kind === 'automations.message' ? row.subject.title.slice(0, 150) : words.subject, heading: words.heading, line: row.subject.title, text: row.subject.text ?? null, project: project.name, url, button: words.button,
      footer: `${words.footer} in ${project.name}.`, manage, manageLabel: words.off, brand: app.email.brand(project.id) }),
    digest: { line: row.subject.title, safeLine: `${words.heading} in ${project.name}`, url, dataset: row.dataset, documentId: row.subject.documentId ?? null, ...(row.subject.taskId ? { taskId: row.subject.taskId } : {}) } })
}

const rowById = (app: App, id: string): InboxRow | null => { const r = stmt(app.admin.db, 'SELECT * FROM inbox_notifications WHERE id = ?').get(id) as Record<string, unknown> | undefined; return r ? ROW(r) : null }

/** May this person see the notification now: still a member who reads its dataset, its document, its task, the automations? */
export function personSees(app: App, project: Project, user: User, n: Pick<InboxNotice, 'dataset' | 'subject' | 'kind'>): boolean {
  if (user.status !== 'active') return false
  const access = app.identity.userAccess(project.id, user)
  return !!access && accessSees(app, access, n)
}
export function accessSees(app: App, access: Access, n: Pick<InboxNotice, 'dataset' | 'subject' | 'kind'>): boolean {
  if (!can(access, 'content:read', n.dataset ?? undefined)) return false
  if (n.kind === 'automations.failed' && !can(access, 'automations:read')) return false
  const s = n.subject
  if (s.taskId) { try { getTask(app, access, s.taskId) } catch { return false } }
  if (s.documentId && n.dataset) {
    const project = app.project(access.projectId)
    const ds = app.admin.dataset(project.id, n.dataset)
    if (!ds) return false
    const raw = app.store.load(ds)
    const doc = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
    if (!doc || !app.content.canRead({ project, ds, access }, doc)) return false
  }
  return true
}

/** TES-879: kinds that notify (email, chat) but are not listed in Updates: the task waits in Needs you instead. */
export const UNLISTED_KINDS = ['review.waiting', 'review.reminder'] as const
const LISTED = ` AND kind NOT IN (${UNLISTED_KINDS.map((k) => `'${k}'`).join(', ')})`

/** The rows of a person in a project, newest first (`listed`: only the kinds Updates lists). */
export function rowsOf(app: App, userId: string, projectId: string, o: { unread?: boolean; listed?: boolean; limit: number; offset?: number }): InboxRow[] {
  return (stmt(app.admin.db, `SELECT * FROM inbox_notifications WHERE user_id = ? AND project_id = ?${o.unread ? ' AND read_at IS NULL' : ''}${o.listed ? LISTED : ''} ORDER BY created_at DESC, id LIMIT ? OFFSET ?`)
    .all(userId, projectId, o.limit, o.offset ?? 0) as Record<string, unknown>[]).map(ROW)
}

/** A row as an item of the Inbox's Updates (reason "inbox"). */
function toNotice(r: InboxRow, title: (documentId: string) => string | null): UpdateNotice {
  return {
    id: r.id, reason: 'inbox', createdAt: r.createdAt, readAt: r.readAt, comment: null,
    inbox: { kind: r.kind, title: r.subject.title, ...(r.subject.text ? { text: r.subject.text } : {}), path: r.subject.path, ...(r.subject.taskId ? { taskId: r.subject.taskId } : {}), actor: r.actor ?? null },
    document: r.subject.documentId && r.dataset ? { id: r.subject.documentId, type: r.subject.type ?? '', dataset: r.dataset, title: title(r.subject.documentId) ?? r.subject.documentId } : null,
  }
}

/** The Inbox's rows as a source of its Updates (./sources.ts). */
const SOURCE: InboxSource = {
  id: 'inbox', prefix: 'inb_',
  list(app, access, project, userId, o) {
    const out: UpdateNotice[] = []
    for (let offset = 0; out.length < o.limit; offset += 200) {
      const rows = rowsOf(app, userId, project.id, { unread: o.unread, listed: true, limit: 200, offset })
      for (const r of rows) {
        if (out.length >= o.limit) break
        if (!accessSees(app, access, r)) continue
        out.push(toNotice(r, () => null))
      }
      if (rows.length < 200) break
    }
    return out
  },
  markRead(app, { projectId }, userId, o) {
    const now = nowIso()
    if (o.all) return Number(stmt(app.admin.db, 'UPDATE inbox_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL').run(now, userId, projectId).changes)
    const ids = o.ids ?? []
    if (!ids.length) return 0
    return Number(stmt(app.admin.db, `UPDATE inbox_notifications SET read_at = ? WHERE user_id = ? AND project_id = ? AND read_at IS NULL AND id IN (${ids.map(() => '?').join(',')})`).run(now, userId, projectId, ...ids).changes)
  },
  markUnread(app, { projectId }, userId, ids) {
    if (!ids.length) return 0
    return Number(stmt(app.admin.db, `UPDATE inbox_notifications SET read_at = NULL WHERE user_id = ? AND project_id = ? AND read_at IS NOT NULL AND id IN (${ids.map(() => '?').join(',')})`).run(userId, projectId, ...ids).changes)
  },
}

/** App start: the Inbox's own notifications join its Updates. */
export function installInboxNotices(): void { registerInboxSource(SOURCE) }
