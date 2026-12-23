// 0.17 (WS-C): the Tasks queue for agents (src/agent/tasks.ts): agent drafts waiting for review, tool calls waiting
// for approval (an agent sees only its own), and automation approval steps. People decide drafts and tool calls in
// the Studio; an agent may decide an automation step only when the step allows agents, and may cancel its own calls.
// TES-890: both work outside projects too (scoped tools): list_tasks { scope: "organization" | "instance" } lists the
// caller's own calls that wait there (src/agent/approvals.ts), and decide_task withdraws them by id.
import { toolHelpers, ANN } from '../registry.ts'
import { projectOf, registerScopedTools, scopeOf, type ScopeEnv, type ScopedTool } from './_scope.ts'
import { decideOutside, getOutsideTask, outsideHomeOf, outsideTasks, type ApprovalViewer } from '../../agent/approvals.ts'
import { str, bool, int, strs, pagingProps } from './_api.ts'
import { readPaging } from '../../lib/paging.ts' // TES-364
import { checkTaskDecision, decideTask, getTask, listTasks } from '../../agent/tasks.ts'
import { TASK_DECISIONS, TASK_SORTS, taskKinds } from '../../agent/task-types.ts'
import { SepareError, clientError } from '../../lib/errors.ts'

/** The caller outside projects: an agent credential that acts at an organization or the server, with its own requests only. */
function outsideViewer(env: ScopeEnv): ApprovalViewer {
  const cred = env.credential
  if (cred && (cred.organizationPrincipal() || cred.instancePrincipal())) return { kind: 'agent', credentialId: cred.id }
  throw new SepareError(403, 'forbidden', 'This credential acts in its project only: it has no calls outside projects', { details: { required: 'organization' }, hint: 'Leave scope out for the tasks of the project' })
}
const idsOf = (a: { id?: unknown; ids?: unknown }): unknown[] => [...(typeof a.id === 'string' ? [a.id] : []), ...(Array.isArray(a.ids) ? a.ids : [])]

registerScopedTools((env): ScopedTool[] => {
  const { app } = env
  /** The access of a call in the project: with the call's dataset when it has one. */
  const accessOf = (e: ScopeEnv) => e.ctx?.access ?? projectOf(e).access
  /** Every id names a call that waits outside projects: the level of the first (null: tasks of the project). */
  const outside = (a: { id?: unknown; ids?: unknown }) => {
    const homes = idsOf(a).map((x) => (typeof x === 'string' ? outsideHomeOf(app, x) : null))
    return homes.length && homes.every(Boolean) ? homes[0] : null
  }
  return [
    {
      name: 'list_tasks', toolset: 'collaboration', untrustedOutput: true, title: 'Tasks', group: 'reviews', perm: 'content:read', annotations: { title: 'Tasks', ...ANN.read },
      description: 'What waits for a decision: agent drafts, your held calls, automation approvals, held or failed schedules, AI proposals. ' +
        'Check an "approval_required" answer with its id (it holds the result once approved). scope organization or instance: your calls that wait outside projects.',
      inputSchema: toolHelpers.obj({ scope: str('Default project', { enum: ['project', 'organization', 'instance'] }), id: str('One task'), status: str('Default open', { enum: ['open', 'closed', 'all'] }), kind: strs('Kinds', { enum: taskKinds() }),
        dataset: str('Dataset'), documentId: str('Document id'), mine: bool('Yours, or yours to decide'),
        full: bool('With call previews'),
        q: str('Search text'), type: strs('Document types'), requestedBy: strs('Requester ids'), olderThanDays: int('Min. days waited'),
        ...pagingProps(TASK_SORTS, 100) }),
      heldOutside: (a) => outside(a), // an id outside projects needs no project, however many the credential reaches
      run: (a, e) => {
        const id = typeof a.id === 'string' && a.id ? a.id : null
        if (id ? !!outsideHomeOf(app, id) : scopeOf(e, a) !== 'project') {
          if (id) return { task: getOutsideTask(app, id, outsideViewer(e)) }
          const scope = a.scope === 'organization' || a.scope === 'instance' ? a.scope : undefined
          return outsideTasks(app, outsideViewer(e), { status: a.status, ...(scope ? { scope } : {}) })
        }
        if (id) return { task: getTask(app, accessOf(e), id) }
        return listTasks(app, accessOf(e), { status: a.status, kind: a.kind, dataset: a.dataset, documentId: a.documentId, mine: a.mine === true, full: a.full === true, page: readPaging(a, { sorts: TASK_SORTS, defaultSort: 'time', defaultPageSize: 100 }),
        q: typeof a.q === 'string' ? a.q.slice(0, 200) : undefined, type: a.type, requestedBy: a.requestedBy, olderThanDays: a.olderThanDays })
      },
    },
    {
      name: 'decide_task', toolset: 'collaboration', title: 'Decide or cancel a task', group: 'reviews', perm: 'content:read', annotations: { title: 'Decide or cancel a task', ...ANN.destructiveWrite },
      covers: ['POST /v1/projects/:pid/tasks/decide'],
      // 0.121: withdrawing one's own held call changes nothing but the request, so a policy never holds it (else every
      // cancel would queue one more call for a person). decideTask refuses other credentials' calls.
      // The same holds for every decision on a call outside projects: an agent only withdraws its own there.
      // TES-931: publishing a draft here is publishing, under the policy of the publish tool.
      policyFor: (a: { id?: unknown; ids?: unknown; decision?: unknown; dryRun?: unknown }) => (a.dryRun === true || outside(a) ? { group: 'reviews', readOnly: true }
        : a.decision === 'publish' ? { group: 'content.publish', readOnly: false }
        : a.decision === 'cancel' && idsOf(a).every((x) => typeof x === 'string' && x.startsWith('call:')) ? { group: 'reviews', readOnly: true } : undefined),
      heldOutside: (a) => outside(a),
      description: 'Approve or reject an automation approval step whose step sets allowAgents (the run continues with the decision; input answers the step\'s form), or cancel one of your own pending tool calls (decision "cancel"; also those that wait outside projects). ' +
        'Draft reviews: approve keeps the agent\'s change in the draft, unpublished; reject undoes only that change; publish makes it live. approve and publish need content:publish. Rejecting (or cancelling) a failed schedule cancels the schedule (content:publish); to run it again, move it with reschedule_calendar_entry or make a new one with schedule_document. ' +
        'Other agents\' tool calls, publish_waiting and applying AI work need a person (403 human_required): tell the user to decide them in the Inbox (All tasks). ' +
        'ids (up to 100) decides several with the same decision, each on its own: { results: [{ id, ok, task | error }] }. dryRun: true decides nothing and says per task what would happen (outcome) or why it would fail. ' +
        'aiprop: fields applies some fields, values edited ones; a rejection\'s comment reaches the agent, learn: true offers it as an instruction. aiinstr: approve accepts (values edits it), reject deletes.',
      inputSchema: toolHelpers.obj({ id: str('Task id from list_tasks'), ids: strs('Several task ids (instead of id), up to 100'), decision: str('publish: draft reviews only', { enum: [...TASK_DECISIONS] }),
        comment: str('Why (shown with the task)'), input: { type: 'object', description: 'Answers to the automation step\'s form' }, dryRun: bool('Check only: what each decision would do'),
        fields: strs('aiprop: paths to apply'), values: { type: 'object', description: 'Edited values by path (aiinstr: title, body)' },
        learn: bool('Reject: offer the comment as an instruction') }, ['decision']),
      run: async (a, e) => {
        /** One decision: a call outside projects by its level, everything else in the project. */
        const one = (id: string) => (outsideHomeOf(app, id) ? decideOutside(app, id, outsideViewer(e), d, null) : decideTask(app, accessOf(e), id, d))
        const check = (id: string) => {
          if (outsideHomeOf(app, id)) throw new SepareError(400, 'dry_run_unsupported', 'dryRun checks the tasks of a project', { hint: 'Withdraw your own call with decision "cancel"' })
          return checkTaskDecision(app, accessOf(e), id, d)
        }
        const d = { decision: a.decision, ...(a.comment ? { comment: String(a.comment) } : {}), ...(a.input !== undefined ? { input: a.input } : {}),
          ...(a.fields !== undefined ? { fields: a.fields } : {}), ...(a.values !== undefined ? { values: a.values } : {}), ...(a.learn !== undefined ? { learn: a.learn } : {}) }
        const many = Array.isArray(a.ids) && a.ids.length > 0
        if (!many && typeof a.id !== 'string') throw new SepareError(400, 'bad_request', 'Pass id (one task) or ids (several)', { hint: 'list_tasks lists the task ids' })
        if (many && a.ids.length > 100) throw new SepareError(400, 'bad_request', 'ids must list 1 to 100 task ids', { hint: 'Decide them in batches of 100' })
        if (!many) return a.dryRun === true ? { dryRun: true, ...check(String(a.id)) } : one(String(a.id))
        const results: { id: string; ok: boolean; task?: unknown; outcome?: string; error?: unknown }[] = []
        for (const id of [...new Set((a.ids as unknown[]).map(String))]) {
          try {
            if (a.dryRun === true) { const r = check(id); results.push({ id, ok: true, task: r.task, outcome: r.outcome }) }
            else { const t = await one(id); results.push({ id, ok: true, task: t, ...(t.outcome ? { outcome: t.outcome } : {}) }) }
          } catch (e) { results.push({ id, ok: false, error: { ...clientError(e, 'task decision'), status: e instanceof SepareError ? e.status : 500 } }) }
        }
        return { ...(a.dryRun === true ? { dryRun: true } : {}), decision: a.decision, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
      },
    },
  ]
})
