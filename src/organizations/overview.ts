// TES-416 (0.43): the organization home in one read. GET /v1/organizations/:oid/overview and the MCP tool
// get_organization { overview: true } answer what the Studio's organization home shows first: the caller's role and what they may
// do, project health and setup progress, members and pending invitations, quota usage, recent activity across the
// projects and what needs the caller in each project (TES-879: the Inbox's Needs you) and new form submissions. Guide: docs/guides/organizations.md#the-organization-home.
//
// Everything respects the caller's access: projects are the ones they can open (administrators and organization tokens:
// all of them), activity comes from projects where they hold activity:read (administrators: the organization's own log),
// tasks and Submissions from projects where they read content. Cost stays bounded: per-project work stops after
// OVERVIEW_PROJECT_LIMIT projects (the answer says `partial`), activity is one indexed query (plus one per project whose
// reader is narrowed to datasets or types). TES-714: a caller limited to some projects (an agent credential) sees only
// those projects, their activity, the members it may see and their usage; nothing counts the other projects.
import type { App } from '../server/context.ts'
import type { Access, Principal } from '../auth/permissions.ts'
import type { Project } from '../store/types.ts'
import type { ActivityEvent } from '../activity/types.ts'
import { hiddenFieldNames } from '../content/private-fields.ts'
import { narrowEvent, type ActivityScope } from '../activity/store.ts'
import { callerProjectIds, memberCountFor, type OrgCaller } from './access.ts'
import { connectionAccess } from '../mcp/credential.ts' // TES-718
import { can, personOf } from '../auth/permissions.ts'
import { privateTypes } from '../content/visibility.ts' // C15
import { onboardingStatus } from '../setup/onboarding.ts'
import { outsideTasks } from '../agent/approvals.ts' // TES-890
import { decider } from '../inbox/rules.ts'
import { inboxCounts, tasksForMe, waitsFor } from '../inbox/service.ts' // TES-879: Needs you per project
import { taskRowsOf, type OverviewTaskRow } from '../agent/task-rows.ts' // TES-824: the project dashboard's rows too
import { formSummaries } from '../forms/submissions.ts'
import { flushUsage, usageFor } from './usage.ts'
import { moduleEnabled } from '../modules.ts'

/** Projects whose status, tasks and submissions the overview computes; past it the answer is `partial`. */
export const OVERVIEW_PROJECT_LIMIT = 100
const ACTIVITY_ROWS = 6
const TASK_ROWS = 5

export interface OverviewProjectStatus { done: number; total: number; members?: number; next: { id: string; title: string; description: string; href: string } | null; health?: { status: 'ok' | 'warning' | 'error' | 'setup'; issues: unknown[] } }

export function organizationOverview(app: App, caller: OrgCaller, principal: Principal) {
  const orgs = app.identity.orgs
  const org = caller.organization
  const oid = org.id
  const admin = caller.role === 'administrator'
  const userId = caller.user?.id ?? null
  // Projects the caller can open: administrators (the superadmin counts) and organization tokens see every one;
  // TES-714: within a credential's project limit.
  const limited = !!caller.projects
  const ids = callerProjectIds(app, caller)
  const projects = ids.map((pid) => app.admin.project(pid)).filter((x): x is Project => !!x).sort((a, b) => a.name.localeCompare(b.name))
  const active = projects.filter((x) => !x.archivedAt)
  const counted = active.slice(0, OVERVIEW_PROJECT_LIMIT)
  // TES-718: an agent connection counts what it reads in each project (its dataset and type scopes), not what the person reads.
  const conn = new Map(counted.map((x) => [x.id, connectionAccess(app, principal, x.id)]))
  const accessOf = new Map<string, Access>(counted.map((x) => [x.id, conn.get(x.id)!.access]))
  const scoped = [...conn.values()].some((x) => x.narrowed)
  const dsOf = (x: Project) => x.settings.defaultDataset ?? 'production'

  // ---------------------------------------------------------------- projects: health and setup
  const items: { id: string; name: string; dataset: string; status?: OverviewProjectStatus }[] = []
  let healthy = 0, warning = 0, failing = 0, notSetUp = 0, setupComplete = 0, setupDone = 0, setupTotal = 0
  for (const x of counted) {
    let status: OverviewProjectStatus | undefined
    try {
      const ax = accessOf.get(x.id)
      const st = onboardingStatus(app, x.id, userId, ax)
      // The project rows show the number of members (project admins only, like health).
      const members = ax && can(ax, 'admin') ? app.admin.members(x.id).length : undefined
      status = { done: st.done, total: st.total, next: st.next, ...(st.health ? { health: st.health } : {}), ...(members !== undefined ? { members } : {}) }
      setupDone += st.done
      setupTotal += st.total
      if (st.done >= st.total) setupComplete++
      if (st.health) { if (st.health.status === 'ok') healthy++; else if (st.health.status === 'setup') notSetUp++; else if (st.health.status === 'warning') warning++; else failing++ }
    } catch { /* a broken project never breaks the home */ }
    items.push({ id: x.id, name: x.name, dataset: dsOf(x), ...(status ? { status } : {}) })
  }
  const ref = (x: Project) => ({ id: x.id, name: x.name, dataset: dsOf(x) })
  const byId = new Map(projects.map((x) => [x.id, x]))

  // ---------------------------------------------------------------- recent activity
  const activityLog = app.activity.store
  let events: ActivityEvent[] = []
  let activityScope: 'organization' | 'projects' | 'none' = 'none'
  try {
    if (admin && !limited && !scoped) { // TES-718: a connection with a dataset or type scope reads project by project
      events = activityLog.latest({ organizationId: oid }, ACTIVITY_ROWS)
      activityScope = 'organization'
    } else {
      const plain: string[] = []
      const narrowed: ActivityScope[] = []
      for (const x of counted) {
        const a = accessOf.get(x.id)!
        if (!can(a, 'activity:read')) continue
        const hidden = app.admin.datasets(x.id).filter((d) => d.visibility === 'private' && !can(a, 'content:read', d.name)).map((d) => d.name)
        // C15: the type scope from the one read rule (as the project's activity log applies it).
        const ctx = { access: a, project: app.project(x.id) }
        const types = app.content.readableTypes(ctx)
        const hiddenTypes = [...privateTypes(app.schemas.get(x.id))].filter((t) => !app.content.canReadType(ctx, t, 'private'))
        // TES-556: restricted documents the reader is not invited to.
        const restricted = app.content.hiddenByDataset(ctx)
        const hiddenDocs = restricted.size ? Object.fromEntries([...restricted].map(([n, ids]) => [n, [...ids]])) : undefined
        const privateFields = hiddenFieldNames(a, a.datasets ?? app.admin.datasets(x.id).map((d) => d.name), app.schemas.get(x.id)) // TES-954
        if (a.datasets || hidden.length || types || hiddenTypes.length || hiddenDocs || privateFields) narrowed.push({ projectId: x.id, datasets: a.datasets, hiddenDatasets: hidden, types, hiddenTypes, ...(hiddenDocs ? { hiddenDocs } : {}), privateFields })
        else plain.push(x.id)
      }
      if (plain.length || narrowed.length) activityScope = 'projects'
      if (plain.length) events.push(...activityLog.latest({ organizationId: oid, projectIds: plain }, ACTIVITY_ROWS))
      for (const s of narrowed) events.push(...activityLog.latest(s, ACTIVITY_ROWS).map((e) => narrowEvent(e, s)))
      events = events.sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : a.id < b.id ? 1 : -1)).slice(0, ACTIVITY_ROWS)
    }
  } catch { events = [] }
  const names = new Map<string, string | null>()
  const nameOf = (uid: string) => {
    if (!names.has(uid)) { const u = app.admin.userById(uid); names.set(uid, u ? u.name || u.email : null) }
    return names.get(uid)
  }
  const activity = events.map((e) => {
    const label = e.actor.kind === 'user' && e.actor.id ? nameOf(e.actor.id) ?? e.actor.label : e.actor.label
    const p = e.projectId ? byId.get(e.projectId) : undefined
    // The address and browser stay on the Activity page.
    return { ...e, ip: null, userAgent: null, actor: { ...e.actor, label }, project: p ? ref(p) : null }
  })

  // ---------------------------------------------------------------- open tasks and new submissions
  const taskRows: (OverviewTaskRow & { project: ReturnType<typeof ref> })[] = []
  const tasksBy: { project: ReturnType<typeof ref>; open: number }[] = []
  const submissionsBy: { project: ReturnType<typeof ref>; unread: number }[] = []
  for (const x of counted) {
    const a = accessOf.get(x.id)!
    if (!can(a, 'content:read')) continue
    try {
      // TES-879: the count is the project's Needs you (the Inbox's one rule) for a person; a token has no Inbox, so its
      // tasks waiting for it count. The rows are the tasks among them, one per document.
      const tasks = tasksForMe(app, a)
      const counts = personOf(a) ? inboxCounts(app, a) : null
      const open = counts ? counts.needs - counts.outside : tasks.length // TES-890: calls outside projects count once, below
      if (open) {
        tasksBy.push({ project: ref(x), open })
        for (const row of taskRowsOf(tasks).slice(0, TASK_ROWS)) taskRows.push({ ...row, project: ref(x) })
      }
    } catch { /* tasks are a helper here */ }
    try {
      const ds = app.dataset(x, dsOf(x))
      if (can(a, 'content:read', ds.name) && moduleEnabled(app, 'forms', x.id)) { // 0.54: no Submissions screen while the forms module is off
        const unread = formSummaries(app, { project: x, ds, access: a }).reduce((n, f) => n + f.unread, 0)
        if (unread) submissionsBy.push({ project: ref(x), unread })
      }
    } catch { /* no forms */ }
  }

  // TES-890: the agent calls that wait at the organization, for the people who decide them.
  const me = decider(principal)
  const outside = me && admin && !limited ? outsideTasks(app, { kind: 'person', user: me }, { organizationId: oid }).tasks.filter(waitsFor).length : 0

  // ---------------------------------------------------------------- members, usage, what the caller may do
  flushUsage(app)
  const pending = admin && !limited ? app.identity.store.organizationInvitations(oid, 'pending').length : null
  const suspended = !!org.suspendedAt
  const member = caller.user ? orgs.role(oid, caller.user.id) != null || orgs.memberProjectIds(oid, caller.user.id).length > 0 : caller.token !== null
  const writable = !caller.readOnly && (!suspended || caller.superadmin)
  return {
    organization: { id: org.id, name: org.name, slug: org.slug, createdAt: org.createdAt, suspended, suspendedAt: org.suspendedAt ?? null },
    role: caller.role, superadmin: caller.superadmin, member,
    can: {
      createProject: writable && !suspended && (admin || caller.role === 'developer'),
      invite: writable && admin && !limited,
      manageSettings: admin && !limited,
      readActivity: activityScope !== 'none',
    },
    projects: {
      total: projects.length, active: active.length, archived: projects.length - active.length,
      health: { healthy, warning, error: failing, setup: notSetUp, unknown: counted.length - healthy - warning - failing - notSetUp },
      setup: { complete: setupComplete, done: setupDone, total: setupTotal },
      items, partial: active.length > counted.length,
    },
    members: { count: memberCountFor(app, caller), pendingInvitations: pending },
    quotas: org.quotas,
    usage: usageFor(app, caller),
    ...(limited ? { limitedTo: caller.projects } : {}),
    activity: { scope: activityScope, events: activity },
    tasks: { open: tasksBy.reduce((n, t) => n + t.open, outside), outside, byProject: tasksBy, items: taskRows.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, TASK_ROWS) },
    submissions: { unread: submissionsBy.reduce((n, t) => n + t.unread, 0), byProject: submissionsBy },
  }
}
