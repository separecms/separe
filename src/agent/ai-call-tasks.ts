// Tasks of kind ai_call: a tool call of an AI agent's background run that waits for a person (ai_run_approvals; TES-551
// M2): approve = the run runs it as its next step (bound to its arguments, once); reject = it does not.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, isScopedAccess, principalKey } from '../auth/permissions.ts'
import type { Permission } from '../store/types.ts'
import { SepareError, badRequest, forbidden } from '../lib/errors.ts'
import { redactWhole } from '../lib/redact.ts'
import { moduleEnabled } from '../modules.ts'
import { agentRunTools, callPermissions, groupsOf } from '../mcp/server.ts'
import { callRuleFacts } from '../inbox/rules.ts'
import { agentOfProject } from '../ai/agents.ts'
import { agentAccess, agentTokenOf } from '../ai/custom-agents.ts'
import { callEffects } from '../ai/runtime/classify.ts'
import { runApprovals, type RunApproval } from '../ai/runtime/approvals.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { runWriteScopes } from '../ai/runtime/delegate.ts' // TES-583
import { heldBecause } from '../ai/runtime/taint-view.ts' // TES-935
import { agentRunner } from '../ai/runtime/runner.ts'
import { blockingProposals, publishBlocked, publishTargets } from '../ai/publish-order.ts' // TES-931
import { describeCall, type CallPreview, type PreviewTool } from './call-preview.ts' // TES-933
import { learnFromRejection, wantsLearn } from './review.ts' // TES-771
import { approverLimited, limitedApprover, callDocument, callSummary, callTitle, isPerson, namesHidden, taskNotFound, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource, type TaskStatus } from './task-types.ts'

const AI_CALL_STATUS: Record<RunApproval['status'], TaskStatus> = { pending: 'open', approved: 'approved', rejected: 'rejected', used: 'approved', expired: 'expired', cancelled: 'cancelled' }

/**
 * TES-551 (security review): every permission a person needs to approve a held call: what the call needs if they made
 * it themselves (the tool's permission, the policy group it acts in, content:publish when it destroys data), judged
 * by the same facts as the floor (src/ai/runtime/classify.ts). A tool the agent no longer has: admin.
 */
/** TES-933: the tool of a held call of an agent's run, as the agent has it (null when the agent or the tool is gone). */
function aiCallTool(app: App, r: RunApproval) {
  const agent = r.agentId ? agentOfProject(app, r.projectId, r.agentId) : null
  const acc = agent ? agentAccess(app, agent) : null
  return (agent && acc ? agentRunTools(app, app.project(r.projectId), acc, agent.tools).find((t) => t.name === r.tool) : undefined) ?? null
}
/** TES-933: what a held call of a run would do, for this reader (the Inbox and the run's page). Null for a question to a person, and for a tool that is gone. */
export function aiCallPreview(app: App, access: Access, r: RunApproval, shown = aiCallArgsVisible(app, access, r)): CallPreview | null {
  if (r.reason === 'escalation') return null
  try {
    const tool = aiCallTool(app, r)
    const check = shown && r.status === 'pending' ? new RunStore(app.admin.db).heldCheck(r.runId, r.id) : null
    return tool ? describeCall({ app, tool: tool as PreviewTool, args: shown ? r.args : null, reader: access, dataset: r.dataset, organizationId: app.admin.project(r.projectId)?.organizationId ?? null, check: check ? { result: check, own: false } : null }) : null
  } catch { return null } // a preview never breaks the queue
}
function aiCallPerms(app: App, r: RunApproval): { perms: Permission[]; type?: string } {
  const type = typeof r.args.type === 'string' ? r.args.type : undefined
  const project = app.project(r.projectId)
  const tool = aiCallTool(app, r)
  if (!tool) return { perms: ['admin'], ...(type ? { type } : {}) }
  const ds = app.admin.dataset(project.id, r.dataset) ? app.dataset(project, r.dataset) : app.dataset(project)
  const { destroys } = callEffects((id) => app.store.load(ds).has(id), r.tool, r.args)
  return { perms: callPermissions(tool, r.args, { destroys }) as Permission[], ...(type ? { type } : {}) }
}
/** TES-890: what the approval rules look at in the held call (a tool the agent no longer has: its name only). */
function aiCallRules(app: App, r: RunApproval) {
  const tool = aiCallTool(app, r)
  return callRuleFacts(app, r.projectId, r.tool, tool ? groupsOf(tool, r.args) : [], { dataset: r.dataset, ...r.args })
}
/** May `access` do everything the held call does, in its dataset (and type, or with no type limits when it names none)? */
const limitedOn = (app: App, access: Access, r: RunApproval) => r.reason !== 'escalation' && limitedApprover(access, () => { // TES-583: a question changes nothing
  const runs = new RunStore(app.admin.db), run = runs.get(r.runId)
  return run && runWriteScopes(app, runs, run)
})
const mayApprove = (app: App, access: Access, r: RunApproval) => { if (limitedOn(app, access, r)) return false; const { perms, type } = aiCallPerms(app, r); return perms.every((p) => can(access, p, r.dataset, type)) }
/**
 * People who read the call's dataset see it; its arguments only readers of its type. A call that names no type (a
 * delete of some ids, a settings change) is shown to, and decided by, people whose access has no type limits only.
 */
function aiCallArgsVisible(app: App, access: Access, r: RunApproval): boolean {
  if (!can(access, 'content:read', r.dataset)) return false
  const type = typeof r.args.type === 'string' ? r.args.type : null
  const project = app.project(access.projectId)
  const ds = app.admin.dataset(project.id, r.dataset)
  if (!ds) return false
  if (namesHidden(app, { project, ds, access }, r.args)) return false // TES-556
  return type ? app.content.canReadType({ project, ds, access }, type, 'private') : !isScopedAccess({ ...access, datasets: null })
}
/**
 * TES-771: the run a held call or a proposal belongs to (the inbox groups by it): its status, and its task for those who
 * may read the run (its starter and project admins, as the run page).
 */
export function runRef(app: App, access: Access, runId: string | null): { id: string; status: string; task?: string } | null {
  const run = runId ? new RunStore(app.admin.db).get(runId) : null
  if (!run) return null
  const reads = principalKey(access.principal) === run.starter || can(access, 'admin')
  return { id: run.id, status: run.status, ...(reads ? { task: run.task.slice(0, 300) } : {}) }
}

function aiCallTask(app: App, access: Access, r: RunApproval): Task {
  const shown = aiCallArgsVisible(app, access, r)
  const agent = r.agentId ? agentOfProject(app, r.projectId, r.agentId) : null
  const run = new RunStore(app.admin.db).get(r.runId)
  const preview = aiCallPreview(app, access, r, shown)
  const question = r.reason === 'escalation' && typeof r.args.question === 'string' ? r.args.question : null
  const what = question ? 'asks you a question' : callTitle(preview, r.tool)
  const status: TaskStatus = r.status === 'pending' && r.expiresAt <= new Date().toISOString() ? 'expired' : AI_CALL_STATUS[r.status]
  return {
    id: `aicall:${r.id}`, kind: 'ai_call', status, title: `${agent?.name ?? 'An agent'}: ${what}`, summary: !shown ? `${preview?.title ?? r.tool} (details need read access to what it changes)` : question ?? callSummary(preview, r.summary), createdAt: r.createdAt,
    requestedBy: { kind: 'agent', id: r.agentId, label: agent?.name ?? 'AI agent' },
    ...callDocument(preview),
    canDecide: status === 'open' && isPerson(access) && shown && !!run && ['waiting', 'queued', 'running'].includes(run.status) && mayApprove(app, access, r),
    details: { approvalId: r.id, runId: r.runId, agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name } : null, tool: r.tool, reason: r.reason, because: heldBecause(app, access, new RunStore(app.admin.db), r), dataset: r.dataset,
      args: shown ? redactWhole(r.args) : null, ...(shown ? { rules: aiCallRules(app, r) } : {}), argsHash: r.argsHash, expiresAt: r.expiresAt, decidedBy: r.decidedBy, decidedAt: r.decidedAt, comment: r.comment, runStatus: run?.status ?? null, ...(preview ? { preview } : {}), ...(shown ? {} : { hidden: true }),
      run: runRef(app, access, r.runId) },
  }
}
function aiCallTasks(app: App, access: Access, filter: TaskFilter): Task[] {
  if (!moduleEnabled(app, 'agents', access.projectId) || agentTokenOf(access)) return []
  const view = filter.status ?? 'open'
  const status: RunApproval['status'][] | undefined = view === 'closed' ? ['approved', 'rejected', 'used', 'expired', 'cancelled'] : view === 'all' ? undefined : ['pending']
  // 2026-11-24: the assistant's held calls (interactive runs) are decided in its chat by the person who asked, never here.
  const runs = new RunStore(app.admin.db)
  return runApprovals(app.admin.db).list(access.projectId, { status, limit: 200 })
    .filter((r) => (!filter.dataset || r.dataset === filter.dataset) && can(access, 'content:read', r.dataset) && !!runs.get(r.runId)?.background)
    .map((r) => aiCallTask(app, access, r)).filter((t) => view === 'all' || (view === 'open') === (t.status === 'open'))
}
function aiCallOf(app: App, access: Access, id: string, ref: string): RunApproval {
  const r = runApprovals(app.admin.db).get(ref)
  if (!r || r.projectId !== access.projectId || !moduleEnabled(app, 'agents', access.projectId) || agentTokenOf(access) || !can(access, 'content:read', r.dataset) ||
    !new RunStore(app.admin.db).get(r.runId)?.background) throw taskNotFound(id)
  return r
}
/** TES-931: when the run also proposed a change to a document the held call publishes, that change is decided first. */
function assertPublishOrder(app: App, r: RunApproval) {
  const blocked = publishBlocked(blockingProposals(app.admin.db, { runId: r.runId }, r.dataset, publishTargets(r.tool, r.args), r.runId), 'Approve or reject this run\'s proposal first (list_tasks { kind: ["ai_proposal"] })')
  if (blocked) throw blocked
}
async function decideAiCall(app: App, access: Access, id: string, ref: string, d: TaskDecisionInput): Promise<Task> {
  const r = aiCallOf(app, access, id, ref)
  if (d.decision === 'cancel') throw badRequest('A held agent call is approved or rejected; cancel the run instead (POST …/ai/runs/<id>/cancel)')
  if (!isPerson(access)) throw new SepareError(403, 'human_required', 'Approving or rejecting an AI agent\'s call needs a person signed in to the Studio', { hint: 'Agents and API tokens cannot decide; ask a person (Studio → Inbox)' })
  const { perms, type } = aiCallPerms(app, r)
  const lacking = perms.find((p) => !can(access, p, r.dataset, type))
  if (lacking || !aiCallArgsVisible(app, access, r)) throw forbidden(lacking ?? 'content:read')
  if (limitedOn(app, access, r)) throw approverLimited()
  const run = new RunStore(app.admin.db).get(r.runId)
  if (!run || !['waiting', 'queued', 'running'].includes(run.status)) throw new SepareError(409, 'task_closed', 'The run ended', { hint: 'Nothing to decide; the run page shows how it ended' })
  if (d.decision === 'approve') assertPublishOrder(app, r)
  const user = (access.principal as { user: { id: string } }).user
  const comment = d.comment ? String(d.comment).slice(0, 500) : null
  if (d.fields !== undefined || d.values !== undefined) throw badRequest('fields and values are for proposals: a held call runs exactly its arguments or not at all', undefined, 'Approve or reject it; to change what it does, reject it with a reason')
  // TES-771: the reason, offered as a proposed instruction for the agent (checked before the decision, saved after it).
  const learn = wantsLearn(d)
  const lesson = { agentId: r.agentId, reason: comment ?? '', about: r.tool, runId: r.runId }
  if (learn) learnFromRejection(app, access, lesson, true)
  if (!runApprovals(app.admin.db).decide(r.id, d.decision === 'approve' ? 'approved' : 'rejected', `user:${user.id}`, comment)) {
    throw new SepareError(409, 'task_closed', `This call is ${runApprovals(app.admin.db).get(r.id)?.status ?? 'closed'}`, { hint: 'Nothing to do; list_tasks with status "closed" shows the outcome' })
  }
  const instructionId = learn ? learnFromRejection(app, access, lesson, false) : null
  app.activity.record({ action: d.decision === 'approve' ? 'ai.call_approved' : 'ai.call_rejected', category: 'agents', projectId: access.projectId, dataset: r.dataset, actor: access,
    target: { type: 'ai_run', id: r.runId, label: 'AI run' }, details: { approvalId: r.id, runId: r.runId, tool: r.tool, reason: r.reason, ...(comment ? { comment } : {}), ...(instructionId ? { instructionId } : {}) } })
  agentRunner(app).wake(r.runId)
  const t = aiCallTask(app, access, runApprovals(app.admin.db).get(r.id)!)
  return instructionId ? { ...t, details: { ...t.details, instructionId, instructionTaskId: `aiinstr:${instructionId}` } } : t
}

export const AI_CALL_TASKS: TaskSource = {
  kind: 'ai_call', prefix: 'aicall', before: 'ai_proposal', need: 'AI agent call to approve',
  outcome: { approve: 'The held call runs and the agent goes on', reject: 'The call is refused and the agent goes on without it', cancel: '' },
  needsPerson: true, forAi: true,
  list: aiCallTasks, get: (app, access, id, ref) => aiCallTask(app, access, aiCallOf(app, access, id, ref)), decide: decideAiCall,
  check(app, _access, ref, d) {
    if (d.fields !== undefined || d.values !== undefined) throw badRequest('fields and values are for proposals: a held call runs exactly its arguments or not at all', undefined, 'Approve or reject it; to change what it does, reject it with a reason')
    wantsLearn(d)
    if (d.decision === 'approve') assertPublishOrder(app, runApprovals(app.admin.db).get(ref)!)
  },
}
