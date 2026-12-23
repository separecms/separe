// TES-771: the Inbox's background work (the `inbox` job, every minute) and its hooks.
//
//   - new Needs you items: open tasks created since the project's last scan notify the people who may decide them
//     (review.waiting). A project is scanned after activity in it (any activity entry marks it), and every hour anyway.
//     The first scan of a project only sets the mark (no notifications about the backlog).
//   - reminders (hourly): an open task that expires within a day, or that waited longer than the project's
//     remindAfterHours (approval rules, default 24), reminds the people it waits for once (review.reminder). A person who
//     snoozed the item, or approved it already, is not reminded. Waiting is counted only for tasks opened since the
//     Inbox first scanned the project (TES-851): the backlog an upgrade finds is not reminded about, as it is not news.
//   - saved view subscriptions: a document that entered a followed view notifies the follower (views.matched).
//   - review requests: requestReview() asks people to review a document (review.requested).
//   - clean-up (hourly): read notifications older than 90 days, snooze and done of items long gone, stale approvals.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { stmt } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { systemAccess } from '../dataops/core.ts'
import { getTask, listTasks } from '../agent/tasks.ts'
import { taskSources, type Task } from '../agent/task-types.ts'
import { notify, installInboxNotices, UNLISTED_KINDS } from './notify.ts'
import { installSignInAlertNotices } from '../security/alerts.ts'
import { onActivity } from './events.ts'
import { inboxChanged } from './live.ts'
import { remindAfterHours } from './rules.ts'
import { waitsFor } from './service.ts'
import { taskPath } from './paths.ts'
import { ViewService } from '../views/service.ts'
import { documentTitle } from '../schema/title.ts'
import { personMayRead } from '../workspace/mentions.ts'
import { readerDate } from '../lib/time-zone.ts'
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

const HOUR = 3600e3
const DAY = 24 * HOUR
/** Kinds whose people already get an email when they open (an approval step, a held MCP call, a failed schedule): the Inbox row only. */
const EMAILED_ON_OPEN = new Set(['automation_step', 'tool_call', 'schedule_failed'])
/** Kinds whose reminder before a deadline already goes out by email (the approval step's reminder). */
const EMAILED_BEFORE_DEADLINE = new Set(['automation_step'])

const dirty = new Set<string>()

/** The hooks: activity marks the project for the next scan and notifies for the mapped entries; the Inbox's notifications join its Updates. */
export function installInbox(app: App): void {
  installInboxNotices()
  installSignInAlertNotices()
  app.activity.listen((e) => {
    if (e.projectId) dirty.add(e.projectId)
    onActivity(app, e)
    inboxChanged(app, e.projectId) // TES-843: the project's live Inbox streams check their person's Inbox
  })
}

/** The `inbox` job: scans every minute (the projects with activity), reminds and cleans up every hour. */
export function startInbox(app: App, intervalMs = 60_000): () => void {
  let lastHourly = 0
  return app.jobs.every('inbox', { intervalMs, firstMs: 60_000, run: async () => {
    const now = Date.now()
    const hourly = now - lastHourly >= HOUR
    if (hourly) lastHourly = now
    await runInbox(app, now, { all: hourly, hourly })
  } })
}

/** One pass of the job (tests call it with `all`, `hourly` and a time). */
export async function runInbox(app: App, now = Date.now(), o: { all?: boolean; hourly?: boolean } = {}): Promise<void> {
  const projects = o.all ? app.admin.listProjects().map((p) => p.id) : [...dirty]
  dirty.clear()
  for (const pid of projects) {
    if (!app.admin.project(pid) || app.admin.isArchived(pid)) continue
    try {
      const open = openTasks(app, pid)
      scanNew(app, pid, open, now)
      if (o.hourly) remind(app, pid, open, now)
      checkSubscriptions(app, pid)
    } catch (e) { console.error(`[separe] inbox job (${pid}) failed: ${(e as Error).message}`) }
  }
  if (o.hourly) cleanUp(app, now)
}

const openTasks = (app: App, pid: string): Task[] => listTasks(app, systemAccess(pid), { status: 'open', limit: 500 }).tasks

/** The project's members and its organization's administrators who may decide a task, and whether it waits for them. */
export function decidersOf(app: App, projectId: string, taskId: string): User[] {
  const out: User[] = []
  const seen = new Set<string>()
  const consider = (u: User | undefined) => {
    if (!u || u.status !== 'active' || seen.has(u.id)) return
    seen.add(u.id)
    const access = app.identity.userAccess(projectId, u)
    if (!access) return
    try { if (waitsFor(getTask(app, access, taskId))) out.push(u) } catch { /* not visible to this person */ }
  }
  for (const m of app.admin.members(projectId)) consider(app.admin.userById(m.id))
  const oid = app.identity.orgs.ofProject(projectId)
  if (oid) for (const m of app.identity.orgs.members(oid)) if (m.role === 'administrator') consider(app.admin.userById(m.userId))
  // TES-981: nobody in the project or its organization may publish it: the server's administrators hear about it.
  if (!out.length && taskId.startsWith('waiting:')) for (const u of app.admin.listUsers()) if (u.isInstanceAdmin) consider(app.admin.userById(u.id))
  return out.slice(0, 50)
}

const markKey = (pid: string) => `inbox:scan:${pid}`
/** When the Inbox first scanned the project: tasks opened before it are the backlog (no waiting reminders). */
const sinceKey = (pid: string) => `inbox:since:${pid}`
const sinceOf = (app: App, pid: string, now: number): string => {
  const since = app.admin.settings.get<string>(sinceKey(pid))
  if (typeof since === 'string') return since
  const stamp = new Date(now).toISOString()
  app.admin.settings.set(sinceKey(pid), stamp)
  return stamp
}

/** New open tasks since the last scan: tell the people they wait for. */
export function scanNew(app: App, pid: string, open: Task[], now = Date.now()): number {
  const mark = app.admin.settings.get<string>(markKey(pid))
  const stamp = new Date(now).toISOString()
  app.admin.settings.set(markKey(pid), stamp)
  sinceOf(app, pid, now)
  if (typeof mark !== 'string') return 0 // the first scan: the backlog is not news
  let sent = 0
  const project = app.project(pid)
  for (const t of open) {
    if (t.createdAt <= mark || t.createdAt > stamp) continue
    const users = decidersOf(app, pid, t.id)
    const own = taskSources().find((s) => s.kind === t.kind)?.notice?.(t)
    // TES-981: a plan that is planned again may wait again: each time is news (its own key).
    sent += notify(app, users, { kind: 'review.waiting', projectId: pid, dataset: t.document?.dataset ?? project.settings.defaultDataset, key: `waiting:${t.id}${own ? `:${t.createdAt}` : ''}`, email: !EMAILED_ON_OPEN.has(t.kind),
      subject: { title: own?.title ?? `${t.requestedBy?.label ?? 'Someone'} waits for your decision: ${t.title}`, ...(own?.text ?? t.summary ? { text: (own?.text ?? t.summary).slice(0, 300) } : {}), path: taskPath(t), taskId: t.id } }).length
  }
  return sent
}

const expiresOf = (t: Task): string | null => { const d = t.details as { expiresAt?: unknown; dueAt?: unknown }; return typeof d.expiresAt === 'string' ? d.expiresAt : typeof d.dueAt === 'string' ? d.dueAt : null }

/** The reminders of one project's open tasks (see the file header). */
export function remind(app: App, pid: string, open: Task[], now = Date.now()): number {
  const after = remindAfterHours(app, pid)
  const project = app.project(pid)
  const since = sinceOf(app, pid, now)
  const when = (iso: string) => readerDate(iso, { locale: 'en-GB', timeZone: project.settings.timeZone || 'UTC', time: true })
  let sent = 0
  for (const t of open) {
    const exp = expiresOf(t)
    const expiring = !!exp && Date.parse(exp) > now && Date.parse(exp) - now <= DAY
    const long = after > 0 && t.createdAt >= since && now - Date.parse(t.createdAt) >= after * HOUR
    if (!expiring && !long) continue
    const snoozed = new Set((stmt(app.admin.db, 'SELECT user_id FROM inbox_state WHERE project_id = ? AND item_id = ? AND snoozed_until > ?').all(pid, t.id, new Date(now).toISOString()) as { user_id: string }[]).map((r) => r.user_id))
    const users = decidersOf(app, pid, t.id).filter((u) => !snoozed.has(u.id))
    if (!users.length) continue
    sent += notify(app, users, { kind: 'review.reminder', projectId: pid, dataset: t.document?.dataset ?? project.settings.defaultDataset,
      key: expiring ? `reminder:expiring:${t.id}` : `reminder:waiting:${t.id}${t.kind === 'publish_waiting' ? `:${t.createdAt}` : ''}`, email: !(expiring && EMAILED_BEFORE_DEADLINE.has(t.kind)),
      subject: { title: expiring ? `Expires within a day: ${t.title}` : `Still waits for your decision: ${t.title}`, text: expiring ? `Decide by ${when(exp!)}; after that it expires.` : `Waiting since ${when(t.createdAt)}.`, path: taskPath(t), taskId: t.id } }).length
  }
  return sent
}

function cleanUp(app: App, now: number): void {
  const old = new Date(now - 90 * DAY).toISOString()
  // TES-879: a task's notices (UNLISTED_KINDS) are never read in the Inbox, so they go by age alone.
  stmt(app.admin.db, `DELETE FROM inbox_notifications WHERE (read_at IS NOT NULL OR kind IN (${UNLISTED_KINDS.map(() => '?').join(', ')})) AND created_at < ? AND ${notInTrash()}`).run(...UNLISTED_KINDS, old)
  stmt(app.admin.db, `DELETE FROM inbox_state WHERE updated_at < ? AND (snoozed_until IS NULL OR snoozed_until < ?) AND ${notInTrash()}`).run(old, new Date(now).toISOString())
  stmt(app.admin.db, `DELETE FROM task_approvals WHERE created_at < ? AND ${notInTrash()}`).run(old)
}

// ------------------------------------------------------------------------------------------------ review requests

/**
 * Ask people to review a document: each named person who may read it gets a review request in the Inbox (and by email,
 * by their choice). `users`: user ids or emails of members. Returns who was asked and who could not be.
 */
export function requestReview(app: App, access: Access, b: { dataset?: unknown; documentId?: unknown; users?: unknown; note?: unknown }): { asked: { id: string; name: string }[]; skipped: { user: string; reason: string }[] } {
  const project = app.project(access.projectId)
  const dataset = typeof b.dataset === 'string' && b.dataset ? b.dataset : project.settings.defaultDataset
  const ds = app.admin.dataset(project.id, dataset)
  if (!ds) throw new SepareError(404, 'not_found', `Dataset ${dataset} not found`, { hint: 'Leave dataset out for the default one' })
  if (!can(access, 'content:read', ds.name)) throw new SepareError(403, 'forbidden', 'You may not read this dataset', { hint: 'Ask someone who reads it' })
  const id = typeof b.documentId === 'string' ? b.documentId.replace(/^drafts\./, '') : ''
  const raw = app.store.load(ds)
  const doc = id ? raw.get(`drafts.${id}`) ?? raw.get(id) : undefined
  if (!doc || !app.content.canRead({ project, ds, access }, doc)) throw new SepareError(404, 'not_found', `Document ${id || '(none)'} not found`, { hint: 'documentId is the published id of a document you may read' })
  const users = Array.isArray(b.users) ? [...new Set(b.users.map(String))] : []
  if (!users.length || users.length > 20) throw badRequest('users must list 1 to 20 people (user ids or emails of members)', undefined, 'list_members lists the project\'s people')
  const note = typeof b.note === 'string' ? b.note.trim().slice(0, 500) : ''
  const by = app.admin.userById(access.principal.kind === 'user' ? access.principal.user.id : '')?.name ?? (access.principal.kind === 'token' ? access.principal.token.label : 'Someone')
  const title = documentTitle(app.schemas.get(project.id).get(doc._type), doc, project.settings.i18n.defaultLanguage) || 'Untitled'
  const members = app.admin.members(project.id)
  const asked: { id: string; name: string }[] = []
  const skipped: { user: string; reason: string }[] = []
  for (const ref of users) {
    const m = members.find((x) => x.id === ref || x.email.toLowerCase() === ref.toLowerCase())
    const u = m ? app.admin.userById(m.id) : undefined
    if (!u || m!.status !== 'active') { skipped.push({ user: ref, reason: 'not_a_member' }); continue }
    if (!personMayRead(app, project, ds, u, doc)) { skipped.push({ user: ref, reason: 'cannot_read' }); continue }
    notify(app, [u], { kind: 'review.requested', projectId: project.id, dataset: ds.name, key: `review-request:${ds.name}:${id}:${nowIso()}`, actor: { kind: access.principal.kind, id: access.author, label: by },
      subject: { title: `${by} asks you to review “${title}”`, ...(note ? { text: note } : {}), path: `content/${encodeURIComponent(doc._type)}/${encodeURIComponent(id)}`, documentId: id, type: doc._type } })
    asked.push({ id: u.id, name: u.name || u.email })
  }
  if (asked.length) app.activity.record({ action: 'document.review_requested', projectId: project.id, dataset: ds.name, actor: access, target: { type: 'document', id, label: title }, docType: doc._type, details: { users: asked.map((x) => x.id) } })
  return { asked, skipped }
}

// ------------------------------------------------------------------------------------------------ saved view subscriptions

interface SubRow { user_id: string; view_id: string; type: string; dataset: string; seen: string }

/** The documents of a view the person may read now (its filters applied), or null when the view is gone or out of reach. */
function viewIds(app: App, user: User, pid: string, dataset: string, viewId: string): { ids: Map<string, string>; name: string } | null {
  const access = app.identity.userAccess(pid, user)
  const project = app.project(pid)
  const ds = app.admin.dataset(pid, dataset)
  if (!access || !ds || !can(access, 'content:read', ds.name)) return null
  try {
    const r = new ViewService(app).rows({ project, ds, access }, viewId, { limit: 1000 }, { matchesOnly: true, unbounded: true })
    return { ids: new Map(r.rows.map((x) => [String((x as { _id: string })._id).replace(/^drafts\./, ''), String((x as { title?: string }).title ?? '')])), name: r.view.name }
  } catch { return null }
}

/** Follow (on) or stop following (off) a saved view of a type; following stores what matches now (only new matches notify). */
export function subscribeView(app: App, access: Access, b: { dataset?: unknown; viewId?: unknown; on?: unknown }) {
  const userId = access.principal.kind === 'user' ? access.principal.user.id : null
  if (!userId) throw new SepareError(403, 'inbox_people_only', 'Following a view belongs to a person', { hint: 'Use a Studio session or a person\'s agent credential' })
  const project = app.project(access.projectId)
  const dataset = typeof b.dataset === 'string' && b.dataset ? b.dataset : project.settings.defaultDataset
  const viewId = typeof b.viewId === 'string' ? b.viewId : ''
  if (!viewId) throw badRequest('viewId is required', undefined, 'list_views lists the views of a type')
  if (b.on === false) {
    const r = stmt(app.admin.db, 'DELETE FROM view_subscriptions WHERE user_id = ? AND project_id = ? AND view_id = ?').run(userId, project.id, viewId)
    return { following: false, changed: Number(r.changes) > 0, viewId }
  }
  const user = app.admin.userById(userId)!
  const now = viewIds(app, user, project.id, dataset, viewId)
  if (!now) throw new SepareError(404, 'not_found', `View ${viewId} not found`, { hint: 'list_views lists the views you may read' })
  const view = new ViewService(app).get({ project, ds: app.admin.dataset(project.id, dataset)!, access }, viewId)
  stmt(app.admin.db, 'INSERT INTO view_subscriptions (user_id, project_id, view_id, type, dataset, seen, checked_at, created_at) VALUES (?,?,?,?,?,?,?,?) ON CONFLICT (user_id, project_id, view_id) DO UPDATE SET dataset = excluded.dataset, seen = excluded.seen, checked_at = excluded.checked_at')
    .run(userId, project.id, viewId, view.type, dataset, JSON.stringify([...now.ids.keys()]), nowIso(), nowIso())
  return { following: true, viewId, name: now.name, matches: now.ids.size }
}

/** The views a person follows in a project. */
export function subscriptionsOf(app: App, access: Access): { viewId: string; type: string; dataset: string }[] {
  const userId = access.principal.kind === 'user' ? access.principal.user.id : null
  if (!userId) return []
  return (stmt(app.admin.db, 'SELECT view_id, type, dataset FROM view_subscriptions WHERE user_id = ? AND project_id = ? ORDER BY created_at').all(userId, access.projectId) as { view_id: string; type: string; dataset: string }[])
    .map((r) => ({ viewId: r.view_id, type: r.type, dataset: r.dataset }))
}

/** New matches of every followed view in a project notify their followers (at most 5 rows a check; more become one line). */
export function checkSubscriptions(app: App, pid: string): number {
  const subs = stmt(app.admin.db, 'SELECT user_id, view_id, type, dataset, seen FROM view_subscriptions WHERE project_id = ?').all(pid) as unknown as SubRow[]
  let sent = 0
  for (const s of subs) {
    const user = app.admin.userById(s.user_id)
    if (!user || user.status !== 'active') continue
    const now = viewIds(app, user, pid, s.dataset, s.view_id)
    if (!now) continue
    let seen: string[] = []
    try { seen = JSON.parse(s.seen) } catch { seen = [] }
    const before = new Set(seen)
    const fresh = [...now.ids.keys()].filter((id) => !before.has(id))
    stmt(app.admin.db, 'UPDATE view_subscriptions SET seen = ?, checked_at = ? WHERE user_id = ? AND project_id = ? AND view_id = ?').run(JSON.stringify([...now.ids.keys()]), nowIso(), s.user_id, pid, s.view_id)
    if (!fresh.length) continue
    const path = `content/${encodeURIComponent(s.type)}?view=${encodeURIComponent(s.view_id)}`
    const shown = fresh.slice(0, fresh.length > 5 ? 4 : 5)
    for (const id of shown) {
      sent += notify(app, [user], { kind: 'views.matched', projectId: pid, dataset: s.dataset, key: `view:${s.view_id}:${id}:${nowIso()}`,
        subject: { title: `“${now.ids.get(id) || id}” entered the view ${now.name}`, path: `content/${encodeURIComponent(s.type)}/${encodeURIComponent(id)}`, documentId: id, type: s.type, viewId: s.view_id } }).length
    }
    if (fresh.length > shown.length) {
      sent += notify(app, [user], { kind: 'views.matched', projectId: pid, dataset: s.dataset, key: `view:${s.view_id}:more:${nowIso()}`,
        subject: { title: `${fresh.length - shown.length} more documents entered the view ${now.name}`, path, viewId: s.view_id } }).length
    }
  }
  return sent
}
