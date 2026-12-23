// 0.17 (WS-C): the Tasks queue (GET/POST /v1/projects/:pid/tasks…): agent drafts to review, agent tool calls waiting
// for approval, automation approval steps and (TES-528) failed single-document schedules. Ids: review:<dataset>:<documentId>,
// call:<id>, step:<id>, schedule:<id>; TES-981: planned publishing that waits, waiting:schedule:<id> and
// waiting:release:<dataset>:<id>. TES-551 (M2): held calls of AI agent runs (ai_call, aicall:<id>) and their
// proposals (ai_proposal, aiprop:<id>), the agents module. TES-771: proposed instructions and preferences (ai_instruction,
// aiinstr:<id>); a decision takes fields (some of a proposal's fields), values (edited values) and learn (a rejection's
// reason offered as a proposed instruction).
import { api, ApiError } from './api'

export type TaskKind = 'draft_review' | 'tool_call' | 'automation_step' | 'schedule_failed' | 'publish_waiting' | 'ai_call' | 'ai_proposal' | 'ai_instruction' | 'publish_review'
export type TaskStatus = 'open' | 'approved' | 'rejected' | 'failed' | 'cancelled' | 'expired'
export interface Task {
  id: string
  kind: TaskKind
  status: TaskStatus
  title: string
  summary: string
  createdAt: string
  requestedBy: { kind: string; id: string | null; label: string } | null
  document?: { id: string; type: string; dataset: string; title: string }
  canDecide: boolean
  details: Record<string, unknown>
  /** TES-771: the approval rules that cover the task: approvals needed and given, and whether the caller may still give one. */
  approval?: TaskApproval
  /** TES-931: a draft review: may the caller publish the draft (its own decision, with its own approvals)? */
  publish?: { canDecide: boolean; approval?: TaskApproval }
  /** What a decision did, in one sentence (the answer of decide). */
  outcome?: string
}
export interface TaskApproval {
  need: number; by: { id: string; name: string; at: string }[]; rules: string[]; approvers: string | null; mayApprove: boolean
  reason?: 'not_a_person' | 'not_an_approver' | 'already_approved' | 'author'
}
export interface TaskList { tasks: Task[]; open: number }
export interface TaskQuery { status?: 'open' | 'closed' | 'all'; kind?: TaskKind[]; dataset?: string; documentId?: string; mine?: boolean; limit?: number
  /** TES-779: the search and the filters of Tasks › All (the route's own names). */
  q?: string; type?: string[]; requestedBy?: string[]; olderThanDays?: number; sort?: 'time' | 'kind' | 'status' | 'title'; order?: 'asc' | 'desc' }
// 0.121: the Studio's lists show each task's whole record (the approval preview, a proposal's view): full=1.
/** The approvals a row shows (as src/inbox/service.ts): of a draft review, those to publish once one is given or only that has a rule. */
export function shownApproval(t: Pick<Task, 'approval' | 'publish'>): { a: TaskApproval; publish: boolean } | null {
  const pub = t.publish?.approval
  if (pub && (pub.by.length || !t.approval)) return { a: pub, publish: true }
  return t.approval ? { a: t.approval, publish: false } : null
}
/** TES-931: `publish` is for draft reviews, document reviews and planned publishing that waits: approve keeps the agent's change in the draft and publishes nothing. */
export type Decision = 'approve' | 'reject' | 'publish' | 'cancel'
/** What goes with a decision: a comment (a rejection's reason), a step's input, and (TES-771) a proposal's kept fields and edited values, learn. */
export interface DecideExtra { comment?: string; input?: unknown; fields?: string[]; values?: Record<string, unknown>; learn?: boolean
  /** TES-935: the person read the whole change, shown at `rev` (one draft review; approve or publish). */
  reviewed?: boolean }
export interface DecideResult { id: string; ok: boolean; task?: Task; /** TES-796: a dry run's answer: what the decision would do. */ outcome?: string; error?: { status?: number; code?: string; message: string; hint?: string; details?: unknown } }

const enc = encodeURIComponent
export function tasksApi(pid: string) {
  const base = `/v1/projects/${enc(pid)}/tasks`
  return {
    list: (q: TaskQuery = {}) => api<TaskList>(base, { query: { status: q.status, kind: q.kind?.join(','), dataset: q.dataset, documentId: q.documentId, mine: q.mine ? 1 : undefined, pageSize: q.limit, full: 1,
      q: q.q || undefined, type: q.type?.join(',') || undefined, requestedBy: q.requestedBy?.join(',') || undefined, olderThanDays: q.olderThanDays, sort: q.sort, order: q.order } }),
    get: (id: string) => api<{ task: Task }>(`${base}/${enc(id)}`).then((r) => r.task),
    /** TES-796: several tasks with one decision, each on its own; `dryRun` decides nothing and says what each would do. */
    decideMany: (ids: string[], decision: Decision, extra: DecideExtra & { dryRun?: boolean; /** draft reviews: the revision the person looked at, by task id */ revs?: Record<string, string> } = {}) =>
      api<{ results: DecideResult[]; ok: number; failed: number }>(`${base}/decide`, { method: 'POST', body: { ids, decision, ...extra } }),
    /** One task through the same route (TES-517: there is one decide route); a refused decision throws like a failed request. */
    decide: (id: string, decision: Decision, { rev, ...extra }: DecideExtra & { rev?: string } = {}) =>
      api<{ results: DecideResult[] }>(`${base}/decide`, { method: 'POST', body: { ids: [id], decision, ...extra, ...(rev ? { revs: { [id]: rev } } : {}) } }).then((r) => {
        const one = r.results[0]
        if (!one?.ok || !one.task) throw new ApiError(one?.error?.status ?? 400, one?.error ?? { message: 'The task could not be decided' })
        return one.task
      }),
  }
}

export const taskKeys = { all: (pid: string) => ['tasks', pid] as const }

