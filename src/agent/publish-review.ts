// TES-584: the document reviews of the task queue (kind publish_review, id publish:<review id>): somebody asks for the
// review an approval rule wants before a document goes live (src/inbox/document-reviews.ts). Decisions:
//
//   approve   the content may be published as it is; whoever publishes it does so (nothing goes live now)
//   publish   approve and publish the draft in one step (a draft's request, not a release's version: that one goes live
//             with its release). Approve and publish are one approval: a vote for either counts for both
//   reject    not like this, with a comment for the person who asked; the draft stays
//   cancel    whoever asked withdraws the request
//
// Only a person who may publish the document decides, and nobody who changed the draft. TES-973: a request may also be
// about unpublishing or deleting a published document (details.action): approve lets it happen, publish approves and does
// it in one step, and who asked does not approve it. TES-956: a request no rule asks for is answered by anyone who may
// publish the document, also by who changed it.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { documentTitle } from '../schema/title.ts'
import { pathTitle } from '../schema/builtins.ts'
import { privateFieldsOf, readsPrivateFields } from '../content/private-fields.ts'
import { docName } from '../activity/summary.ts'
import { PUBLISH_REVIEW, votersOf } from '../inbox/rules.ts'
import type { DocumentReview, ReviewState } from '../inbox/document-reviews.ts'
import { releases } from '../releases/service.ts'
import { changedFields } from './draft-change.ts'
import { diffRefs } from './review.ts'
import { isPerson, taskClosed, taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource, type TaskStatus } from './task-types.ts'

const STATUS: Record<ReviewState, TaskStatus> = { open: 'open', approved: 'approved', published: 'approved', rejected: 'rejected', cancelled: 'cancelled', changed: 'expired' }

function ctxOf(app: App, access: Access, r: DocumentReview): Ctx | null {
  const ds = app.admin.datasets(r.projectId).find((d) => d.id === r.datasetId)
  return ds && inDatasetScope(access, ds.name) && can(access, 'content:read', ds.name, r.type) ? { project: app.project(r.projectId), ds, access } : null
}

/** The task as the caller sees it; null when they may not read the document (either version). */
function reviewTask(app: App, access: Access, r: DocumentReview): Task | null {
  const ctx = ctxOf(app, access, r)
  if (!ctx) return null
  const raw = app.store.load(ctx.ds)
  const published = raw.get(r.documentId) ?? null
  const down = r.action !== 'publish'
  const content = r.state === 'open' ? app.reviews.contentOf(ctx, r) : null
  const known = content ?? raw.get(`drafts.${r.documentId}`) ?? published
  if (!known || !app.content.canRead(ctx, known) || (published && !app.content.canRead(ctx, published))) return null
  const schema = app.schemas.get(ctx.project.id)
  const type = schema.get(r.type)
  const hidden = readsPrivateFields(access, ctx.ds.name) ? undefined : privateFieldsOf(schema).get(r.type)
  const all = content && !down ? [...changedFields(schema, r.type, published, content)] : []
  const changes = all.filter(([path]) => !hidden?.has(path.split('.')[0])).map(([path, d]) => ({ path, label: pathTitle(schema, type?.fields, path), before: d.before ?? null, after: d.after ?? null }))
  const v = content && !down ? app.content.validateDocs(ctx, [content], { forPublish: true })[0] : null
  const release = r.releaseId ? releases(app).store.release(ctx.ds.id, r.releaseId) : null
  const title = (content && documentTitle(type, content, ctx.project.settings.i18n.defaultLanguage)) || r.title || (content ? 'Untitled' : r.documentId)
  const labels = changes.map((c) => c.label)
  const mayPublish = isPerson(access) && can(access, 'content:publish', ctx.ds.name, r.type) && !(content && !covered(app, ctx, r) && app.sharing.refusal(ctx, content, 'edit'))
  const author = app.reviews.isAuthor(ctx, r, access.author)
  return {
    id: `publish:${r.id}`, kind: PUBLISH_REVIEW, status: STATUS[r.state], title,
    summary: down ? `${r.action === 'delete' ? 'Delete' : 'Unpublish'} the published ${type?.title ?? r.type}` : `${published ? 'Changed' : 'New'} ${type?.title ?? r.type}${labels.length ? `: ${labels.slice(0, 5).join(', ')}${labels.length > 5 ? ` and ${labels.length - 5} more` : ''}` : ''}`,
    createdAt: r.createdAt, requestedBy: r.requestedBy, document: { id: r.documentId, type: r.type, dataset: ctx.ds.name, title },
    canDecide: r.state === 'open' && mayPublish && !author,
    ...(r.state === 'open' && !r.releaseId ? { publish: { canDecide: mayPublish && !author && !v?.errors.length } } : {}),
    details: {
      state: r.state, ...(down ? { action: r.action } : {}), mine: r.requestedBy.id === access.author, author, dataset: ctx.ds.name, typeTitle: type?.title ?? r.type, created: !published, note: r.note, rev: r.rev, releaseId: r.releaseId, ...(release ? { releaseTitle: release.title } : {}),
      changes, changedFields: changes.map((c) => c.path), changedFieldTitles: labels, hiddenFields: all.length - changes.length, refs: diffRefs(app, access, ctx.ds.name, changes.flatMap((c) => [c.before, c.after])),
      errors: v?.errors.length ?? 0, problems: (v?.errors ?? []).slice(0, 10).map((e) => ({ path: e.path, label: pathTitle(schema, type?.fields, e.path), message: e.message })),
      authors: r.authors.flatMap((id) => { const u = app.admin.userById(id); return u ? [{ id, name: u.name || 'A member' }] : [] }),
      ...(r.state !== 'open' ? { comment: r.comment, decidedBy: r.decidedBy ? app.admin.userById(r.decidedBy)?.name || null : null, decidedAt: r.decidedAt } : {}),
    },
  }
}

function list(app: App, access: Access, filter: TaskFilter): Task[] {
  const o = !filter.status || filter.status === 'open' ? { open: true } : filter.status === 'closed' ? { closed: true } : {}
  return app.reviews.list(access.projectId, { ...o, documentId: filter.documentId }).filter((r) => !filter.mine || r.requestedBy.id === access.author)
    .flatMap((r) => { const t = reviewTask(app, access, r); return t && (!filter.dataset || t.document!.dataset === filter.dataset) ? [t] : [] })
}

function open(app: App, access: Access, id: string, ref: string): { r: DocumentReview; ctx: Ctx; task: Task } {
  const r = app.reviews.review(ref)
  const task = r && r.projectId === access.projectId && r.rev !== null ? reviewTask(app, access, r) : null
  if (!r || !task) throw taskNotFound(id)
  return { r, ctx: ctxOf(app, access, r)!, task }
}

/** Does a rule ask for this review? Without one the request is answered by whoever may publish the document (TES-956). */
const covered = (app: App, ctx: Ctx, r: DocumentReview) => app.reviews.covering(ctx, r.type, undefined, r.action).length > 0

const voters = (app: App, access: Access, id: string) => [...votersOf(app, access.projectId, id), access.author]

/** What a decision would do, or the error it would answer. */
function check(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): string {
  const { r, ctx, task } = open(app, access, id, ref)
  const name = docName(r.title, r.documentId)
  if (r.state !== 'open') throw taskClosed(r.state === 'changed' ? `${name} changed after the review was requested` : `This review is ${task.status}`)
  if (d.decision === 'cancel') {
    if (access.author !== r.requestedBy.id) throw new SepareError(403, 'forbidden', 'Only who asked for the review withdraws it', { hint: 'An approver rejects it instead' })
    return r.action === 'publish' ? 'The request is withdrawn. The draft stays.' : `The request is withdrawn. ${name} stays published.`
  }
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Deciding a review needs a person signed in to the Studio', { hint: 'Agents and API tokens ask for reviews and follow them; a person decides (Studio → Inbox)' })
  if (!can(access, 'content:publish', ctx.ds.name, r.type)) throw forbidden('content:publish')
  if (d.rev !== undefined && d.rev !== r.rev) throw new SepareError(409, 'revision_mismatch', `${name} changed since you looked at it`, { details: { current: r.rev, expected: d.rev }, hint: 'Look at the task again, then decide' })
  if (d.decision === 'reject') return r.action === 'publish' ? 'The review is not approved. The draft stays, and who asked is told.' : `The review is not approved. ${name} stays published, and who asked is told.`
  if (app.reviews.isAuthor(ctx, r, access.author)) throw app.reviews.ownChange(ctx, r.type, r.action)
  const locked = covered(app, ctx, r) ? null : app.sharing.refusal(ctx, app.reviews.contentOf(ctx, r)!, 'edit')
  if (locked) throw locked
  if (r.action !== 'publish') {
    const done = r.action === 'delete' ? 'deleted' : 'unpublished'
    if (d.decision === 'approve') return r.releaseId ? `${name} may be ${done} with its release.` : `${name} may be ${done}. It is still published.`
    if (r.releaseId) throw badRequest('A release takes the document down when it is published', undefined, 'approve it, then publish or schedule the release')
    app.content.actions(ctx, [{ actionType: r.action, id: r.documentId }], { dryRun: true, review: { approvedBy: voters(app, access, id), pending: true } })
    return `${name} is approved and ${done}.`
  }
  if (d.decision === 'approve') return r.releaseId ? `${name} may go live with its release as it is now.` : `${name} may be published as it is now. Nothing is published yet.`
  if (r.releaseId) throw badRequest('A version in a release goes live with the release', undefined, 'approve it, then publish or schedule the release')
  app.content.actions(ctx, [{ actionType: 'publish', id: r.documentId }], { dryRun: true, review: { approvedBy: voters(app, access, id), pending: true } })
  return `${name} is approved and published.`
}

function decide(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Task {
  const outcome = check(app, access, id, ref, d)
  const { r, ctx, task } = open(app, access, id, ref)
  const by = voters(app, access, id)
  if (d.decision === 'publish') {
    app.content.actions(ctx, [r.action === 'publish' ? { actionType: 'publish', id: r.documentId, ...(r.rev ? { ifDraftRevisionId: r.rev } : {}) } : { actionType: r.action, id: r.documentId }], { review: { approvedBy: by } })
    app.reviews.decided(ctx, r, 'published', d.comment ?? null)
  } else if (!app.reviews.decide(ctx, r, d.decision === 'approve' ? 'approved' : d.decision === 'reject' ? 'rejected' : 'cancelled', { ...(d.decision === 'approve' ? { voters: by } : {}), comment: d.comment ?? null })) {
    throw taskClosed('This review was decided already')
  }
  return { ...task, status: d.decision === 'reject' ? 'rejected' : d.decision === 'cancel' ? 'cancelled' : 'approved', canDecide: false, publish: undefined, outcome }
}

export const PUBLISH_REVIEW_TASKS: TaskSource = {
  kind: PUBLISH_REVIEW, prefix: 'publish', refShape: '<review id>', need: 'Document to review', before: 'tool_call',
  outcome: { approve: '', reject: '', cancel: '' }, // publishing.check says it
  whileArchived: ['reject', 'cancel'],
  list, get: (app, access, id, ref) => open(app, access, id, ref).task,
  oneApproval: true,
  authors: (app, access, task) => { const r = app.reviews.review(task.id.slice('publish:'.length)), ctx = r && ctxOf(app, access, r); return ctx && covered(app, ctx, r) ? new Set(r.authors) : undefined },
  publishing: { check }, decide,
}
