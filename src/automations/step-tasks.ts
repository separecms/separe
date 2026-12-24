// Tasks of kind automation_step: an automation's approval step (automation_tasks): the run continues.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can } from '../auth/permissions.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { documentTitle } from '../schema/title.ts'
import { moduleEnabled } from '../modules.ts'
import { isPerson as isStudioPerson, stampOf, atOrBefore } from '../ai/provenance.ts' // TES-560
import { taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource, type TaskView } from '../agent/task-types.ts'
import type { AutomationTask } from './definition/types.ts'
import { automations } from './service.ts'

const STEP_STATUSES: Record<TaskView, AutomationTask['status'][]> = { open: ['open'], closed: ['approved', 'rejected', 'expired', 'cancelled'], all: ['open', 'approved', 'rejected', 'expired', 'cancelled'] }

/** What an approval task names: the run's dataset, the automation's title and the document as the caller may see it. */
interface StepRefs { dataset: string; automation: string; document?: { type: string; title: string } }

function stepTask(t: AutomationTask & { canDecide?: boolean }, refs: StepRefs): Task {
  return {
    id: `step:${t.id}`, kind: 'automation_step', status: t.status, title: t.title, summary: t.description ?? '', createdAt: t.createdAt,
    requestedBy: { kind: 'automation', id: t.automationId, label: refs.automation },
    ...(t.documentId ? { document: { id: t.documentId, type: refs.document?.type ?? '', dataset: refs.dataset, title: refs.document?.title || t.documentId } } : {}),
    canDecide: !!t.canDecide, details: t as unknown as Record<string, unknown>,
  }
}

/** The references of these approval tasks: the datasets of their runs read together, each automation once. */
function stepRefs(app: App, access: Access, tasks: AutomationTask[]) {
  const svc = automations(app)
  const project = app.project(access.projectId)
  const schema = app.schemas.get(project.id)
  const locale = project.settings.i18n.defaultLanguage
  const titles = new Map<string, string>()
  const datasets = svc.store.runDatasets(tasks.map((t) => t.runId))
  return (t: AutomationTask): StepRefs => {
    const name = datasets.get(t.runId)
    const ds = (name && app.admin.dataset(project.id, name)) || app.dataset(project)
    let automation = titles.get(t.automationId)
    if (automation === undefined) titles.set(t.automationId, (automation = svc.store.automation(project.id, t.automationId)?.title ?? t.automationId))
    if (!t.documentId) return { dataset: ds.name, automation }
    const raw = app.store.load(ds)
    const doc = raw.get(`drafts.${t.documentId}`) ?? raw.get(t.documentId)
    // A document the caller may not read stays an id (type scopes, private types).
    if (!doc || !app.content.canRead({ project, ds, access }, doc)) return { dataset: ds.name, automation }
    return { dataset: ds.name, automation, document: { type: doc._type, title: documentTitle(schema.get(doc._type), doc, locale) } }
  }
}

function stepTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (!moduleEnabled(app, 'automations', access.projectId)) return []
  const project = app.project(access.projectId)
  const ds = app.dataset(project)
  const mine = filter.mine || !can(access, 'automations:read')
  const r = automations(app).tasks({ project, ds, access }, { status: STEP_STATUSES[filter.status ?? 'open'], mine, limit: 200 })
  const refs = stepRefs(app, access, r.tasks)
  return r.tasks.map((t) => stepTask(t, refs(t)))
}

function getStepTask(app: App, access: Access, id: string, ref: string): Task {
  if (!moduleEnabled(app, 'automations', access.projectId)) throw taskNotFound(id)
  const project = app.project(access.projectId)
  const ds = app.dataset(project)
  const t = automations(app).getTask({ project, ds, access }, ref) as AutomationTask & { canDecide?: boolean }
  return stepTask(t, stepRefs(app, access, [t])(t))
}

async function decideStep(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Promise<Task> {
  if (!moduleEnabled(app, 'automations', access.projectId)) throw taskNotFound(id)
  if (d.decision === 'cancel') throw badRequest('Automation approvals are approved or rejected')
  const project = app.project(access.projectId)
  const ds = app.dataset(project)
  // TES-560: a person who approves an automation's approval step about a document reviews that document's AI-written
  // content as it was when the step asked (in the run's dataset). An AI change after that is not covered: the document
  // stays unreviewed and a publish later in the run is refused. Before the decision: the run may publish next.
  if (d.decision === 'approve' && isStudioPerson(access)) {
    const open = automations(app).getTask({ project, ds, access }, ref)
    const runDs = open.runId ? automations(app).store.run(open.runId)?.dataset : undefined
    const docDs = runDs ? app.admin.dataset(project.id, runDs) : undefined
    if (open.status === 'open' && open.documentId && docDs) {
      const raw = app.store.load(docDs)
      const base = String(open.documentId).replace(/^drafts\./, '')
      const changedSince = [raw.get(`drafts.${base}`), raw.get(base)].some((v) => { const s = stampOf(v?._ai); return !!s && !s.reviewedAt && !atOrBefore(s.writtenAt, open.createdAt) })
      if (!changedSince) {
        try { app.content.actions({ project, ds: docDs, access }, [{ actionType: 'review', id: base }]) } catch (e) { if (!(e instanceof SepareError) || e.status >= 500) throw e }
      }
    }
  }
  const t = await automations(app).decide({ project, ds, access }, ref, { decision: d.decision === 'approve' ? 'approved' : 'rejected', ...(d.comment !== undefined ? { comment: d.comment } : {}), ...(d.input !== undefined ? { input: d.input } : {}) })
  return stepTask(t as AutomationTask & { canDecide?: boolean }, stepRefs(app, access, [t])(t))
}

export const STEP_TASKS: TaskSource = {
  kind: 'automation_step', prefix: 'step', before: 'schedule_failed', need: 'Approval step',
  outcome: { approve: 'The automation run continues', reject: 'The automation run takes the rejected path', cancel: '' },
  ownPermissions: 'approval', // the assignees of the step, and agents when it allows them
  list: stepTasks, get: getStepTask, decide: decideStep,
}
