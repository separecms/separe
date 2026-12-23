// 0.17 (WS-C): one Tasks queue for everything that waits for a person, like Sanity's Tasks.
//   draft_review    an agent's change to a draft (agent_proposals; ./draft-review.ts): approve = the change stays in the
//                   draft, reject = it is undone, publish = the draft goes live (a decision of its own; TES-931)
//   publish_review  the review an approval rule wants before a document goes live (document_reviews; ./publish-review.ts;
//                   TES-584): approve = it may be published as it is, publish = approve and publish it
//   tool_call       an MCP tool call the agent policy holds for approval (agent_approvals): approve = run it
//   automation_step an automation's approval step (automation_tasks; the automations module): the run continues
//   schedule_failed a single-document schedule that could not run (document_schedules, state failed; TES-528): the
//                   person who scheduled it sees it as theirs; move it (the calendar) or reject = cancel it
//   publish_waiting planned publishing held back at its time, because whoever planned it may not publish it
//                   (src/releases/waiting-tasks.ts; TES-981): publish = publish it now, cancel = take the plan away
//   ai_call         a tool call of an AI agent's background run that waits for a person (ai_run_approvals; TES-551 M2):
//                   approve = the run runs it as its next step (bound to its arguments, once); reject = it does not
//   ai_proposal     a change an AI agent with autonomy suggest proposed in a run (ai_proposals, source run): approve =
//                   apply it to the draft (TES-771: some of its fields, some edited by the person), reject = discard it
//                   with a reason the agent reads
//   ai_instruction  an instruction or a personal preference an agent proposed (ai_instructions, status pending; TES-771):
//                   approve = accept it (with the person's edits), reject = delete it (src/agent/review.ts)
// Routes: src/server/routes/tasks.ts. MCP: list_tasks, decide_task (src/mcp/tools/tasks.ts). Studio: Tasks.
// The stores stay as they are; TES-894: each kind is a TaskSource (./task-types.ts) and this module lists and decides across
// them with one id scheme:
//   review:<dataset>:<documentId>   call:<approvalId>   step:<automationTaskId>   schedule:<scheduleId>   waiting:schedule:<scheduleId>   waiting:release:<dataset>:<releaseId>   aicall:<id>   aiprop:<id>   aiinstr:<id>
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { User } from '../store/types.ts'
import { SepareError, badRequest } from '../lib/errors.ts'
import { redact } from '../lib/redact.ts'
import { assertWritable } from '../content/archive.ts'
import { isObj } from '../lib/json.ts'
import { pageArray, type PageInfo } from '../lib/paging.ts' // TES-364
import { approvalGate, approvalOf, clearApprovals, decider, projectPlace, rulesAt, type GatedDecision } from '../inbox/rules.ts' // TES-771, TES-890: approval rules
import { DECISION_WORDS, TASK_DECISIONS, TASK_VIEWS, idShapes, isPerson, onlyForAi, taskClosed, taskKinds, taskSources, type Task, type TaskDecisionInput, type TaskFilter, type TaskSource } from './task-types.ts'

// ---------------------------------------------------------------- list, get, decide
/** TES-779: the search and the filters of the list header (after the access checks: they only narrow what the caller sees). */
function matches(t: Task, f: TaskFilter): boolean {
  if (f.type?.length && (!t.document || !f.type.includes(t.document.type))) return false
  if (f.requestedBy?.length && (!t.requestedBy?.id || !f.requestedBy.includes(t.requestedBy.id))) return false
  if (f.olderThanDays !== undefined && Date.parse(t.createdAt) > Date.now() - f.olderThanDays * 864e5) return false
  const q = f.q?.trim().toLowerCase()
  if (q && ![t.title, t.summary, t.requestedBy?.label, t.document?.title, t.document?.id].some((x) => x?.toLowerCase().includes(q))) return false
  return true
}

export function listTasks(app: App, access: Access, filter: TaskFilter = {}): { tasks: Task[]; open: number } & Partial<PageInfo> {
  if (filter.status && !TASK_VIEWS.includes(filter.status)) throw badRequest(`status must be one of ${TASK_VIEWS.join(', ')}`)
  for (const k of filter.kind ?? []) if (!taskKinds().includes(k)) throw badRequest(`kind must be one of ${taskKinds().join(', ')}`)
  if (filter.olderThanDays !== undefined && (!Number.isInteger(filter.olderThanDays) || filter.olderThanDays < 0 || filter.olderThanDays > 3650)) throw badRequest('olderThanDays must be a whole number of days between 0 and 3650', undefined, 'olderThanDays=7 lists the tasks that have waited a week or longer')
  if (filter.dataset && !app.admin.dataset(access.projectId, filter.dataset)) throw new SepareError(404, 'not_found', `Dataset ${filter.dataset} not found`, { hint: 'Leave dataset out, or pass one of the project\'s datasets (get_project_context lists them)' })
  const tasks = taskSources().filter((s) => !filter.kind?.length || filter.kind.includes(s.kind)).flatMap((s) => s.list(app, access, filter))
    .filter((t) => (!filter.documentId || t.document?.id === filter.documentId) && matches(t, filter)).sort((a, b) => (a.createdAt < b.createdAt ? 1 : a.createdAt > b.createdAt ? -1 : 0))
  const limit = filter.limit ?? 100
  if (!Number.isInteger(limit) || limit < 1 || limit > 500) throw badRequest('limit must be an integer between 1 and 500')
  withApprovals(app, access, tasks)
  const open = filter.status === 'open' || !filter.status ? tasks.length : tasks.filter((t) => t.status === 'open').length
  const shown = (rows: Task[]) => (filter.full ? rows : rows.map(shortTask))
  if (filter.page) {
    const { rows, ...info } = pageArray(tasks, filter.page, { time: (t) => t.createdAt, kind: (t) => t.kind, status: (t) => t.status, title: (t) => t.title })
    return { tasks: shown(rows), open, ...info }
  }
  return { tasks: shown(tasks.slice(0, limit)), open }
}

/**
 * 0.121: a task in a list: its record without the parts that describe it for a person deciding it (a held call's
 * approval preview, an AI proposal's view, the values an agent changed in a draft). They are the largest part of a list; GET …/tasks/:id and full: true have them.
 */
const LIST_OMIT = ['preview', 'view', 'refs', 'changes', 'review']
function shortTask(t: Task): Task {
  if (!LIST_OMIT.some((k) => k in t.details) && !isObj(t.details.args)) return t
  return { ...t, details: Object.fromEntries(Object.entries(t.details).filter(([k]) => !LIST_OMIT.includes(k)).map(([k, v]) => [k, k === 'args' && isObj(v) ? redact(v) : v])) }
}

/** Open tasks the caller may decide (the Studio badge). */
export function openTaskCount(app: App, access: Access): number {
  return listTasks(app, access, { status: 'open', limit: 500 }).tasks.filter((t) => t.canDecide).length
}

function sourceOf(id: string): { source: TaskSource; ref: string } {
  const m = /^([a-z]+):(.+)$/.exec(String(id ?? ''))
  const source = m && taskSources().find((s) => s.prefix === m[1])
  if (!source) throw new SepareError(404, 'not_found', `Task ${id} not found`, { hint: `Task ids look like ${idShapes()}; list_tasks lists them` })
  return { source, ref: m[2] }
}

export function getTask(app: App, access: Access, id: string): Task {
  const { source, ref } = sourceOf(id)
  const t = source.get(app, access, id, ref)
  withApprovals(app, access, [t])
  return t
}

/** TES-771: the approval rules' state of open tasks (in place; one read of the rules for the list). */
function withApprovals(app: App, access: Access, tasks: Task[]): void {
  const place = projectPlace(access.projectId)
  const rules = rulesAt(app, place)
  if (!rules.length) return
  const me = decider(access.principal)
  for (const t of tasks) {
    const { source } = sourceOf(t.id)
    const a = approvalOf(app, place, me, t, { rules, authors: source.authors?.(app, access, t, 'approve'), mayStill: mayStill(app, access.projectId, t.id, 'approve') })
    if (a) t.approval = a
    const p = t.publish && source.oneApproval ? a : t.publish ? approvalOf(app, place, me, t, { rules, decision: 'publish', authors: source.authors?.(app, access, t, 'publish'), mayStill: mayStill(app, access.projectId, t.id, 'publish') }) : null
    if (p) t.publish!.approval = p
  }
}

/** TES-890: may a person who approved a task still decide it (their role, their access)? Else their approval does not count. */
const mayStill = (app: App, projectId: string, id: string, decision: GatedDecision) => (user: User): boolean => {
  const access = app.identity.userAccess(projectId, user)
  if (!access) return false
  const { source, ref } = sourceOf(id)
  try {
    const t = source.get(app, access, id, ref)
    return source.ownPermissions === 'approval' || (decision === 'publish' ? !!t.publish?.canDecide : t.canDecide)
  } catch { return false }
}

/**
 * TES-796: the dry run of a decision: the task as it is now and what the decision would do, or the error the decision
 * would answer (not found, closed, the wrong decision for the kind, a person needed, a missing permission). Nothing
 * changes. The decision itself checks again (the task may move in between).
 */
export function checkTaskDecision(app: App, access: Access, id: string, d: TaskDecisionInput): { task: Task; outcome: string } {
  if (!d || !TASK_DECISIONS.includes(d.decision)) throw badRequest(DECISION_WORDS)
  const { source, ref } = sourceOf(id)
  const task = getTask(app, access, id)
  onlyForDrafts(source, d)
  if (task.status !== 'open') throw taskClosed(`This task is ${task.status}`)
  if (!source.whileArchived?.includes(d.decision)) assertWritable(app.admin, access.projectId)
  if (source.publishing) {
    onlyForAi(source.kind, d)
    const outcome = source.publishing.check(app, access, id, ref, d)
    return { task, outcome: d.decision === 'approve' || d.decision === 'publish' ? gateOutcome(app, access, task, d, outcome) : outcome }
  }
  if (d.decision === 'publish') throw notPublishable(source.kind)
  const outcome = source.outcome[d.decision]
  if (!outcome) {
    throw new SepareError(400, 'bad_request', `A task of kind ${source.kind} cannot be ${d.decision === 'cancel' ? 'cancelled' : d.decision === 'approve' ? 'approved' : 'rejected'}`, {
      hint: d.decision === 'approve' && source.notApproved ? source.notApproved : d.decision === 'cancel' ? 'Approve or reject it' : 'Reject or cancel it',
    })
  }
  if (d.decision !== 'cancel' && source.needsPerson && !isPerson(access)) {
    throw new SepareError(403, 'human_required', 'Approving or rejecting this task needs a person signed in to the Studio', { hint: 'Agents and API tokens cannot decide it; ask a person (Studio → Inbox)' })
  }
  source.check?.(app, access, ref, d, task)
  if (d.decision === 'cancel') return { task, outcome }
  if (!source.forAi) onlyForAi(source.kind, d)
  if (!task.canDecide && source.ownPermissions !== 'dry run') throw new SepareError(403, 'forbidden', `You may not ${d.decision} this task`, { hint: 'list_tasks shows canDecide for each task; ask someone whose role may decide it' })
  return { task, outcome: d.decision === 'approve' ? gateOutcome(app, access, task, d, outcome) : outcome }
}

/** TES-935: `reviewed` says that a person read an agent's change to a draft; no other kind has one. */
function onlyForDrafts(source: TaskSource, d: TaskDecisionInput) {
  if (d.reviewed && source.kind !== 'draft_review') throw badRequest(`reviewed is for draft reviews, not ${source.kind}`, undefined, 'Leave it out')
}
const notPublishable = (kind: string) => new SepareError(400, 'bad_request', `A task of kind ${kind} cannot be published`, { hint: 'publish is for draft reviews (review:<dataset>:<id>), document reviews (publish:<id>) and planned publishing that waits (waiting:…); approve or reject this one' })
/** TES-771: what an approval does under the approval rules (throws when the caller may not approve). */
function gateOutcome(app: App, access: Access, task: Task, d: TaskDecisionInput, outcome: string): string {
  const { source } = sourceOf(task.id)
  const decision = d.decision === 'publish' && !source.oneApproval ? 'publish' : 'approve'
  const g = approvalGate(app, projectPlace(access.projectId), decider(access.principal), task, d.comment ?? null, { dryRun: true, decision, authors: source.authors?.(app, access, task, decision), mayStill: mayStill(app, access.projectId, task.id, decision) })
  assertWhole(g.approval?.need, d)
  return g.outcome === 'recorded' && g.approval ? recorded(g.approval.need, g.approval.by.length + 1) : outcome
}
/** With several approvers everyone approves the same change: nobody applies a part of it or edits it on the way. */
function assertWhole(need: number | undefined, d: TaskDecisionInput) {
  if ((need ?? 1) > 1 && (d.fields !== undefined || d.values !== undefined)) throw badRequest('This task needs several approvals: it is approved as it is, without fields or values', undefined, 'Approve it whole, or reject it with a comment that says what to change')
}
const recorded = (need: number, have: number) => `Your approval is recorded (${have} of ${need}); the task waits for ${need - have} more`

/**
 * Decide one task. Draft reviews: approve keeps the agent's change in the draft, reject undoes it (content:write),
 * publish publishes the draft (content:publish; ./draft-review.ts). Tool calls:
 * a person who may run the tool approves (it runs now, as the agent) or rejects; the requesting agent may cancel.
 * Automation steps: the automation's assignees (and agents when the step allows them).
 */
export async function decideTask(app: App, access: Access, id: string, d: TaskDecisionInput): Promise<Task> {
  if (!d || !TASK_DECISIONS.includes(d.decision)) throw badRequest(DECISION_WORDS)
  onlyForDrafts(sourceOf(id).source, d)
  // TES-771: approval rules. An approval that does not complete what the rules ask is recorded and the task stays open.
  const gated = d.decision === 'publish' && !sourceOf(id).source.oneApproval ? 'publish' : 'approve'
  if ((d.decision === 'approve' || d.decision === 'publish') && rulesAt(app, projectPlace(access.projectId)).length) {
    const { source } = sourceOf(id)
    const open = getTask(app, access, id)
    const approval = gated === 'publish' ? open.publish?.approval : open.approval
    if (open.status === 'open' && approval) {
      if (source.publishing) checkTaskDecision(app, access, id, d) // the permission, the revision and the draft's problems
      else if (!open.canDecide && source.ownPermissions !== 'approval') throw new SepareError(403, 'forbidden', 'You may not approve this task', { hint: 'list_tasks shows canDecide for each task; ask someone whose role may decide it' })
      assertWritable(app.admin, access.projectId)
      assertWhole(approval.need, d)
      const g = approvalGate(app, projectPlace(access.projectId), decider(access.principal), open, d.comment ?? null, { decision: gated, authors: source.authors?.(app, access, open, gated), mayStill: mayStill(app, access.projectId, id, gated) })
      if (g.outcome === 'recorded') {
        app.activity.record({ action: 'task.approval_recorded', projectId: access.projectId, dataset: open.document?.dataset ?? null, actor: access, target: { type: 'task', id, label: open.title },
          details: { kind: open.kind, ...(source.publishing ? { decision: d.decision } : {}), have: g.approval!.by.length, need: g.approval!.need, rules: g.approval!.rules, ...(d.comment ? { comment: String(d.comment).slice(0, 500) } : {}) } })
        return { ...getTask(app, access, id), outcome: recorded(g.approval!.need, g.approval!.by.length) }
      }
    }
  }
  const t = await decideTaskNow(app, access, id, d)
  if (t.status !== 'open') clearApprovals(app, access.projectId, id)
  return t
}

async function decideTaskNow(app: App, access: Access, id: string, d: TaskDecisionInput): Promise<Task> {
  const { source, ref } = sourceOf(id)
  // An archived project is read-only: only a decision that takes work away (rejecting an agent's tool call) goes through.
  if (!source.whileArchived?.includes(d.decision)) assertWritable(app.admin, access.projectId)
  if (d.decision === 'publish' && !source.publishing) throw notPublishable(source.kind)
  if (!source.forAi) onlyForAi(source.kind, d)
  return source.decide(app, access, id, ref, d)
}
