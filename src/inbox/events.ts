// TES-771: activity entries that notify people. Other areas record what happened in the activity log with a stable action
// name; the Inbox reads the log (app.activity.listen) and turns the entries below into notifications of a kind, so a new
// source never sends notifications of its own (the shared contract of the 0.202 batch):
//
//   automation.run.failed   automations.failed  a run ended failed after its retries (details: automationId, runId,
//                                                stepId, errorCode, status, title, message): the automation's maker,
//                                                else the project's admins; only people who read automations
//   ai.agent.escalated      agents.escalated    an agent asks a person (details: agentId, runId, reason, userId | users
//                                                | role | roles): the people or roles asked, else the run's starter, else
//                                                the project's admins; only people who read the run's dataset
//   ai.goal.issues_found    agents.goals  a standing goal's check found issues (details: agentId, goalId, count,
//                                                title?): who set up the goal, else the project's admins
//   ai.agent.acted          agents.run          an agent acted under "act and notify" (details: agentId, runId, tool,
//                                                target): the person who started the run
//
// The entry may come before its source ships: the mapping only reads the details it names.
import type { App } from '../server/context.ts'
import type { ActivityEvent } from '../activity/types.ts'
import type { User } from '../store/types.ts'
import { can } from '../auth/permissions.ts'
import { notify, type InboxNotice } from './notify.ts'
import { namesPerson } from './rules.ts'
import { automations } from '../automations/service.ts'
import { alertEmailedFor } from '../automations/alerts.ts'
import { agentOfProject } from '../ai/agents.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { isObj } from '../lib/json.ts'
import { stmt } from '../store/sqlite/db.ts'

/** The activity actions that notify, and the notification kind each one is. */
export const ACTIVITY_KINDS: Record<string, string> = {
  'automation.run.failed': 'automations.failed',
  'ai.agent.escalated': 'agents.escalated',
  'ai.goal.issues_found': 'agents.goals',
  'ai.agent.acted': 'agents.run',
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null)
const strs = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x) : typeof v === 'string' && v ? [v] : [])
const userOf = (app: App, ref: string | null | undefined): User | undefined => (ref ? app.admin.userById(ref.replace(/^user:/, '')) : undefined)

/** The project's active owners and admins (and its organization's administrators), the fallback of every kind. */
export function projectAdmins(app: App, projectId: string): User[] {
  const out = app.admin.members(projectId).filter((m) => m.status === 'active' && (m.role === 'owner' || m.role === 'admin')).map((m) => app.admin.userById(m.id)!).filter(Boolean)
  if (out.length) return out
  const oid = app.identity.orgs.ofProject(projectId)
  return oid ? app.identity.orgs.members(oid).filter((m) => m.role === 'administrator').map((m) => app.admin.userById(m.userId)).filter((u): u is User => !!u && u.status === 'active') : []
}

/** Active members whose role, custom role, id or email the lists name. */
export function namedMembers(app: App, projectId: string, who: { roles?: string[]; users?: string[] }): User[] {
  if (!who.roles?.length && !who.users?.length) return []
  return app.admin.members(projectId).filter((m) => m.status === 'active' && namesPerson(app, projectId, m, who)).map((m) => app.admin.userById(m.id)).filter((u): u is User => !!u)
}

/** Keep the people whose access passes `ok`. */
const allowed = (app: App, projectId: string, users: (User | undefined)[], ok: (a: NonNullable<ReturnType<App['identity']['userAccess']>>) => boolean) =>
  users.filter((u): u is User => !!u && u.status === 'active').filter((u) => { const a = app.identity.userAccess(projectId, u); return !!a && ok(a) })

/** A step of an automation run as people read it: its title, else its type's title, else its id. */
function stepTitle(app: App, projectId: string, automationId: string | null, runId: string | null, stepId: string): string {
  const svc = automations(app)
  const run = runId ? svc.store.run(runId) : undefined
  const row = automationId ? svc.store.automation(projectId, automationId) : undefined
  const version = run?.projectId === projectId ? run.version : row?.activeVersion ?? row?.draftVersion
  const def = automationId && version ? svc.store.version(projectId, automationId, version)?.definition : undefined
  const s = def?.steps?.find((x) => x.id === stepId)
  return s?.title ?? (s ? svc.stepTypes().find((m) => m.type === s.type)?.title : undefined) ?? stepId
}

/** The notification an activity entry makes, and who gets it; null when the entry does not notify. */
export function noticeOf(app: App, e: ActivityEvent): { users: User[]; notice: InboxNotice } | null {
  const kind = ACTIVITY_KINDS[e.action]
  const projectId = e.projectId
  if (!kind || !projectId || !app.admin.project(projectId)) return null
  const d = isObj(e.details) ? e.details as Record<string, unknown> : {}
  const project = app.project(projectId)
  const actor = e.actor.id ? { kind: e.actor.kind, id: e.actor.id, label: e.actor.label ?? '' } : null
  const runId = str(d.runId)
  const run = runId ? new RunStore(app.admin.db).get(runId) : null
  const dataset = e.dataset ?? run?.dataset ?? project.settings.defaultDataset
  const agentId = str(d.agentId) ?? run?.agentId ?? null
  const agent = agentId ? agentOfProject(app, projectId, agentId) : null
  const agentName = agent?.name ?? 'An AI agent'
  if (kind === 'automations.failed') {
    const automationId = str(d.automationId)
    const a = automationId ? automations(app).store.automation(projectId, automationId) : undefined
    const title = a?.title ?? str(d.title) ?? 'An automation'
    const named = namedMembers(app, projectId, { users: strs(d.notifyUsers), roles: strs(d.notifyRoles) })
    const people = named.length ? named : [userOf(app, a?.createdBy), userOf(app, a?.enabledBy)].filter((u): u is User => !!u)
    const users = allowed(app, projectId, people.length ? people : projectAdmins(app, projectId), (x) => can(x, 'automations:read'))
    const why = str(d.message) ?? str(d.errorCode)
    const step = str(d.stepId) ? stepTitle(app, projectId, automationId, str(d.runId), str(d.stepId)!) : null
    // TES-845: who got the automation's alert email for this run gets no second email from the Inbox.
    const alerted = automationId && runId ? alertEmailedFor(automations(app).engine, projectId, automationId, runId) : undefined
    return { users: users.length ? users : allowed(app, projectId, projectAdmins(app, projectId), (x) => can(x, 'automations:read')), notice: {
      kind, projectId, dataset, key: `automation-failed:${str(d.runId) ?? e.id}`, actor: null, ...(alerted?.size ? { noEmail: alerted } : {}),
      // The step by its title ("Step: Fail the run"); its id and the error code are on the run page.
      subject: { title: `“${title}” failed${why ? `: ${why}` : ''}`, ...(step ? { text: `Step: ${step}` } : {}),
        path: automationId ? `automations/${encodeURIComponent(automationId)}${str(d.runId) ? `/runs/${encodeURIComponent(str(d.runId)!)}` : ''}` : 'automations', ...(automationId ? { automationId } : {}), ...(runId ? { runId } : {}) } } }
  }
  const reads = (x: NonNullable<ReturnType<App['identity']['userAccess']>>) => can(x, 'content:read', dataset)
  const runPath = runId ? `settings/ai/calls/${encodeURIComponent(runId)}` : 'settings/ai/agents'
  if (kind === 'agents.escalated') {
    const ask = isObj(d.ask) ? d.ask as Record<string, unknown> : {}
    const named = namedMembers(app, projectId, { users: [...strs(d.userId), ...strs(d.users), ...strs(d.user), ...strs(ask.userId), ...strs(ask.users)], roles: [...strs(d.role), ...strs(d.roles), ...strs(ask.role), ...strs(ask.roles)] })
    const starter = run?.userId ? [userOf(app, run.userId)] : []
    const people = named.length ? named : starter.length ? starter : projectAdmins(app, projectId)
    const reason = str(d.reason) ?? str(d.question) ?? 'it needs a person to go on'
    return { users: allowed(app, projectId, people, reads), notice: { kind, projectId, dataset, key: `agent-escalated:${runId ?? e.id}:${e.id}`, actor,
      subject: { title: `${agentName} asks for you: ${reason}`, path: runPath, ...(runId ? { runId } : {}), ...(agentId ? { agentId } : {}) } } }
  }
  if (kind === 'agents.goals') {
    const goalId = str(d.goalId)
    const g = goalId ? stmt(app.admin.db, 'SELECT title, created_by, dataset FROM ai_agent_goals WHERE id = ? AND project_id = ?').get(goalId, projectId) as { title: string; created_by: string | null; dataset: string | null } | undefined : undefined
    const owner = userOf(app, g?.created_by)
    const count = typeof d.count === 'number' ? d.count : null
    const goalDataset = g?.dataset ?? dataset
    return { users: allowed(app, projectId, owner ? [owner] : projectAdmins(app, projectId), (x) => can(x, 'content:read', goalDataset)), notice: { kind, projectId, dataset: goalDataset, key: `goal-issues:${goalId ?? e.id}:${e.id}`, actor: null,
      subject: { title: `${agentName}'s goal “${g?.title ?? str(d.title) ?? 'Standing goal'}” found ${count === null ? 'issues' : `${count} issue${count === 1 ? '' : 's'}`}`, path: 'settings/ai/agents', ...(agentId ? { agentId } : {}) } } }
  }
  // agents.run: an agent acted and notifies the person who started the run.
  const starter = run?.userId ? userOf(app, run.userId) : undefined
  if (!starter) return null
  const target = isObj(d.target) ? d.target as Record<string, unknown> : {}
  const label = str(target.label) ?? str(target.title) ?? str(target.id) ?? str(d.target)
  return { users: allowed(app, projectId, [starter], reads), notice: { kind, projectId, dataset, key: `agent-acted:${e.id}`, actor,
    subject: { title: `${agentName} ran ${str(d.tool) ?? 'a tool'}${label ? ` on ${label}` : ''}`, path: runPath, ...(runId ? { runId } : {}), ...(agentId ? { agentId } : {}),
      ...(str(target.id) && str(target.type) && e.dataset ? { documentId: str(target.id)!.replace(/^drafts\./, ''), type: str(target.type)! } : {}) } } }
}

/** The listener: notify for a mapped entry after the write that recorded it (never inside it). */
export function onActivity(app: App, e: ActivityEvent): void {
  if (!ACTIVITY_KINDS[e.action]) return
  queueMicrotask(() => {
    try {
      const n = noticeOf(app, e)
      if (n?.users.length) notify(app, n.users, n.notice)
    } catch (err) { console.error('[separe] inbox notification of', e.action, 'failed:', (err as Error).message) }
  })
}
