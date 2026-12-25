// TES-771: the one Inbox. A person's work in a project in three tabs, each item with its own permission check:
//
//   needs     what waits for the person: open tasks they may decide (src/agent/tasks.ts; under an approval rule only
//             while they may still give an approval), agent calls that wait at the organization or the server when
//             they administer it (src/agent/approvals.ts; TES-890), comment threads waiting for their answer, and (TES-879) the
//             direct asks until they open them: review requests, agents' questions, mentions in page text and in
//             discussions (ASK_KINDS). Its length is the one count the Studio shows (the bell, the dashboard, the
//             organization's home) and agents read (list_inbox counts.needs, get_project_context inbox.needs)
//   updates   what happened that concerns them: every source of ./sources.ts (comment and page mentions, replies,
//             discussion posts, note notices, the Inbox's notifications), one list; unread rows have no count
//   mine      My work: what the person started and is still in flight: their drafts with changes, their scheduled
//             publishes, their agent runs, what they asked others to decide
//
// Snooze and done are the person's own state of an item (inbox_state): a snoozed item leaves the tab until its time, a
// done update leaves the Inbox (its source keeps it). Reading marks the update read in its own table (./sources.ts).
// Routes: src/server/routes/inbox.ts. MCP: list_inbox and update_inbox (src/mcp/tools/inbox.ts). Studio: Inbox.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, personOf, principalKey, reachOf } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { listTasks } from '../agent/tasks.ts'
import type { Task } from '../agent/task-types.ts'
import { outsideTasks, outsideInboxPath } from '../agent/approvals.ts' // TES-890
import { decider } from './rules.ts'
import { comments } from '../comments/service.ts'
import { listUpdates, markUpdatesRead, markUpdatesUnread, type UpdateNotice } from './sources.ts'
import { releases } from '../releases/service.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { stopOf } from '../ai/runtime/turn-end.ts'
import { documentTitle } from '../schema/title.ts'
import { moduleEnabled } from '../modules.ts'
import { createHash } from 'node:crypto'
import { inboxChanged } from './live.ts'
import { taskPath } from './paths.ts'

export const INBOX_TABS = ['needs', 'updates', 'mine'] as const
export type InboxTab = (typeof INBOX_TABS)[number]

/** One item of the Needs you and Updates tabs. */
export interface InboxItem {
  /** The task id (aiprop:…) or the notification id (cnt_…, mnt_…, inb_…); snooze and done use it. */
  id: string
  tab: 'needs' | 'updates'
  /** needs: task | thread | notification (a direct ask); updates: notification. */
  source: 'task' | 'thread' | 'notification'
  /** The task kind, the thread's reason, or the notification's kind (comments.mention, review.requested, …). */
  kind: string
  title: string
  summary: string
  createdAt: string
  /** A notification: when it was read (null: unread). */
  readAt?: string | null
  /** Set while snoozed (the item shows in the snoozed list only). */
  snoozedUntil?: string | null
  /** When it expires (a held call, a proposal, an approval step's due time). */
  expiresAt?: string | null
  /** An agent's call that waits outside projects: the same item in every project of its level (counts.outside). */
  outside?: true
  /** Where it is decided or read: a Studio path inside the project and dataset (with a leading slash: outside projects). */
  path: string
  dataset: string
  task?: Task
  notification?: UpdateNotice
}

/** The person behind an access (a Studio session or a person's agent credential); the Inbox belongs to a person. */
export function inboxPerson(access: Access): string {
  const id = personOf(access)
  if (!id) throw new SepareError(403, 'inbox_people_only', 'The Inbox belongs to a person', { hint: 'Use a Studio session or a person\'s agent credential (MCP OAuth or a personal agent token); project tokens have no Inbox (list_tasks lists the queue)' })
  return id
}

interface StateRow { item_id: string; snoozed_until: string | null; done_at: string | null }
function stateOf(app: App, userId: string, projectId: string): Map<string, StateRow> {
  return new Map((stmt(app.admin.db, 'SELECT item_id, snoozed_until, done_at FROM inbox_state WHERE user_id = ? AND project_id = ?').all(userId, projectId) as unknown as StateRow[]).map((r) => [r.item_id, r]))
}

const expiresOf = (t: Task): string | null => { const d = t.details as { expiresAt?: unknown; dueAt?: unknown }; return typeof d.expiresAt === 'string' ? d.expiresAt : typeof d.dueAt === 'string' ? d.dueAt : null }

/** "1 of 2 approvals" of a task under an approval rule (a draft review: of the decision that has some), else null. */
const approvalsText = (t: Task): string | null => {
  const pub = t.publish?.approval
  const a = pub && (pub.by.length || !t.approval) ? pub : t.approval
  return a ? `${a.by.length} of ${a.need} approvals${a === pub ? ' to publish' : ''}` : null
}
const mayStill = (d: { canDecide: boolean; approval?: Task['approval'] }) => d.canDecide && (!d.approval || d.approval.mayApprove)
/**
 * Does a task wait for this person: they may decide it, and under an approval rule they may still give an approval.
 * TES-931: a draft review waits for whoever may approve or publish it, until an approval of theirs is recorded.
 */
export const waitsFor = (t: Task) => t.status === 'open' && ![t.approval, t.publish?.approval].some((a) => a?.reason === 'already_approved') && (mayStill(t) || (!!t.publish && mayStill(t.publish)))

/** The open tasks that wait for the caller (Needs you's tasks). */
export function tasksForMe(app: App, access: Access): Task[] {
  return listTasks(app, access, { status: 'open', limit: 500 }).tasks.filter(waitsFor)
}

/**
 * TES-879: the updates that ask the person by name. While unread they are in Needs you too (and counted there); opening
 * one marks it read, and it stays in Updates. A mention in a comment is not one: its thread waits in Needs you already.
 */
export const ASK_KINDS: ReadonlySet<string> = new Set(['review.requested', 'agents.escalated', 'content.mention', 'discussions.mention'])
/** The most unread updates one pass reads (Needs you's asks and the unread signal; far above what a person keeps unread). */
const UNREAD_MAX = 1000

/**
 * TES-890: the calls that wait outside projects for this person: those of the project's organization when they
 * administer it, and the server's for an instance admin. Only for the person themselves: an agent acting for them
 * could not decide them, and list_tasks shows it its own.
 */
export function outsideForMe(app: App, access: Access): Task[] {
  const user = decider(access.principal)
  if (!user || access.principal.kind !== 'user') return []
  const oid = app.admin.project(access.projectId)?.organizationId
  return outsideTasks(app, { kind: 'person', user, organizationScope: access.principal.organizationScope ?? null }).tasks
    .filter((t) => (t.level.scope === 'instance' || t.level.organization.id === oid) && waitsFor(t))
}

function needsItems(app: App, access: Access, project: Project, unread: InboxItem[]): InboxItem[] {
  const def = project.settings.defaultDataset
  const out: InboxItem[] = tasksForMe(app, access).map((t) => ({
    id: t.id, tab: 'needs', source: 'task', kind: t.kind, title: t.title, summary: t.summary, createdAt: t.createdAt, expiresAt: expiresOf(t),
    path: taskPath(t), dataset: t.document?.dataset ?? def, task: t,
  }))
  for (const t of outsideForMe(app, access)) out.push({ id: t.id, tab: 'needs', source: 'task', kind: t.kind, title: t.title, summary: t.summary, createdAt: t.createdAt, expiresAt: expiresOf(t), outside: true, path: outsideInboxPath(t.id), dataset: def, task: t })
  // Comment threads waiting for the person's answer, in every dataset they read (the comments part).
  if (comments(app).enabled(project.id)) {
    for (const ds of app.admin.datasets(project.id)) {
      if (!can(access, 'content:read', ds.name)) continue
      let r: ReturnType<ReturnType<typeof comments>['list']>
      try { r = comments(app).list({ project, ds, access }, { awaiting: 'me', pageSize: 100 }) } catch { continue }
      for (const th of 'threads' in r ? r.threads : []) {
        if (!th.waiting) continue
        out.push({ id: `thread:${th.id}`, tab: 'needs', source: 'thread', kind: `thread.${th.waiting.reason}`, title: th.documentTitle ?? UNTITLED,
          summary: `${th.waiting.author.name ?? 'Someone'} ${th.waiting.reason === 'mention' ? 'is waiting for you' : 'answered your thread'}: ${th.waiting.excerpt ?? ''}`.trim(),
          createdAt: th.waiting.at, path: `content/${encodeURIComponent(th.documentType)}/${encodeURIComponent(th.documentId)}?comment=${encodeURIComponent(th.waiting.commentId ?? th.id)}`, dataset: ds.name })
      }
    }
  }
  // TES-879: the direct asks, until opened.
  for (const it of unread) if (ASK_KINDS.has(it.kind)) out.push({ ...it, tab: 'needs' })
  return out.sort((a, b) => b.createdAt.localeCompare(a.createdAt))
}

const notificationTitle = (n: UpdateNotice): string => {
  if (n.inbox) return n.inbox.title
  const who = n.comment?.author.name ?? n.mention?.author?.name ?? n.note?.author?.name ?? 'Someone'
  const what = n.discussion ? `“${n.discussion.title}”` : n.document?.title ?? 'a document'
  if (n.reason === 'note') return n.note?.kind === 'reminder' ? `Reminder: ${what}` : `${who} ${n.note?.kind === 'comment' ? 'commented on' : 'updated'} ${what}`
  return `${who} ${n.reason === 'text_mention' ? 'mentioned you in' : n.reason === 'mention' ? 'mentioned you on' : 'replied on'} ${what}`
}
const notificationPath = (n: UpdateNotice): string => {
  if (n.inbox) return n.inbox.path
  if (n.discussion) return `discussions/${encodeURIComponent(n.discussion.id)}${n.comment ? `?post=${encodeURIComponent(n.comment.id)}` : ''}`
  if (!n.document) return 'inbox'
  const base = n.document.type === 'separe.note' ? `notes/${encodeURIComponent(n.document.id)}` : `content/${encodeURIComponent(n.document.type)}/${encodeURIComponent(n.document.id)}`
  return `${base}${n.comment ? `?comment=${encodeURIComponent(n.comment.id)}` : n.mention?.block ? `?block=${encodeURIComponent(n.mention.block)}` : ''}`
}
const notificationKind = (n: UpdateNotice): string => n.inbox?.kind ?? (n.reason === 'text_mention' ? 'content.mention' : n.reason === 'note' ? 'notes.updated' : n.discussion ? `discussions.${n.reason}` : `comments.${n.reason}`)

/** The person's updates, newest first (`unread`: only the unread ones). */
function updateItems(app: App, access: Access, project: Project, userId: string, o: { unread?: boolean; limit: number }): InboxItem[] {
  return listUpdates(app, access, project, userId, o).map((n) => ({
    id: n.id, tab: 'updates', source: 'notification', kind: notificationKind(n), title: notificationTitle(n),
    summary: n.inbox?.text ?? n.comment?.excerpt ?? n.mention?.excerpt ?? n.note?.excerpt ?? '', createdAt: n.createdAt, readAt: n.readAt,
    path: notificationPath(n), dataset: n.document?.dataset ?? project.settings.defaultDataset, notification: n,
  }))
}
const unreadItems = (app: App, access: Access, project: Project, userId: string) => updateItems(app, access, project, userId, { unread: true, limit: UNREAD_MAX })

export interface InboxQuery { tab?: InboxTab; snoozed?: boolean; done?: boolean; unread?: boolean; limit?: number }

/** The person's Inbox tab: Needs you, Updates (one list each) or My work (`mine`, its own shape). */
export function inboxTab(app: App, access: Access, q: InboxQuery = {}) {
  const tab = q.tab ?? 'needs'
  if (!INBOX_TABS.includes(tab)) throw badRequest(`tab must be one of ${INBOX_TABS.join(', ')}`)
  if (tab === 'mine') return { tab, mine: myWork(app, access, app.project(access.projectId)) }
  return inboxList(app, access, { ...q, tab })
}

/** Needs you or Updates. `snoozed: true` lists the snoozed items instead; `done: true` (updates) the done ones. */
export function inboxList(app: App, access: Access, q: InboxQuery & { tab?: 'needs' | 'updates' } = {}) {
  const userId = inboxPerson(access)
  const tab = q.tab ?? 'needs'
  const limit = q.limit ?? 100
  if (!Number.isInteger(limit) || limit < 1 || limit > 200) throw badRequest('limit must be a whole number from 1 to 200')
  const project = app.project(access.projectId)
  const state = stateOf(app, userId, project.id)
  const now = nowIso()
  const all = tab === 'needs' ? needsItems(app, access, project, unreadItems(app, access, project, userId)) : updateItems(app, access, project, userId, { unread: q.unread, limit: 200 })
  const items = all.map((it) => { const s = state.get(it.id); return s?.snoozed_until && s.snoozed_until > now ? { ...it, snoozedUntil: s.snoozed_until } : it })
    .filter((it) => {
      const s = state.get(it.id)
      const snoozed = !!it.snoozedUntil, done = !!s?.done_at
      if (q.snoozed) return snoozed
      if (q.done) return done && !snoozed
      if (q.unread && it.readAt) return false
      return !snoozed && !done
    })
  const counts = countsOf(all, state, now)
  return { tab, items: items.slice(0, limit), total: items.length, counts }
}

/** An item is open while it is neither snoozed (until a later time) nor marked done. */
const isOpen = (s: StateRow | undefined, now: string) => !(s?.snoozed_until && s.snoozed_until > now) && !s?.done_at

function countsOf(all: InboxItem[], state: Map<string, StateRow>, now: string): { open: number; unread: number; snoozed: number } {
  let open = 0, unread = 0, snoozed = 0
  for (const it of all) {
    const s = state.get(it.id)
    if (s?.snoozed_until && s.snoozed_until > now) { snoozed++; continue }
    if (s?.done_at) continue
    open++
    if (it.source === 'notification' && !it.readAt) unread++
  }
  return { open, unread, snoozed }
}

/**
 * The Inbox's numbers (TES-879: one count, the others split it or say what else is there):
 *   needs    Needs you: the length of the Needs you list (tasks, waiting threads, unread direct asks), neither snoozed
 *            nor done. The only number the Studio shows: the bell, the Needs you tab, the dashboard, the organization's home
 *   tasks, threads, asks   how many of `needs` are of each source
 *   outside  how many of `needs` are agent calls that wait at the organization or the server (the same in each project)
 *   updates  unread updates that are not asks, neither snoozed nor done: no number in the Studio, only the bell's dot
 *   snoozed  snoozed items of Needs you and of the unread updates
 */
export function inboxCounts(app: App, access: Access): InboxCounts {
  return inboxPulse(app, access).counts
}
export interface InboxCounts { needs: number; tasks: number; threads: number; asks: number; outside: number; updates: number; snoozed: number }

export interface InboxPulse { counts: InboxCounts; sig: string }

/**
 * inboxPulse for the open streams of one person, computed once for those that reach the same. `shared` lives for one
 * synchronous pass (./live.ts), so nothing changes between two of its answers. The key is the whole access: two
 * sessions of one person can reach different organizations (single sign-on) or be another user's view (See as), and a
 * limit added to Access later keeps them apart without a change here. The session's limit hangs on the user object by a
 * symbol, which JSON leaves out, so it is named; the CSRF token is the session's own and decides nothing.
 */
export function sharedPulse(app: App, access: Access, shared: Map<string, InboxPulse>): InboxPulse {
  const p = access.principal
  const key = JSON.stringify([access, 'user' in p ? reachOf(p.user) : null], (k, v) => (k === 'csrf' ? undefined : v instanceof Set ? [...v].sort() : v instanceof Map ? [...v] : v))
  let pulse = shared.get(key)
  if (!pulse) shared.set(key, (pulse = inboxPulse(app, access)))
  return pulse
}

/**
 * TES-843: the counts and a signature of the person's Inbox (Needs you and the unread updates with their snooze and
 * done state, what a task waits for, and every state row). The live stream (./live.ts) sends the counts when it changes.
 */
export function inboxPulse(app: App, access: Access): InboxPulse {
  const userId = inboxPerson(access)
  const project = app.project(access.projectId)
  const state = stateOf(app, userId, project.id)
  const now = nowIso()
  const unread = unreadItems(app, access, project, userId)
  const all = needsItems(app, access, project, unread)
  const needs = all.filter((it) => isOpen(state.get(it.id), now))
  const news = unread.filter((it) => !ASK_KINDS.has(it.kind))
  const n = countsOf(all, state, now)
  const u = countsOf(news, state, now)
  const by = (src: InboxItem['source']) => needs.filter((x) => x.source === src).length
  const counts: InboxCounts = { needs: needs.length, tasks: by('task'), threads: by('thread'), asks: by('notification'), outside: needs.filter((x) => x.outside).length, updates: u.unread, snoozed: n.snoozed + u.snoozed }
  const parts = [...all, ...news].map((it) => {
    const t = it.task
    const have = [t?.approval, t?.publish?.approval].map((a) => (a ? `${a.by.length}/${a.need}` : '')).join(',')
    return `${it.tab}|${it.id}|${have}|${it.createdAt}|${typeof t?.details.rev === 'string' ? t.details.rev : ''}`
  })
  for (const [id, s] of state) parts.push(`state|${id}|${s.snoozed_until && s.snoozed_until > now ? 1 : 0}|${s.done_at ? 1 : 0}`)
  return { counts, sig: createHash('sha1').update(parts.sort().join('\n')).digest('base64url') }
}

export interface InboxStateInput { ids?: unknown; snoozeUntil?: unknown; done?: unknown; read?: unknown }
const ITEM_ID = /^[A-Za-z0-9_:.\-]{1,300}$/

/**
 * Snooze (snoozeUntil: an ISO time in the future, or null to wake it now), mark done (done: true; false brings it back),
 * mark read or unread (read: true | false) the person's items. Unknown ids change nothing; the ids are the person's own.
 * The one write of the Inbox: POST …/inbox/state and MCP update_inbox.
 */
export function setInboxState(app: App, access: Access, b: InboxStateInput): { changed: number; ids: string[] } {
  const userId = inboxPerson(access)
  if (access.principal.kind === 'user' && access.principal.seeAs) throw new SepareError(403, 'see_as_read_only', 'The Inbox is read only while you see Separe as another user', { hint: 'Stop seeing as the other user first' })
  const ids = Array.isArray(b.ids) ? [...new Set(b.ids.map(String))] : []
  if (!ids.length || ids.length > 200 || ids.some((x) => !ITEM_ID.test(x))) throw badRequest('ids must list 1 to 200 Inbox item ids', undefined, 'Body: { "ids": ["aiprop:…", "inb_…"], "snoozeUntil": "2026-12-15T08:00:00Z" | null, "done": true | false, "read": true | false }; list_inbox lists the ids')
  if (b.snoozeUntil === undefined && b.done === undefined && b.read === undefined) throw badRequest('Send snoozeUntil, done or read', undefined, 'snoozeUntil: an ISO time (null wakes it), done: true | false, read: true | false')
  let snooze: string | null | undefined
  if (b.snoozeUntil !== undefined) {
    if (b.snoozeUntil === null) snooze = null
    else if (typeof b.snoozeUntil !== 'string' || Number.isNaN(Date.parse(b.snoozeUntil))) throw new SepareError(400, 'invalid_snooze', 'snoozeUntil must be an ISO date and time, or null', { hint: 'For example "2026-12-15T08:00:00Z"; null wakes the item now' })
    else {
      const t = Date.parse(b.snoozeUntil)
      if (t <= Date.now()) throw new SepareError(400, 'invalid_snooze', 'snoozeUntil must be in the future', { hint: 'Pick a later time, or send null to wake the item now' })
      if (t > Date.now() + 366 * 864e5) throw new SepareError(400, 'invalid_snooze', 'Snooze for a year at most', { hint: 'Mark it done instead (done: true)' })
      snooze = new Date(t).toISOString()
    }
  }
  if (b.done !== undefined && typeof b.done !== 'boolean') throw badRequest('done must be true or false')
  if (b.read !== undefined && typeof b.read !== 'boolean') throw badRequest('read must be true or false')
  const now = nowIso()
  let changed = 0
  if (snooze !== undefined || b.done !== undefined) {
    for (const id of ids) {
      const cur = stmt(app.admin.db, 'SELECT snoozed_until, done_at FROM inbox_state WHERE user_id = ? AND project_id = ? AND item_id = ?').get(userId, access.projectId, id) as StateRow | undefined
      const next = { snoozed: snooze !== undefined ? snooze : cur?.snoozed_until ?? null, done: b.done === undefined ? cur?.done_at ?? null : b.done ? (cur?.done_at ?? now) : null }
      if (!next.snoozed && !next.done) { if (cur) { stmt(app.admin.db, 'DELETE FROM inbox_state WHERE user_id = ? AND project_id = ? AND item_id = ?').run(userId, access.projectId, id); changed++ } continue }
      stmt(app.admin.db, 'INSERT INTO inbox_state (user_id, project_id, item_id, snoozed_until, done_at, updated_at) VALUES (?,?,?,?,?,?) ON CONFLICT (user_id, project_id, item_id) DO UPDATE SET snoozed_until = excluded.snoozed_until, done_at = excluded.done_at, updated_at = excluded.updated_at')
        .run(userId, access.projectId, id, next.snoozed, next.done, now)
      changed++
    }
  }
  if (b.read === true) changed += markUpdatesRead(app, access, userId, { ids })
  if (b.read === false) changed += markUpdatesUnread(app, access, userId, ids)
  // A done update is read too: it leaves Needs you (an ask) and the unread signal.
  if (b.done === true && b.read === undefined) markUpdatesRead(app, access, userId, { ids })
  inboxChanged(app, access.projectId, [userId]) // TES-843: the person's other tabs follow at once
  return { changed, ids }
}

// ------------------------------------------------------------------------------------------------ My work

/** A document without a title, as the Studio's lists name it (never its raw id). */
const UNTITLED = 'Untitled'

interface MyItem { id: string; title: string; summary?: string; at: string; path: string; dataset: string; status?: string }

/**
 * My work, in a fixed focus order: what needs me (a count: the Needs you tab's), my drafts with changes not yet
 * published (edited by me in the last 30 days), my scheduled publishes, my agent runs that are active or failed in the
 * last 7 days, and what I asked others to decide (open tasks I requested).
 */
export function myWork(app: App, access: Access, project: Project) {
  const userId = inboxPerson(access)
  const me = principalKey(access.principal)
  const waiting = inboxPulse(app, access).counts.needs // the Needs you count
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const drafts: MyItem[] = []
  const since = new Date(Date.now() - 30 * 864e5).toISOString()
  const edited = stmt(app.activity.store.db, "SELECT dataset, target_id, MAX(ts) AS ts FROM audit_log WHERE project_id = ? AND actor_id = ? AND action IN ('document.edited', 'document.created') AND ts >= ? AND target_id IS NOT NULL GROUP BY dataset, target_id ORDER BY MAX(ts) DESC LIMIT 200")
    .all(project.id, userId, since) as { dataset: string; target_id: string; ts: string }[]
  for (const r of edited) {
    if (drafts.length >= 25) break
    const ds = r.dataset ? app.admin.dataset(project.id, r.dataset) : undefined
    if (!ds || !can(access, 'content:read', ds.name)) continue
    const raw = app.store.load(ds)
    const id = r.target_id.replace(/^drafts\./, '')
    const draft = raw.get(`drafts.${id}`)
    if (!draft || !app.content.canRead({ project, ds, access }, draft)) continue
    const published = raw.get(id)
    drafts.push({ id, title: documentTitle(schema.get(draft._type), draft, locale) || UNTITLED, summary: published ? 'Changed, not published' : 'Never published', at: r.ts,
      path: `content/${encodeURIComponent(draft._type)}/${encodeURIComponent(id)}`, dataset: ds.name, status: published ? 'changed' : 'draft' })
  }
  const scheduled: MyItem[] = []
  for (const ds of app.admin.datasets(project.id)) {
    if (!can(access, 'content:read', ds.name)) continue
    const raw = app.store.load(ds)
    for (const s of releases(app).listSchedules({ project, ds, access }, { states: ['scheduled'] })) {
      if (s.createdBy !== access.author && s.createdBy !== userId) continue
      const doc = raw.get(`drafts.${s.documentId}`) ?? raw.get(s.documentId)
      scheduled.push({ id: s.id, title: doc ? documentTitle(schema.get(doc._type), doc, locale) || UNTITLED : s.documentId, summary: s.action === 'publish' ? 'Scheduled to publish' : 'Scheduled to unpublish', at: s.runAt,
        path: doc ? `content/${encodeURIComponent(doc._type)}/${encodeURIComponent(s.documentId)}` : 'calendar', dataset: ds.name, status: s.action })
    }
  }
  scheduled.sort((a, b) => a.at.localeCompare(b.at))
  const runs: MyItem[] = []
  if (me && (moduleEnabled(app, 'agents', project.id) || moduleEnabled(app, 'ai', project.id))) {
    const recent = new Date(Date.now() - 7 * 864e5).toISOString()
    for (const r of new RunStore(app.admin.db).list(project.id, { starter: me, background: true, limit: 50 })) {
      const active = ['queued', 'running', 'waiting'].includes(r.status)
      if (!active && !((r.status === 'failed' || r.status === 'timed_out') && r.updatedAt >= recent)) continue
      runs.push({ id: r.id, title: r.task.slice(0, 120) || 'Agent run', summary: r.status === 'waiting' ? 'Waits for a person' : stopOf(r) ? r.error!.message /* TES-932 */ : r.status === 'failed' ? `Failed${r.error ? `: ${r.error.message}` : ''}` : r.status === 'queued' ? 'Queued' : 'Running',
        at: r.updatedAt, path: `settings/ai/calls/${encodeURIComponent(r.id)}`, dataset: r.dataset ?? project.settings.defaultDataset, status: r.status })
      if (runs.length >= 20) break
    }
  }
  const asked: MyItem[] = listTasks(app, access, { status: 'open', limit: 500 }).tasks.filter((t) => t.requestedBy?.id === userId || (me && t.requestedBy?.id && `user:${t.requestedBy.id}` === me))
    .slice(0, 25).map((t) => ({ id: t.id, title: t.title, summary: approvalsText(t) ?? t.summary, at: t.createdAt, path: taskPath(t), dataset: t.document?.dataset ?? project.settings.defaultDataset, status: t.kind }))
  return { waiting, drafts, scheduled, runs, asked }
}
