// Tasks of kind ai_proposal: a change an AI agent with autonomy suggest proposed in a run, or a schema change sent from
// the assistant (ai_proposals): approve = apply it to the draft (TES-771: some of its fields, some edited by the
// person), reject = discard it with a reason the agent reads.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { assertCan, can, limitsReads, principalKey } from '../auth/permissions.ts'
import type { Action, Ctx } from '../content/service.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { moduleEnabled } from '../modules.ts'
import { agentOfProject } from '../ai/agents.ts'
import { agentTokenOf } from '../ai/custom-agents.ts'
import { closedReason, keptFields, proposalStore, type StoredProposal } from '../ai/proposals.ts'
import { applySchemaProposal, cardFor, schemaApplyBlock, schemaPlanOf, withoutImpact } from '../ai/schema-change.ts' // TES-456
import { asAssistant, runApprovedBy } from '../ai/provenance.ts' // TES-560
import { runRef } from './ai-call-tasks.ts'
import { diffRefs, learnFromRejection, proposalPaths, readSelection, wantsLearn } from './review.ts' // TES-771
import { isPerson, namesHidden, taskClosed, taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource, type TaskStatus } from './task-types.ts'

function aiProposalTask(app: App, access: Access, p: StoredProposal): Task {
  const view = (isObj(p.result) ? p.result : {}) as { type?: string; title?: string; summary?: string; changes?: unknown[]; created?: boolean }
  const agent = p.tag.agentId ? agentOfProject(app, p.projectId, p.tag.agentId) : null
  const st = proposalStore(app.admin.db).statusOf(p)
  // TES-931: closed without a person (a newer proposal, its run reverted) is cancelled, not rejected.
  const status: TaskStatus = st === 'pending' ? 'open' : st === 'applied' ? 'approved' : st === 'discarded' ? (closedReason(p.decision) ? 'cancelled' : 'rejected') : 'expired'
  // TES-456: a schema change: applying needs schema:write on every type (renames: admin), never content:write alone.
  const plan = schemaPlanOf(p)
  if (plan) {
    const { schemaPlan: _plan, ...shown } = p.result as Record<string, unknown>
    // TES-456 review: the impact (counts, sample ids, what would fail) only for viewers who could apply it, recomputed.
    if (isObj(shown.schema)) shown.schema = status === 'open' ? cardFor(app, access, plan, shown.schema as never) : withoutImpact(shown.schema as never)
    const asked = requestOf(p)
    return {
      id: `aiprop:${p.id}`, kind: 'ai_proposal', status, title: view.title || 'Schema change', summary: p.summary || view.summary || 'Schema change', createdAt: p.createdAt,
      requestedBy: asked ? { kind: 'user', id: asked.userId, label: `${asked.label} via ${agent?.name ?? p.tag.agentName ?? 'AI'}` } : { kind: 'agent', id: p.tag.agentId ?? null, label: agent?.name ?? p.tag.agentName ?? 'AI agent' },
      canDecide: status === 'open' && isPerson(access) && !schemaApplyBlock(access, plan),
      details: { proposalId: p.id, runId: p.runId, view: shown, expiresAt: p.expiresAt, decidedBy: p.decidedBy, decidedAt: p.decidedAt, decision: p.decision, run: runRef(app, access, p.runId) },
    }
  }
  return {
    id: `aiprop:${p.id}`, kind: 'ai_proposal', status, title: view.title || p.documentId, summary: p.summary || view.summary || `${view.created ? 'New' : 'Changed'} ${view.type ?? 'document'}`, createdAt: p.createdAt,
    requestedBy: { kind: 'agent', id: p.tag.agentId ?? null, label: agent?.name ?? p.tag.agentName ?? 'AI agent' },
    document: { id: p.documentId, type: view.type ?? '', dataset: p.dataset, title: view.title || p.documentId },
    canDecide: status === 'open' && isPerson(access) && can(access, 'content:write', p.dataset, view.type),
    details: { proposalId: p.id, runId: p.runId, view, expiresAt: p.expiresAt, decidedBy: p.decidedBy, decidedAt: p.decidedAt, decision: p.decision, run: runRef(app, access, p.runId),
      // TES-771: the documents and images the diff names, as this viewer may see them (titles, image URLs).
      refs: diffRefs(app, access, p.dataset, (view.changes ?? []).flatMap((c) => (isObj(c) ? [c.before, c.after] : []))),
      agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null },
  }
}
/** A proposal's content is shown to readers of its document type only. */
function readsProposal(app: App, access: Access, p: StoredProposal): boolean {
  const type = isObj(p.result) ? (p.result as { type?: unknown }).type : null
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, p.dataset)
  if (!ds) return false
  if (namesHidden(app, { project, ds, access }, p.result)) return false // TES-556
  return typeof type === 'string' ? app.content.canReadType({ project, ds, access }, type, 'private') : !limitsReads(access)
}
/** TES-456 review: a schema change an assistant conversation sent to Tasks (who asked), or null. */
function requestOf(p: StoredProposal): { userId: string; label: string } | null {
  const r = p.source === 'conversation' && isObj(p.result) ? (p.result as { requested?: unknown }).requested : null
  return isObj(r) && typeof r.userId === 'string' ? { userId: r.userId, label: String(r.label ?? 'A member') } : null
}
/** Runs' proposals need the agents module; schema changes sent from the assistant need the AI module only. */
const proposalVisible = (app: App, p: StoredProposal) => (p.source === 'run' ? moduleEnabled(app, 'agents', p.projectId) : !!requestOf(p) && moduleEnabled(app, 'ai', p.projectId))
function aiProposalTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (agentTokenOf(access)) return []
  const view = filter.status ?? 'open'
  const ids = [
    ...(moduleEnabled(app, 'agents', access.projectId) ? app.admin.db.prepare("SELECT id FROM ai_proposals WHERE project_id = ? AND source = 'run' ORDER BY created_at DESC LIMIT 200").all(access.projectId) as { id: string }[] : []),
    ...(moduleEnabled(app, 'ai', access.projectId) ? app.admin.db.prepare("SELECT id FROM ai_proposals WHERE project_id = ? AND source = 'conversation' AND idempotency_key LIKE 'request:%' ORDER BY created_at DESC LIMIT 200").all(access.projectId) as { id: string }[] : []),
  ]
  const rows = ids.map((r) => proposalStore(app.admin.db).get(r.id)).filter((p): p is StoredProposal => !!p && proposalVisible(app, p))
  return rows.filter((p) => (!filter.dataset || p.dataset === filter.dataset) && can(access, 'content:read', p.dataset) && readsProposal(app, access, p))
    .map((p) => aiProposalTask(app, access, p)).filter((t) => view === 'all' || (view === 'open') === (t.status === 'open'))
}
function aiProposalOf(app: App, access: Access, id: string, ref: string): StoredProposal {
  const p = proposalStore(app.admin.db).get(ref)
  if (!p || (p.source !== 'run' && !requestOf(p)) || p.projectId !== access.projectId || !proposalVisible(app, p) || agentTokenOf(access) || !can(access, 'content:read', p.dataset) || !readsProposal(app, access, p)) {
    throw taskNotFound(id)
  }
  return p
}
async function decideAiProposal(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Promise<Task> {
  const p = aiProposalOf(app, access, id, ref)
  if (d.decision === 'cancel') throw badRequest('A proposal is approved (applied to the draft) or rejected (discarded)')
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Applying or discarding an AI agent\'s proposal needs a person signed in to the Studio', { hint: 'Ask a person (Studio → Inbox)' })
  const store = proposalStore(app.admin.db)
  if (store.statusOf(p) !== 'pending') throw new SepareError(409, 'task_closed', closedReason(p.decision) ?? `This proposal is ${store.statusOf(p)}`, { ...(p.decision?.replacedBy ? { details: { replacedBy: `aiprop:${p.decision.replacedBy}` } } : {}), hint: p.decision?.replacedBy ? 'Decide the newer proposal' : 'Nothing to do' })
  const type = isObj(p.result) && typeof (p.result as { type?: unknown }).type === 'string' ? String((p.result as { type: string }).type) : undefined
  const plan = schemaPlanOf(p)
  // TES-456: a schema change needs schema:write on every type (a rename: admin) to apply or discard.
  if (plan) { const block = schemaApplyBlock(access, plan); if (block) throw block } else assertCan(access, 'content:write', p.dataset, type)
  // TES-771: which fields, with which edited values; the reason (comment) the agent reads, offered as an instruction.
  const sel = readSelection(p, d, !!plan)
  const reason = d.comment?.trim() ? String(d.comment).trim().slice(0, 500) : null
  const learn = wantsLearn(d)
  const title = isObj(p.result) && typeof (p.result as { title?: unknown }).title === 'string' ? String((p.result as { title: string }).title) : p.documentId
  const lesson = { agentId: p.tag.agentId ?? null, reason: reason ?? '', about: `${plan ? 'schema change' : 'change to'} ${title}`, runId: p.runId }
  if (learn) learnFromRejection(app, access, lesson, true)
  const by = principalKey(access.principal)
  if (d.decision === 'reject') {
    if (!store.transition(p.id, 'pending', 'discarded', by)) throw taskClosed('This proposal was decided already')
    const instructionId = learn ? learnFromRejection(app, access, lesson, false) : null
    if (reason || instructionId) store.setDecision(p.id, { ...(reason ? { reason } : {}), ...(instructionId ? { instructionId } : {}) })
    app.activity.record({ action: 'ai.proposal_discarded', category: 'agents', projectId: p.projectId, dataset: p.dataset, actor: access, target: plan ? { type: 'schema', id: type ?? p.documentId } : { type: 'document', id: p.documentId },
      details: { proposalId: p.id, runId: p.runId, ...(reason ? { reason } : {}), ...(instructionId ? { instructionId } : {}) } })
    return aiProposalTask(app, access, store.get(p.id)!)
  }
  if (plan) {
    if (!store.transition(p.id, 'pending', 'applied', by)) throw taskClosed('This proposal was decided already')
    const force = isObj(d.input) && (d.input as { force?: unknown }).force === true
    let r: Awaited<ReturnType<typeof applySchemaProposal>>
    // TES-945: the first terms of a new taxonomy are the agent's text, approved by the person who applies the change.
    const writer = asAssistant({ access }, p.tag).access
    const apply = () => applySchemaProposal(app, access, plan, { force, terms: { dataset: p.dataset, access: writer } })
    try { r = await (isPerson(access) && access.principal.kind === 'user' ? runApprovedBy({ userId: access.principal.user.id, tag: p.tag, heldAt: p.createdAt }, apply) : apply()) } catch (e) { store.transition(p.id, 'applied', 'pending'); throw e }
    if (reason) store.setDecision(p.id, { reason })
    app.activity.record({ action: 'ai.proposal_applied', category: 'agents', projectId: p.projectId, dataset: p.dataset, actor: access, target: { type: 'schema', id: type ?? p.documentId },
      details: { proposalId: p.id, runId: p.runId, schemaVersion: r.saved.version, types: r.types, renames: r.renamed, ...(r.applied.terms.length ? { terms: r.applied.terms.map((t) => ({ taxonomy: t.taxonomy, written: t.ids.length, ...(t.error ? { error: t.error } : {}) })) } : {}) } })
    return aiProposalTask(app, access, store.get(p.id)!)
  }
  const project = app.project(p.projectId)
  const ds = app.admin.dataset(project.id, p.dataset)
  if (!ds) throw new SepareError(404, 'not_found', `Dataset ${p.dataset} not found`, { hint: 'The proposal\'s dataset was deleted: reject the task' })
  const ctx: Ctx = { project, ds, access }
  // TES-771: the AI writes the fields the person kept as proposed; the fields the person edited are the person's own
  // write after it (the history and the AI stamp say a person wrote them). Both are checked together first.
  const all = proposalPaths(p)
  const keep = sel.keep ?? all
  const edited = sel.edits ? Object.keys(sel.edits) : []
  const aiActions = (sel.keep || edited.length ? keptFields(p.actions, new Set(keep.filter((k) => !edited.includes(k)))) : p.actions)
    .filter((a) => { const x = a as { actionType?: string; patch?: Record<string, unknown> }; return x.actionType !== 'edit' || Object.keys(x.patch ?? {}).length > 0 })
  const personEdit = edited.length ? [{ actionType: 'edit', id: p.documentId, patch: {
    ...(edited.some((k) => sel.edits![k] !== null) ? { set: Object.fromEntries(edited.filter((k) => sel.edits![k] !== null).map((k) => [k, sel.edits![k]])) } : {}),
    ...(edited.some((k) => sel.edits![k] === null) ? { unset: edited.filter((k) => sel.edits![k] === null) } : {}),
  } } as Action] : []
  if (personEdit.length) app.content.actions(ctx, [...aiActions, ...personEdit], { dryRun: true, strict: false })
  if (!store.transition(p.id, 'pending', 'applied', by)) throw taskClosed('This proposal was decided already')
  try {
    // TES-560: applying an AI agent's proposal is the person's approval of that change (isPerson checked above).
    if (aiActions.length) runApprovedBy({ userId: (access.principal as { user: { id: string } }).user.id, tag: p.tag, heldAt: p.createdAt }, () => app.content.actions(ctx, aiActions, { strict: false, agent: p.tag }))
  } catch (e) { store.transition(p.id, 'applied', 'pending'); throw e }
  if (personEdit.length) app.content.actions(ctx, personEdit, { strict: false })
  const skipped = all.filter((k) => !keep.includes(k))
  const decision = { ...(sel.keep ? { appliedPaths: keep, skippedPaths: skipped } : {}), ...(edited.length ? { editedPaths: edited } : {}), ...(reason ? { reason } : {}) }
  if (Object.keys(decision).length) store.setDecision(p.id, decision)
  app.activity.record({ action: 'ai.proposal_applied', category: 'agents', projectId: p.projectId, dataset: p.dataset, actor: access, target: { type: 'document', id: p.documentId }, changes: keep,
    summary: `Applied an AI agent's proposal to the draft of ${title}${skipped.length ? ` (${keep.length} of ${all.length} fields)` : ''}${edited.length ? `, ${edited.length} edited by the reviewer` : ''}`,
    details: { proposalId: p.id, runId: p.runId, ...decision } })
  return aiProposalTask(app, access, store.get(p.id)!)
}

export const AI_PROPOSAL_TASKS: TaskSource = {
  kind: 'ai_proposal', prefix: 'aiprop', need: 'AI proposal to review',
  outcome: { approve: 'The proposal is applied to the draft', reject: 'The proposal is discarded', cancel: '' },
  needsPerson: true, forAi: true,
  list: aiProposalTasks, get: (app, access, id, ref) => aiProposalTask(app, access, aiProposalOf(app, access, id, ref)), decide: decideAiProposal,
  check(app, _access, ref, d) {
    const p = proposalStore(app.admin.db).get(ref)!
    readSelection(p, d, !!schemaPlanOf(p))
    wantsLearn(d)
  },
}
