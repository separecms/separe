// 0.37 (TES-374): AI governance in the Studio: project AI settings, the AI log (calls with their bodies), usage totals and
// the assistant's conversations (audit). Server: src/ai/*.ts, src/server/routes/project-ai.ts (G1) and
// src/server/routes/assistant.ts (A1). The instance views (Server admin › AI) and the project views (Settings › AI) share the
// components; an AiScope says which routes they read.
import { useQuery } from '@tanstack/react-query'
import { api, ApiError } from './api'
import { formatDate } from './time'
import type { ConnectionChoice, ConnectionSource, LlmTestResult } from './ai'
import type { SentLocation } from './assistant-context'

// ------------------------------------------------------------------------------------------------ settings
/** 0.38 (TES-383): one model of a project's own set: a connection of Server admin › AI and any model it serves. */
export interface ProjectAiModel { provider: string; model: string; vision: boolean | null; visionDetected?: boolean | null; priceInput: number | null; priceOutput: number | null }
export type BudgetPeriod = 'day' | 'week' | 'month'
/** 0.38 (TES-383): a spend limit per period (UTC); a limit of 0 is unlimited. */
export interface AiBudget { limitUsd: number; period: BudgetPeriod }
/** The budget's current period: spend, limit (null = unlimited) and when it resets. */
export interface BudgetState { period: BudgetPeriod; start: string; resetsAt: string; spentUsd: number; calls: number; limitUsd: number | null; remainingUsd: number | null; over: boolean; /** TES-864: whose money it is. */ paidBy?: 'organization' | 'instance' }

export interface ProjectAiSettings {
  enabled: boolean
  models: ProjectAiModel[] | null
  /** TES-864: whose connection the project uses. Project admin. */
  connection?: ConnectionChoice
  budget: AiBudget | null
  roles: string[]
  knowledge: { sources: { dataset: string; types?: string[] }[] }
  logRetentionDays: number
  /** TES-457, TES-549: media of private datasets may be sent to the AI provider (transcripts, AI tags). Project admin. */
  privateMedia?: boolean
  /** TES-773: what happens to an agent's suggested edit, per document type and field. Project admin. */
  suggestions?: SuggestionRule[]
}
export type SuggestionMode = 'show' | 'hide' | 'apply'
/** TES-844: `agent`: the custom agent it covers (its slug), or "*" for every custom agent. The assistant is never covered. */
export interface SuggestionRule { type: string; field: string; mode: SuggestionMode; agent?: string }
export const SUGGESTION_MODE_LABEL: Record<SuggestionMode, string> = { show: 'Show as a proposal', hide: 'Hide', apply: 'Apply to the draft' }
export const INSTANCE_AI_FIELDS = ['enabled', 'models', 'budget', 'logRetentionDays'] as const
export const MAX_PROJECT_MODELS = 10

/** One model of Server admin › AI, as "<connection id>/<model>". */
export interface InstanceModelKey { key: string; providerId: string; provider: string | null; model: string | null; vision: boolean | null; role: 'main' | 'fallback' }
export interface EffectiveModel { key: string | null; providerId: string | null; provider: string | null; model: string | null; vision: boolean | null; visionSource?: 'manual' | 'provider' | 'unknown'; role?: 'main' | 'fallback'; missing: boolean }
/** A connection (provider) of Server admin › AI that a project's models may name. */
export interface AiConnection { id: string; kind: string; label: string; reportsCost: boolean; vision: 'all' | 'listed' | 'manual' | null }

/** GET /v1/projects/:pid/ai */
export interface ProjectAiView {
  settings: ProjectAiSettings
  effective: {
    available: boolean; canUse: boolean; reason: string | null; message: string | null; hint: string | null
    canConfigure: boolean; canConfigureInstance: boolean; isInstanceAdmin: boolean
    source: ConnectionSource; models: EffectiveModel[]
    /** TES-864 (project admins): the project's organization and whether it has a connection. */
    organization?: { id: string; name: string; available: boolean; model: string | null; provider: string | null; working: boolean } | null
    instanceModels?: InstanceModelKey[]; connections?: AiConnection[]
  }
  usage: BudgetState
  changed?: string[]
}

/** One row of GET /v1/instance/ai/projects */
export interface InstanceAiProject {
  id: string; name: string; organizationId: string | null; archived: boolean
  enabled: boolean; models: ProjectAiModel[] | null; source?: ConnectionSource; budget: AiBudget | null; logRetentionDays: number; roles: string[]
  assistant: { enabled: boolean; name: string }; knowledge: number
  spend: BudgetState
}
export interface InstanceAiProjects { models: InstanceModelKey[]; connections: AiConnection[]; projects: InstanceAiProject[] }

export const aiKeys = {
  all: ['ai-gov'] as const,
  project: (pid: string) => ['ai-gov', 'project', pid] as const,
  projects: ['ai-gov', 'instance-projects'] as const,
  scope: (s: AiScope) => ['ai-gov', s.kind === 'instance' ? 'instance' : s.pid] as const,
}

export const projectAiApi = {
  get: (pid: string) => api<ProjectAiView>(`/v1/projects/${pid}/ai`),
  put: (pid: string, patch: Partial<Record<keyof ProjectAiSettings, unknown>>, dryRun = false) =>
    api<ProjectAiView & { changed: string[]; dryRun?: boolean }>(`/v1/projects/${pid}/ai`, { method: 'PATCH', body: { ...patch, ...(dryRun ? { dryRun: true } : {}) } }),
  projects: () => api<InstanceAiProjects>('/v1/instance/ai/projects'),
  /** 0.38: one tiny call per model of the saved set, or of a draft (instance admins). */
  test: (pid: string, models?: ProjectAiModel[] | null) => api<LlmTestResult & { source: ConnectionSource }>(`/v1/projects/${pid}/ai/test`, { method: 'POST', body: models === undefined ? {} : { models } }),
}
export const useProjectAi = (pid: string, enabled = true) => useQuery({ queryKey: aiKeys.project(pid), queryFn: () => projectAiApi.get(pid), enabled, staleTime: 15_000 })
export const useInstanceAiProjects = () => useQuery({ queryKey: aiKeys.projects, queryFn: projectAiApi.projects, staleTime: 10_000 })

// ------------------------------------------------------------------------------------------------ the AI log
export type AiCallStatus = 'ok' | 'error' | 'refused' | 'budget'
export interface AiCall {
  id: string; ts: string; projectId: string; organizationId: string | null; dataset: string | null
  principal: { kind: string; id: string | null; label: string | null; userId: string | null }
  feature: string; plugin: string | null; conversationId: string | null; messageId: string | null; automationRunId: string | null
  /** TES-551: the agent, the run and the run's step that made the call (the assistant's turns are runs too). */
  agentId?: string | null; runId?: string | null; stepSeq?: number | null
  provider: string | null; connectionId: string | null; modelRequested: string | null; modelAnswered: string | null; fallback: boolean
  tokens: { input: number; output: number; cached: number }; costUsd: number | null; latencyMs: number | null
  status: AiCallStatus; errorCode: string | null; errorMessage: string | null; requestId: string | null
  details: Record<string, unknown> | null; hasBody: boolean
}
export interface AiCallPage { calls: AiCall[]; total: number; page: number; pageSize: number; pages: number; sort?: AiCallSort; order?: 'asc' | 'desc' }
export interface AiCallDetail { call: AiCall; body: { body: unknown; bytes: number; truncated: boolean } | null }
/** Sort keys of the call list (the server's AI_CALL_SORTS). */
export type AiCallSort = 'time' | 'cost' | 'latency' | 'tokens'
/** The query of the log, facet and usage routes: the period and the filters of the one filter grammar (components/ai/filters.tsx). */
export type AiQuery = Record<string, string | number | undefined>
/** One suggested value of a dimension (GET …/ai/calls/facets). */
export interface AiFacetValue { value: string; label: string | null; count: number; kind?: string | null }

export interface AiTotals { calls: number; tokensIn: number; tokensOut: number; tokensCached: number; costUsd: number; errors: number; refused: number; avgLatencyMs: number | null }
export interface AiUsage {
  from: string | null; to: string | null; days: number | null
  /** ?compare=previous: the totals of the period of the same length before, under the same filters. */
  previous?: { from: string; to: string; label: string; total: AiTotals }
  /** Project usage: the budget's current period. */
  budget?: BudgetState
  total: AiTotals
  byDay: (AiTotals & { day: string })[]
  /** A period of 72 hours or less: the totals per hour (`hour` is the hour's start, ISO). */
  byHour?: (AiTotals & { hour: string })[]
  byModel: (AiTotals & { model: string | null })[]
  byFeature: (AiTotals & { feature: string })[]
  byUser: (AiTotals & { id: string | null; kind: string | null; label: string | null })[]
  byConversation: (AiTotals & { conversationId: string; label: string | null; first: string; last: string })[]
  byProject?: (AiTotals & { projectId: string; name: string | null })[]
  /** TES-551 (M3): cached ÷ input tokens of the period (null without input tokens). */
  cacheHitRatio?: number | null
  /** TES-551 (M3): usage per AI agent with its cache-hit ratio and the prefix versions of the period, newest first. */
  byAgent?: AiAgentUsage[]
}
export interface AiPrefixVersion { prefixVersion: string; calls: number; tokensIn: number; tokensCached: number; first: string; last: string; cacheHitRatio: number | null }
export interface AiAgentUsage extends AiTotals { agentId: string; slug: string | null; name: string | null; kind: string | null; cacheHitRatio: number | null; prefixVersions: AiPrefixVersion[] }
/** A ratio as a whole percentage ("–" when unknown). */
export const fmtRatio = (r: number | null | undefined) => (r === null || r === undefined ? '–' : `${Math.round(r * 100)}%`)

/** Which log the components read: every project (Server admin › AI) or one (Settings › AI). */
export type AiScope = { kind: 'instance' } | { kind: 'project'; pid: string; dataset: string }

const base = (s: AiScope) => (s.kind === 'instance' ? '/v1/instance/ai' : `/v1/projects/${s.pid}/ai`)
const clean = (f: Record<string, unknown>) => Object.fromEntries(Object.entries(f).filter(([, v]) => v !== undefined && v !== null && v !== ''))

export const aiLogApi = (s: AiScope) => ({
  calls: (q: AiQuery, page: { page: number; pageSize: number; sort?: string; order?: 'asc' | 'desc' }) => api<AiCallPage>(`${base(s)}/calls`, { query: clean({ ...q, ...page }) }),
  call: (id: string) => api<AiCallDetail>(`${base(s)}/calls/${encodeURIComponent(id)}`),
  usage: (q: AiQuery) => api<AiUsage>(`${base(s)}/usage`, { query: clean(q) }),
  /** The values of some dimensions with their calls under the other filters (the filter bar's suggestions and labels). */
  facets: (q: AiQuery, dims: string[], limit = 50) => api<{ facets: Record<string, AiFacetValue[]>; total: number }>(`${base(s)}/calls/facets`, { query: clean({ ...q, dim: dims.join(','), limit }) }),
})

// ------------------------------------------------------------------------------------------------ conversations (A1)
export interface ConversationUser { id: string; email: string; name: string }
export interface ConversationRow {
  id: string; projectId: string; projectName?: string; dataset: string; title: string; documentId: string | null
  messageCount: number; model: string | null; inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number
  createdAt: string; updatedAt: string; user?: ConversationUser
  /** 0.43 (TES-378): the summary of the oldest turns (its text only when one conversation is read). */
  summary?: { throughSeq: number; at: string; text?: string } | null
}
/** 2026-11-24: `held` is a call the assistant held for the person's click (its outcome; src/ai/assistant/store.ts). */
export interface ConversationStep { id: string; tool: string; title?: string; args: string; status: 'running' | 'ok' | 'error' | 'held'; summary?: string; held?: { approvalId: string; status: string; result?: string }
  /** TES-770: the step card (what it worked on, read-only, time, input and output). */
  target?: string; read?: boolean; ms?: number; input?: string; output?: string }
export interface ConversationProposal {
  id: string; documentId: string; dataset: string; type: string; typeTitle?: string; title: string; created: boolean
  changes: { path: string; label: string; before: unknown; after: unknown }[]
  summary: string; valid: boolean; errors: number; status: 'pending' | 'applied' | 'discarded' | 'expired'; /** TES-931 */ replacedBy?: string
}
export interface ConversationMessage {
  id: string; conversationId: string; seq: number; role: 'user' | 'assistant'; content: string
  steps: ConversationStep[]; proposals: ConversationProposal[]; citations: { id: string; dataset: string; type: string; title: string; path: string }[]
  inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number
  callIds: string[]; model: string | null; error: { code: string; message: string; hint?: string } | null; createdAt: string
  /** 0.43 (TES-378): the turn summarized or dropped the oldest turns to fit the context budget. */
  context?: { kind: 'summarized' | 'dropped' | 'cleared'; turns: number; throughSeq?: number; error?: string; cleared?: number } | null
  /** TES-776: where the person was in the Studio when they asked (their messages), with the open document. */
  /** TES-770: path and screen are left out when the person removed the screen from the context. */
  location?: (SentLocation & { documentId?: string }) | null
}
export interface ConversationDetail { conversation: ConversationRow; readOnly: boolean; messages: ConversationMessage[] }
export interface ConversationFilters { project?: string; user?: string; model?: string; from?: string; to?: string; q?: string }

export interface ConversationPage { conversations: ConversationRow[]; page: number; pageSize: number; total: number; pages: number; sort: string; order: 'asc' | 'desc' }

export const conversationsApi = (s: AiScope) => ({
  /** TES-539: one page, `sort` updated (default) | created | messages | tokens | cost. */
  list: (f: ConversationFilters, page: { page: number; pageSize: number; sort?: string; order?: 'asc' | 'desc' }) => s.kind === 'instance'
    ? api<ConversationPage>('/v1/instance/ai/conversations', { query: { ...clean(f as Record<string, unknown>), ...page } })
    : api<ConversationPage>(`/p/${s.pid}/v1/ai/assistant/conversations`, { query: { all: 1, ...clean({ ...f, project: undefined } as Record<string, unknown>), ...page } }),
  get: (id: string) => s.kind === 'instance'
    ? api<ConversationDetail>(`/v1/instance/ai/conversations/${encodeURIComponent(id)}`)
    : api<ConversationDetail>(`/p/${s.pid}/v1/ai/assistant/conversations/${encodeURIComponent(id)}`),
})

// TES-551 (W-G2): instructions, the prompt preview, the agents and the runs have their own client: lib/instructions.ts.

/** Is a route there at all? A 404 or 405 means the server does not have the feature yet (A1 not merged). */
export const isMissingRoute = (e: unknown) => e instanceof ApiError && (e.status === 405 || (e.status === 404 && /^No route for /.test(e.message)))

// ------------------------------------------------------------------------------------------------ labels and formats
export const FEATURE_LABEL: Record<string, string> = { action: 'AI action', assistant: 'Assistant', translate: 'Translation', automation: 'Automation', plugin: 'Plugin', saved_action: 'Saved AI action', eval: 'AI eval judge', digest: 'Digest summary' }
const ACRONYMS: Record<string, string> = { ai: 'AI', seo: 'SEO', og: 'OG', geo: 'GEO', llm: 'LLM', api: 'API' }
/** Plugins whose Studio name is not their package name in words (TES-532: the GEO plugin is "AI visibility"). */
const PLUGIN_NAMES: Record<string, string> = { geo: 'AI visibility' }
/** A plugin name as words: "ai-assets" → "AI assets" (TES-517: the AI log and usage name plugins readably). */
export const pluginWords = (name: string) => PLUGIN_NAMES[name] ?? name.split(/[-_]/).filter(Boolean).map((w, i) => ACRONYMS[w] ?? (i === 0 ? w.charAt(0).toUpperCase() + w.slice(1) : w)).join(' ')
export const featureLabel = (f: string) => (f.startsWith('plugin:') ? `Plugin · ${pluginWords(f.slice(7))}` : FEATURE_LABEL[f] ?? f)
export const FEATURES = ['action', 'saved_action', 'assistant', 'translate', 'automation', 'digest', 'plugin'] as const
export const STATUS_LABEL: Record<AiCallStatus, string> = { ok: 'OK', error: 'Error', refused: 'Refused', budget: 'Over budget' }
export const REASON_LABEL: Record<string, string> = {
  llm_not_configured: 'No model is set up', ai_disabled: 'Not allowed to use the server\'s models', ai_forbidden: 'Your role cannot use AI', ai_budget_exceeded: 'The AI budget is spent',
}

// ------------------------------------------------------------------------------------------------ budgets
export const PERIOD_LABEL: Record<BudgetPeriod, string> = { day: 'Day', week: 'Week', month: 'Month' }
export const PERIOD_NOUN: Record<BudgetPeriod, string> = { day: 'today', week: 'this week', month: 'this month' }
export const PERIOD_RESET: Record<BudgetPeriod, string> = { day: 'Resets every day at 00:00 UTC', week: 'Resets every Monday at 00:00 UTC', month: 'Resets on the 1st of every month at 00:00 UTC' }

/** "in 5 h", "in 3 days", "in 40 min" until an ISO time. */
export function untilText(iso: string, now = Date.now()): string {
  const ms = Math.max(0, Date.parse(iso) - now)
  const min = Math.round(ms / 60_000)
  if (min < 60) return `in ${Math.max(1, min)} min`
  const hours = Math.round(ms / 3_600_000)
  if (hours < 48) return `in ${hours} h`
  return `in ${Math.round(ms / 86_400_000)} days`
}
/** The reset moment in the Studio's format and the browser's zone, e.g. "Mon, Nov 23, 1:00 AM". */
export const resetAtText = (iso: string) => formatDate(iso, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })

/** US dollars: cents for amounts from 1, more digits below (AI calls cost fractions of a cent). */
export function fmtUsd(v: number | null | undefined): string {
  if (v == null) return '–'
  if (v === 0) return '$0'
  const a = Math.abs(v)
  if (a >= 1) return `$${v.toLocaleString('en', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`
  if (a >= 0.01) return `$${v.toFixed(3).replace(/0$/, '')}`
  return `$${v.toPrecision(2).replace(/^0\.0*$/, '0')}`
}
/** A model's price per million tokens, for lists: at most two decimals ("$0.04", "$1.50", "$10"), "free" for 0. */
export function fmtPricePerM(v: number | null | undefined): string {
  if (v == null) return '?'
  if (v === 0) return 'free'
  if (v < 0.01) return '<$0.01'
  return Number.isInteger(v) ? `$${v}` : `$${v.toFixed(2)}`
}
/** "$2 in · $10 out" (USD per million tokens), or null when the catalog has no price. */
export const fmtModelPrice = (i: number | null | undefined, o: number | null | undefined) => (i == null && o == null ? null : `${fmtPricePerM(i)} in · ${fmtPricePerM(o)} out`)
/** 12,345 → "12.3k"; small counts exact. */
export const fmtTokens = (n: number | null | undefined) => (n == null ? '–' : n >= 10_000 ? `${(n / 1000).toFixed(n >= 100_000 ? 0 : 1).replace(/\.0$/, '')}k` : n.toLocaleString('en'))

/** The built-in project roles in the order the Studio shows them. */
export const BUILTIN_ROLE_INFO: { id: string; label: string; desc: string }[] = [
  { id: 'owner', label: 'Owner', desc: 'Everything, including the project itself' },
  { id: 'admin', label: 'Admin', desc: 'Settings, members, tokens and content' },
  { id: 'developer', label: 'Developer', desc: 'Schema, modules and content' },
  { id: 'editor', label: 'Editor', desc: 'Writes and publishes content' },
  { id: 'contributor', label: 'Contributor', desc: 'Writes drafts, never publishes' },
  { id: 'viewer', label: 'Viewer', desc: 'Reads content' },
]
