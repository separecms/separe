// 0.17 (WS-C): the Tasks queue for agents (src/agent/tasks.ts): agent drafts waiting for review, tool calls waiting
// for approval (an agent sees only its own), and automation approval steps. People decide drafts and tool calls in
// the Studio; an agent may decide an automation step only when the step allows agents, and may cancel its own calls.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { str, bool, int, strs, pagingProps } from './_api.ts'
import { readPaging } from '../../lib/paging.ts' // TES-364
import { decideTask, listTasks, TASK_KINDS, TASK_SORTS } from '../../agent/tasks.ts'

registerToolProvider((tc): Tool[] => {
  const { app } = tc
  return [
    {
      name: 'list_tasks', toolset: 'collaboration', untrustedOutput: true, title: 'Tasks', group: 'reviews', perm: 'content:read', annotations: { title: 'Tasks', ...ANN.read },
      description: 'The Tasks queue: agent drafts (draft_review), your tool calls (tool_call), automation approvals (automation_step), failed schedules (schedule_failed), AI agents\' held calls and proposals (ai_call, ai_proposal). ' +
        'Each: id, kind, status, title, document, canDecide. An "approval_required" answer names a task id to check here.',
      inputSchema: toolHelpers.obj({ status: str('open (default), closed or all', { enum: ['open', 'closed', 'all'] }), kind: strs('Kinds', { enum: [...TASK_KINDS] }),
        dataset: str('Dataset'), documentId: str('Published document id'), mine: bool('Created by you or yours to decide'),
        full: bool('Add call previews and proposal views'),
        q: str('Search title, summary, requester, document'), type: strs('Document types'), requestedBy: strs('Requester ids'), olderThanDays: int('Min. days waited'),
        ...pagingProps(TASK_SORTS, 100) }),
      run: (a, ctx) => listTasks(app, ctx.access, { status: a.status, kind: a.kind, dataset: a.dataset, documentId: a.documentId, mine: a.mine === true, full: a.full === true, page: readPaging(a, { sorts: TASK_SORTS, defaultSort: 'time', defaultPageSize: 100 }),
        q: typeof a.q === 'string' ? a.q.slice(0, 200) : undefined, type: a.type, requestedBy: a.requestedBy, olderThanDays: a.olderThanDays }),
    },
    {
      name: 'decide_task', toolset: 'collaboration', title: 'Decide or cancel a task', group: 'reviews', perm: 'content:read', annotations: { title: 'Decide or cancel a task', ...ANN.destructiveWrite },
      // 0.121: withdrawing one's own held call changes nothing but the request, so a policy never holds it (else every
      // cancel would queue one more call for a person). decideTask refuses other credentials' calls.
      policyFor: (a: { id?: unknown; decision?: unknown }) => (a.decision === 'cancel' && typeof a.id === 'string' && a.id.startsWith('call:') ? { group: 'reviews', readOnly: true } : undefined),
      description: 'Approve or reject an automation approval step whose step sets allowAgents (the run continues with the decision; input answers the step\'s form), or cancel one of your own pending tool calls (decision "cancel"). ' +
        'Approving a draft review publishes it and needs content:publish; rejecting discards it. Rejecting (or cancelling) a failed schedule cancels the schedule (content:publish); to run it again, move it with reschedule_calendar_entry or make a new one with schedule_document. ' +
        'Other agents\' tool calls need a person (403 human_required): tell the user to decide them in the Studio under Tasks.',
      inputSchema: toolHelpers.obj({ id: str('Task id from list_tasks (review:…, call:…, step:…, schedule:…)'), decision: str('approve, reject or cancel', { enum: ['approve', 'reject', 'cancel'] }),
        comment: str('Why (shown with the task)'), input: { type: 'object', description: 'Answers to the automation step\'s form' } }, ['id', 'decision']),
      run: (a, ctx) => decideTask(app, ctx.access, String(a.id), { decision: a.decision, ...(a.comment ? { comment: String(a.comment) } : {}), ...(a.input !== undefined ? { input: a.input } : {}) }),
    },
  ]
})
