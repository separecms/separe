// Tasks of kind schedule_failed: a single-document schedule that could not run (document_schedules, state failed;
// TES-528): the person who scheduled it sees it as theirs; move it (the calendar) or reject = cancel it.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import { SepareError } from '../lib/errors.ts'
import { documentTitle } from '../schema/title.ts'
import type { Task, TaskDecisionInput, TaskFilter, TaskSource } from '../agent/task-types.ts'
import { releases, type DocumentSchedule } from './service.ts'

/**
 * Single-document schedules that failed, in the datasets the caller reads (releases.listSchedules applies the read
 * scope). Open until the schedule is moved (it is pending again) or cancelled; "mine" are the caller's own schedules.
 */
function scheduleTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (filter.status === 'closed') return []
  const project = app.project(access.projectId)
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const out: Task[] = []
  for (const ds of app.admin.datasets(project.id)) {
    if (filter.dataset && ds.name !== filter.dataset) continue
    if (!inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) continue
    const ctx: Ctx = { project, ds, access }
    const raw = app.store.load(ds)
    for (const s of releases(app).listSchedules(ctx, { states: ['failed'] })) {
      if (filter.mine && s.createdBy !== access.author) continue
      out.push(scheduleTask(app, access, ds.name, s, raw.get(`drafts.${s.documentId}`), raw.get(s.documentId), schema, locale))
    }
  }
  return out
}

function scheduleTask(app: App, access: Access, dataset: string, s: DocumentSchedule, draft: Doc | undefined, published: Doc | undefined, schema: ReturnType<App['schemas']['get']>, locale: string): Task {
  const doc = draft ?? published
  const title = (draft && documentTitle(schema.get(draft._type), draft, locale)) || (published && documentTitle(schema.get(published._type), published, locale)) || (draft || published ? 'Untitled' : s.documentId)
  const who = app.admin.userById(s.createdBy)
  return {
    id: `schedule:${s.id}`, kind: 'schedule_failed', status: 'open', title: `The scheduled ${s.action} of ${title} failed`,
    summary: s.error ? `${s.error.code}: ${s.error.message}` : 'The schedule could not run', createdAt: s.updatedAt,
    requestedBy: { kind: who ? 'user' : 'token', id: s.createdBy, label: who ? who.name || 'A member' : 'An API token' },
    document: { id: s.documentId, type: doc?._type ?? '', dataset, title },
    canDecide: !!doc && can(access, 'content:publish', dataset, doc._type),
    details: { schedule: s, scheduledBy: s.createdBy, mine: s.createdBy === access.author },
  }
}

/** TES-528: the failed schedule behind a task, with its dataset context, or 404 when the caller may not see it. */
function failedSchedule(app: App, access: Access, id: string, ref: string): { ctx: Ctx; task: Task } {
  const s = releases(app).store.schedule(ref)
  const project = app.project(access.projectId)
  const ds = s && s.projectId === project.id ? app.admin.datasets(project.id).find((d) => d.id === s.datasetId) : undefined
  const missing = () => new SepareError(404, 'not_found', `Task ${id} not found`, { hint: 'The schedule ran, was moved or was cancelled; list_tasks lists the open ones' })
  if (!s || !ds || s.state !== 'failed' || !inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) throw missing()
  const ctx: Ctx = { project, ds, access }
  if (!releases(app).listSchedules(ctx, { documentId: s.documentId, states: ['failed'] }).some((x) => x.id === s.id)) throw missing()
  const raw = app.store.load(ds)
  return { ctx, task: scheduleTask(app, access, ds.name, s, raw.get(`drafts.${s.documentId}`), raw.get(s.documentId), app.schemas.get(project.id), project.settings.i18n.defaultLanguage) }
}

function decideSchedule(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Task {
  if (d.decision === 'approve') throw new SepareError(400, 'bad_request', 'A failed schedule is not approved: move it to a new time, or reject it to cancel the schedule', { hint: 'Move it to a new time in the calendar (reschedule_calendar_entry with entry "schedule:<id>"), or reject it and make a new one with schedule_document' })
  const { ctx, task } = failedSchedule(app, access, id, ref)
  releases(app).cancelSchedule(ctx, ref)
  return { ...task, status: 'cancelled', canDecide: false }
}

export const SCHEDULE_TASKS: TaskSource = {
  kind: 'schedule_failed', prefix: 'schedule', need: 'Failed schedule',
  outcome: { approve: '', reject: 'The schedule is cancelled', cancel: 'The schedule is cancelled' },
  notApproved: 'Reject it to cancel the schedule, or move it with reschedule_calendar_entry',
  list: scheduleTasks, get: (app, access, id, ref) => failedSchedule(app, access, id, ref).task, decide: decideSchedule,
}
