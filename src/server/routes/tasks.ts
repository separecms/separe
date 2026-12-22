// 0.17 (WS-C): the Tasks queue (src/agent/tasks.ts): agent drafts to review, agent tool calls that wait for approval,
// and automation approval steps, in one list with one decide endpoint. MCP: list_tasks, decide_task. Guide:
// docs/guides/ai-agents.md#tasks. TES-771: the review inbox's partial approve (fields), edit before approve (values)
// and a rejection's reason offered as a proposed instruction (learn) go through the same decide endpoint.
import type { Context } from 'hono'
import type { App } from '../context.ts'
import { SepareError, badRequest, clientError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { checkTaskDecision, decideTask, getTask, listTasks } from '../../agent/tasks.ts'
import { DECISION_WORDS, TASK_DECISIONS, TASK_SORTS, TASK_VIEWS, taskKinds, type TaskDecisionInput, type TaskView } from '../../agent/task-types.ts'
import { readPaging } from '../../lib/paging.ts' // TES-364
import { type Env, type Http, type Helpers } from './shared.ts'

export function registerTasks(http: Http, app: App, h: Helpers) {
  const acc = (c: Context<Env>) => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Authentication required', { hint: 'Send a token (Authorization: Bearer …) or sign in: the task queue is for members and agents of the project' })
    h.need(a, 'content:read') // members and tokens of this project (write-only tokens have no tasks)
    c.header('Cache-Control', 'private, no-store')
    return a
  }
  const decision = (b: unknown): TaskDecisionInput => {
    if (!isObj(b)) throw badRequest('Body: { "decision": "approve" | "reject" | "publish" | "cancel", "comment"?: string, "input"?: { … }, "fields"?: [path], "values"?: { path: value }, "learn"?: boolean, "reviewed"?: boolean }')
    if (!(TASK_DECISIONS as readonly unknown[]).includes(b.decision)) throw badRequest(DECISION_WORDS)
    if (b.comment !== undefined && b.comment !== null && typeof b.comment !== 'string') throw badRequest('comment must be a string')
    if (b.reviewed !== undefined && typeof b.reviewed !== 'boolean') throw badRequest('reviewed must be true or false')
    // TES-771: fields (some of an AI proposal's fields), values (edited values), learn (the reason as a proposed instruction).
    return { decision: b.decision as TaskDecisionInput['decision'], ...(typeof b.comment === 'string' ? { comment: b.comment } : {}), ...(b.input !== undefined ? { input: b.input } : {}),
      ...(b.fields !== undefined ? { fields: b.fields } : {}), ...(b.values !== undefined ? { values: b.values } : {}), ...(b.learn !== undefined ? { learn: b.learn } : {}), ...(b.reviewed === true ? { reviewed: true } : {}) }
  }

  http.get('/v1/projects/:pid/tasks', (c) => {
    const a = acc(c)
    const q = c.req.query()
    const status = (q.status || 'open') as TaskView
    if (!TASK_VIEWS.includes(status)) throw badRequest(`status must be one of ${TASK_VIEWS.join(', ')}`)
    const kind = q.kind ? q.kind.split(',').map((s) => s.trim()).filter(Boolean) as string[] : undefined
    for (const k of kind ?? []) if (!taskKinds().includes(k)) throw badRequest(`kind must be one of ${taskKinds().join(', ')}`)
    // TES-364: page / pageSize / sort (time, kind, status, title) / order.
    const page = readPaging(q, { sorts: TASK_SORTS, defaultSort: 'time', defaultPageSize: 100 })
    // TES-779: the search and the filters of the Studio's list header (q, type, requestedBy, olderThanDays).
    const list = (v: string | undefined) => (v ? v.split(',').map((x) => x.trim()).filter(Boolean) : undefined)
    const olderThanDays = q.olderThanDays ? Number(q.olderThanDays) : undefined
    return c.json(listTasks(app, a, { status, kind, dataset: q.dataset || undefined, documentId: q.documentId || undefined, mine: h.bool(q.mine), full: h.bool(q.full), page,
      q: q.q?.slice(0, 200) || undefined, type: list(q.type), requestedBy: list(q.requestedBy), olderThanDays }))
  })
  http.get('/v1/projects/:pid/tasks/:id', (c) => c.json({ task: getTask(app, acc(c), c.req.param('id')) }))
  /**
   * One or several tasks with one decision; each is processed on its own. { ids, decision, comment?, input?, revs?, dryRun? }
   * → { results }. TES-796: dryRun (body or ?dryRun=true) decides nothing: each result says what would happen (`outcome`)
   * or the error the decision would answer. TES-931: revs { taskId: rev } names the draft revision the caller looked at
   * (details.rev of a draft review): a draft that changed since answers 409 revision_mismatch. TES-935: reviewed: true says
   * that a person read the whole change at that revision (one draft review only).
   */
  // whileReadOnly: rejecting or cancelling takes work away; decideTask refuses every other decision itself.
  http.post('/v1/projects/:pid/tasks/decide', { dryRun: true, whileReadOnly: true }, async (c) => {
    const a = acc(c)
    const b = await h.body(c)
    const ids = isObj(b) && Array.isArray(b.ids) ? [...new Set((b.ids as unknown[]).map(String))] : []
    if (!ids.length || ids.length > 100) throw badRequest('ids must list 1 to 100 task ids', undefined, 'Body: { "ids": ["step:…"], "decision": "approve" | "reject" | "publish" | "cancel" }; GET …/tasks lists the ids')
    const one = decision(b)
    // TES-935: a review is of one draft at one revision, never of a selection.
    if (one.reviewed && ids.length > 1) throw badRequest('reviewed is for one draft review at a time', undefined, 'Decide the tasks one by one, or leave reviewed out')
    const dryRun = h.bool(c.req.query('dryRun')) || (isObj(b) && b.dryRun === true)
    const revs = isObj(b) && isObj(b.revs) ? b.revs : {}
    const results: { id: string; ok: boolean; task?: unknown; outcome?: string; error?: unknown }[] = []
    for (const id of ids) {
      const d = typeof revs[id] === 'string' ? { ...one, rev: revs[id] as string } : one
      try {
        if (dryRun) { const r = checkTaskDecision(app, a, id, d); results.push({ id, ok: true, task: r.task, outcome: r.outcome }) }
        else { const task = await decideTask(app, a, id, d); results.push({ id, ok: true, task, ...(task.outcome ? { outcome: task.outcome } : {}) }) }
      } catch (e) { results.push({ id, ok: false, error: { ...clientError(e, 'task decision'), status: e instanceof SepareError ? e.status : 500 } }) } // status: what the request for this one task would answer
    }
    return c.json({ ...(dryRun ? { dryRun: true } : {}), decision: one.decision, ok: results.filter((r) => r.ok).length, failed: results.filter((r) => !r.ok).length, results })
  })
}
