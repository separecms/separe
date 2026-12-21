// 0.17 (WS-C): the Tasks queue for agents (src/agent/tasks.ts): agent drafts waiting for review, tool calls waiting
// for approval (an agent sees only its own), and automation approval steps. People decide drafts and tool calls in
// the Studio; an agent may decide an automation step only when the step allows agents, and may cancel its own calls.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { str, bool, int, strs, pagingProps } from './_api.ts'
import { readPaging } from '../../lib/paging.ts' // TES-364
import { checkTaskDecision, decideTask, listTasks, TASK_DECISIONS, TASK_KINDS, TASK_SORTS } from '../../agent/tasks.ts'
import { SepareError, clientError } from '../../lib/errors.ts'

registerToolProvider((tc): Tool[] => {
  const { app } = tc
  return [
    {
      name: 'list_tasks', toolset: 'collaboration', untrustedOutput: true, title: 'Tasks', group: 'reviews', perm: 'content:read', annotations: { title: 'Tasks', ...ANN.read },
      description: 'The task queue (kind): agent drafts, your tool calls, automation approvals, failed schedules, AI agents\' held calls and proposals, proposed instructions. ' +
        'Each: id, kind, status, title, document, canDecide. ' +
        'An "approval_required" answer names a task id to check here.',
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
      // TES-931: publishing a draft here is publishing, under the policy of the publish tool.
      policyFor: (a: { id?: unknown; ids?: unknown; decision?: unknown; dryRun?: unknown }) => (a.dryRun === true ? { group: 'reviews', readOnly: true }
        : a.decision === 'publish' ? { group: 'content.publish', readOnly: false }
        : a.decision === 'cancel' && [...(typeof a.id === 'string' ? [a.id] : []), ...(Array.isArray(a.ids) ? a.ids : [])].every((x) => typeof x === 'string' && x.startsWith('call:')) ? { group: 'reviews', readOnly: true } : undefined),
      description: 'Approve or reject an automation approval step whose step sets allowAgents (the run continues with the decision; input answers the step\'s form), or cancel one of your own pending tool calls (decision "cancel"). ' +
        'Draft reviews: approve keeps the agent\'s change in the draft and publishes nothing; reject undoes only that change (409 review_cannot_undo when a person edited it since); publish makes the draft live. approve and publish need content:publish. Rejecting (or cancelling) a failed schedule cancels the schedule (content:publish); to run it again, move it with reschedule_calendar_entry or make a new one with schedule_document. ' +
        'Other agents\' tool calls and applying AI work need a person (403 human_required): tell the user to decide them in the Studio\'s Inbox (All tasks). ' +
        'ids (up to 100) decides several with the same decision, each on its own: { results: [{ id, ok, task | error }] }. dryRun: true decides nothing and says per task what would happen (outcome) or why it would fail. ' +
        'aiprop: fields applies some fields, values edited ones; a rejection\'s comment reaches the agent, learn: true offers it as an instruction. aiinstr: approve accepts (values edits it), reject deletes.',
      inputSchema: toolHelpers.obj({ id: str('Task id from list_tasks'), ids: strs('Several task ids (instead of id), up to 100'), decision: str('publish: draft reviews only', { enum: [...TASK_DECISIONS] }),
        comment: str('Why (shown with the task)'), input: { type: 'object', description: 'Answers to the automation step\'s form' }, dryRun: bool('Check only: what each decision would do'),
        fields: strs('aiprop: paths to apply'), values: { type: 'object', description: 'Edited values by path (aiinstr: title, body)' },
        learn: bool('Reject: offer the comment as an instruction') }, ['decision']),
      run: async (a, ctx) => {
        const d = { decision: a.decision, ...(a.comment ? { comment: String(a.comment) } : {}), ...(a.input !== undefined ? { input: a.input } : {}),
          ...(a.fields !== undefined ? { fields: a.fields } : {}), ...(a.values !== undefined ? { values: a.values } : {}), ...(a.learn !== undefined ? { learn: a.learn } : {}) }
        const many = Array.isArray(a.ids) && a.ids.length > 0
        if (!many && typeof a.id !== 'string') throw new SepareError(400, 'bad_request', 'Pass id (one task) or ids (several)', { hint: 'list_tasks lists the task ids' })
        if (many && a.ids.length > 100) throw new SepareError(400, 'bad_request', 'ids must list 1 to 100 task ids', { hint: 'Decide them in batches of 100' })
        if (!many) return a.dryRun === true ? { dryRun: true, ...checkTaskDecision(app, ctx.access, String(a.id), d) } : decideTask(app, ctx.access, String(a.id), d)
        const results: { id: string; ok: boolean; task?: unknown; outcome?: string; error?: unknown }[] = []
        for (const id of [...new Set((a.ids as unknown[]).map(String))]) {
          try {
            if (a.dryRun === true) { const r = checkTaskDecision(app, ctx.access, id, d); results.push({ id, ok: true, task: r.task, outcome: r.outcome }) }
            else { const t = await decideTask(app, ctx.access, id, d); results.push({ id, ok: true, task: t, ...(t.outcome ? { outcome: t.outcome } : {}) }) }
          } catch (e) { results.push({ id, ok: false, error: { ...clientError(e, 'task decision'), status: e instanceof SepareError ? e.status : 500 } }) }
        }
        return { ...(a.dryRun === true ? { dryRun: true } : {}), decision: a.decision, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
      },
    },
  ]
})
