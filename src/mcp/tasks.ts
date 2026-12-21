// TES-551 (M2 leftover, design §6.6): MCP tasks for start_ai_run, in two shapes: the experimental tasks of protocol
// 2025-11-25 (this header) and the Tasks extension of 2026-07-28 (TES-726, handleModernTasks below). A 2025-11-25 client that
// sends `tools/call` with `params.task` gets a task back at once instead of holding the connection, and polls it:
//
//   tools/call { name: "start_ai_run", arguments, task: { ttl? } }  → { task }             (the run is queued)
//   tasks/get { taskId }                                             → the task            (its status now)
//   tasks/result { taskId }                                          → the tool result     (once the run ended)
//   tasks/list { cursor? }                                           → { tasks, nextCursor? }
//   tasks/cancel { taskId }                                          → the task            (cancel_ai_run)
//
// The task is a thin view over ai_runs: taskId is the run id, so list_ai_runs { id } and GET …/ai/runs/:id work for every
// client either way. Status: queued and running → working; waiting (a held call in Tasks) → input_required;
// succeeded → completed; failed and timed_out → failed; cancelled → cancelled. Only the credential that started a
// run (or a project admin) sees its task; to anyone else it does not exist. tasks/result does not block for long
// over stateless HTTP: it waits up to TASKS.resultWaitMs, then answers task_working (poll tasks/get).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import { can, principalKey } from '../auth/permissions.ts'
import type { Run } from '../ai/runtime/store.ts'
import { RunStore } from '../ai/runtime/store.ts'
import { stopOf } from '../ai/runtime/turn-end.ts' // TES-932
import { moduleEnabled } from '../modules.ts'
import { SepareError, clientError } from '../lib/errors.ts'
import { sleep } from '../lib/sleep.ts'
import type { McpCredential } from './credential.ts'

/** The protocol version that has tasks (experimental). */
export const TASKS_PROTOCOL = '2025-11-25'
/** Tunables (tests change them). */
export const TASKS = { resultWaitMs: 25_000, pollMs: 500, pageSize: 50, pollIntervalMs: 2_000, /** tasks/result calls that wait at once, per credential */ maxWaiting: 4 }
/** tasks/result calls waiting now, per credential. */
const waiting = new Map<string, number>()
/** The meta key that ties a result to its task. */
const RELATED = 'io.modelcontextprotocol/related-task'
/** Tools that may run as a task (tools/list `execution.taskSupport`). */
export const TASK_TOOLS = new Set(['start_ai_run'])

export type TaskStatus = 'working' | 'input_required' | 'completed' | 'failed' | 'cancelled'
interface McpTask { taskId: string; status: TaskStatus; statusMessage?: string; createdAt: string; lastUpdatedAt: string; ttl: number | null; pollInterval: number }

const STATUS: Record<Run['status'], TaskStatus> = { queued: 'working', running: 'working', waiting: 'input_required', succeeded: 'completed', failed: 'failed', timed_out: 'failed', cancelled: 'cancelled' }
const TERMINAL = new Set<TaskStatus>(['completed', 'failed', 'cancelled'])

/** A run as an MCP task. */
export function taskOf(r: Run): McpTask {
  const status = STATUS[r.status]
  const message = r.status === 'waiting' && r.waiting ? `Waits for a person: the call is in the Inbox (aicall:${r.waiting.id})`
    : r.status === 'queued' ? 'Queued' : r.status === 'running' ? `Working (${r.steps} steps so far)` : r.error ? `${r.error.code}: ${r.error.message}` : undefined
  return { taskId: r.id, status, ...(message ? { statusMessage: message } : {}), createdAt: r.createdAt, lastUpdatedAt: r.updatedAt, ttl: null, pollInterval: TASKS.pollIntervalMs }
}

/** The tool result of a finished run (tasks/result): the run with its report, as list_ai_runs { id } shows it. */
function resultOf(r: Run) {
  const failed = r.status !== 'succeeded'
  const body = { run: { id: r.id, status: r.status, result: r.result, error: r.error, stopped: stopOf(r), costUsd: r.costUsd, writes: r.writes, finishedAt: r.finishedAt } }
  return { content: [{ type: 'text', text: JSON.stringify(body) }], structuredContent: body, isError: failed, _meta: { [RELATED]: { taskId: r.id } } }
}

/** The run behind a task id, when this credential may read it (its starter, or a project admin), with the access. */
function readable(app: App, cred: McpCredential, runs: RunStore, id: unknown): { run: Run; access: Access } | null {
  if (typeof id !== 'string' || !/^run_[A-Za-z0-9]+$/.test(id)) return null
  const run = runs.get(id)
  if (!run || !run.background || !cred.projects().some((p) => p.id === run.projectId) || !moduleEnabled(app, 'agents', run.projectId)) return null
  const access = cred.access(run.projectId)
  if (!access || !can(access, 'content:read')) return null
  return principalKey(access.principal) === run.starter || can(access, 'admin') ? { run, access } : null
}

type Reply = { result: unknown } | { error: { code: number; message: string; data?: unknown } }
const notFound = (id: unknown): Reply => ({ error: { code: -32602, message: `Unknown task ${String(id)}`, data: { code: 'ai_run_not_found', hint: 'tasks/list shows the tasks of this credential; list_ai_runs { id } reads a run' } } })

/** tasks/get, tasks/result, tasks/list and tasks/cancel. */
export async function handleTasks(app: App, cred: McpCredential, method: string, params: Record<string, unknown> | undefined): Promise<Reply> {
  const runs = new RunStore(app.admin.db)
  const p = params ?? {}
  if (method === 'tasks/get') {
    const r = readable(app, cred, runs, p.taskId)
    return r ? { result: taskOf(r.run) } : notFound(p.taskId)
  }
  if (method === 'tasks/result') {
    let r = readable(app, cred, runs, p.taskId)
    if (!r) return notFound(p.taskId)
    // TES-551 (security review): a held request is a resource; at most TASKS.maxWaiting per credential wait at once.
    if (!TERMINAL.has(STATUS[r.run.status]) && TASKS.resultWaitMs > 0) {
      const key = `${cred.kind}:${cred.id}`
      if ((waiting.get(key) ?? 0) >= TASKS.maxWaiting) {
        return { error: { code: -32603, message: `Too many tasks/result calls of this credential wait at once (at most ${TASKS.maxWaiting})`, data: { code: 'too_many_connections', limit: TASKS.maxWaiting, hint: 'Poll tasks/get instead, and call tasks/result once the task ended' } } }
      }
      waiting.set(key, (waiting.get(key) ?? 0) + 1)
      try {
        const until = Date.now() + TASKS.resultWaitMs
        while (!TERMINAL.has(STATUS[r.run.status]) && Date.now() < until) {
          await sleep(TASKS.pollMs)
          r = readable(app, cred, runs, p.taskId)
          if (!r) return notFound(p.taskId)
        }
      } finally {
        const n = (waiting.get(key) ?? 1) - 1
        if (n > 0) waiting.set(key, n); else waiting.delete(key)
      }
    }
    if (!TERMINAL.has(STATUS[r.run.status])) {
      return { error: { code: -32603, message: `Task ${r.run.id} is still ${STATUS[r.run.status] === 'input_required' ? 'waiting for a person' : 'working'}`,
        data: { code: 'task_working', task: taskOf(r.run), hint: 'Poll tasks/get until its status is completed, failed or cancelled, then call tasks/result again' } } }
    }
    return { result: resultOf(r.run) }
  }
  if (method === 'tasks/list') {
    const offset = p.cursor === undefined ? 0 : Number(Buffer.from(String(p.cursor), 'base64url').toString())
    if (!Number.isInteger(offset) || offset < 0) return { error: { code: -32602, message: 'Invalid cursor' } }
    const mine: Run[] = []
    for (const project of cred.projects()) {
      const access = cred.access(project.id)
      if (!access || !can(access, 'content:read') || !moduleEnabled(app, 'agents', project.id)) continue
      const key = principalKey(access.principal)
      mine.push(...runs.list(project.id, { background: true, limit: 500, ...(can(access, 'admin') ? {} : { starter: key ?? '-' }) }))
    }
    mine.sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    const page = mine.slice(offset, offset + TASKS.pageSize)
    return { result: { tasks: page.map(taskOf), ...(offset + TASKS.pageSize < mine.length ? { nextCursor: Buffer.from(String(offset + TASKS.pageSize)).toString('base64url') } : {}) } }
  }
  if (method === 'tasks/cancel') {
    const r = readable(app, cred, runs, p.taskId)
    if (!r) return notFound(p.taskId)
    if (TERMINAL.has(STATUS[r.run.status])) return { error: { code: -32602, message: `Task ${r.run.id} already ended (${STATUS[r.run.status]})`, data: { code: 'ai_run_finished', task: taskOf(r.run) } } }
    try {
      const { agentRunner } = await import('../ai/runtime/runner.ts')
      return { result: taskOf(agentRunner(app).cancel(r.access, r.run.id)) }
    } catch (e) {
      const ce = e instanceof SepareError ? e : clientError(e, 'MCP tasks/cancel')
      return { error: { code: -32603, message: ce.message, data: { code: ce.code, ...(ce.hint ? { hint: ce.hint } : {}) } } }
    }
  }
  return { error: { code: -32601, message: `Method not found: ${method}` } }
}

// ------------------------------------------------------------------------------------------------ TES-726: 2026-07-28
// The Tasks extension (io.modelcontextprotocol/tasks, ext-tasks schema 2026-07-28). The server decides: a tools/call
// of start_ai_run from a client that declares the extension answers a task handle (resultType "task"); without it,
// the tool's own result (the run, for list_ai_runs). The client polls tasks/get, whose completed task carries the tool
// result; tasks/update and tasks/cancel acknowledge with an empty result. There is no tasks/result and no tasks/list.
//
// Status: queued, running and waiting → working (a run that waits for a person's decision in Tasks needs nothing from
// the client, so it is never input_required here; statusMessage says what it waits for); succeeded, failed and
// timed_out → completed, with the run as a tool result (isError for a failed run: the extension keeps `failed` for
// JSON-RPC errors); cancelled → cancelled.

const MODERN_STATUS: Record<Run['status'], TaskStatus> = { queued: 'working', running: 'working', waiting: 'working', succeeded: 'completed', failed: 'completed', timed_out: 'completed', cancelled: 'cancelled' }

/** A run as a Task of the extension. */
export function modernTask(r: Run) {
  const legacy = taskOf(r)
  return { taskId: r.id, status: MODERN_STATUS[r.status], ...(legacy.statusMessage ? { statusMessage: legacy.statusMessage } : {}), createdAt: r.createdAt, lastUpdatedAt: r.updatedAt, ttlMs: null, pollIntervalMs: TASKS.pollIntervalMs }
}
/** tasks/get: the task with the tool result once the run ended. */
function detailedTask(r: Run) {
  const t = modernTask(r)
  if (t.status !== 'completed') return t
  const { _meta: _, ...result } = resultOf(r)
  return { ...t, result: { resultType: 'complete', ...result } }
}

/** tasks/get, tasks/update and tasks/cancel of 2026-07-28 (the caller checked that the client declares the extension). */
export async function handleModernTasks(app: App, cred: McpCredential, method: string, params: Record<string, unknown> | undefined): Promise<Reply> {
  const runs = new RunStore(app.admin.db)
  const p = params ?? {}
  const r = readable(app, cred, runs, p.taskId)
  // Another credential's task, a purged one and a made-up id look the same: -32602.
  if (!r) return { error: { code: -32602, message: `Unknown task ${String(p.taskId)}`, data: { code: 'ai_run_not_found', hint: 'Use the taskId a tools/call returned to this credential; list_ai_runs lists the runs' } } }
  if (method === 'tasks/get') return { result: detailedTask(r.run) }
  if (method === 'tasks/update') {
    // A run never asks the client for input, so there is nothing to apply: unknown keys are ignored, as the extension says.
    if (p.inputResponses === null || typeof p.inputResponses !== 'object' || Array.isArray(p.inputResponses)) return { error: { code: -32602, message: 'tasks/update needs "inputResponses" (an object)' } }
    return { result: {} }
  }
  if (method === 'tasks/cancel') {
    // Cooperative: a task that already ended stays as it ended, and the acknowledgement is the same.
    if (MODERN_STATUS[r.run.status] !== 'working') return { result: {} }
    try {
      const { agentRunner } = await import('../ai/runtime/runner.ts')
      agentRunner(app).cancel(r.access, r.run.id)
      return { result: {} }
    } catch (e) {
      const ce = e instanceof SepareError ? e : clientError(e, 'MCP tasks/cancel')
      return { error: { code: -32603, message: ce.message, data: { code: ce.code, ...(ce.hint ? { hint: ce.hint } : {}) } } }
    }
  }
  return { error: { code: -32601, message: `Method not found: ${method}` } }
}
