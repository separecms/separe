// 0.17 (WS-C): the Tasks queue for agents (src/agent/tasks.ts): agent drafts waiting for review, tool calls waiting
// for approval (an agent sees only its own), and automation approval steps. People decide drafts and tool calls in
// the Studio; an agent may decide an automation step only when the step allows agents, and may cancel its own calls.
import { registerToolProvider, toolHelpers, ANN, type Tool } from '../registry.ts'
import { str, bool, int, strs, pagingProps } from './_api.ts'
import { readPaging } from '../../lib/paging.ts' // TES-364
import { checkTaskDecision, decideTask, listTasks, TASK_KINDS, TASK_SORTS } from '../../agent/tasks.ts'
import { SepareError, clientError } from '../../lib/errors.ts'

registerToolProvider((tc): Tool[] => {
  const { app } = tc
  return [
    {
      name: 'list_tasks', toolset: 'collaboration', untrustedOutput: true, title: 'Tasks', group: 'reviews', perm: 'content:read', annotations: { title: 'Tasks', ...ANN.read },
      description: 'The Tasks queue: agent drafts (draft_review), your tool calls (tool_call), automation approvals (automation_step), failed schedules (schedule_failed), AI agents\' held calls and proposals (ai_call, ai_proposal). ' +
        'Proposed instructions and preferences (ai_instruction, aiinstr:<id>). Each: id, kind, status, title, document, canDecide. With full (or GET one task): an AI proposal\'s view (each field\'s before and after), refs (titles and image URLs it names), its run and decision. ' +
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
      policyFor: (a: { id?: unknown; ids?: unknown; decision?: unknown; dryRun?: unknown }) => (a.dryRun === true ? { group: 'reviews', readOnly: true }
        : a.decision === 'cancel' && [...(typeof a.id === 'string' ? [a.id] : []), ...(Array.isArray(a.ids) ? a.ids : [])].every((x) => typeof x === 'string' && x.startsWith('call:')) ? { group: 'reviews', readOnly: true } : undefined),
      description: 'Approve or reject an automation approval step whose step sets allowAgents (the run continues with the decision; input answers the step\'s form), or cancel one of your own pending tool calls (decision "cancel"). ' +
        'Approving a draft review publishes it and needs content:publish; rejecting discards it. Rejecting (or cancelling) a failed schedule cancels the schedule (content:publish); to run it again, move it with reschedule_calendar_entry or make a new one with schedule_document. ' +
        'Other agents\' tool calls need a person (403 human_required): tell the user to decide them in the Studio under Tasks. ' +
        'ids (up to 100) decides several with the same decision, each on its own: { results: [{ id, ok, task | error }] }. dryRun: true decides nothing and says per task what would happen (outcome) or why it would fail. ' +
        'An AI proposal (aiprop:): fields applies only some of its fields, values applies edited values (written as the reviewer). Reject with comment (the reason the agent reads) and learn: true to offer it as a proposed instruction for the agent. ' +
        'A proposed instruction (aiinstr:): approve accepts it (values: edited title, body), reject deletes it. AI proposals, held AI calls and accepting instructions need a person (403 human_required, ai_proposal_needs_person); agents may reject a proposed instruction.',
      inputSchema: toolHelpers.obj({ id: str('Task id from list_tasks (review:…, call:…, step:…, schedule:…, aicall:…, aiprop:…, aiinstr:…)'), ids: strs('Several task ids (instead of id), up to 100'), decision: str('approve, reject or cancel', { enum: ['approve', 'reject', 'cancel'] }),
        comment: str('Why (shown with the task; a rejection\'s reason the agent reads)'), input: { type: 'object', description: 'Answers to the automation step\'s form' }, dryRun: bool('Check only: what each decision would do'),
        fields: strs('AI proposal: the field paths to apply (default all)'), values: { type: 'object', description: 'Edited values: an AI proposal\'s field paths, or a proposed instruction\'s title, body' },
        learn: bool('With a rejection\'s comment: offer it as a proposed instruction for the agent') }, ['decision']),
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
            else results.push({ id, ok: true, task: await decideTask(app, ctx.access, id, d) })
          } catch (e) { results.push({ id, ok: false, error: { ...clientError(e, 'task decision'), status: e instanceof SepareError ? e.status : 500 } }) }
        }
        return { ...(a.dryRun === true ? { dryRun: true } : {}), decision: a.decision, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results }
      },
    },
  ]
})
