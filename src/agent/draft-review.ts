// TES-931: the draft reviews of the task queue (kind draft_review, id review:<dataset>:<documentId>): an agent changed a
// draft (agent_proposals) and a person decides about that change, and about nothing else in the draft:
//
//   approve   the change stays in the draft and the task closes; nothing is published (content:write; a token or an
//             agent, which reviews nothing for itself: content:publish)
//   reject    the agent's change is undone (./draft-change.ts), as an edit of the person; what others wrote stays. A
//             document the agent created and nobody edited since goes to the Trash; a draft that is then the published
//             version again is discarded. A field somebody changed after the agent is never overwritten: when no other
//             is left, 409 review_cannot_undo (the person decides in the editor)
//   publish   the whole draft goes live: content:publish and a valid draft, an explicit decision of its own
//
// TES-935: approve and publish with `reviewed: true` (one task, the revision the person looked at, a person signed in to
// the Studio) also settle where the agent's text comes from (src/ai/content-reviews.ts); details.review says whether the
// review shows all of it.
//
// The task says what each decision does (details.reject, details.publishes, the dry run), so nobody has to guess.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, inDatasetScope } from '../auth/permissions.ts'
import type { Action, Ctx } from '../content/service.ts'
import type { Doc } from '../query/index.ts'
import type { SchemaIndex } from '../schema/builtins.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { draftOf } from '../lib/names.ts'
import type { Obj } from '../lib/json.ts'
import { documentTitle } from '../schema/title.ts'
import { pathTitle } from '../schema/builtins.ts'
import { privateFieldsOf, readsPrivateFields } from '../content/private-fields.ts'
import { isPrivateType } from '../content/visibility.ts'
import { docName } from '../activity/summary.ts'
import { isPerson } from '../ai/provenance.ts'
import { isNewestDraft, recordReview, whatIsShown, type ReviewCover } from '../ai/content-reviews.ts' // TES-935
import { votersOf } from '../inbox/rules.ts'
import { agents } from './index.ts'
import type { Proposal } from './store.ts'
import { changedFields, stateOf, undoChange, valueAt } from './draft-change.ts'
import { diffRefs } from './review.ts'
import { taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource } from './task-types.ts'

/** What Reject does with this draft. `none`: nothing can be undone (`reason`). */
export interface RejectPlan { does: 'undo' | 'discard' | 'trash' | 'delete' | 'none'; text: string; reason?: 'edited' | 'not_recorded'; kept?: string[] }
/** One field the agent changed: its value before, and in the draft now. */
export interface ReviewChange { path: string; label: string; before: unknown; after: unknown; /** somebody changed it after the agent */ edited?: true }

const list = (names: string[], max = 5) => `${names.slice(0, max).join(', ')}${names.length > max ? ` and ${names.length - max} more` : ''}`
const EDITED = 'Somebody changed every field after the agent did, so there is nothing to undo. Open the document in the editor to decide.'

function rejectPlan(schema: SchemaIndex, p: Proposal, draft: Doc, published: Doc | null, label: (path: string) => string): { plan: RejectPlan; actions: Action[]; undone: string[]; kept: string[] } {
  const discard: Action[] = [{ actionType: 'discard', id: p.documentId }]
  if (!p.change) {
    return { plan: { does: 'none', reason: 'not_recorded', text: 'What the agent changed in this draft was not recorded, so it cannot be undone here. Open the document in the editor and its history to decide.' }, actions: [], undone: [], kept: [] }
  }
  const u = undoChange(p.change, draft)
  const nothingElse = !Object.keys(u.result).some((k) => !k.startsWith('_'))
  if (p.change.created && !published && (!p.humanEdited || nothingElse)) {
    const erased = isPrivateType(schema.get(draft._type))
    return { plan: { does: erased ? 'delete' : 'trash', text: erased ? 'The agent created this document, so it is deleted. Private documents have no Trash: this cannot be undone.' : 'The agent created this document and nobody edited it since, so it moves to the Trash.' }, actions: discard, undone: Object.keys(p.change.fields), kept: [] }
  }
  if (!u.undone.length) return { plan: { does: 'none', reason: 'edited', text: EDITED, kept: u.kept }, actions: [], undone: [], kept: u.kept }
  const stays = u.kept.length ? ` ${list(u.kept.map(label))} stay${u.kept.length === 1 ? 's' : ''} as somebody changed ${u.kept.length === 1 ? 'it' : 'them'} after the agent.` : ''
  if (published && !changedFields(schema, draft._type, published, u.result).size) {
    return { plan: { does: 'discard', text: 'The draft holds nothing but the agent\'s change, so it is discarded. The published version stays as it is.' }, actions: discard, undone: u.undone, kept: [] }
  }
  return { plan: { does: 'undo', text: `The agent's change to ${list(u.undone.map(label))} is undone. Everything else stays in the draft.${stays}`, ...(u.kept.length ? { kept: u.kept } : {}) },
    actions: [{ actionType: 'edit', id: p.documentId, patch: u.patch } as Action], undone: u.undone, kept: u.kept }
}

function reviewItem(app: App, ctx: Ctx, schema: SchemaIndex, raw: Map<string, Doc>, p: Proposal, draft: Doc) {
  const published = raw.get(p.documentId) ?? null
  const type = schema.get(draft._type)
  const locale = ctx.project.settings.i18n.defaultLanguage
  const label = (path: string) => pathTitle(schema, type?.fields, path)
  const hidden = readsPrivateFields(ctx.access, ctx.ds.name) ? undefined : privateFieldsOf(schema).get(draft._type)
  const visible = (path: string) => !hidden?.has(path.split('.')[0])
  const live = [...changedFields(schema, draft._type, published, draft)]
  // A change that was not recorded shows what differs from the published version, and says so (recorded: false).
  const all: ReviewChange[] = p.change
    ? Object.entries(p.change.fields).flatMap(([path, f]) => {
        const now = valueAt(draft, path), st = stateOf(f, now)
        return st === 'gone' ? [] : [{ path, label: label(path), before: f.before ?? null, after: now ?? null, ...(st === 'edited' ? { edited: true as const } : {}) }]
      })
    : live.map(([path, d]) => ({ path, label: label(path), before: d.before ?? null, after: d.after ?? null }))
  const changes = all.filter((c) => visible(c.path))
  const v = app.content.validateDocs(ctx, [draft], { forPublish: true })[0]
  return {
    id: p.documentId, type: draft._type as string, typeTitle: type?.title ?? draft._type, title: documentTitle(type, draft, locale) || documentTitle(type, published ?? undefined, locale),
    status: published ? 'changed' : 'draft', created: p.change?.created === true, recorded: !!p.change,
    changedFields: changes.map((c) => c.path), changedFieldTitles: changes.map((c) => c.label), changes, hiddenFields: all.length - changes.length,
    /** TES-935: does an approval by a person who read this settle where the text comes from, and the texts to show for it. */
    ...(isPrivateType(type) ? { private: true } : {}),
    review: whatIsShown({ writes: p.change?.writes, hiddenFields: all.length - changes.length, draft, changes }),
    /** What Publish makes public: the fields that differ from the published version, whoever wrote them. */
    publishes: live.filter(([path]) => visible(path)).map(([path]) => label(path)),
    reject: rejectPlan(schema, p, draft, published, label).plan,
    errors: v.errors.length, warnings: v.warnings.length, problems: v.errors.slice(0, 10).map((e) => ({ path: e.path, label: label(e.path), message: e.message })),
    agent: p.agent, actor: p.actor, proposedBy: p.actorLabel, edits: p.edits, humanEdited: p.humanEdited, createdAt: p.createdAt, updatedAt: (draft._updatedAt as string) ?? p.updatedAt, rev: draft._rev,
  }
}
export type ReviewItem = ReturnType<typeof reviewItem>

/** Drafts changed by agents in one dataset that the caller may read. */
function reviewItems(app: App, ctx: Ctx, only?: string): ReviewItem[] {
  const store = agents(app).store
  const raw = app.store.load(ctx.ds)
  const schema = app.schemas.get(ctx.project.id)
  const items: ReviewItem[] = []
  for (const p of only ? store.proposalsOf(ctx.ds.id, [only]).values() : store.proposals(ctx.ds.id)) {
    const draft = raw.get(draftOf(p.documentId))
    if (!draft) { store.resolveProposal(ctx.ds.id, p.documentId); continue }
    if (!app.content.canRead(ctx, draft)) continue // outside the principal's type scope
    items.push(reviewItem(app, ctx, schema, raw, p, draft))
  }
  return items
}

const mayWrite = (a: Access, it: ReviewItem, dataset: string) => can(a, isPerson(a) ? 'content:write' : 'content:publish', dataset, it.type) && !it.hiddenFields
const mayPublish = (a: Access, it: ReviewItem, dataset: string) => can(a, 'content:publish', dataset, it.type)

function reviewTask(app: App, access: Access, dataset: string, it: ReviewItem): Task {
  const f = it.changedFieldTitles
  return {
    id: `review:${dataset}:${it.id}`, kind: 'draft_review', status: 'open', title: it.title || 'Untitled',
    summary: `${it.created ? 'New' : 'Changed'} ${it.typeTitle}${f.length ? `: ${list(f)}` : ''}`,
    createdAt: it.createdAt, requestedBy: { kind: 'agent', id: it.actor ?? null, label: it.proposedBy },
    document: { id: it.id, type: it.type, dataset, title: it.title },
    canDecide: mayWrite(access, it, dataset), publish: { canDecide: mayPublish(access, it, dataset) && it.errors === 0 },
    details: { ...it, dataset, refs: diffRefs(app, access, dataset, it.changes.flatMap((c) => [c.before, c.after])) },
  }
}

/** The open draft reviews of the project (a decided one leaves the queue; its activity event says what happened). */
function reviewTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (filter.status === 'closed') return []
  const project = app.project(access.projectId)
  const out: Task[] = []
  for (const ds of app.admin.datasets(project.id)) {
    if (filter.dataset && ds.name !== filter.dataset) continue
    if (!inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) continue
    for (const it of reviewItems(app, { project, ds, access }, filter.documentId)) {
      if (!filter.mine || it.actor === access.author) out.push(reviewTask(app, access, ds.name, it))
    }
  }
  return out
}

function openReview(app: App, access: Access, dataset: string, id: string) {
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, dataset)
  if (!ds || !inDatasetScope(access, ds.name) || !can(access, 'content:read', ds.name)) return null
  const ctx: Ctx = { project, ds, access }
  const item = reviewItems(app, ctx, id)[0]
  return item ? { ctx, item, task: reviewTask(app, access, dataset, item) } : null
}
/** One draft review, or null when there is none the caller may see. */
const getReview = (app: App, access: Access, dataset: string, id: string): Task | null => openReview(app, access, dataset, id)?.task ?? null

const APPROVED = 'The agent\'s change stays in the draft. Nothing is published.'
const publishText = (it: ReviewItem, done: boolean) => `${docName(it.title, it.id)} ${done ? 'was' : 'is'} published${it.publishes.length ? `: ${it.publishes.length} field${it.publishes.length === 1 ? '' : 's'} ${done ? 'went' : 'go'} live (${list(it.publishes)})` : ''}`

/** TES-935: refuse `reviewed` from anyone who cannot review, and for a decision that approves nothing. */
function assertReviewer(access: Access, d: TaskDecisionInput) {
  if (d.reviewed !== true) return
  if (d.decision !== 'approve' && d.decision !== 'publish') throw badRequest('reviewed goes with approve or publish')
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Only a person signed in to the Studio can say that they reviewed a draft', { hint: 'Leave reviewed out; the user reviews the draft in the Studio (Inbox › All tasks)' })
  if (!d.rev) throw badRequest('reviewed needs the revision you looked at', undefined, 'Send revs: { "<task id>": "<details.rev of the task>" }')
}
const COUNTS = ' The agent\'s text counts as your members\' own now.'
const noCount = (c: ReviewCover) => ` The document still counts as text from outside for agents: ${c.reason}.`
const reviewText = (it: ReviewItem, d: TaskDecisionInput, kept = true) => (d.reviewed !== true ? '' : !it.review.counts ? noCount(it.review) : kept ? COUNTS : noCount({ ...it.review, reason: 'another process wrote to it meanwhile' }))

/**
 * What a decision on a draft review would do, or the error it would answer. `rev`: the revision the caller looked at; a
 * draft that changed since is not decided unseen (409 revision_mismatch).
 */
function checkReview(app: App, access: Access, dataset: string, id: string, d: TaskDecisionInput, taskNotFound: () => SepareError): { task: Task; outcome: string } {
  const open = openReview(app, access, dataset, id)
  if (!open) throw taskNotFound()
  const { ctx, item, task } = open
  if (d.decision === 'cancel') throw badRequest('A draft review cannot be cancelled', undefined, 'approve keeps the change in the draft, reject undoes it, publish publishes the draft')
  assertReviewer(access, d)
  if (d.rev !== undefined && d.rev !== item.rev) {
    throw new SepareError(409, 'revision_mismatch', `${docName(item.title, item.id)} changed since you looked at it`, { details: { current: item.rev, expected: d.rev }, hint: 'Look at the task again, then decide' })
  }
  if (d.decision === 'publish') {
    if (!mayPublish(access, item, dataset)) throw forbidden('content:publish')
    app.content.actions(ctx, [{ actionType: 'publish', id }], { dryRun: true, review: { approvedBy: approvers(app, access, task.id), pending: true } }) // validation, embargo, locks: as the publish answers
    return { task, outcome: `${publishText(item, false)}${d.reviewed ? '.' : ''}${reviewText(item, d)}` }
  }
  if (item.hiddenFields) throw new SepareError(403, 'forbidden', 'The agent changed private fields that you may not see', { hint: 'Ask someone whose role reads private fields (content:private-fields) to decide it' })
  if (d.decision === 'approve') {
    if (!mayWrite(access, item, dataset)) throw forbidden(isPerson(access) ? 'content:write' : 'content:publish')
    return { task, outcome: `${APPROVED}${reviewText(item, d)}` }
  }
  if (!can(access, 'content:write', dataset, item.type)) throw forbidden('content:write')
  if (item.reject.does === 'none') {
    throw new SepareError(409, 'review_cannot_undo', item.reject.text, { details: { reason: item.reject.reason, ...(item.reject.kept ? { fields: item.reject.kept } : {}) },
      hint: 'Edit the document to say what stays; approve closes the task and leaves the draft as it is' })
  }
  return { task, outcome: item.reject.text }
}

/** TES-584: publishing here is the approval of a review rule too: by the people who approved the publish, and whoever completes it. */
const approvers = (app: App, access: Access, taskId: string) => [...votersOf(app, access.projectId, taskId, 'publish'), access.author]

/** Decide a draft review (see the file header); the returned task says in `outcome` what happened. */
function decideReview(app: App, access: Access, dataset: string, id: string, d: TaskDecisionInput, taskNotFound: () => SepareError): Task {
  const { task, outcome } = checkReview(app, access, dataset, id, d, taskNotFound)
  const { ctx, item } = openReview(app, access, dataset, id)!
  const store = agents(app).store
  const done = (status: Task['status'], text: string): Task => ({ ...task, status, canDecide: false, publish: undefined, outcome: text })
  // TES-935: read before the decision, which closes the review; kept after it went through.
  const writes = d.reviewed === true && item.review.counts ? store.proposalsOf(ctx.ds.id, [id]).get(id)?.change?.writes ?? [] : []
  const user = access.principal.kind === 'user' ? access.principal.user.id : null
  const proven = !!user && writes.length > 0 && isNewestDraft(app, ctx.ds, id, String(item.rev))
  const settle = () => { if (proven) recordReview(app, ctx.ds, { id, rev: String(item.rev), writes, userId: user! }) }
  if (d.decision === 'publish') {
    app.content.actions(ctx, [{ actionType: 'publish', id, ifDraftRevisionId: String(item.rev) }], { review: { approvedBy: approvers(app, access, task.id) } }) // the commit listener closes the review and records it
    settle()
    return done('approved', `${publishText(item, true)}${d.reviewed ? '.' : ''}${reviewText(item, d, proven)}`)
  }
  const p = store.proposalsOf(ctx.ds.id, [id]).get(id)!
  const record = (kind: string, summary: string, more: Obj = {}) => app.activity.record({
    action: 'agent.review_rejected', category: 'agents', projectId: ctx.project.id, dataset, actor: access, target: { type: 'document', id, label: item.title || null }, docType: item.type, summary,
    details: { kind, proposedBy: p.actorLabel, agent: p.agent, edits: p.edits, humanEdited: p.humanEdited, ...(d.comment ? { comment: String(d.comment).slice(0, 500) } : {}), ...more } })
  const by = p.actorLabel || 'an agent'
  if (d.decision === 'approve') {
    agents(app).keepDraft(ctx, id, { ...(d.comment ? { comment: String(d.comment).slice(0, 500) } : {}), fields: item.changedFields })
    settle()
    return done('approved', `${APPROVED}${reviewText(item, d, proven)}`)
  }
  const schema = app.schemas.get(ctx.project.id)
  const raw = app.store.load(ctx.ds)
  const { plan, actions, undone, kept } = rejectPlan(schema, p, raw.get(draftOf(id))!, raw.get(id) ?? null, (path) => pathTitle(schema, schema.get(item.type)?.fields, path))
  app.content.actions(ctx, actions, { strict: false })
  // A discard closed the review as it committed (and recorded it); an undo leaves the draft, so it is closed here.
  if (plan.does === 'undo') {
    store.resolveProposal(ctx.ds.id, id)
    record('undo', `Undid the change of ${by} to ${docName(item.title, id)}`, { fields: undone, ...(kept.length ? { kept } : {}) })
  }
  return done('rejected', outcome)
}

const reviewGone = (id: string) => new SepareError(404, 'not_found', `Task ${id} not found`, { hint: 'The draft was decided, published or discarded, the agent\'s change was undone, or it is outside your access' })
/** review:<dataset>:<documentId> */
function refOf(id: string, ref: string): [dataset: string, documentId: string] {
  const i = ref.indexOf(':')
  if (i < 1) throw taskNotFound(id)
  return [ref.slice(0, i), ref.slice(i + 1)]
}

export const DRAFT_REVIEW_TASKS: TaskSource = {
  kind: 'draft_review', prefix: 'review', refShape: '<dataset>:<documentId>', need: 'Agent draft to approve',
  outcome: { approve: '', reject: '', cancel: '' }, // publishing.check says it: it depends on the draft
  list: reviewTasks,
  get(app, access, id, ref) {
    const t = getReview(app, access, ...refOf(id, ref))
    if (!t) throw reviewGone(id)
    return t
  },
  authors: (app, access, task, decision) => { // TES-584: who changed the draft does not approve what a review rule covers
    const doc = task.document!
    const ctx = decision === 'publish' ? { project: app.project(access.projectId), ds: app.dataset(app.project(access.projectId), doc.dataset) } : null
    return ctx && app.reviews.covering(ctx, doc.type).length ? new Set(app.reviews.authorsOf(ctx, doc.id)) : undefined
  },
  publishing: { check: (app, access, id, ref, d) => checkReview(app, access, ...refOf(id, ref), d, () => reviewGone(id)).outcome },
  decide: (app, access, id, ref, d) => decideReview(app, access, ...refOf(id, ref), d, () => reviewGone(id)),
}
