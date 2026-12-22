// TES-551 (W-G2): the Studio client of the layered AI instructions, the prompt preview, the built-in agents and the AI
// runs (server: src/server/routes/ai-instructions.ts; docs/guides/ai-instructions.md). One shape at three prefixes:
//   instance       /v1/instance/ai/instructions                instance admins
//   organization   /v1/organizations/:oid/ai/instructions      read: who sees the organization; write: its administrators
//   project        /v1/projects/:pid/ai/instructions           levels project, dataset and agent (read: content:read; write: admin)
// Every write takes dryRun: the editor checks a draft before it saves it. Labels and helpers the screens share are here.
import { useQuery } from '@tanstack/react-query'
import { api, ApiError } from './api'
import { slugify } from './slug'

export type InstructionLevel = 'instance' | 'organization' | 'project' | 'dataset' | 'agent' | 'user'
export type Activation = 'always' | 'auto' | 'on_request'
export type Surface = 'assistant' | 'agent_run' | 'action' | 'automation' | 'translation' | 'plugin' | 'mcp'
export type InstructionState = 'active' | 'replaced' | 'switched_off' | 'disabled' | 'pending' | 'expired'
export interface AppliesTo { surfaces?: Surface[]; types?: string[]; fields?: string[]; locales?: string[]; personas?: string[] }

export interface Instruction {
  id: string; slug: string; title: string; description: string; body: string
  level: InstructionLevel; scopeId: string; organizationId: string | null; projectId: string | null; dataset: string | null; agentId: string | null
  /** The agent's slug (project lists). */
  agent?: string | null
  activation: Activation; appliesTo: AppliesTo; locked: boolean; replaces: string | null; enabled: boolean
  status: 'active' | 'pending'; origin: 'person' | 'agent' | 'code' | 'platform'; version: number
  /** How the instruction reads in a prompt ("## Title\nbody"), in characters and estimated tokens. */
  chars: number; tokensEst: number
  createdBy: string | null; updatedBy: string | null; createdAt: string; updatedAt: string
  /** TES-551 (M4): when it was last in a prompt or read; when it expires (and whether it has); who proposed it. */
  lastUsedAt?: string | null; expiresAt?: string | null; expired?: boolean; userId?: string | null
  proposal?: { by: string | null; byLabel: string | null; via: 'assistant' | 'agent_run' | 'mcp' | 'review'; agent?: string | null; runId?: string | null; reason?: string | null; at: string
    /** TES-770: saved from an assistant chat: the conversation, its project (null outside projects) and the person. */
    threadId?: string | null; projectId?: string | null; userId?: string | null } | null
  /** In lists: how the scope sees it, and the instruction that hides it. */
  state?: InstructionState; hiddenBy?: string
}
export interface InstructionVersion {
  instructionId: string; version: number; title: string; description: string; body: string; activation: Activation
  appliesTo: AppliesTo; locked: boolean; enabled: boolean; replaces: string | null; savedBy: string | null; savedAt: string
}
export interface Warning { code: string; message: string; details?: { limit?: number; projects?: string[]; surfaces?: BudgetHit[] } & Record<string, unknown> }
export interface BudgetHit { projectId: string; dataset: string | null; agent: string | null; surface: Surface; chars: number }
export interface SaveResult { instruction: Instruction; created: boolean; dryRun?: true; warnings: Warning[] }
/** What a create or update sends (level, dataset and agent only on a project create). */
export interface InstructionInput {
  level?: 'project' | 'dataset' | 'agent'; dataset?: string; agent?: string
  slug?: string; title: string; description: string; body: string; activation: Activation; appliesTo: AppliesTo
  locked?: boolean; replaces: string | null; enabled: boolean
  /** TES-551 (M4): after this it is in no prompt (null: never). */
  expiresAt?: string | null
}

/** Where the instructions of a screen live. */
export type InstructionScope = { kind: 'instance' } | { kind: 'organization'; oid: string } | { kind: 'project'; pid: string }
const prefix = (s: InstructionScope) => s.kind === 'instance' ? '/v1/instance/ai/instructions'
  : s.kind === 'organization' ? `/v1/organizations/${encodeURIComponent(s.oid)}/ai/instructions` : `/v1/projects/${encodeURIComponent(s.pid)}/ai/instructions`
const scopeKey = (s: InstructionScope) => (s.kind === 'instance' ? 'instance' : s.kind === 'organization' ? `org:${s.oid}` : s.pid)

export const instructionKeys = {
  all: ['ai-instructions'] as const,
  scope: (s: InstructionScope) => ['ai-instructions', scopeKey(s)] as const,
  list: (s: InstructionScope, q: ListQuery = {}) => ['ai-instructions', scopeKey(s), 'list', q.dataset ?? '', q.agent ?? ''] as const,
  versions: (s: InstructionScope, id: string) => ['ai-instructions', scopeKey(s), 'versions', id] as const,
  templates: (s: InstructionScope) => ['ai-instructions', scopeKey(s), 'templates'] as const,
  agents: (pid: string) => ['ai-agents', pid] as const,
  preview: (pid: string) => ['ai-prompt-preview', pid] as const,
}
export interface ListQuery { dataset?: string; agent?: string }
/**
 * TES-551 (M2): `inherited` also at an organization (the server's instructions, read-only there); `budget` at a
 * project: every prompt over the always-on budget across its datasets, agents and surfaces (`worst` is the largest).
 */
export interface ProjectBudget { limit: number; over: BudgetHit[]; worst: BudgetHit | null; /** the largest prompt, also within the budget */ largest?: BudgetHit | null }
export interface InstructionList { instructions: Instruction[]; inherited: Instruction[]; budget?: ProjectBudget; /** TES-944 */ builtIn: BuiltInInstruction[] }
/** TES-944: an instruction Separe brings ("write-like-a-person"), on or off here and by which level. */
export interface BuiltInInstruction {
  slug: string; title: string; version: number; body: string; surfaces: Surface[]; enabled: boolean
  switchSource: 'default' | 'instance' | 'organization' | 'project'; /** what this level decided; null: nothing */ stored: boolean | null; chars: number; tokensEst: number
}
/** TES-944: a ready-made instruction of the gallery. */
export interface InstructionTemplate { id: string; title: string; description: string; icon: string; body: string; activation: Activation; appliesTo: AppliesTo }

export const instructionsApi = (s: InstructionScope) => ({
  list: async (q: ListQuery = {}): Promise<InstructionList> => {
    const r = await api<{ instructions: Instruction[]; inherited?: Instruction[]; budget?: ProjectBudget; builtIn?: BuiltInInstruction[] }>(prefix(s), { query: s.kind === 'project' ? { ...q } : undefined })
    return { instructions: r.instructions, inherited: r.inherited ?? [], builtIn: r.builtIn ?? [], ...(r.budget ? { budget: r.budget } : {}) }
  },
  templates: () => api<{ templates: InstructionTemplate[] }>(`${prefix(s)}/templates`).then((r) => r.templates),
  setBuiltIn: (change: Record<string, boolean | null>) => api<{ builtIn: BuiltInInstruction[]; changed: boolean }>(`${prefix(s)}/built-in`, { method: 'PATCH', body: change }),
  save: (input: InstructionInput, id: string | null, dryRun = false) => api<SaveResult>(id ? `${prefix(s)}/${encodeURIComponent(id)}` : prefix(s), {
    method: id ? 'PUT' : 'POST', body: { ...input, ...(dryRun ? { dryRun: true } : {}) },
  }),
  get: (id: string) => api<{ instruction: Instruction }>(`${prefix(s)}/${encodeURIComponent(id)}`).then((r) => r.instruction),
  remove: (id: string) => api<{ deleted: boolean }>(`${prefix(s)}/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  versions: (id: string) => api<{ id: string; slug: string; version: number; versions: InstructionVersion[] }>(`${prefix(s)}/${encodeURIComponent(id)}/versions`),
  restore: (id: string, version: number, dryRun = false) => api<SaveResult>(`${prefix(s)}/${encodeURIComponent(id)}/restore`, { method: 'POST', body: { version, ...(dryRun ? { dryRun: true } : {}) } }),
})

export function useInstructionList(s: InstructionScope, q: ListQuery = {}, enabled = true) {
  return useQuery({ queryKey: instructionKeys.list(s, q), queryFn: () => instructionsApi(s).list(q), enabled, retry: false, staleTime: 10_000 })
}

// ------------------------------------------------------------------------------------------------ the prompt preview
export interface PromptSource { level: string; id?: string | null; slug?: string; title?: string; version?: number | string | null; locked?: boolean }
export interface PromptPart { id: string; title: string; text: string; chars: number; tokensEst: number; cache?: 'stable' | 'session'; sources: PromptSource[] }
export type HiddenReason = 'replaced' | 'switched_off' | 'disabled' | 'other_surface' | 'other_persona' | 'no_match' | 'pending' | 'expired'
export interface PromptPreview {
  surface: Surface; agent: { id: string; slug: string; name: string } | null
  segments: PromptPart[]; context: PromptPart[]; tools: { name: string; title?: string; group?: string }[]
  /** alwaysCharsBefore: the always-on size before over-budget rows were dropped (more than alwaysChars when some were). */
  totals: { chars: number; tokensEst: number; alwaysChars: number; alwaysCharsBefore?: number; limit: number }
  warnings: Warning[]; prefixVersion: string; system: string; chars: number
  /** Always-on instructions left out because the prompt was over the budget. */
  dropped?: PromptSource[]
  /** Instructions the request reaches that are not in this prompt, and why. */
  hidden?: (PromptSource & { reason: HiddenReason; by?: string })[]
  mcp?: { chars: number; initialize: number; skills: number | unknown[] }
}
export interface PreviewInput { surface?: Surface; agent?: string; dataset?: string; documentId?: string; asUser?: string }
export const previewApi = (pid: string, body: PreviewInput) => api<PromptPreview>(`/v1/projects/${encodeURIComponent(pid)}/ai/prompt/preview`, { method: 'POST', body })

// ------------------------------------------------------------------------------------------------ agents
export interface AiAgent {
  id: string; slug: string; name: string; description: string; icon: string | null; kind: 'assistant' | 'actions' | 'custom'; builtin: boolean; enabled: boolean
  identity: 'delegated' | 'own'; autonomy: 'suggest' | 'approve' | 'auto'; requireApproval: string[]; version: number; createdAt: string; updatedAt: string
  limits?: Record<string, number>
}
const agentsBase = (pid: string) => `/v1/projects/${encodeURIComponent(pid)}/ai/agents`
export const agentsApi = (pid: string) => ({
  list: () => api<{ agents: AiAgent[] }>(agentsBase(pid)).then((r) => r.agents),
  update: (id: string, body: { name?: string; description?: string }) => api<{ agent: AiAgent; changed: string[] }>(`${agentsBase(pid)}/${encodeURIComponent(id)}`, { method: 'PUT', body }),
  setEnabled: (id: string, enabled: boolean) => api<{ agent: AiAgent; changed: string[] }>(`${agentsBase(pid)}/${encodeURIComponent(id)}`, { method: 'PUT', body: { enabled } }),
})
export const useAgents = (pid: string, enabled = true) => useQuery({ queryKey: instructionKeys.agents(pid), queryFn: () => agentsApi(pid).list(), enabled, retry: false, staleTime: 15_000 })

// ------------------------------------------------------------------------------------------------ labels and limits
/** Characters of one body (always and auto); on-request bodies may be longer. Always-on total of one prompt. */
export const MAX_BODY = 8_000
export const MAX_ON_REQUEST_BODY = 32_000
export const MAX_ALWAYS_CHARS = 24_000
export const MAX_TITLE = 80
export const MAX_DESCRIPTION = 500
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,47}$/
/** "Brand voice" → "brand-voice" (the server's slugOf). */
export const slugOf = (title: string) => slugify(title, 48) || 'instruction'
/** How an instruction reads in a prompt: what the budget counts (the server's renderInstruction + the separator). */
export const renderedChars = (title: string, body: string) => `## ${title}\n${body.trim()}`.length + 2

export const LEVEL_LABEL: Record<InstructionLevel, string> = { instance: 'Server', organization: 'Organization', project: 'Project', dataset: 'Dataset', agent: 'Agent', user: 'Personal' }
export const ACTIVATION_LABEL: Record<Activation, string> = { always: 'Always', auto: 'Some content', on_request: 'When needed' }
export const ACTIVATION_HINT: Record<Activation, string> = {
  always: 'Every time AI writes or answers.',
  auto: 'For the document types or languages you pick.',
  on_request: 'The AI sees only the title and description, and reads the text when it helps.',
}
/** The surfaces a person picks (agent_run comes with custom agents). */
export const SURFACE_OPTIONS: { id: Surface; label: string; hint: string }[] = [
  { id: 'assistant', label: 'Assistant', hint: 'The Studio assistant' },
  { id: 'action', label: 'AI actions', hint: 'The ✨ actions, saved actions and the ai.action steps' },
  { id: 'translation', label: 'Translation', hint: 'AI translation' },
  { id: 'plugin', label: 'Plugins', hint: 'Plugins that call the model' },
  { id: 'mcp', label: 'MCP agents', hint: 'What external agents read' },
  { id: 'automation', label: 'Automation labels', hint: 'ai.classify and ai.extract: only when listed here' },
]
export const SURFACE_LABEL: Record<Surface, string> = { assistant: 'Assistant', agent_run: 'Agent runs', action: 'AI actions', automation: 'Automation labels', translation: 'Translation', plugin: 'Plugins', mcp: 'MCP agents' }
/** The surfaces the preview shows (agent_run: one custom agent's run). */
export const PREVIEW_SURFACES: Surface[] = ['assistant', 'agent_run', 'action', 'automation', 'translation', 'plugin', 'mcp']

export const HIDDEN_REASON: Record<HiddenReason | 'dropped', string> = {
  replaced: 'replaced by a more specific instruction', switched_off: 'switched off here', disabled: 'turned off', pending: 'waiting for a person to accept it',
  other_surface: 'limited to other surfaces', other_persona: 'limited to personas that are not picked', no_match: 'its conditions do not match this task', dropped: 'left out: the always-on instructions were over the 24,000-character budget',
  expired: 'past its expiry date',
}

/** A principal key ("user:usr_…", "token:tok_…") in words. */
export function whoLabel(key: string | null | undefined, members?: Map<string, string>): string {
  if (!key) return 'Unknown'
  const [kind, id] = key.includes(':') ? key.split(/:(.*)/s) : ['user', key]
  if (kind === 'user') return members?.get(id) ?? 'A person'
  if (kind === 'token') return 'An API token'
  if (kind === 'code') return 'Settings as code'
  return key
}

/** One version as text, for the line diff: the fields a save changes, then the body. */
export function versionText(v: Pick<InstructionVersion, 'title' | 'description' | 'activation' | 'appliesTo' | 'locked' | 'enabled' | 'replaces' | 'body'>): string {
  const a = v.appliesTo ?? {}
  const lines = [
    `Title: ${v.title}`,
    ...(v.description ? [`Description: ${v.description}`] : []),
    `Activation: ${ACTIVATION_LABEL[v.activation] ?? v.activation}`,
    ...(a.types?.length ? [`Types: ${a.types.join(', ')}`] : []),
    ...(a.fields?.length ? [`Fields: ${a.fields.join(', ')}`] : []),
    ...(a.locales?.length ? [`Languages: ${a.locales.join(', ')}`] : []),
    ...(a.personas?.length ? [`Personas: ${a.personas.join(', ')}`] : []),
    `Surfaces: ${a.surfaces?.length ? a.surfaces.map((s) => SURFACE_LABEL[s] ?? s).join(', ') : 'Every surface (not automation labels)'}`,
    ...(v.locked ? ['Locked: yes'] : []),
    ...(v.replaces ? [`Replaces: ${v.replaces}`] : []),
    `On: ${v.enabled ? 'yes' : 'no'}`,
    '',
    ...v.body.split('\n'),
  ]
  return lines.join('\n')
}

/** TES-944: the first sentence of an instruction's text, without its Markdown marks (the lists). */
export function firstSentence(body: string): string {
  const lines = body.split('\n').map((l) => l.trim()).filter((l) => l && !/^#{1,6}\s/.test(l)).map((l) => l.replace(/^(?:[>*+-]|\d+[.)])\s+/, '').replace(/(\*{1,3}|`+)([^*`]+)\1/g, '$2'))
  // "When you write about a product:" says little without the rule after it.
  const text = lines[0]?.endsWith(':') && lines[1] ? `${lines[0]} ${lines[1]}` : lines[0] ?? body.trim()
  return /^.{12,}?[.!?](?=\s)/.exec(text)?.[0] ?? text
}
/** TES-944: does the draft use an option that the editor keeps under Advanced? */
export const usesAdvanced = (d: InstructionDraft) =>
  d.activation === 'on_request' || !!d.description || d.fields.length > 0 || !!d.surfaces || d.personas.length > 0 || !!d.replaces || !!d.expiresAt || d.locked

/** The editor's draft of an instruction (also what a new one starts from). */
export interface InstructionDraft {
  level: InstructionLevel; dataset: string; agent: string
  slug: string; slugTouched: boolean; title: string; description: string; body: string; activation: Activation
  types: string[]; fields: string[]; locales: string[]; surfaces: Surface[] | null
  /** TES-777: only while the assistant answers as one of these personas (empty: every persona). */
  personas: string[]
  locked: boolean; replaces: string | null; enabled: boolean
  /** TES-551 (M4): the expiry date (YYYY-MM-DD, the end of that day UTC), '' for none. */
  expiresAt: string
}
export function draftOf(i: Instruction | null, defaults: Partial<InstructionDraft> = {}): InstructionDraft {
  if (!i) return { level: 'project', dataset: '', agent: '', slug: '', slugTouched: false, title: '', description: '', body: '', activation: 'always', types: [], fields: [], locales: [], surfaces: null, personas: [], locked: false, replaces: null, enabled: true, expiresAt: '', ...defaults }
  return {
    level: i.level, dataset: i.dataset ?? '', agent: i.agent ?? i.agentId ?? '', slug: i.slug, slugTouched: true, title: i.title, description: i.description, body: i.body, activation: i.activation,
    types: i.appliesTo.types ?? [], fields: i.appliesTo.fields ?? [], locales: i.appliesTo.locales ?? [], surfaces: i.appliesTo.surfaces?.length ? i.appliesTo.surfaces : null, personas: i.appliesTo.personas ?? [],
    locked: i.locked, replaces: i.replaces, enabled: i.enabled,
    // A pending proposal's own 30-day expiry is not the instruction's: accepting starts without one.
    expiresAt: i.status === 'pending' ? '' : i.expiresAt ? i.expiresAt.slice(0, 10) : '',
  }
}
/** The request body of a draft (level, dataset and agent only when creating at a project). */
export function inputOf(d: InstructionDraft, creating: boolean, scope: InstructionScope): InstructionInput {
  const appliesTo: AppliesTo = {}
  if (d.activation === 'auto') {
    if (d.types.length) appliesTo.types = d.types
    if (d.fields.length) appliesTo.fields = d.fields
    if (d.locales.length) appliesTo.locales = d.locales
  }
  if (d.surfaces?.length) appliesTo.surfaces = d.surfaces
  if (d.personas.length) appliesTo.personas = d.personas
  const where = creating && scope.kind === 'project'
    ? { level: d.level as 'project' | 'dataset' | 'agent', ...(d.level === 'dataset' ? { dataset: d.dataset } : {}), ...(d.level === 'agent' ? { agent: d.agent } : {}) }
    : {}
  return {
    ...where, ...(creating && d.slug ? { slug: d.slug } : {}), title: d.title.trim(), description: d.description.trim(), body: d.body, activation: d.activation, appliesTo,
    ...(d.level === 'instance' || d.level === 'organization' ? { locked: d.locked } : {}), replaces: d.replaces, enabled: d.enabled,
    expiresAt: d.expiresAt || null,
  }
}

/** The server answers a dry run or a save with these errors when the effect is refused (shown in the editor). */
export const isRefusal = (e: unknown): e is ApiError => e instanceof ApiError && ['ai_instructions_too_large', 'ai_instruction_locked', 'ai_instruction_slug_taken', 'ai_instruction_limit', 'invalid_ai_instruction'].includes(e.code)
