// TES-551 (M2): undo a background run (revert_ai_run, design §6.3). The run's writes were recorded as they committed
// (./writes.ts: each document's state before the run's first write to it, and the revision of its last one). Revert
// puts each document back to that state through the write pipeline, as the person who reverts (their permissions,
// validation, history: a revert is a revision of its own and can be undone the same way):
//
//   - a document a person (or anyone else) changed after the run is a conflict and is left as it is;
//   - a published document (the run published, unpublished or edited it) is reverted only with confirm: true;
//   - files (asset documents) are not reverted: they are listed as skipped;
//   - only documents the run wrote are touched, and only in datasets the person may write.
//
// TES-931: a revert also closes what the run still asked for (proposals, held calls; the reviews of its drafts close with
// their change).
//
// dryRun: true returns the plan and changes nothing. Only the run's starter or a project admin reverts it.
//
// TES-772: `step` reverts one step (tool call) of the run instead (ai_run_step_writes): its documents go back to their
// state before that step while they are still as the step left it.
//
// TES-551 (M6): a run that delegated covers the runs below it: their writes are reverted with its own (a document several
// of them wrote goes back to its state before the first of those writes), and every one of them must have ended.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import type { Mutation } from '../../content/service.ts'
import type { AgentTag } from '../../store/types.ts'
import { can, inDatasetScope, principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { ASSET_TYPES } from '../../schema/builtins.ts'
import { requireModule } from '../../modules.ts'
import { RunStore, type Run, type RunWrite } from './store.ts'
import { runNotFound } from './runner.ts'
import { proposalStore } from '../proposals.ts'
import { runApprovals } from './approvals.ts'

export type RevertAction = 'restore' | 'delete' | 'conflict' | 'needs_confirm' | 'skipped'
export interface RevertItem { dataset: string; documentId: string; type: string | null; action: RevertAction; reason?: string; /** TES-551 (M6): the run whose write it undoes last (a delegated run's, or the run's own). */ runId: string }

const SYSTEM = ['_rev', '_createdAt', '_updatedAt']

export function revertRun(app: App, access: Access, runId: string, o: { dryRun?: boolean; confirm?: boolean; /** TES-772: only this step (tool call) of the run */ step?: number } = {}) {
  requireModule(app, 'agents', access.projectId)
  const runs = new RunStore(app.admin.db)
  const run = runs.get(runId)
  if (!run || run.projectId !== access.projectId || !run.background) throw runNotFound(runId, access.projectId)
  // The run's starter or a project admin; to anyone else the run does not exist (as for reading it).
  if (principalKey(access.principal) !== run.starter && !can(access, 'admin')) throw runNotFound(runId, access.projectId)
  if (['queued', 'running', 'waiting'].includes(run.status)) {
    throw new SepareError(409, 'ai_run_conflict', 'The run is still active', { details: { status: run.status }, hint: 'Cancel it first (POST …/ai/runs/<id>/cancel, MCP cancel_ai_run), then revert it' })
  }
  const step = o.step
  if (step !== undefined) return revertStep(app, access, runs, run, step, o)
  const tree = runs.subtree(run.id)
  const busy = tree.find((r) => ['queued', 'running', 'waiting'].includes(r.status))
  if (busy) {
    throw new SepareError(409, 'ai_run_conflict', 'A run it delegated to is still active', { details: { status: busy.status, runId: busy.id },
      hint: `Cancel that run first (POST …/ai/runs/${busy.id}/cancel, MCP cancel_ai_run { id: "${busy.id}" }), then revert this one` })
  }
  const { items, plan } = planWrites(app, access, run.projectId, mergedWrites(tree.map((r) => runs.writes(r.id))).map((w) => ({ ...w, rev: w.lastRev })), o.confirm)
  const summary = summaryOf(items)
  const covered = tree.map((r) => r.id)
  if (o.dryRun) return { runId: run.id, dryRun: true, documents: items, summary, runs: covered }
  const transactions = applyPlan(app, access, run.projectId, run.id, plan)
  // TES-931: nothing of a reverted run stays open to decide: its proposals close (the drafts' reviews close with their
  // change, src/agent/index.ts onCommit), and so does a call that was still held.
  const closed = { proposals: 0, calls: 0 }
  for (const id of covered) {
    for (const p of proposalStore(app.admin.db).undecided({ runId: id, only: true })) if (proposalStore(app.admin.db).close(p.id, { reverted: true })) closed.proposals++
    closed.calls += runApprovals(app.admin.db).cancelForRun(id)
  }
  app.activity.record({ action: 'ai.run_reverted', category: 'agents', projectId: run.projectId, dataset: run.dataset, actor: access, target: { type: 'ai_run', id: run.id, label: 'AI run' },
    summary: `Reverted an agent run (${summary.restore + summary.delete} document${summary.restore + summary.delete === 1 ? '' : 's'}${summary.conflict ? `, ${summary.conflict} changed since` : ''})`,
    details: { runId: run.id, ...summary, transactions, closed, ...(covered.length > 1 ? { runs: covered } : {}) } })
  return { runId: run.id, dryRun: false, documents: items, summary, transactions, closed, runs: covered }
}

/**
 * TES-772: revert one step (tool call) of a run: each document the step wrote goes back to its state before that step,
 * only while it is still as the step left it (a later step of the run or a person changed it: a conflict; revert the
 * later step first, or the whole run). The run's own record then starts from the reverted state, so a revert of the
 * whole run afterwards still works. A delegation step is reverted on the delegated run's own page.
 */
function revertStep(app: App, access: Access, runs: RunStore, run: Run, seq: number, o: { dryRun?: boolean; confirm?: boolean }) {
  if (!Number.isInteger(seq) || seq < 1) throw new SepareError(400, 'bad_request', 'step must be the number (seq) of a step of the run', { hint: 'GET …/ai/runs/<id> lists its steps with their seq' })
  const st = runs.step(run.id, seq)
  if (!st) throw new SepareError(404, 'ai_run_step_not_found', `The run has no step ${seq}`, { details: { step: seq }, hint: 'GET …/ai/runs/<id> lists its steps; the steps that wrote have writes' })
  if (st.childRunId) throw new SepareError(409, 'ai_run_step_delegated', 'This step handed the task to another agent: its writes belong to that run', { details: { runId: st.childRunId }, hint: `Revert the delegated run (POST …/ai/runs/${st.childRunId}/revert), or this whole run` })
  const writes = runs.stepWrites(run.id, seq)
  const reverted = writes.filter((w) => w.revertedAt)
  const { items, plan } = planWrites(app, access, run.projectId, writes.filter((w) => !w.revertedAt).map((w) => ({ ...w, runId: run.id })), o.confirm)
  for (const w of reverted) items.push({ dataset: w.dataset, documentId: w.documentId, type: w.type, action: 'skipped', reason: 'Already reverted', runId: run.id })
  const summary = summaryOf(items)
  if (o.dryRun) return { runId: run.id, step: seq, dryRun: true, documents: items, summary, runs: [run.id] }
  const transactions = applyPlan(app, access, run.projectId, run.id, plan)
  const done = items.filter((i) => i.action === 'restore' || i.action === 'delete')
  runs.markStepReverted(run.id, seq, done)
  for (const d of done) {
    const ds = app.admin.dataset(run.projectId, d.dataset)
    const cur = ds ? app.store.load(app.dataset(app.project(run.projectId), d.dataset)).get(d.documentId) : null
    const rev = (cur?._rev as string | undefined) ?? null
    runs.setLastRev(run.id, d.dataset, d.documentId, rev)
    runs.setEarlierStepRev(run.id, seq, d.dataset, d.documentId, rev)
  }
  app.activity.record({ action: 'ai.run_reverted', category: 'agents', projectId: run.projectId, dataset: run.dataset, actor: access, target: { type: 'ai_run', id: run.id, label: 'AI run' },
    summary: `Reverted step ${seq} of an agent run (${done.length} document${done.length === 1 ? '' : 's'}${summary.conflict ? `, ${summary.conflict} changed since` : ''})`,
    details: { runId: run.id, step: seq, tool: st.name, ...summary, transactions } })
  return { runId: run.id, step: seq, dryRun: false, documents: items, summary, transactions, runs: [run.id] }
}

/** One document to put back: its state before (null: created) and the revision it must still be at. */
interface ToRevert { runId: string; dataset: string; documentId: string; type: string | null; before: Record<string, unknown> | null; rev: string | null }

/** What a revert does with each document, and the mutations per dataset. */
function planWrites(app: App, access: Access, projectId: string, list: ToRevert[], confirm?: boolean): { items: RevertItem[]; plan: Map<string, Mutation[]> } {
  const items: RevertItem[] = []
  const plan = new Map<string, Mutation[]>()
  for (const w of list) {
    const ds = app.admin.dataset(projectId, w.dataset)
    const item: RevertItem = { dataset: w.dataset, documentId: w.documentId, type: w.type, action: 'restore', runId: w.runId }
    items.push(item)
    if (!ds) { item.action = 'skipped'; item.reason = 'The dataset no longer exists'; continue }
    if (!inDatasetScope(access, w.dataset) || !can(access, 'content:write', w.dataset)) { item.action = 'skipped'; item.reason = 'You cannot write in this dataset'; continue }
    if ((w.type && ASSET_TYPES.has(w.type)) || (w.before && ASSET_TYPES.has(String(w.before._type)))) { item.action = 'skipped'; item.reason = 'Files are not reverted'; continue }
    const current = app.store.load(ds).get(w.documentId) ?? null
    if ((current?._rev ?? null) !== w.rev) { item.action = 'conflict'; item.reason = 'It changed after the run'; continue }
    if (!w.documentId.startsWith('drafts.') && !confirm) { item.action = 'needs_confirm'; item.reason = 'It is a published document: pass confirm: true'; continue }
    if (!w.before) { item.action = current ? 'delete' : 'skipped'; if (!current) { item.reason = 'Already gone'; continue } }
    let m: Mutation
    if (w.before) {
      const doc = { ...w.before } as Record<string, unknown>
      for (const k of SYSTEM) delete doc[k]
      m = { createOrReplace: { ...doc, _id: w.documentId } } as Mutation
    } else m = { delete: { id: w.documentId } } as Mutation
    if (!plan.has(w.dataset)) plan.set(w.dataset, [])
    plan.get(w.dataset)!.push(m)
  }
  return { items, plan }
}

function summaryOf(items: RevertItem[]) {
  const count = (a: RevertAction) => items.filter((i) => i.action === a).length
  return { restore: count('restore'), delete: count('delete'), conflict: count('conflict'), needsConfirm: count('needs_confirm'), skipped: count('skipped') }
}

/** Run the mutations through the write pipeline as the person who reverts; returns the transactions. */
function applyPlan(app: App, access: Access, projectId: string, runId: string, plan: Map<string, Mutation[]>): string[] {
  const project = app.project(projectId)
  const tag: AgentTag | undefined = access.agent ? { ...access.agent, action: 'revert_ai_run', aiRunId: runId } : undefined
  const transactions: string[] = []
  for (const [dataset, mutations] of plan) {
    const ctx = { project, ds: app.dataset(project, dataset), access }
    const r = app.content.mutate(ctx, mutations, { strict: false, review: { restore: true }, ...(tag ? { agent: tag } : {}) })
    if (r.transactionId) transactions.push(r.transactionId)
  }
  return transactions
}

/**
 * The writes of several runs (a run and the runs below it) by document: the state before the first write of any of
 * them, and the revision of the last one (a person's change after it is still a conflict).
 */
function mergedWrites(lists: RunWrite[][]): RunWrite[] {
  const by = new Map<string, RunWrite>()
  for (const w of lists.flat()) {
    const k = `${w.dataset}\u0000${w.documentId}`
    const cur = by.get(k)
    if (!cur) { by.set(k, w); continue }
    const first = w.createdAt < cur.createdAt ? w : cur
    const last = w.updatedAt >= cur.updatedAt ? w : cur
    by.set(k, { ...last, before: first.before, firstTx: first.firstTx, createdAt: first.createdAt, writes: cur.writes + w.writes })
  }
  return [...by.values()].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.documentId.localeCompare(b.documentId))
}
