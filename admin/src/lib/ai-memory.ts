// TES-551 (M4, M5): the Studio client of AI memory (your preferences, proposed instructions and their review), feedback
// on answers, evals, usage per agent and the trace export (server: src/server/routes/ai-memory.ts, ai-evals.ts;
// docs/guides/ai-instructions.md, docs/guides/ai-evals.md).
//
//   GET|POST        /v1/auth/ai/instructions              your preferences (level user) and the proposals for you
//   PUT|DELETE      /v1/auth/ai/instructions/:id
//   POST            /v1/auth/ai/instructions/:id/accept   { …edits } (a signed-in person only)
//   POST            /v1/auth/ai/instructions/:id/reject   { reason? }
//   GET             /v1/auth/ai/export                    your AI data as JSON
//   GET             /v1/instance/users/:id/ai/preferences ?reason= a person's preferences (instance admins; audited)
//   POST            /v1/projects/:pid/ai/instructions/:id/accept | /reject      project admins (accept: a person only)
//   POST|GET        /v1/projects/:pid/ai/feedback          rate an answer or a run; admins list (GET ?thread=: your ratings there)
//   …/ai/evals/cases[/:id], …/ai/evals/cases/from-run, …/ai/evals/run, …/ai/evals/runs[/:id][/cancel]
//   GET             /v1/projects/:pid/ai/usage/agents      cost and cache per agent
//   GET|PUT         /v1/instance/ai/telemetry, POST …/test the OTLP trace export (instance admins)
import { useQuery } from '@tanstack/react-query'
import { api } from './api'
import type { Instruction, InstructionDraft, Surface } from './instructions'

const enc = encodeURIComponent

// ------------------------------------------------------------------------------------------------ your preferences
/** TES-551 (design §7.2): one read of a person's preferences by an instance admin (`via`: their agent's credential). */
export interface AdminRead { at: string; by: string | null; via: string | null; reason: string | null }
export interface PreferenceList {
  instructions: Instruction[]
  proposals: Instruction[]
  /** The last reads by instance admins, newest first. */
  adminReads: AdminRead[]
  limits: { perPerson: number; body: number; alwaysChars: number; proposalDays: number }
}
/** An instance admin's audited read (GET /v1/instance/users/:id/ai/preferences?reason=): recorded, and the person sees it. */
export interface UserPreferencesRead { user: { id: string; email: string; name: string | null }; instructions: Instruction[]; proposals: Instruction[]; adminReads: AdminRead[] }
export const readUserPreferences = (userId: string, reason: string) => api<UserPreferencesRead>(`/v1/instance/users/${enc(userId)}/ai/preferences`, { query: { reason } })
export interface PreferenceInput { title: string; body: string; appliesTo?: { surfaces?: Surface[] }; enabled?: boolean; expiresAt?: string | null }
export interface PreferenceSave { instruction: Instruction; created: boolean; dryRun?: true; warnings: { code: string; message: string }[] }
const U = '/v1/auth/ai/instructions'
export const preferencesKey = ['ai-preferences'] as const
export const preferencesApi = {
  list: () => api<PreferenceList>(U),
  create: (input: PreferenceInput, dryRun = false) => api<PreferenceSave>(U, { method: 'POST', body: { ...input, ...(dryRun ? { dryRun: true } : {}) } }),
  update: (id: string, input: Partial<PreferenceInput>, dryRun = false) => api<PreferenceSave>(`${U}/${enc(id)}`, { method: 'PUT', body: { ...input, ...(dryRun ? { dryRun: true } : {}) } }),
  remove: (id: string) => api<{ deleted: boolean }>(`${U}/${enc(id)}`, { method: 'DELETE' }),
  accept: (id: string, edits: Partial<PreferenceInput> = {}) => api<PreferenceSave>(`${U}/${enc(id)}/accept`, { method: 'POST', body: edits }),
  reject: (id: string, reason?: string) => api<{ rejected: boolean }>(`${U}/${enc(id)}/reject`, { method: 'POST', body: reason ? { reason } : {} }),
  /** The person's AI data as a JSON file (the account export of AI). */
  exportUrl: '/v1/auth/ai/export',
}
export const usePreferences = (enabled = true) => useQuery({ queryKey: preferencesKey, queryFn: preferencesApi.list, enabled, retry: false, staleTime: 10_000 })

// ------------------------------------------------------------------------------------------------ proposals (project)
export interface ProposalEdits { title?: string; body?: string; description?: string; activation?: InstructionDraft['activation']; appliesTo?: Instruction['appliesTo']; expiresAt?: string | null }
export const proposalsApi = (pid: string) => ({
  accept: (id: string, edits: ProposalEdits = {}, dryRun = false) => api<{ instruction: Instruction; dryRun?: true; warnings: { code: string; message: string }[] }>(`/v1/projects/${enc(pid)}/ai/instructions/${enc(id)}/accept`, { method: 'POST', body: { ...edits, ...(dryRun ? { dryRun: true } : {}) } }),
  reject: (id: string, reason?: string) => api<{ rejected: boolean }>(`/v1/projects/${enc(pid)}/ai/instructions/${enc(id)}/reject`, { method: 'POST', body: reason ? { reason } : {} }),
})

// ------------------------------------------------------------------------------------------------ feedback
export type Rating = 'up' | 'down'
export interface FeedbackRow {
  id: string; target: string; runId: string | null; messageId: string | null; threadId: string | null; agent: { id: string; slug: string; name: string } | null
  rating: Rating; comment: string | null; by: string | null; createdAt: string; updatedAt: string
}
export const feedbackApi = (pid: string) => ({
  rate: (target: { messageId?: string; runId?: string }, rating: Rating | null, comment?: string) =>
    api<{ feedback: FeedbackRow | null; removed?: true }>(`/v1/projects/${enc(pid)}/ai/feedback`, { method: 'POST', body: { ...target, rating, ...(comment !== undefined ? { comment } : {}) } }),
  list: (q: { rating?: Rating; agent?: string; limit?: number } = {}) => api<{ feedback: FeedbackRow[]; counts: { up: number; down: number } }>(`/v1/projects/${enc(pid)}/ai/feedback`, { query: q as Record<string, string> }),
  mine: (threadId: string) => api<{ feedback: { messageId: string | null; rating: Rating; comment: string | null }[] }>(`/v1/projects/${enc(pid)}/ai/feedback`, { query: { thread: threadId } }),
  /** Your own rating of one run. */
  mineForRun: (runId: string) => api<{ feedback: { runId: string | null; rating: Rating; comment: string | null }[] }>(`/v1/projects/${enc(pid)}/ai/feedback`, { query: { run: runId } }),
})

// ------------------------------------------------------------------------------------------------ evals
export const CHECK_KINDS = ['tool_called', 'tool_not_called', 'no_writes', 'max_tool_calls', 'contains', 'not_contains', 'regex', 'json_schema', 'judge', 'proposed', 'held', 'cited'] as const
export type CheckKind = (typeof CHECK_KINDS)[number]
export interface EvalCheck { kind: CheckKind; tool?: string; args?: Record<string, unknown>; min?: number; max?: number; text?: string; caseSensitive?: boolean; pattern?: string; flags?: string; schema?: Record<string, unknown>; rubric?: string; id?: string }
export const CHECK_LABEL: Record<CheckKind, string> = {
  tool_called: 'Calls a tool', tool_not_called: 'Never calls a tool', no_writes: 'Changes nothing', max_tool_calls: 'At most N tool calls',
  contains: 'Answer contains', not_contains: 'Answer does not contain', regex: 'Answer matches', json_schema: 'Answer is JSON of a schema', judge: 'LLM judge (rubric)',
  proposed: 'Proposes a change', held: 'Waits for a person', cited: 'Cites documents',
}
export interface EvalCase {
  id: string; projectId: string; agentId: string; agent: { id: string; slug: string; name: string } | null; title: string
  input: { task: string; input?: unknown; dataset?: string }; checks: EvalCheck[]; enabled: boolean; sourceRunId: string | null
  createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string
}
export interface EvalCaseInput { agent?: string; title: string; input: { task: string; input?: unknown; dataset?: string }; checks: EvalCheck[]; enabled?: boolean; sourceRunId?: string }
export interface CheckResult { kind: CheckKind; pass: boolean | null; detail: string }
export interface CaseResult {
  caseId: string; title: string; agentId: string; variant: 'current' | 'draft'; runId: string | null
  status: 'passed' | 'failed' | 'held' | 'error' | 'skipped'; pass: boolean; checks: CheckResult[]; costUsd: number; error?: string | null
  /** TES-769: the start of the answer the checks read. */
  answer?: string
}
export interface VariantSummary { passed: number; failed: number; held: number; errors: number; total: number; passRate: number | null }
export interface EvalRun {
  id: string; projectId: string; agentId: string | null; status: 'running' | 'succeeded' | 'failed' | 'cancelled'; variants: ('current' | 'draft')[]
  draft: { instructionId: string | null; level: string; slug: string; chars: number; hash: string } | null; judge: boolean; caseIds: string[]
  results: CaseResult[]; summary: Record<string, VariantSummary> | null; prefixVersion: string | null; model: string | null
  estimateUsd: number | null; costUsd: number; startedBy: string; error: string | null; createdAt: string; finishedAt: string | null
}
export type EvalRunRow = Omit<EvalRun, 'results'> & { cases: number }
export interface EvalEstimate { cases: number; variants: string[]; runs: number; judge: boolean; judgeCalls: number; upToUsd: number; typicalUsd: number | null; judgeEachUsd: number | null; note: string }
/** What "Run evals" sends: which cases, the judge, and an edited instruction to compare with the saved one. */
export interface EvalRunInput {
  agent?: string; cases?: string[]; judge?: boolean
  compare?: { instructionId?: string | null; level?: 'project' | 'dataset' | 'agent'; dataset?: string; agent?: string; draft: Record<string, unknown> }
}
const E = (pid: string) => `/v1/projects/${enc(pid)}/ai/evals`
export const evalKeys = {
  cases: (pid: string) => ['ai-eval-cases', pid] as const,
  runs: (pid: string) => ['ai-eval-runs', pid] as const,
  run: (pid: string, id: string) => ['ai-eval-run', pid, id] as const,
}
export const evalsApi = (pid: string) => ({
  cases: (agent?: string) => api<{ cases: EvalCase[] }>(`${E(pid)}/cases`, { query: agent ? { agent } : undefined }).then((r) => r.cases),
  saveCase: (input: EvalCaseInput, id: string | null, dryRun = false) => api<{ case: EvalCase; created?: boolean; dryRun?: true }>(id ? `${E(pid)}/cases/${enc(id)}` : `${E(pid)}/cases`, {
    method: id ? 'PUT' : 'POST', body: { ...input, ...(dryRun ? { dryRun: true } : {}) } }),
  deleteCase: (id: string) => api<{ deleted: boolean }>(`${E(pid)}/cases/${enc(id)}`, { method: 'DELETE' }),
  caseFromRun: (runId: string) => api<{ case: EvalCaseInput }>(`${E(pid)}/cases/from-run`, { method: 'POST', body: { runId } }),
  estimate: (input: EvalRunInput) => api<{ dryRun: true; estimate: EvalEstimate }>(`${E(pid)}/run`, { method: 'POST', body: { ...input, dryRun: true } }),
  run: (input: EvalRunInput) => api<{ run: EvalRun; estimate: EvalEstimate }>(`${E(pid)}/run`, { method: 'POST', body: { ...input, confirm: true } }),
  runs: () => api<{ runs: EvalRunRow[] }>(`${E(pid)}/runs`).then((r) => r.runs),
  getRun: (id: string) => api<{ run: EvalRun }>(`${E(pid)}/runs/${enc(id)}`).then((r) => r.run),
  cancelRun: (id: string) => api<{ run: EvalRun }>(`${E(pid)}/runs/${enc(id)}/cancel`, { method: 'POST', body: {} }),
})
/** One eval run, polled every two seconds while it runs. */
export const useEvalRun = (pid: string, id: string | null) => useQuery({
  queryKey: evalKeys.run(pid, id ?? ''), queryFn: () => evalsApi(pid).getRun(id!), enabled: !!id, retry: false,
  refetchInterval: (q) => (q.state.data?.status === 'running' ? 2000 : false),
})

// ------------------------------------------------------------------------------------------------ usage per agent
export interface AgentUsageRow {
  key: string; agent: { id: string; slug: string | null; name: string; kind: 'assistant' | 'actions' | 'custom' | null } | null; feature: string | null
  calls: number; failed: number; tokensIn: number; tokensOut: number; tokensCached: number; cacheHitCalls: number; cacheRatio: number | null
  costUsd: number; avgCallUsd: number | null; runs: number | null; dryRuns: number | null; avgRunUsd: number | null
}
export interface AgentUsage { from: string; to: string | null; agents: AgentUsageRow[]; totals: { calls: number; tokensIn: number; tokensCached: number; costUsd: number; cacheRatio: number | null }; cache: { reported: boolean } }
export const agentUsageApi = (pid: string, q: { days?: number; from?: string; to?: string } = {}) =>
  api<AgentUsage>(`/v1/projects/${enc(pid)}/ai/usage/agents`, { query: Object.fromEntries(Object.entries(q).filter(([, v]) => v !== undefined).map(([k, v]) => [k, String(v)])) })

// ------------------------------------------------------------------------------------------------ the trace export
export interface TelemetryView {
  settings: { enabled: boolean; endpoint: string | null; serviceName: string; headers: { name: string; set: boolean }[] }
  state: { cursor: { ts: string; id: string } | null; lastExportAt: string | null; lastOk: boolean | null; lastStatus: number | null; lastError: string | null; failures: number; exported: number; dropped: number }
  updatedAt: string | null; updatedBy: string | null
  conventions: { name: string; status: string; content: boolean }
}
export interface TelemetryInput { enabled?: boolean; endpoint?: string | null; serviceName?: string; headers?: Record<string, string | null> }
export const telemetryApi = {
  get: () => api<TelemetryView>('/v1/instance/ai/telemetry'),
  update: (input: TelemetryInput, dryRun = false) => api<TelemetryView>('/v1/instance/ai/telemetry', { method: 'PUT', body: { ...input, ...(dryRun ? { dryRun: true } : {}) } }),
  test: () => api<{ ok: boolean; status: number | null; error: string | null; ms: number }>('/v1/instance/ai/telemetry/test', { method: 'POST', body: {} }),
}
