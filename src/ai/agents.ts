// TES-551 (M1): agent profiles. An agent is a named, configured actor in a
// project: its instructions (level "agent"), tools from the MCP registry, model, autonomy, budget, limits and identity.
// M1 has the built-in agents only, created on first use for every project:
//
//   assistant   the Studio assistant (kind assistant, delegated, autonomy suggest: it reads and proposes). Its name and
//               switch were settings.ai.assistant { name, enabled }; how it answers is a persona (./personas.ts), and it
//               takes no new agent-level instructions (TES-966; stored ones keep working).
//   actions     the AI actions and saved actions (kind actions, delegated, single-shot). Its instructions are where an
//               admin adds "for every generated text …". Its name is fixed (TES-966), like digest's and craft's.
//
// TES-551 (M2): custom agents (kind custom, their own credential, budgets, background runs) are in ./custom-agents.ts
// and the `agents` module. Every save is a version (ai_agent_versions), like automations.
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { WriteScope } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { stmt } from '../store/sqlite/db.ts'
import { principalKey } from '../auth/permissions.ts'
import { AUTONOMY_LEVELS, type Autonomy, type TrustLevel } from './autonomy.ts'
import { parseJsonColumn } from '../lib/json.ts'
import { moduleEnabled, type ModuleName } from '../modules.ts'

export const AGENT_KINDS = ['assistant', 'actions', 'custom'] as const
export type AgentKind = (typeof AGENT_KINDS)[number]
export const BUILTIN_AGENTS = ['assistant', 'actions'] as const
/**
 * TES-819 (4): built-in agents of a module, listed while their module is on in the project (created on first use like
 * the others). `craft` answers in Craft (TES-1000: src/ai/assistant/craft.ts); its switch stops Craft and leaves the
 * assistant alone. `digest` writes the AI summary of a digest (src/digest/summary.ts); its switch stops every summary.
 */
export const MODULE_AGENTS = { craft: 'craft', digest: 'notifications' } as const satisfies Record<string, ModuleName>
export type BuiltinAgent = (typeof BUILTIN_AGENTS)[number] | keyof typeof MODULE_AGENTS
const isBuiltinSlug = (s: string): s is BuiltinAgent => (BUILTIN_AGENTS as readonly string[]).includes(s) || s in MODULE_AGENTS

export interface AgentLimits { maxSteps: number; maxToolCalls: number; maxOutputTokens: number; maxRunMinutes: number; maxWritesPerRun: number; runsPerDay: number; /** TES-551 (M2): a run's own budget (USD); 0 = none (the built-in agents of single calls); the assistant's: of one message */ maxRunUsd: number
  /** TES-551 (M6): tasks one run may hand to other agents (delegate_to_agent), 0 to 3; 0 = it never delegates. */
  maxDelegations: number }
export interface AgentProfile {
  id: string; projectId: string; slug: string; name: string; description: string; icon: string | null; kind: AgentKind
  /** The kill switch of this agent (the assistant: whether people may use it). */
  enabled: boolean
  identity: 'delegated' | 'own'; credentialId: string | null
  tools: { toolsets: string[]; allow?: string[]; deny?: string[] }
  /** writeScope (TES-583): the documents, fields and languages its runs may change. */
  scope: { datasets?: string[]; types?: { read?: string[]; write?: string[] }; writeScope?: WriteScope }
  models: unknown[] | null
  autonomy: Autonomy
  requireApproval: string[]
  budget: { limitUsd: number; period: string } | null
  limits: AgentLimits
  version: number; createdAt: string; updatedAt: string
  /** TES-551 (M2): a custom agent's role (its credential's), the principal key of its owner, why the server turned it off. */
  role: 'viewer' | 'contributor' | 'editor' | null; ownerId: string | null; paused: { code: string; message: string; at: string } | null
  /** TES-551 (M6): the organization template this custom agent was copied from (src/ai/agent-templates.ts), or null. */
  template: AgentTemplateRef | null
  /** TES-773: how it acts per action (src/ai/autonomy.ts trustOf): a tool name or policy entry → propose, notify or silent. */
  trust: Record<string, TrustLevel>
  /** TES-773: runs nobody started by hand (automations, schedules, standing goals) wait until `to` in these hours. */
  quietHours: QuietHours | null
}
export interface QuietHours { from: string; to: string; timezone: string }
export interface AgentTemplateRef {
  templateId: string; organizationId: string; slug: string; version: number
  /**
   * TES-551: the template's values the copy last took (at the copy, or at its last update from the template), so an
   * update tells the project's own changes (its overrides, kept) from the template's (taken). Instructions as a hash.
   * Absent on copies made before it was recorded (src/ai/agent-templates.ts falls back to the agent's first version).
   */
  base?: TemplateBase
}
/** The fields of a template a copy takes, as last taken (see AgentTemplateRef.base). */
export interface TemplateBase {
  description: string; icon: string | null; role: string; tools: AgentProfile['tools']; autonomy: string; requireApproval: string[]
  budget: AgentProfile['budget']; limits: Partial<AgentLimits>; instructions: string
}

/**
 * The assistant's loop limits for one message. TES-932: enough for writing an article or checking a type; what one
 * message may cost (maxRunUsd) is the guard, the counts only stop a loop that goes nowhere.
 */
export const ASSISTANT_LIMITS: AgentLimits = { maxSteps: 20, maxToolCalls: 60, maxOutputTokens: 12_000, maxRunMinutes: 10, maxWritesPerRun: 0, runsPerDay: 0, maxRunUsd: 1, maxDelegations: 0 }
/** TES-1000: one message in Craft builds a whole piece of work, so it may take longer and cost more than the panel's. */
export const CRAFT_LIMITS: AgentLimits = { ...ASSISTANT_LIMITS, maxSteps: 60, maxToolCalls: 200, maxRunMinutes: 20, maxRunUsd: 3 }
const ACTION_LIMITS: AgentLimits = { maxSteps: 1, maxToolCalls: 0, maxOutputTokens: 16000, maxRunMinutes: 5, maxWritesPerRun: 20, runsPerDay: 0, maxRunUsd: 0, maxDelegations: 0 }
/** TES-551 (M6): a custom agent's delegations per run when its stored limits do not say (agents made before M6). */
export const DEFAULT_MAX_DELEGATIONS = 3

const DEFAULTS: Record<BuiltinAgent, Pick<AgentProfile, 'name' | 'description' | 'kind' | 'enabled' | 'autonomy' | 'tools' | 'limits'>> = {
  assistant: { name: 'Assistant', description: 'The AI assistant of the Studio: it reads with the person\'s access and proposes changes the person applies.', kind: 'assistant', enabled: false,
    autonomy: 'suggest', tools: { toolsets: ['assistant'] }, limits: ASSISTANT_LIMITS },
  actions: { name: 'AI actions', description: 'The AI actions of the editor and the saved actions: one call that writes fields of one document, as a proposal or into the draft.', kind: 'actions', enabled: true,
    autonomy: 'approve', tools: { toolsets: [] }, limits: ACTION_LIMITS },
  // TES-1000: on from the start: who may use it is decided by the assistant's own switch and the craft module.
  craft: { name: 'Craft', description: 'Craft, the screen for building with AI: it plans and builds content types, content and settings with the person\'s access, and proposes changes the person applies.', kind: 'assistant', enabled: true,
    autonomy: 'suggest', tools: { toolsets: ['assistant'] }, limits: CRAFT_LIMITS },
  // TES-819 (4): a single call like an action (kind actions), which only writes text for a digest; it changes nothing.
  digest: { name: 'Digest summaries', description: 'Writes the AI summary that opens a digest (when the digest turns it on), from what that copy of the digest tells. One call per distinct copy in a run.', kind: 'actions', enabled: true,
    autonomy: 'suggest', tools: { toolsets: [] }, limits: { ...ACTION_LIMITS, maxOutputTokens: 600, maxWritesPerRun: 0 } },
}

/** TES-966: only the assistant has a name of its own (the panel's title). The other built-in agents keep the server's, whatever is stored. */
export const hasFixedName = (a: { slug: string; kind: string }): boolean => a.kind !== 'custom' && a.slug !== 'assistant' && isBuiltinSlug(a.slug)
/** An agent's name from its row (also for code that reads ai_agents itself: src/ai/log.ts). */
export const agentNameOf = (r: { slug: string; kind: string; name: string }): string => (hasFixedName(r) ? DEFAULTS[r.slug as BuiltinAgent].name : r.name)

type Row = Record<string, unknown>
const fromRow = (r: Row): AgentProfile => ({
  id: String(r.id), projectId: String(r.project_id), slug: String(r.slug), name: agentNameOf({ slug: String(r.slug), kind: String(r.kind), name: String(r.name) }), description: String(r.description ?? ''), icon: (r.icon as string | null) ?? null,
  kind: r.kind as AgentKind, enabled: r.enabled === 1 || r.enabled === true || r.enabled === '1', identity: r.identity === 'own' ? 'own' : 'delegated', credentialId: (r.credential_id as string | null) ?? null,
  tools: parseJsonColumn(r.tools, { toolsets: [] }), scope: parseJsonColumn(r.scope, {}), models: parseJsonColumn(r.models, null), autonomy: (AUTONOMY_LEVELS as readonly unknown[]).includes(r.autonomy) ? r.autonomy as Autonomy : 'approve',
  requireApproval: parseJsonColumn(r.require_approval, []), budget: parseJsonColumn(r.budget, null),
  // TES-932: nobody can change the limits of a built-in agent, so they are the server's, not the ones stored when the project was new.
  limits: r.kind !== 'custom' && isBuiltinSlug(String(r.slug)) ? DEFAULTS[r.slug as BuiltinAgent].limits : { ...ASSISTANT_LIMITS, maxDelegations: DEFAULT_MAX_DELEGATIONS, ...parseJsonColumn<Partial<AgentLimits>>(r.limits, {}) },
  version: Number(r.version ?? 1), createdAt: String(r.created_at), updatedAt: String(r.updated_at),
  role: r.role === 'viewer' || r.role === 'contributor' || r.role === 'editor' ? r.role : null, ownerId: (r.owner_id as string | null) ?? null, paused: parseJsonColumn(r.paused, null),
  template: parseJsonColumn<AgentTemplateRef | null>(r.template, null),
  trust: parseJsonColumn<Record<string, TrustLevel>>(r.trust, {}), quietHours: parseJsonColumn<QuietHours | null>(r.quiet_hours, null),
})

const row = (app: App, projectId: string, slug: string) => stmt(app.admin.db, 'SELECT * FROM ai_agents WHERE project_id = ? AND slug = ?').get(projectId, slug) as Row | undefined

function insertBuiltin(app: App, projectId: string, slug: BuiltinAgent): AgentProfile {
  const d = DEFAULTS[slug]
  const now = nowIso()
  const id = newId('agt')
  stmt(app.admin.db, `INSERT INTO ai_agents (id, project_id, slug, name, description, kind, enabled, identity, tools, autonomy, require_approval, limits, version, created_at, updated_at)
    VALUES (?,?,?,?,?,?,?,'delegated',?,?,'[]',?,1,?,?) ON CONFLICT (project_id, slug) DO NOTHING`).run(id, projectId, slug, d.name, d.description, d.kind, d.enabled ? 1 : 0, JSON.stringify(d.tools), d.autonomy, JSON.stringify(d.limits), now, now)
  const a = fromRow(row(app, projectId, slug)!)
  if (a.id === id) saveVersion(app, a, null)
  return a
}

function saveVersion(app: App, a: AgentProfile, by: string | null) {
  stmt(app.admin.db, 'INSERT INTO ai_agent_versions (agent_id, version, data, saved_by, saved_at) VALUES (?,?,?,?,?)').run(a.id, a.version, JSON.stringify(a), by, nowIso())
}

/** The project's built-in agent (created on first use). */
/** The fields in the words of the agent page, for the activity sentence ("Changed the SEO reviewer agent (trust per action, quiet hours)");
 *  `details.fields` keeps the keys for agents and filters. */
const FIELD_TEXT: Record<string, string> = {
  name: 'name', description: 'description', icon: 'icon', enabled: 'on or off', role: 'role', tools: 'tools', scope: 'scope', models: 'models', autonomy: 'autonomy',
  requireApproval: 'ask-first list', budget: 'budget', limits: 'limits', instructions: 'instructions', trust: 'trust per action', quietHours: 'quiet hours',
}
export const agentFieldsText = (keys: string[]) => keys.map((k) => FIELD_TEXT[k] ?? k).join(', ')

export function builtinAgent(app: App, projectId: string, slug: BuiltinAgent): AgentProfile {
  const r = row(app, projectId, slug)
  return r ? fromRow(r) : insertBuiltin(app, projectId, slug)
}

/** Every agent of a project (the built-ins first). */
export function listAgents(app: App, projectId: string): AgentProfile[] {
  for (const s of BUILTIN_AGENTS) builtinAgent(app, projectId, s)
  // TES-819 (4): a module's agent is listed while its module is on (and kept, switch included, while it is off).
  const off = new Set<string>()
  for (const [slug, module] of Object.entries(MODULE_AGENTS)) {
    let on = false
    try { on = moduleEnabled(app, module, projectId) } catch { on = false }
    if (on) builtinAgent(app, projectId, slug as BuiltinAgent); else off.add(slug)
  }
  const all = (stmt(app.admin.db, 'SELECT * FROM ai_agents WHERE project_id = ? ORDER BY created_at, id').all(projectId) as Row[]).map(fromRow).filter((a) => a.kind === 'custom' || !off.has(a.slug))
  const order = [...BUILTIN_AGENTS, ...Object.keys(MODULE_AGENTS)]
  const rank = (a: AgentProfile) => { const i = order.indexOf(a.slug); return a.kind !== 'custom' && i >= 0 ? i : order.length }
  return all.map((a, i) => ({ a, i })).sort((x, y) => rank(x.a) - rank(y.a) || x.i - y.i).map((x) => x.a)
}

/** An agent by id or slug, or 404 ai_agent_not_found. */
export function getAgent(app: App, projectId: string, idOrSlug: string): AgentProfile {
  if (isBuiltinSlug(idOrSlug)) return builtinAgent(app, projectId, idOrSlug)
  const r = stmt(app.admin.db, 'SELECT * FROM ai_agents WHERE project_id = ? AND (id = ? OR slug = ?)').get(projectId, idOrSlug, idOrSlug) as Row | undefined
  if (!r) throw new SepareError(404, 'ai_agent_not_found', `No agent ${JSON.stringify(idOrSlug)} in this project`, { hint: `GET /v1/projects/${projectId}/ai/agents (MCP list_ai_agents) lists them; the built-in ones are ${BUILTIN_AGENTS.join(' and ')}` })
  return fromRow(r)
}

/**
 * TES-551 review: an agent's kill switch, enforced before any model call: 403 ai_agent_disabled when it is off.
 * The actions agent covers AI actions, saved AI actions (also in bulk and in automations) and ctx.llm.action.
 */
export function assertAgentEnabled(app: App, projectId: string, slug: BuiltinAgent): AgentProfile {
  const a = builtinAgent(app, projectId, slug)
  if (!a.enabled) {
    throw new SepareError(403, 'ai_agent_disabled', `The ${a.name} agent is turned off in this project`, { details: { agent: a.slug },
      hint: `A project admin turns it on again: PUT /v1/projects/${projectId}/ai/agents/${a.slug} { "enabled": true } (Settings › AI › Agents)` })
  }
  return a
}

/** An agent id of this project, or null (instructions of a deleted agent go with it). */
export function agentOfProject(app: App, projectId: string, agentId: string): AgentProfile | null {
  try { return getAgent(app, projectId, agentId) } catch { return null }
}

/** The agents that answer to `access`'s project, in their public shape. */
export const agentView = (a: AgentProfile) => ({
  id: a.id, slug: a.slug, name: a.name, description: a.description, icon: a.icon, kind: a.kind, builtin: a.kind !== 'custom', enabled: a.enabled,
  identity: a.identity, tools: a.tools, scope: a.scope, models: a.models, autonomy: a.autonomy, requireApproval: a.requireApproval, budget: a.budget, limits: a.limits,
  trust: a.trust, quietHours: a.quietHours, // TES-773
  version: a.version, createdAt: a.createdAt, updatedAt: a.updatedAt,
})

const bad = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_ai_agent', `${field}: ${message}`, { details: { field }, hint: hint ?? 'docs/guides/ai-assistant.md#the-assistant-agent lists what a built-in agent may change' })

/**
 * Change a built-in agent: name (the assistant's only), description, enabled. M1 changes nothing else (custom agents, autonomy, tools and
 * budgets come with the agents module). Returns the agent and the fields that changed; `dryRun` saves nothing.
 */
export function updateAgent(app: App, access: Access, idOrSlug: string, body: Record<string, unknown>, opts: { dryRun?: boolean } = {}): { agent: AgentProfile; changed: string[] } {
  const a = getAgent(app, access.projectId, idOrSlug)
  const allowed = ['name', 'description', 'enabled']
  const ignored = ['id', 'slug', 'kind', 'builtin', 'version', 'createdAt', 'updatedAt', 'icon', 'identity', 'tools', 'scope', 'models', 'autonomy', 'requireApproval', 'budget', 'limits', 'trust', 'quietHours']
  const extra = Object.keys(body).filter((k) => !allowed.includes(k) && !ignored.includes(k))
  if (extra.length) throw bad(extra[0], `unknown field (fields: ${allowed.join(', ')})`)
  const locked = ignored.slice(8).filter((k) => k in body && JSON.stringify(body[k]) !== JSON.stringify((a as unknown as Record<string, unknown>)[k]))
  if (locked.length) {
    throw new SepareError(422, 'ai_agent_setting_unavailable', `${locked.join(', ')} of a built-in agent cannot change yet`, { details: { fields: locked },
      hint: 'Custom agents with their own tools, autonomy, models and budgets come with the agents module; the built-in agents change name, description and enabled' })
  }
  const next = { ...a }
  if ('name' in body) {
    const n = typeof body.name === 'string' ? body.name.trim() : ''
    if (!n || n.length > 60) throw bad('name', 'must be a name of 1 to 60 characters', 'For example "Assistant" or "Editor\'s helper"')
    if (n !== a.name && hasFixedName(a)) {
      throw new SepareError(422, 'ai_agent_setting_unavailable', `The name of the built-in agent ${a.slug} is fixed ("${a.name}")`, { details: { fields: ['name'] }, hint: 'Leave name out; enabled turns the agent on or off. Only the assistant and custom agents have a name you choose' })
    }
    next.name = n
  }
  if ('description' in body) {
    if (typeof body.description !== 'string' || body.description.length > 500) throw bad('description', 'must be a text of at most 500 characters')
    next.description = body.description.trim()
  }
  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') throw bad('enabled', 'must be true or false')
    next.enabled = body.enabled
  }
  const changed = allowed.filter((k) => JSON.stringify((a as unknown as Record<string, unknown>)[k]) !== JSON.stringify((next as unknown as Record<string, unknown>)[k]))
  if (!changed.length || opts.dryRun) return { agent: next, changed }
  const now = nowIso()
  stmt(app.admin.db, 'UPDATE ai_agents SET name = ?, description = ?, enabled = ?, version = version + 1, updated_at = ? WHERE id = ?').run(next.name, next.description, next.enabled ? 1 : 0, now, a.id)
  const saved = getAgent(app, access.projectId, a.id)
  saveVersion(app, saved, principalKey(access.principal))
  app.activity.record({ action: 'ai.agent_updated', category: 'settings', projectId: access.projectId, actor: access, target: { type: 'ai_agent', id: a.id, label: saved.name },
    summary: `Changed the ${saved.name} agent (${agentFieldsText(changed)})`, details: { agent: a.slug, fields: changed, enabled: saved.enabled, version: saved.version } })
  return { agent: saved, changed }
}

/** Settings as code and the seed: set a built-in agent's switch (and the assistant's name) without an access (no activity entry). */
export function setBuiltin(app: App, projectId: string, slug: BuiltinAgent, v: { name?: string; enabled?: boolean }) {
  const a = builtinAgent(app, projectId, slug)
  const name = !hasFixedName(a) && typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 60) : a.name
  const enabled = typeof v.enabled === 'boolean' ? v.enabled : a.enabled
  if (name === a.name && enabled === a.enabled) return a
  stmt(app.admin.db, 'UPDATE ai_agents SET name = ?, enabled = ?, version = version + 1, updated_at = ? WHERE id = ?').run(name, enabled ? 1 : 0, nowIso(), a.id)
  const saved = builtinAgent(app, projectId, slug)
  saveVersion(app, saved, null)
  return saved
}
