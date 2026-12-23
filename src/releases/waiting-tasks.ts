// TES-981: tasks of kind publish_waiting: planned publishing that was held back at its time, because whoever planned it
// may not publish it (./planner.ts). It waits for a person who may publish it: `publish` publishes it now with their own
// right, `cancel` (or `reject`) takes the plan away and leaves the content as it is, and planning it again is moving it to
// a new time (the calendar's reschedule), which makes them its planner. Ids: waiting:schedule:<scheduleId> and
// waiting:release:<dataset>:<releaseId>. A release waits, and is decided, as a whole.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import { SepareError } from '../lib/errors.ts'
import { documentTitle } from '../schema/title.ts'
import { authorLabels } from '../identity/author-label.ts'
import { isPerson, taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource } from '../agent/task-types.ts'
import { releases, type DocumentSchedule, type Release } from './service.ts'
import { waitingView } from './planner.ts'
import type { Planner } from './store.ts'

type Item = { ctx: Ctx; id: string } & ({ schedule: DocumentSchedule; release?: undefined } | { release: Release; schedule?: undefined })

/** The datasets the caller reads. */
const contexts = (app: App, access: Access, only?: string): Ctx[] => {
  const project = app.project(access.projectId)
  return app.admin.datasets(project.id).filter((ds) => (!only || ds.name === only) && inDatasetScope(access, ds.name) && can(access, 'content:read', ds.name)).map((ds) => ({ project, ds, access }))
}

/** What waits in a dataset, as far as the caller may see it (a release: to everyone who reads the dataset, like the list of releases). */
function itemsIn(app: App, ctx: Ctx): Item[] {
  const svc = releases(app)
  return [
    ...svc.store.list(ctx.ds.id, ['scheduled']).filter((r) => r.waiting).map((release): Item => ({ ctx, id: `waiting:release:${ctx.ds.name}:${release.id}`, release })),
    ...svc.listSchedules(ctx, { states: ['scheduled'] }).filter((s) => s.waiting).map((s): Item => ({ ctx, id: `waiting:schedule:${s.id}`, schedule: svc.store.schedule(s.id)! })),
  ]
}

/** Who planned it, as a list shows it: people by name, tokens by their label for admins only, an automation by its title. */
function plannedBy(app: App, access: Access, p: Planner): NonNullable<Task['requestedBy']> {
  if (p.automation) {
    const title = can(access, 'automations:read') ? app.admin.db.prepare('SELECT title FROM automations WHERE project_id = ? AND id = ?').get(access.projectId, p.automation) as { title: string } | undefined : undefined
    return { kind: 'automation', id: p.automation, label: title?.title || 'An automation' }
  }
  const a = authorLabels(app, access.projectId)(p.id)
  if (a.kind === 'user') return { kind: 'user', id: p.id, label: a.name === 'Deleted user' ? 'A deleted user' : a.name }
  return { kind: 'token', id: p.id, label: can(access, 'admin') && !a.name.startsWith('Deleted') ? a.name : 'A token or connection' }
}

function taskOf(app: App, it: Item): Task {
  const { ctx } = it
  const svc = releases(app)
  const waiting = waitingView((it.release ?? it.schedule).waiting)!
  const may = isPerson(ctx.access) && !svc.mayPublish(ctx, it.release ? { release: it.release.id } : { schedule: it.schedule })
  const by = plannedBy(app, ctx.access, it.release ? svc.store.releasePlanner(it.release) : svc.store.schedulePlanner(it.schedule))
  const base = { id: it.id, kind: 'publish_waiting', status: 'open' as const, summary: waiting.message, createdAt: waiting.since, requestedBy: by, canDecide: may }
  if (it.release) {
    const r = it.release
    const documents = svc.store.versions(ctx.ds.id, r.id).length
    const visible = svc.list(ctx, { states: ['scheduled'] }).find((x) => x.id === r.id)?.documentCount ?? 0
    return { ...base, title: r.title, publish: { canDecide: may && documents > 0 },
      details: { target: 'release', mine: by.id === ctx.access.author, releaseId: r.id, dataset: ctx.ds.name, action: 'publish', plannedFor: r.publishAt, timezone: r.timezone, waiting, documents: visible, hidden: documents - visible, calendarEntry: `release:${r.id}` } }
  }
  const s = it.schedule
  const raw = app.store.load(ctx.ds)
  const schema = app.schemas.get(ctx.project.id)
  const draft = raw.get(`drafts.${s.documentId}`), published = raw.get(s.documentId)
  const doc: Doc | undefined = draft ?? published
  const title = doc ? documentTitle(schema.get(doc._type), doc, ctx.project.settings.i18n.defaultLanguage) || 'Untitled' : s.documentId
  return { ...base, title, publish: { canDecide: may && !!(s.action === 'publish' ? draft : published) },
    document: { id: s.documentId, type: doc?._type ?? '', dataset: ctx.ds.name, title },
    details: { target: 'schedule', mine: by.id === ctx.access.author, scheduleId: s.id, dataset: ctx.ds.name, action: s.action, plannedFor: s.runAt, timezone: s.timezone, waiting, typeTitle: doc ? schema.get(doc._type)?.title ?? doc._type : null,
      ...(s.action === 'publish' && draft?._rev ? { rev: draft._rev } : {}), calendarEntry: `schedule:${s.id}` } }
}

function list(app: App, access: Access, filter: TaskFilter): Task[] {
  if (filter.status === 'closed') return []
  return contexts(app, access, filter.dataset).flatMap((ctx) => itemsIn(app, ctx).map((it) => taskOf(app, it))).filter((t) => !filter.mine || t.canDecide || t.requestedBy?.id === access.author)
}

function find(app: App, access: Access, id: string): Item {
  const it = contexts(app, access).flatMap((ctx) => itemsIn(app, ctx)).find((x) => x.id === id)
  if (!it) throw taskNotFound(id)
  return it
}

/** What a decision would do, or the error it would answer. */
function check(app: App, access: Access, id: string, _ref: string, d: TaskDecisionInput): string {
  const it = find(app, access, id)
  const { ctx } = it
  const svc = releases(app)
  const takesDown = it.schedule?.action === 'unpublish'
  if (d.decision === 'approve') {
    throw new SepareError(400, 'bad_request', 'What waits here is not approved: publish it now, plan it again or cancel it', { hint: 'decision "publish" or "cancel"; reschedule_calendar_entry (POST …/calendar/<dataset>/reschedule) with details.calendarEntry plans it again' })
  }
  if (!isPerson(access)) {
    throw new SepareError(403, 'human_required', 'Deciding held back publishing needs a person signed in to the Studio', {
      hint: 'Ask a person (Studio, Inbox). With content:publish of your own you may publish the document or the release yourself, move the plan with reschedule_calendar_entry, or cancel it with cancel_schedule or sanity.action.release.unschedule, under your approvals' })
  }
  const no = svc.mayPublish(ctx, it.release ? { release: it.release.id } : { schedule: it.schedule })
  if (no) throw no
  if (d.decision !== 'publish') return it.release ? 'The release is not scheduled any more. It stays open with its documents.' : takesDown ? 'The plan is cancelled. The document stays published.' : 'The plan is cancelled. The draft stays.'
  if (it.release) {
    const report = svc.publish(ctx, it.release.id, { dryRun: true }) as { valid?: boolean; error?: { code: string; message: string; hint?: string; details?: unknown }; documents?: { id: string; valid: boolean; errors: unknown[] }[] }
    if (report.error) throw new SepareError(422, report.error.code, report.error.message, { details: report.error.details, hint: report.error.hint })
    if (!report.valid) {
      const bad = (report.documents ?? []).filter((x) => !x.valid)
      throw new SepareError(422, 'release_invalid', `${bad.length} document${bad.length === 1 ? '' : 's'} of the release cannot be published`, { details: bad.map((x) => ({ documentId: x.id, errors: x.errors })), hint: 'Open the release to see what to fix' })
    }
    return 'Every document of the release is published now.'
  }
  svc.runWaiting(ctx, it.schedule.id, { rev: d.rev, dryRun: true })
  return takesDown ? 'The document is taken offline now.' : 'The document is published now.'
}

function decide(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Task {
  const outcome = check(app, access, id, ref, d)
  const it = find(app, access, id)
  const task = taskOf(app, it)
  const svc = releases(app)
  if (d.decision === 'publish') { if (it.release) svc.publish(it.ctx, it.release.id); else svc.runWaiting(it.ctx, it.schedule.id, { rev: d.rev }) }
  else if (it.release) svc.unschedule(it.ctx, it.release.id)
  else svc.cancelSchedule(it.ctx, it.schedule.id)
  return { ...task, status: d.decision === 'publish' ? 'approved' : 'cancelled', canDecide: false, publish: undefined, outcome }
}

export const WAITING_TASKS: TaskSource = {
  kind: 'publish_waiting', prefix: 'waiting', refShape: '(schedule:<id> | release:<dataset>:<id>)', need: 'Planned publishing', before: 'schedule_failed',
  outcome: { approve: '', reject: '', cancel: '' }, // publishing.check says it
  oneApproval: true,
  notice: (t) => ({ title: `“${t.title}” was not ${t.details.action === 'unpublish' ? 'unpublished' : 'published'} as planned`, text: `${t.summary}. Publish it now, plan it again or cancel it.`.replace('Publish it now', t.details.action === 'unpublish' ? 'Unpublish it now' : 'Publish it now') }),
  list, get: (app, access, id) => taskOf(app, find(app, access, id)), publishing: { check }, decide,
}
