// TES-551 (M2): the Studio client of custom AI agents, background runs and the kill switches (the agents module;
// server: src/server/routes/ai-agents.ts). The built-in agents (assistant, actions)
// keep their small client in lib/instructions.ts (agentsApi); this one has the full shapes:
//   agents   GET|POST /v1/projects/:pid/ai/agents, GET|PUT|DELETE …/:id (PUT { enabled } is the switch; dryRun on writes)
//   runs     GET|POST /v1/projects/:pid/ai/runs, GET …/:id, POST …/:id/cancel|pause|resume|take-over, POST …/:id/revert { dryRun, confirm }
//   events   GET /v1/projects/:pid/ai/runs/:id/events (SSE: welcome, step, run, end; TES-551 M3: the pages stop polling)
//   pause    GET|PUT /v1/instance/ai/agents/pause, /v1/organizations/:oid/ai/agents/pause, /v1/projects/:pid/ai/agents/pause
//   templates (TES-551 M6) GET|POST /v1/organizations/:oid/ai/agent-templates, GET|PUT|DELETE …/:id; GET /v1/projects/:pid/ai/agent-templates,
//            POST /v1/projects/:pid/ai/agents/from-template, POST …/agents/:id/update-from-template
import type { GoalMatch, GoalRule } from '../../../src/ai/goals/rules.ts' // TES-935: types only
import type { CallPreview } from './agent'
import { useEffect, useRef } from 'react'
import { useQuery } from '@tanstack/react-query'
import { api, studioHeaders } from './api'
import { sseFrames } from './sse'
import type { BudgetPeriod } from './ai-governance'

export type AgentKind = 'assistant' | 'actions' | 'custom'
export type Autonomy = 'suggest' | 'approve' | 'auto'
export type AgentRole = 'viewer' | 'contributor' | 'editor'
export interface AgentLimits { maxSteps: number; maxToolCalls: number; maxOutputTokens: number; maxRunMinutes: number; maxWritesPerRun: number; runsPerDay: number; maxRunUsd: number; /** TES-551 (M6): delegations per run, 0 to 3 */ maxDelegations: number }
export interface AgentTools { toolsets: string[]; allow?: string[]; deny?: string[] }
export interface AgentScope { datasets?: string[]; types?: { read?: string[]; write?: string[] }; /** TES-583 */ writeScope?: import('./types').WriteScope | null }
export interface AgentSpend { period: BudgetPeriod; start: string; resetsAt: string; spentUsd: number; reservedUsd: number; runs: number; limitUsd: number | null; remainingUsd: number | null }
export interface AgentView {
  id: string; slug: string; name: string; description: string; icon: string | null; kind: AgentKind; builtin: boolean; enabled: boolean
  identity: 'delegated' | 'own'; tools: AgentTools; scope: AgentScope; models: unknown[] | null; autonomy: Autonomy; requireApproval: string[]
  budget: { limitUsd: number; period: BudgetPeriod } | null; limits: AgentLimits; version: number; createdAt: string; updatedAt: string
  role: AgentRole | null; paused: { code: string; message: string; at: string } | null
  owner: { kind: string; id: string | null; label: string } | null; credential: { id: string; label: string } | null
  /** TES-583: its write limit in words, and advice about it. */ writeLimit?: string; warnings?: string[]
  instructions?: string
  /** TES-773: how it acts per action, and the hours automatic runs wait. */
  trust?: Record<string, TrustLevel>; quietHours?: QuietHours | null
  /** GET …/agents/:id, custom agents: the spend in the budget period. */
  spend?: AgentSpend
  /** TES-713, GET …/agents/:id of a custom agent: tools offered to its runs, the cap, and the tools cut beyond it (by name). */
  toolList?: { offered: number; max: number; leftOut: string[] }
  /** TES-935, custom agents (one agent, and what a create, update or dry run returns): what it does alone. */
  abilities?: AgentAbilities
  /** TES-551 (M6): the organization template it was copied from; locked: its instructions change only from the template. */
  template?: { templateId: string; organizationId: string; slug: string; version: number; locked: boolean } | null
  /** TES-772, GET …/agents/:id of a custom agent: what it did (the runs you may read). */
  activity?: AgentActivity
}
/** TES-772: an agent's runs of the last `days` (success rate among the finished ones, cost) and its latest runs. */
export interface AgentActivity {
  days: number; runs: number; active: number; succeeded: number; failed: number; /** TES-932: of the failed ones, those stopped at a limit */ stopped: number; cancelled: number; successRate: number | null; costUsd: number
  recent: { id: string; status: RunStatus; stopped?: RunStop | null; trigger: RunTrigger; task: string; costUsd: number; createdAt: string; finishedAt: string | null; dryRun: boolean; report: RunReportLine }[]
}
/** TES-551 (M6): an organization's agent template. */
export interface AgentTemplate {
  id: string; organizationId: string; slug: string; name: string; description: string; icon: string | null; role: AgentRole; tools: AgentTools; autonomy: Autonomy
  requireApproval: string[]; budget: { limitUsd: number; period: BudgetPeriod } | null; limits: AgentLimits; instructions: string; instructionsLocked: boolean
  version: number; createdAt: string; updatedAt: string; copies?: number
}
export type AgentTemplateInput = Partial<Pick<AgentTemplate, 'slug' | 'name' | 'description' | 'role' | 'tools' | 'autonomy' | 'requireApproval' | 'budget' | 'limits' | 'instructions' | 'instructionsLocked'>>
export type PauseLevel = 'instance' | 'organization' | 'project'
export interface PauseState { level: PauseLevel; id: string | null; paused: boolean; by: string | null; at: string | null; stoppedRuns?: number; levels?: PauseState[] }
export interface AgentList { agents: AgentView[]; module: { agents: boolean }; paused: PauseState | null }
/** What a create or update sends (slug only on create). */
export interface AgentInput {
  slug?: string; name: string; description: string; enabled: boolean; role: AgentRole; instructions: string
  tools: AgentTools; scope: AgentScope; autonomy: Autonomy; requireApproval: string[]
  budget: { limitUsd: number; period: BudgetPeriod } | null; limits: AgentLimits
  /** TES-773 */ trust?: Record<string, TrustLevel>; quietHours?: QuietHours | null
}
export type TrustLevel = 'propose' | 'notify' | 'silent'
export interface QuietHours { from: string; to: string; timezone: string }
/** TES-773: the actions the agent page sets trust for (policy entries), and what each choice means. */
export const TRUST_ACTIONS: { entry: string; label: string }[] = [
  { entry: 'content.write', label: 'Edit drafts' },
  { entry: 'content.publish', label: 'Publish and unpublish' },
  { entry: 'media', label: 'Upload and change media' },
  { entry: 'automations', label: 'Run automations' },
]
export type TrustChoice = 'default' | 'ask' | TrustLevel
export const TRUST_CHOICE_LABEL: Record<TrustChoice, string> = { default: 'As its level says', ask: 'Ask a person first', propose: 'Propose', notify: 'Act and notify', silent: 'Act silently' }

/**
 * TES-935: what the agent does alone (GET …/agents/:id, and every create, update and dry run), from the server
 * (src/ai/abilities.ts), which asks the function that decides the calls of its runs. The Studio only finds the words.
 */
export type AbilityOutcome = 'can' | 'asks' | 'cannot'
export interface AgentAbility {
  id: string; title: string; outcome: AbilityOutcome; by: 'level' | 'role' | 'tools' | 'never_allow' | 'ask_first' | 'trust' | 'always'
  /** The entry of the list that decides, when it is wider than the action. */ via?: string
  notify?: true; /** What it reads later makes the action wait. */ after?: { outside?: true; team?: true }
  except?: { tool: string; title: string; outcome: AbilityOutcome }[]
}
export interface UnreadableType { type: string; title: string; form: boolean }
export interface AgentAbilities { list: AgentAbility[]; unreadable: UnreadableType[] }
/** The actions of the list, as a sentence goes on after Can, Asks first and Cannot. */
export const ABILITY_WORDS: Record<string, string> = {
  suggest: 'Suggest changes for a person to apply', 'content.write': 'Write and change drafts', 'content.publish': 'Publish and unpublish', media: 'Upload and change media',
  automations: 'Run automations', delete: 'Delete content', send: 'Send data out or open web addresses',
}
const EXCEPT: Record<AbilityOutcome, string> = { can: 'Can alone', asks: 'Asks first', cannot: 'Cannot' }
/** Why, in one short line; null when the level alone says it. */
export function abilityReason(x: AgentAbility): string | null {
  const parts: string[] = []
  const entry = x.via === 'writes' ? 'Every change' : x.via
  if (x.outcome === 'cannot') {
    parts.push(x.by === 'role' ? 'Its role may not.' : x.by === 'never_allow' ? (entry ? `“Never allow” lists ${entry}.` : '“Never allow” lists it.') : x.by === 'tools' ? 'None of its tools does it.' : 'It only suggests changes.')
  } else if (x.outcome === 'asks') {
    if (x.by === 'ask_first') parts.push(entry ? `“Ask a person first” lists ${entry}.` : '“Ask a person first” lists it.')
    else if (x.by === 'always') parts.push('Always, for every agent.')
  } else {
    if (x.notify) parts.push('It tells the person who started the run.')
    if (x.after?.outside) parts.push(x.after.team ? 'Asks first after it read private content or text from outside.' : 'Asks first after it read text from outside.')
  }
  for (const o of ['can', 'asks', 'cannot'] as const) {
    const t = (x.except ?? []).filter((e) => e.outcome === o).map((e) => e.title)
    if (t.length) parts.push(`${EXCEPT[o]}: ${t.slice(0, 3).join(', ')}${t.length > 3 ? ` and ${t.length - 3} more` : ''}.`)
  }
  return parts.join(' ') || null
}

/** Does a policy entry cover the writes of an action (a policy group)? src/mcp/policy.ts covers, for groups. */
export function coversAction(e: string, entry: string): boolean {
  if (e === 'writes' || e === '*') return true
  if (e.startsWith('writes:')) return coversAction(e.slice(7), entry)
  return e === entry || entry.startsWith(`${e}.`)
}
/**
 * TES-844: the trust entries the ask-first list overrides (src/ai/autonomy.ts trustOverride): an ask-first entry covers
 * them, so they never decide, and the server refuses them (409 ai_trust_overridden). "propose" at autonomy Suggest stays.
 * The editor drops them when it saves, as its rows show them locked.
 */
export function withoutOverriddenTrust(autonomy: Autonomy, requireApproval: readonly string[], trust: Readonly<Record<string, TrustLevel>>): Record<string, TrustLevel> {
  return Object.fromEntries(Object.entries(trust).filter(([k, v]) => (autonomy === 'suggest' && v === 'propose') || !requireApproval.some((e) => coversAction(e, k))))
}
/**
 * TES-935: the answer to "How much may it do alone?" as settings. "Publish too" needs a role that publishes and takes
 * publishing off the ask-first list; leaving it puts both back (`before`: the role it had). "Write drafts" needs a role
 * that writes. Everything else stays as it was set under Advanced.
 */
export function withLevel(d: { role: AgentRole; autonomy: Autonomy; requireApproval: string[] }, autonomy: Autonomy, before: AgentRole | null): { role: AgentRole; autonomy: Autonomy; requireApproval: string[]; roleBefore: AgentRole | null } {
  const PUBLISH = 'content.publish'
  if (autonomy === 'auto') return { autonomy, role: 'editor', requireApproval: d.requireApproval.filter((x) => x !== PUBLISH), roleBefore: d.autonomy === 'auto' ? before : d.role }
  const left = d.autonomy === 'auto'
  const role = left && before ? before : d.role
  return { autonomy, role: autonomy === 'approve' && role === 'viewer' ? 'contributor' : role, requireApproval: left && !d.requireApproval.includes(PUBLISH) ? [PUBLISH, ...d.requireApproval] : d.requireApproval, roleBefore: null }
}

/**
 * TES-935: what a run read that makes its calls wait: `outside` (text from outside: publishing and sending data out),
 * `team` (private content of the project's members: only sending data out). `text` follows "because it read …"; it names
 * the document only to readers who may read it.
 */
export interface ReadBefore { level: 'outside' | 'team'; text: string; document: { dataset: string; id: string; type: string; title: string } | null }
export const READ_BADGE: Record<ReadBefore['level'], string> = { outside: 'Read text from outside', team: 'Read private content' }
export const readBadgeHint = (t: ReadBefore) => `It read ${t.text}. ${t.level === 'outside' ? 'Publishing and sending data out wait for a person' : 'Sending data out waits for a person; publishing does not'} in this run.`

export type RunStatus = 'queued' | 'running' | 'waiting' | 'succeeded' | 'failed' | 'cancelled' | 'timed_out'
export type RunTrigger = 'studio' | 'mcp' | 'api' | 'automation' | 'schedule' | 'chat'
/** TES-932: the limit that stopped a run before it was done; `setting` is the agent's setting behind it (limits.maxSteps, budget) or null. */
export interface RunStop { limit: 'output_tokens' | 'steps' | 'tool_calls' | 'writes' | 'minutes' | 'cost'; max: number | null; setting: string | null; left: string | null }
export interface RunListItem {
  id: string; projectId: string; dataset: string | null; agentId: string | null; agent: { id: string; slug: string; name: string; kind: AgentKind } | null
  trigger: RunTrigger; starter: string; status: RunStatus
  /** What a waiting run waits for; TES-844: `paused` by a person (`by`, `at`); on a running run, a pause it takes after its step. */
  waiting: { kind: string; id: string; by?: string; at?: string } | null; tainted: boolean
  /** TES-935: what it read that makes later calls wait, in words for this reader. */
  taintSource?: ReadBefore | null
  steps: number; toolCalls: number; tokensIn: number; tokensOut: number; tokensCached: number; costUsd: number; budgetUsd: number | null; reservedUsd: number
  writes: number; activeMs: number; dryRun: boolean; attempts: number; error: { code: string; message: string; hint?: string } | null; stopped?: RunStop | null
  createdAt: string; startedAt: string | null; finishedAt: string | null; background: boolean; automationRunId?: string | null; threadId?: string | null
  /** TES-551 (M6): a run another agent delegated to: its parent, the top-level run and its depth (0 for a top-level run). */
  parentRunId?: string | null; rootRunId?: string | null; depth?: number
  /** TES-772: the documents the run was handed (Delegate to an agent…). */
  documents?: string[]
  /** TES-772: with report=1, its report line. */
  report?: RunReportLine
  /** TES-772: a replay: the run it replays, and what it changed (mode, model, instructions). */
  replayOf?: string | null; origin?: RunOrigin | null
  /** TES-932: the stopped run this one goes on with. */
  continues?: string | null
}
export type ReplayMode = 'dry_run' | 'proposals' | 'live'
export type RunOrigin = { kind: 'replay'; runId: string; mode: ReplayMode; model?: { provider: string; model: string } | null; instructions?: string | null; dropped?: string[] }
  | { kind: 'goal'; goalId: string; reportId: string; mode: 'propose' | 'act' }
  | { kind: 'continue'; runId: string; from?: RunOrigin | null }
export interface ReplayOptions {
  run: { id: string; status: RunStatus; task: string; dataset: string | null; documents: string[]; model: string | null }
  agent: { id: string; slug: string; name: string; enabled: boolean } | null
  instructions: string; modes: ReplayMode[]; defaultMode: ReplayMode
  models: { key: string; provider: string; model: string; role: string }[]
}
export const REPLAY_MODE_LABEL: Record<ReplayMode, string> = { dry_run: 'Dry run', proposals: 'Proposals', live: 'Live' }
export const REPLAY_MODE_HINT: Record<ReplayMode, string> = {
  dry_run: 'Changes are only checked. Nothing is written.',
  proposals: 'Every change waits in All tasks as a proposal.',
  live: 'It works as the run did: it writes what its level allows.',
}
/** TES-772: how a run ended for a person, and one plain line of what it did. */
export type ReportOutcome = 'working' | 'done' | 'review' | 'failed' | 'nothing' | 'stopped' | 'cancelled'
export interface RunReportLine { outcome: ReportOutcome; line: string }
/** TES-772: the report of a run, computed on the server from its records. */
export interface RunReport extends RunReportLine {
  changed: { documents: number; created: number; applied: number; items: { dataset: string; documentId: string; type: string | null; created: boolean; writes: number; title?: string | null }[] }
  waiting: { /** TES-931: drafts it wrote whose review is open in the Inbox */ drafts: number; proposals: number; approvals: number; runs: number; items: { kind: 'draft' | 'proposal' | 'approval' | 'run'; id: string; label: string; documentId?: string; dataset?: string; title?: string | null; taskId?: string; /** TES-839: a call the assistant held in a chat, decided on its card there */ conversationId?: string }[] }
  failed: { run: { code: string; message: string } | null; steps: number; runs: number; items: { kind: 'step' | 'run'; id: string; label: string; error: string | null }[] }
}
export interface RunResult { answer?: string; proposals?: string[]; writes?: number; toolCalls?: number; model?: string | null; delegations?: { runId: string; agentId: string | null; status: RunStatus; costUsd: number }[]; treeCostUsd?: number
  /** TES-844: a run a person took over: what is now theirs. */
  handover?: RunHandover }
/** TES-844: what a person who took over a run continues with: the drafts it wrote, its proposals in Tasks, the calls it held or planned. */
export interface RunHandover {
  by: string; byName: string; at: string
  drafts: { documentId: string; dataset: string; type: string | null }[]
  proposals: { id: string; taskId: string; documentId: string; summary: string }[]
  next: { tool: string; summary: string; args: unknown; why: 'held' | 'planned' }[]
}
export interface RunDetailRun extends RunListItem { task: string; input: unknown; result: RunResult | null; autonomy: Autonomy }
export interface RunStepRow {
  runId: string; seq: number; kind: 'model' | 'tool' | 'approval' | 'proposal' | 'compaction' | 'note'; name: string
  status: 'running' | 'ok' | 'error' | 'skipped' | 'held'; callId: string | null; argsSummary: string | null; resultChars: number | null; error: string | null
  startedAt: string; finishedAt: string | null
  /** TES-772: the one-line result, what it worked on, whether it only read, the run a delegation started; a model call's cost and tokens. */
  summary?: string | null; target?: string | null; /** TES-772: the document id when `target` is its title */ targetId?: string; read?: boolean; childRunId?: string | null
  costUsd?: number | null; tokens?: { in: number; out: number; cached: number }
  /** TES-772: the documents this step wrote, and how many of them were reverted (revert per step). */
  wrote?: number; reverted?: number
  /** TES-935: a `tainted` note: what kind of text it read. */
  taint?: ReadBefore['level']
}
export interface RunApprovalRow {
  id: string; tool: string; args: unknown; reason: string; summary?: string; status: 'pending' | 'approved' | 'rejected' | 'used' | 'expired' | 'cancelled'
  comment: string | null; decidedBy: string | null; decidedAt: string | null; expiresAt: string; createdAt?: string; taskId: string; /** TES-935 */ because?: ReadBefore | null
  /** TES-933: what the call would do, in words. */ preview?: CallPreview
}
export interface RunWriteRow { dataset: string; documentId: string; type: string | null; lastRev: string | null; firstTx: string; lastTx: string; writes: number; created: boolean }
export interface RunChild extends RunListItem { treeCostUsd: number }
export interface RunDetail { run: RunDetailRun; steps: RunStepRow[]; /** TES-772 */ report?: RunReport; approvals?: RunApprovalRow[]; writes?: RunWriteRow[]; children?: RunChild[]; tree?: { rootRunId: string; depth: number; treeCostUsd: number; runs: number }
  /** TES-772: the runs that replay this one */ replays?: RunListItem[]
  /** TES-932: whether Continue is offered, and the run that goes on with this one. */ canContinue?: boolean; continuation?: RunListItem | null }
export type RevertAction = 'restore' | 'delete' | 'conflict' | 'needs_confirm' | 'skipped'
export interface RevertPlan {
  runId: string; dryRun: boolean; /** TES-772: a revert of one step */ step?: number
  documents: { dataset: string; documentId: string; type: string | null; action: RevertAction; reason?: string; runId?: string }[]
  summary: { restore: number; delete: number; conflict: number; needsConfirm: number; skipped: number }
  transactions?: unknown[]
  /** TES-551 (M6): the runs it covers (the run and the runs below it) */
  runs?: string[]
}
export interface RunQuery { agent?: string; status?: string; trigger?: string; kind?: 'background' | 'assistant'; /** TES-551 (M6): a top-level run and every run below it */ tree?: string
  /** TES-772: the runs handed this document (the editor's run chip), only active ones with active "1" */ document?: string; active?: '1'; dataset?: string
  /** TES-779: words in the run id, task or error; newest first (time) or by cost */ q?: string; sort?: 'time' | 'cost'; order?: 'asc' | 'desc'
  /** TES-798: started in this period (ISO 8601) */ from?: string; to?: string
  /** TES-772: each run with its report line (at most 50 runs) */ report?: '1'; limit?: number }
export interface StartRunInput { agent: string; task: string; dataset?: string; dryRun?: boolean; budgetUsd?: number; /** TES-772: documents handed to the run (at most 50) */ documents?: string[] }

const enc = encodeURIComponent
const base = (pid: string) => `/v1/projects/${enc(pid)}/ai`

export const aiAgentKeys = {
  /** Under instructionKeys.agents(pid) = ['ai-agents', pid]: invalidating that refreshes these too. */
  list: (pid: string) => ['ai-agents', pid, 'full'] as const,
  one: (pid: string, id: string) => ['ai-agents', pid, 'one', id] as const,
  pause: (pid: string) => ['ai-agents', pid, 'pause'] as const,
  runs: (pid: string) => ['ai-runs', pid] as const,
  run: (pid: string, id: string) => ['ai-runs', pid, 'one', id] as const,
}

export const customAgentsApi = (pid: string) => ({
  list: () => api<AgentList>(`${base(pid)}/agents`),
  get: (id: string) => api<{ agent: AgentView }>(`${base(pid)}/agents/${enc(id)}`).then((r) => r.agent),
  create: (body: AgentInput, dryRun = false) => api<{ agent: AgentView; created: boolean; dryRun?: true }>(`${base(pid)}/agents`, { method: 'POST', body: { ...body, ...(dryRun ? { dryRun: true } : {}) } }),
  update: (id: string, body: Partial<AgentInput>, dryRun = false) => api<{ agent: AgentView; changed: string[]; dryRun?: true }>(`${base(pid)}/agents/${enc(id)}`, { method: 'PUT', body: { ...body, ...(dryRun ? { dryRun: true } : {}) } }),
  remove: (id: string) => api<{ deleted: boolean }>(`${base(pid)}/agents/${enc(id)}`, { method: 'DELETE' }),
  setEnabled: (id: string, enabled: boolean) => api<{ agent: AgentView }>(`${base(pid)}/agents/${enc(id)}`, { method: 'PUT', body: { enabled } }),
  pause: () => api<PauseState>(`${base(pid)}/agents/pause`),
  setPaused: (paused: boolean) => api<PauseState>(`${base(pid)}/agents/pause`, { method: 'PUT', body: { paused } }),
})

/** TES-844: a parameter of a built-in agent template, with this project's options and default (src/ai/agent-gallery.ts). */
export interface AgentGalleryParam {
  name: string; title: string; description?: string; kind: 'type' | 'locale' | 'locales' | 'text' | string
  value: unknown; options?: { value: string; label: string }[]
}
/** TES-844: a built-in agent template: a ready agent filled in for this project. `agent` is what it creates with the defaults. */
export interface AgentGalleryTemplate {
  id: string; title: string; description: string; icon: string; category: string; steps: string[]
  params: AgentGalleryParam[]; issues: { param: string; message: string; hint?: string }[]
  agent?: { role: AgentRole; autonomy: Autonomy; toolsets: string[]; writes: string[] }
}
/** TES-844: POST …/agents/from-template with a built-in template: the agent (with its instructions on a dry run). */
export interface AgentFromTemplate { agent: AgentView & { instructions?: string }; created: boolean; dryRun?: boolean; template: { id: string; source: 'built-in' | 'organization'; title: string }; params?: Record<string, unknown> }

export const agentTemplatesApi = {
  org: (oid: string) => {
    const b = `/v1/organizations/${enc(oid)}/ai/agent-templates`
    return {
      list: () => api<{ templates: AgentTemplate[] }>(b).then((r) => r.templates),
      create: (body: AgentTemplateInput) => api<{ template: AgentTemplate }>(b, { method: 'POST', body }).then((r) => r.template),
      update: (id: string, body: AgentTemplateInput) => api<{ template: AgentTemplate; changed: boolean }>(`${b}/${enc(id)}`, { method: 'PUT', body }).then((r) => r.template),
      remove: (id: string) => api<{ deleted: boolean; copies: number }>(`${b}/${enc(id)}`, { method: 'DELETE' }),
    }
  },
  project: (pid: string) => ({
    list: () => api<{ templates: AgentTemplate[] }>(`${base(pid)}/agent-templates`).then((r) => r.templates),
    /** TES-844: the organization's templates and the built-in ones, in one answer (the gallery). */
    gallery: () => api<{ templates: AgentTemplate[]; builtIn: AgentGalleryTemplate[] }>(`${base(pid)}/agent-templates`),
    /** TES-844: a built-in template: its params; dryRun returns the agent it would create. */
    fromBuiltIn: (body: { template: string; params?: Record<string, unknown>; slug?: string; name?: string; dryRun?: boolean }) => api<AgentFromTemplate>(`${base(pid)}/agents/from-template`, { method: 'POST', body }),
    copy: (body: { template: string; slug?: string; name?: string; enabled?: boolean }) => api<{ agent: AgentView }>(`${base(pid)}/agents/from-template`, { method: 'POST', body }).then((r) => r.agent),
    update: (agent: string, o: { dryRun?: boolean; take?: TemplateField[] } = {}) => api<TemplateUpdate>(`${base(pid)}/agents/${enc(agent)}/update-from-template`, { method: 'POST', body: { ...(o.dryRun ? { dryRun: true } : {}), ...(o.take?.length ? { take: o.take } : {}) } }),
  }),
}
/** TES-551: the fields "Update from template" takes, and what it does with each one that differs. */
export type TemplateField = 'description' | 'icon' | 'role' | 'tools' | 'autonomy' | 'requireApproval' | 'budget' | 'limits' | 'instructions'
export const TEMPLATE_FIELD_LABEL: Record<TemplateField, string> = {
  description: 'Description', icon: 'Icon', role: 'Role', tools: 'Tools', autonomy: 'How much it does alone', requireApproval: 'Ask a person first', budget: 'Budget', limits: 'Limits per run', instructions: 'Instructions',
}
export interface TemplateChange { field: TemplateField; project: unknown; template: unknown; action: 'take' | 'keep'; why: 'template_changed' | 'project_override' | 'taken' | 'locked' }
export interface TemplateUpdate { from: number; to: number; locked: boolean; changed: boolean; instructionsChanged: boolean; changes: TemplateChange[]; taken: TemplateField[]; kept: TemplateField[]; dryRun?: true; agent?: AgentView }
/** TES-551 (M6): a workflow recipe (GET /v1/projects/:pid/ai/recipes) and what installing it did. */
export interface Recipe {
  id: string; title: string; description: string; steps: string[]
  agents: { slug: string; name: string; role: AgentRole; description: string; exists: boolean }[]
  automation: { id: string; title: string; exists: boolean } | null
}
export interface RecipeInstall { recipe: string; installed: boolean; dryRun?: boolean; agents: { slug: string; status: 'created' | 'exists' }[]; automation: { id: string; status: 'created' | 'exists' } | null; next: string[] }
export const recipesApi = (pid: string) => ({
  list: () => api<{ recipes: Recipe[] }>(`${base(pid)}/recipes`).then((r) => r.recipes),
  install: (id: string, dryRun = false) => api<RecipeInstall>(`${base(pid)}/recipes/${enc(id)}/install`, { method: 'POST', body: dryRun ? { dryRun: true } : {} }),
})
export const agentTemplateKeys = { org: (oid: string) => ['ai-agent-templates', 'org', oid] as const, project: (pid: string) => ['ai-agent-templates', 'project', pid] as const, gallery: (pid: string) => ['ai-agent-templates', 'gallery', pid] as const }

export const aiRunsApi = (pid: string) => ({
  list: (q: RunQuery = {}) => api<{ runs: RunListItem[] }>(`${base(pid)}/runs`, { query: { ...q } }).then((r) => r.runs),
  get: (id: string) => api<RunDetail>(`${base(pid)}/runs/${enc(id)}`),
  start: (body: StartRunInput) => api<{ run: RunListItem }>(`${base(pid)}/runs`, { method: 'POST', body }).then((r) => r.run),
  cancel: (id: string) => api<{ run: RunListItem }>(`${base(pid)}/runs/${enc(id)}/cancel`, { method: 'POST', body: {} }).then((r) => r.run),
  /** TES-844: pause, resume and take over (the starter or project admins). */
  pause: (id: string) => api<{ run: RunListItem }>(`${base(pid)}/runs/${enc(id)}/pause`, { method: 'POST', body: {} }).then((r) => r.run),
  resume: (id: string) => api<{ run: RunListItem }>(`${base(pid)}/runs/${enc(id)}/resume`, { method: 'POST', body: {} }).then((r) => r.run),
  takeOver: (id: string) => api<{ run: RunListItem }>(`${base(pid)}/runs/${enc(id)}/take-over`, { method: 'POST', body: {} }).then((r) => r.run),
  /** TES-932: go on with a run that stopped at a limit (a new run). */
  continueRun: (id: string) => api<{ run: RunListItem }>(`${base(pid)}/runs/${enc(id)}/continue`, { method: 'POST', body: {} }).then((r) => r.run),
  revert: (id: string, o: { dryRun?: boolean; confirm?: boolean; /** TES-772: one step */ step?: number }) => api<RevertPlan>(`${base(pid)}/runs/${enc(id)}/revert`, { method: 'POST', body: o }),
  replayOptions: (id: string) => api<ReplayOptions>(`${base(pid)}/runs/${enc(id)}/replay`),
  replay: (id: string, body: { mode: ReplayMode; model?: string; instructions?: string }) => api<{ run: RunListItem }>(`${base(pid)}/runs/${enc(id)}/replay`, { method: 'POST', body }).then((r) => r.run),
})

/** The kill switch of the instance or an organization (the project's is customAgentsApi().pause). */
export const pauseApi = (level: 'instance' | { oid: string }) => {
  const path = level === 'instance' ? '/v1/instance/ai/agents/pause' : `/v1/organizations/${enc(level.oid)}/ai/agents/pause`
  return { get: () => api<PauseState>(path), set: (paused: boolean) => api<PauseState>(path, { method: 'PUT', body: { paused } }) }
}
export const pauseKey = (level: 'instance' | { oid: string }) => ['ai-agents-pause', level === 'instance' ? 'instance' : level.oid] as const

export const useAgentList = (pid: string, enabled = true) => useQuery({ queryKey: aiAgentKeys.list(pid), queryFn: () => customAgentsApi(pid).list(), enabled, retry: false, staleTime: 10_000 })

// ------------------------------------------------------------------------------------------------ labels
export const ROLE_LABEL: Record<AgentRole, string> = { viewer: 'Viewer', contributor: 'Contributor', editor: 'Editor' }
export const ROLE_HINT: Record<AgentRole, string> = {
  viewer: 'Reads content. Writes nothing.',
  contributor: 'Writes drafts and uploads media. Never publishes.',
  editor: 'Also publishes. Needed for “Publish too”.',
}
/** TES-935: the question the three levels answer (API: autonomy suggest, approve, auto). */
export const AUTONOMY_QUESTION = 'How much may it do alone?'
export const AUTONOMY_LABEL: Record<Autonomy, string> = { suggest: 'Suggest changes', approve: 'Write drafts', auto: 'Publish too' }
export const AUTONOMY_HINT: Record<Autonomy, string> = {
  suggest: 'A person applies each change.',
  approve: 'It saves its work as drafts. A person publishes them.',
  auto: 'It publishes its work without waiting.',
}
export const RUN_STATUS_LABEL: Record<RunStatus, string> = {
  queued: 'Queued', running: 'Running', waiting: 'Waiting', succeeded: 'Succeeded', failed: 'Failed', cancelled: 'Cancelled', timed_out: 'Timed out',
}
export const RUN_TRIGGER_LABEL: Record<RunTrigger, string> = { studio: 'Studio', mcp: 'MCP', api: 'API', automation: 'Automation', schedule: 'Schedule', chat: 'Team chat' }
export const ACTIVE_STATUSES: RunStatus[] = ['queued', 'running', 'waiting']
export const isActive = (s: RunStatus) => ACTIVE_STATUSES.includes(s)
export const LIMIT_FIELDS: { key: keyof AgentLimits; label: string; hint: string; min: number; max: number; step?: number; money?: boolean }[] = [
  { key: 'maxSteps', label: 'Model calls per run', hint: '1 to 50', min: 1, max: 50 },
  { key: 'maxToolCalls', label: 'Tool calls per run', hint: '1 to 200', min: 1, max: 200 },
  { key: 'maxOutputTokens', label: 'Output tokens per call', hint: '256 to 32,000', min: 256, max: 32_000 },
  { key: 'maxRunMinutes', label: 'Minutes per run', hint: 'Working time, 1 to 120', min: 1, max: 120 },
  { key: 'maxWritesPerRun', label: 'Writes per run', hint: '0 to 500', min: 0, max: 500 },
  { key: 'runsPerDay', label: 'Runs per day', hint: '1 to 1,000', min: 1, max: 1000 },
  { key: 'maxRunUsd', label: 'Cost per run (USD)', hint: '0.01 to 100', min: 0.01, max: 100, step: 0.01, money: true },
  { key: 'maxDelegations', label: 'Delegations per run', hint: 'Tasks it may hand to other agents, 0 to 3 (0: never)', min: 0, max: 3 },
]
/** What a new agent starts with (the server's CUSTOM_LIMITS, DEFAULT_REQUIRE_APPROVAL and DEFAULT_AGENT_BUDGET). */
export const DEFAULT_LIMITS: AgentLimits = { maxSteps: 40, maxToolCalls: 120, maxOutputTokens: 12_000, maxRunMinutes: 20, maxWritesPerRun: 20, runsPerDay: 20, maxRunUsd: 0.5, maxDelegations: 3 }
export const DEFAULT_REQUIRE_APPROVAL = ['content.publish', 'admin', 'media', 'automations']
/** Why a held call waits: the fixed floor's reasons, or the agent's own list ("policy"). */
export const HOLD_REASON: Record<string, string> = {
  policy: 'The agent’s “Ask a person first” list covers this tool',
  escalation: 'The agent asks a person. Approve with your answer as the comment, or reject to decline', // TES-773
  delete: 'Deleting always waits for a person',
  admin: 'Project administration always waits for a person',
  people: 'Changing members and roles always waits for a person',
  tokens: 'Changing tokens always waits for a person',
  agents: 'Changing agents always waits for a person',
  snapshots: 'Restoring snapshots always waits for a person',
  copy: 'Copying to another server always waits for a person',
  organization: 'Organization settings always wait for a person',
  instance: 'Server settings always wait for a person',
  ai: 'Changing AI instructions and settings always waits for a person',
  egress_after_untrusted: 'Publishing and sending data out wait for a person after it read text from outside',
  egress_after_internal: 'Sending data out waits for a person after it read private content',
  exposes_private: 'Making a private file public (a form upload or comment attachment copied to the library) always waits for a person', // TES-587
}
/** TES-935: why a held call waits, naming what the run read when that is the reason ("… because it read the form submission “Eva”"). */
export function holdReason(reason: string, because?: ReadBefore | null, words: Record<string, string> = HOLD_REASON): string {
  if (because && reason === 'egress_after_untrusted') return `Publishing and sending data out wait for a person because it read ${because.text}`
  if (because && reason === 'egress_after_internal') return `Sending data out waits for a person because it read ${because.text}`
  return words[reason] ?? reason
}
/** "user:usr_…" → a short label (people's names come from the member list when given). */
export function starterLabel(key: string, members?: Map<string, string>): string {
  const [kind, id] = key.includes(':') ? key.split(/:(.*)/s) : ['user', key]
  if (kind === 'user') return members?.get(id) ?? 'A person'
  if (kind === 'token') return 'An API token'
  if (kind === 'personal') return 'A personal agent token'
  if (kind === 'automation') return 'An automation'
  return key
}
export const fmtDuration = (ms: number | null | undefined) => {
  if (ms === null || ms === undefined) return '–'
  if (ms < 1000) return `${ms} ms`
  const s = Math.round(ms / 100) / 10
  if (s < 60) return `${s} s`
  const m = Math.floor(s / 60)
  return `${m} min ${Math.round(s - m * 60)} s`
}

/** TES-551 (M2 leftover): one event of GET …/ai/runs/:id/events. */
export type RunEvent =
  | { type: 'welcome'; run: RunListItem }
  | { type: 'step'; step: { seq: number; kind: string; name: string; status: string; finishedAt: string | null } }
  | { type: 'run'; run: RunListItem }
  | { type: 'end'; status: string }
  | { type: 'reconnect' | 'goaway' | 'ping'; reason?: string }

/**
 * Follow a run's events until it ends (or `signal` aborts). A dropped stream (or the server's `reconnect`) comes back
 * after a pause with Last-Event-ID, so no step is missed; `goaway` (access gone) and HTTP errors stop it.
 */
export async function followRun(pid: string, runId: string, onEvent: (e: RunEvent) => void, signal: AbortSignal): Promise<void> {
  const path = `${base(pid)}/runs/${enc(runId)}/events`
  let last: string | null = null
  for (let attempt = 0; !signal.aborted && attempt < 50; attempt++) {
    let ended = false
    try {
      const res: Response = await fetch(path, { credentials: 'same-origin', signal, headers: { ...studioHeaders(path, 'studio.ai.run.events', true), accept: 'text/event-stream', ...(last ? { 'last-event-id': last } : {}) } })
      if (!res.ok || !res.body) return
      for await (const f of sseFrames(res.body)) {
        if (f.id) last = f.id
        if (!f.event) continue
        let e: RunEvent
        try { e = { ...JSON.parse(f.data), type: f.event } as RunEvent } catch { continue }
        onEvent(e)
        if (e.type === 'end' || e.type === 'goaway') ended = true
      }
    } catch (e) {
      if ((e as Error).name === 'AbortError') return
    }
    if (ended || signal.aborted) return
    await new Promise((r) => setTimeout(r, Math.min(30_000, 1_000 * 2 ** Math.min(attempt, 5))))
  }
}

/**
 * TES-551: call `onChange` (debounced) whenever one of these runs moves (a step, its status, its end). The runs page and
 * a run's page refetch on it instead of polling. At most 5 runs are followed at once.
 */
export function useRunEvents(pid: string, runIds: string[], onChange: () => void) {
  const cb = useRef(onChange)
  cb.current = onChange
  const key = [...new Set(runIds)].slice(0, 5).sort().join(',')
  useEffect(() => {
    if (!key) return
    const ctrl = new AbortController()
    let timer: ReturnType<typeof setTimeout> | null = null
    const changed = () => { if (!timer) timer = setTimeout(() => { timer = null; cb.current() }, 300) }
    for (const id of key.split(',')) void followRun(pid, id, (e) => { if (e.type === 'step' || e.type === 'run' || e.type === 'end') changed() }, ctrl.signal)
    return () => { ctrl.abort(); if (timer) clearTimeout(timer) }
  }, [pid, key])
}

// ------------------------------------------------------------------------------------------------ standing goals
// TES-773: standing goals of a custom agent, dry run only (server: src/server/routes/ai-goals.ts):
//   GET|POST /v1/projects/:pid/ai/agents/:id/goals, GET|PUT|DELETE …/goals/:goal, POST …/:goal/check,
//   GET …/:goal/reports/:report, POST …/:goal/fix { report?, documents? } → a run at autonomy suggest
export type GoalCheckKind = 'query' | 'validation' | 'references' | 'translations'
/** TES-935: `rules` picked from the schema; the server writes the `filter` from them. A filter without rules was written by hand. */
export type GoalCheck = { kind: 'query'; filter?: string; types?: string[]; rules?: GoalRule[]; match?: GoalMatch } | { kind: 'validation' | 'references' | 'translations'; types?: string[] }
export type GoalEvent = 'document.published' | 'asset.uploaded' | 'form.submitted' | 'goal.issues_found'
/** TES-773: what an automatic check does with what it finds. */
export type GoalMode = 'dry_run' | 'propose' | 'act'
export const GOAL_MODE_LABEL: Record<GoalMode, string> = { dry_run: 'Report only', propose: 'Propose fixes', act: 'Fix' }
export const GOAL_MODE_HINT: Record<GoalMode, string> = {
  dry_run: 'A check writes a report. You start the fixes.',
  propose: 'After each automatic check it starts the fixes as proposals that wait in All tasks.',
  act: 'After each automatic check it fixes the documents at the agent’s own autonomy and trust.',
}
export interface GoalSchedule { cron?: string; everyMinutes?: number; timezone?: string }
export interface GoalReportDocument { id: string; type: string; title: string; why?: string }
export interface GoalPlan { autonomy: Autonomy; batch: number; documents: number; runs: number; task: string; summary: string; canFix: boolean; blocked: { code: string; message: string; hint?: string } | null }
export interface GoalEstimate { model: string | null; usd: number | null; maxUsd: number | null; priced: boolean; basis: string; capUsd: number }
export interface GoalReportSummary {
  id: string; trigger: 'schedule' | 'event' | 'manual'; status: 'ok' | 'error'; examined: number; missing: number; sample?: GoalReportDocument[]
  error: { code: string; message: string; hint?: string } | null; plan: GoalPlan | null; estimate: GoalEstimate | null; fixRunId: string | null; createdAt: string
  /** TES-932: how the fixes ended (the run that goes on with them, when they were continued). */ fixRun?: { id: string; status: RunStatus; stopped: RunStop | null } | null
  /** TES-773: why the goal's mode did not start the fixes after this check */ autoFix?: { code: string; message: string } | null
}
export interface GoalReport extends GoalReportSummary { goalId: string; dataset: string; ms: number; documents: GoalReportDocument[]; truncated: boolean; fix: { by: string; at: string; documents: number; auto?: boolean } | null }
export interface Goal {
  id: string; agent: { id: string; slug: string; name: string }; title: string; check: GoalCheck; fix: string; dataset: string | null
  schedule: GoalSchedule | null; events: GoalEvent[]; enabled: boolean; mode: GoalMode; nextCheckAt: string | null; lastCheckedAt: string | null
  pending: boolean; createdAt: string; updatedAt: string; lastReport: GoalReportSummary | null
}
export interface GoalInput { title: string; check: GoalCheck; fix: string; dataset: string | null; schedule: GoalSchedule | null; events: GoalEvent[]; enabled: boolean; mode?: GoalMode }

export const goalKeys = {
  list: (pid: string, agent: string) => ['ai-agents', pid, 'goals', agent] as const,
  report: (pid: string, agent: string, goal: string, report: string) => ['ai-agents', pid, 'goals', agent, goal, report] as const,
}
export const goalsApi = (pid: string, agent: string) => {
  const b = `${base(pid)}/agents/${enc(agent)}/goals`
  return {
    list: () => api<{ goals: Goal[]; mode: 'dry_run'; max: number }>(b),
    create: (body: GoalInput) => api<{ goal: Goal }>(b, { method: 'POST', body }).then((r) => r.goal),
    update: (id: string, body: Partial<GoalInput>) => api<{ goal: Goal; changed: string[] }>(`${b}/${enc(id)}`, { method: 'PUT', body }).then((r) => r.goal),
    remove: (id: string) => api<{ deleted: boolean; reports: number }>(`${b}/${enc(id)}`, { method: 'DELETE' }),
    /** TES-935: what a check would find; nothing is saved. */
    try: (check: GoalCheck, dataset: string | null) => api<{ check: GoalCheck; dataset: string; examined: number; missing: number; documents: GoalReportDocument[] }>(`${b}/try`, { method: 'POST', body: { check, ...(dataset ? { dataset } : {}) } }),
    check: (id: string) => api<{ report: GoalReport; goal: Goal }>(`${b}/${enc(id)}/check`, { method: 'POST', body: {} }),
    report: (id: string, report: string) => api<{ report: GoalReport; goal: Goal }>(`${b}/${enc(id)}/reports/${enc(report)}`).then((r) => r.report),
    fix: (id: string, report: string) => api<{ run: { id: string; status: RunStatus; autonomy: Autonomy; documents: string[] }; report: GoalReport }>(`${b}/${enc(id)}/fix`, { method: 'POST', body: { report } }),
  }
}
export const GOAL_CHECK_LABEL: Record<GoalCheckKind, string> = { query: 'Rules', validation: 'Validation errors', references: 'Broken references', translations: 'Translations' }
export const GOAL_CHECK_HINT: Record<GoalCheckKind, string> = {
  query: 'Documents whose fields break a rule you set.',
  validation: 'Documents with validation errors.',
  references: 'Documents that reference a missing document or asset.',
  translations: 'Translations that are missing or older than their source.',
}
export const GOAL_EVENT_LABEL: Record<GoalEvent, string> = { 'document.published': 'After a document is published', 'asset.uploaded': 'After an asset is uploaded',
  'form.submitted': 'After a form is submitted', 'goal.issues_found': 'After another goal finds documents' }
export const GOAL_TRIGGER_LABEL: Record<GoalReportSummary['trigger'], string> = { schedule: 'On schedule', event: 'After an event', manual: 'On demand' }
