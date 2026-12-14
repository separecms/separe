// 0.17 (WS-C): the Tasks queue (GET/POST /v1/projects/:pid/tasks…): agent drafts to review, agent tool calls waiting
// for approval, automation approval steps and (TES-528) failed single-document schedules. Ids: review:<dataset>:<documentId>,
// call:<id>, step:<id>, schedule:<id>. TES-551 (M2): held calls of AI agent runs (ai_call, aicall:<id>) and their
// proposals (ai_proposal, aiprop:<id>), the agents module. TES-771: proposed instructions and preferences (ai_instruction,
// aiinstr:<id>); a decision takes fields (some of a proposal's fields), values (edited values) and learn (a rejection's
// reason offered as a proposed instruction).
import { useQuery } from '@tanstack/react-query'
import { api, ApiError } from './api'

export type TaskKind = 'draft_review' | 'tool_call' | 'automation_step' | 'schedule_failed' | 'ai_call' | 'ai_proposal' | 'ai_instruction'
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
}
export interface TaskApproval {
  need: number; by: { id: string; name: string; at: string }[]; rules: string[]; approvers: string | null; mayApprove: boolean
  reason?: 'not_a_person' | 'not_an_approver' | 'already_approved'
}
export interface TaskList { tasks: Task[]; open: number }
export interface TaskQuery { status?: 'open' | 'closed' | 'all'; kind?: TaskKind[]; dataset?: string; documentId?: string; mine?: boolean; limit?: number
  /** TES-779: the search and the filters of Tasks › All (the route's own names). */
  q?: string; type?: string[]; requestedBy?: string[]; olderThanDays?: number; sort?: 'time' | 'kind' | 'status' | 'title'; order?: 'asc' | 'desc' }
// 0.121: the Studio's lists show each task's whole record (the approval preview, a proposal's view): full=1.
export type Decision = 'approve' | 'reject' | 'cancel'
/** What goes with a decision: a comment (a rejection's reason), a step's input, and (TES-771) a proposal's kept fields and edited values, learn. */
export interface DecideExtra { comment?: string; input?: unknown; fields?: string[]; values?: Record<string, unknown>; learn?: boolean }
export interface DecideResult { id: string; ok: boolean; task?: Task; /** TES-796: a dry run's answer: what the decision would do. */ outcome?: string; error?: { status?: number; code?: string; message: string; hint?: string; details?: unknown } }

const enc = encodeURIComponent
export function tasksApi(pid: string) {
  const base = `/v1/projects/${enc(pid)}/tasks`
  return {
    list: (q: TaskQuery = {}) => api<TaskList>(base, { query: { status: q.status, kind: q.kind?.join(','), dataset: q.dataset, documentId: q.documentId, mine: q.mine ? 1 : undefined, pageSize: q.limit, full: 1,
      q: q.q || undefined, type: q.type?.join(',') || undefined, requestedBy: q.requestedBy?.join(',') || undefined, olderThanDays: q.olderThanDays, sort: q.sort, order: q.order } }),
    get: (id: string) => api<{ task: Task }>(`${base}/${enc(id)}`).then((r) => r.task),
    /** TES-796: several tasks with one decision, each on its own; `dryRun` decides nothing and says what each would do. */
    decideMany: (ids: string[], decision: Decision, extra: DecideExtra & { dryRun?: boolean } = {}) =>
      api<{ results: DecideResult[]; ok: number; failed: number }>(`${base}/decide`, { method: 'POST', body: { ids, decision, ...extra } }),
    /** One task through the same route (TES-517: there is one decide route); a refused decision throws like a failed request. */
    decide: (id: string, decision: Decision, extra: DecideExtra = {}) =>
      api<{ results: DecideResult[] }>(`${base}/decide`, { method: 'POST', body: { ids: [id], decision, ...extra } }).then((r) => {
        const one = r.results[0]
        if (!one?.ok || !one.task) throw new ApiError(one?.error?.status ?? 400, one?.error ?? { message: 'The task could not be decided' })
        return one.task
      }),
  }
}

export const taskKeys = { all: (pid: string) => ['tasks', pid] as const, count: (pid: string) => ['tasks', pid, 'count'] as const }

/**
 * The Tasks badge: the open tasks that wait for the caller, every 60 s and on focus. TES-771: the Inbox's own count
 * (GET …/inbox/counts, the same list as Needs you), so the badge and the Inbox agree: a task the person already approved,
 * or one an approval rule keeps for other people, is not counted.
 */
export const useOpenTaskCount = (pid: string, enabled = true) =>
  useQuery({
    queryKey: taskKeys.count(pid), enabled, refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false,
    queryFn: () => api<{ tasks: number }>(`/v1/projects/${enc(pid)}/inbox/counts`).then((r) => r.tasks).catch(() => 0),
  })
