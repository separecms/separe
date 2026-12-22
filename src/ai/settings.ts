// 0.37 (TES-372): AI governance per project, stored in `project.settings.ai` (internal/PLAN-0.37.md, decisions 2, 4b
// and 8). Who may change what:
//
//   enabled, models, budget, logRetentionDays   instance admins only (the server's money and the provider)
//   roles, knowledge, privateMedia, connection  project admins (and instance admins) (TES-457, TES-549, TES-864)
//
// TES-551: the assistant's name and switch are its agent profile (src/ai/agents.ts, PUT …/ai/agents/assistant), and
// the persona, the house rules and the AI context entries are instructions (src/ai/instructions/).
//
// A field counts as changed only when its value differs from the stored one, so a project admin may send the whole
// object back unchanged. Changes go through PATCH /v1/projects/:pid/ai (MCP update_settings section "ai"); the generic
// PATCH /v1/projects/:pid refuses `settings.ai`.
//
// 0.38 (TES-383): `models` is the project's own model set: null (the instance chain) or an ordered list of entries
// { provider: <connection id of Server admin › AI>, model: <any model that connection serves>, vision?, priceInput?, priceOutput? }.
// The keys stay with the connection; the project only names it. `budget` is { limitUsd, period: day | week | month } or
// null (src/ai/budget.ts); a limit of 0 is unlimited.
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { BUILTIN_ROLES } from '../identity/service.ts'
import { instanceConnections } from './instance.ts'
import { stmt } from '../store/sqlite/db.ts' // TES-844: the custom agents a suggestion rule may name

// Here and not in budget.ts: the budget reads the log and the connection, which both read these settings (an import cycle).
export const BUDGET_PERIODS = ['day', 'week', 'month'] as const
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number]
export interface AiBudget { limitUsd: number; period: BudgetPeriod }

/** One model of a project's own set. */
export interface ProjectAiModel {
  /** The id of a connection (provider) of Server admin › AI: its key and endpoint are used. */
  provider: string
  /** Any model id the connection serves (its catalog, or typed by hand). */
  model: string
  /** Accepts images: true / false set by hand, null = as the provider says (Anthropic: yes; OpenRouter: its catalog). */
  vision: boolean | null
  /** What the OpenRouter catalog said when this was saved (server-managed; null: not known). */
  visionDetected: boolean | null
  /** USD per million tokens, for cost reporting (null: the provider's own report, or unknown). */
  priceInput: number | null
  priceOutput: number | null
}

export interface ProjectAiSettings {
  /** Default false. Instance admin only. Instance admins use AI in every project, also while this is off. */
  enabled: boolean
  /** The project's own models in order (the first answers, the rest are fallbacks); null = the instance chain. Instance admin only. */
  models: ProjectAiModel[] | null
  /**
   * TES-864: whose connection the project uses: `auto` (its own models, else the organization's connection, else the
   * server's), `organization` or `instance` (src/ai/connection.ts). Project admin.
   */
  connection: ConnectionChoice
  /** Spend limit per period (UTC) on the server's models, USD; null or a limit of 0 = unlimited. Instance admin only. */
  budget: AiBudget | null
  /** Built-in role names and custom role ids whose members may use AI. Default ['owner', 'admin']. Project admin. */
  roles: string[]
  /** Datasets (and types) the assistant reads as knowledge besides the open dataset, always with the user's own access. Project admin. */
  knowledge: { sources: { dataset: string; types?: string[] }[] }
  /** Days the AI log (calls and bodies) is kept, 7–3650 (default 90). Instance admin only. */
  logRetentionDays: number
  /**
   * TES-457, TES-549: may media of the project's private datasets be sent to the AI provider (transcripts, AI tags)?
   * Default false. Private files (form uploads) are never sent. Project admin.
   */
  privateMedia: boolean
  /**
   * TES-773: what happens to an agent run's suggestions (proposed edits) by document type and field: show (a proposal
   * in Tasks; the default), hide (dropped) or apply (written into the draft at once, revertible from the run). Project
   * admin. The most specific rule wins (a type over "*", a longer field path over a shorter one, a path over "*", then
   * one agent over every agent). TES-844: the rules cover the runs of custom agents only (`agent`: one custom agent's
   * slug, or "*" for every custom agent); the Studio assistant and the AI actions always show their proposals.
   */
  suggestions: SuggestionRule[]
}
export const CONNECTION_CHOICES = ['auto', 'organization', 'instance'] as const
export type ConnectionChoice = (typeof CONNECTION_CHOICES)[number]
export const SUGGESTION_MODES = ['show', 'hide', 'apply'] as const
export type SuggestionMode = (typeof SUGGESTION_MODES)[number]
/** TES-844: `agent` is the custom agent a rule covers (its slug), or "*" for every custom agent (the default). */
export interface SuggestionRule { type: string; field: string; mode: SuggestionMode; agent: string }
const MAX_SUGGESTION_RULES = 50

/** TES-773: the rule for one changed field of a document type, made by a custom agent (TES-844: its slug), or "show" when none matches. */
export function suggestionMode(rules: readonly SuggestionRule[], type: string, path: string, agent: string): SuggestionMode {
  let best: SuggestionRule | null = null
  const score = (r: SuggestionRule) => (r.type === '*' ? 0 : 1000) * 2 + (r.field === '*' ? 0 : r.field.length + 1) * 2 + ((r.agent ?? '*') === '*' ? 0 : 1)
  for (const r of rules) {
    if ((r.agent ?? '*') !== '*' && r.agent !== agent) continue
    if (r.type !== '*' && r.type !== type) continue
    if (r.field !== '*' && r.field !== path && !path.startsWith(`${r.field}.`) && !path.startsWith(`${r.field}[`)) continue
    if (!best || score(r) > score(best)) best = r
  }
  return best?.mode ?? 'show'
}

export const INSTANCE_AI_FIELDS = ['enabled', 'models', 'budget', 'logRetentionDays'] as const
export const PROJECT_AI_FIELDS = [/** TES-864 */ 'connection', 'roles', 'knowledge', 'privateMedia', /** TES-773 */ 'suggestions'] as const
const ALL_FIELDS: readonly string[] = [...INSTANCE_AI_FIELDS, ...PROJECT_AI_FIELDS]
const MAX_ROLES = 50
const MAX_SOURCES = 20
export const MAX_PROJECT_MODELS = 10
const MAX_BUDGET = 1_000_000

export const defaultAiSettings = (): ProjectAiSettings => ({
  enabled: false, models: null, connection: 'auto', budget: null, roles: ['owner', 'admin'],
  knowledge: { sources: [] }, logRetentionDays: 90, privateMedia: false, suggestions: [],
})

const strList = (v: unknown): string[] | null => Array.isArray(v) ? [...new Set(v.filter((x) => typeof x === 'string' && x.trim()).map((x) => (x as string).trim()))] : null
const numOrNull = (v: unknown): number | null => typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null
const boolOrNull = (v: unknown): boolean | null => typeof v === 'boolean' ? v : null

/** A stored model entry; null when unusable. */
function storedModel(v: unknown): ProjectAiModel | null {
  if (!isObj(v) || typeof v.provider !== 'string' || typeof v.model !== 'string' || !v.provider || !v.model.trim()) return null
  return { provider: v.provider, model: v.model.trim(), vision: boolOrNull(v.vision), visionDetected: boolOrNull(v.visionDetected), priceInput: numOrNull(v.priceInput), priceOutput: numOrNull(v.priceOutput) }
}

/** A stored budget as { limitUsd, period }; null for none. */
export function storedBudget(raw: Record<string, unknown>): AiBudget | null {
  const b = raw.budget
  if (isObj(b) && numOrNull(b.limitUsd) !== null && (BUDGET_PERIODS as readonly string[]).includes(b.period as string)) return { limitUsd: b.limitUsd as number, period: b.period as BudgetPeriod }
  return null
}

/** The stored value with defaults applied. Lenient: anything malformed falls back to the default for that field. */
export function normalizeAiSettings(raw: unknown): ProjectAiSettings {
  const d = defaultAiSettings()
  if (!isObj(raw)) return d
  const k = isObj(raw.knowledge) ? raw.knowledge : {}
  const days = Number(raw.logRetentionDays)
  const models = Array.isArray(raw.models) ? raw.models.map(storedModel).filter((m): m is ProjectAiModel => !!m).slice(0, MAX_PROJECT_MODELS) : []
  return {
    enabled: raw.enabled === true,
    models: models.length ? models : null,
    connection: CONNECTION_CHOICES.find((c) => c === raw.connection) ?? d.connection,
    budget: storedBudget(raw),
    roles: strList(raw.roles) ?? d.roles,
    knowledge: { sources: Array.isArray(k.sources) ? k.sources.filter((s): s is Record<string, unknown> => isObj(s) && typeof s.dataset === 'string')
      .map((s) => ({ dataset: s.dataset as string, ...(strList(s.types) ? { types: strList(s.types)! } : {}) })) : [] },
    logRetentionDays: Number.isInteger(days) && days >= 7 && days <= 3650 ? days : d.logRetentionDays,
    privateMedia: raw.privateMedia === true,
    suggestions: Array.isArray(raw.suggestions) ? raw.suggestions.filter((r): r is SuggestionRule => isObj(r) && typeof r.type === 'string' && typeof r.field === 'string' && (SUGGESTION_MODES as readonly unknown[]).includes(r.mode))
      .map((r) => ({ type: r.type, field: r.field, mode: r.mode, agent: typeof r.agent === 'string' && r.agent ? r.agent : '*' })).slice(0, MAX_SUGGESTION_RULES) : [],
  }
}

/** The project's AI settings, normalized (defaults for a project that never set any). */
export function readProjectAiSettings(app: App, projectId: string): ProjectAiSettings {
  return normalizeAiSettings(app.admin.project(projectId)?.settings.ai)
}

const invalidSetting = (field: string, message: string, hint?: string) =>
  new SepareError(400, 'invalid_ai_settings', `${field}: ${message}`, { details: { field }, hint: hint ?? 'GET /v1/projects/<project>/ai shows the current settings; docs/guides/ai/projects.md#projects explains each field' })
const invalid = invalidSetting

/** Who is changing the settings. */
export interface AiEditor { instanceAdmin: boolean; projectAdmin: boolean }

/**
 * Validate a patch (any subset of the fields; `knowledge` replaces its sources) against the current
 * settings and the caller's authority. Returns the next settings and the fields that changed.
 */
export function applyAiPatch(app: App, projectId: string, current: ProjectAiSettings, body: Record<string, unknown>, who: AiEditor): { settings: ProjectAiSettings; changed: string[] } {
  const unknown = Object.keys(body).filter((k) => !ALL_FIELDS.includes(k))
  if (unknown.includes('assistant')) throw invalid('assistant', 'the assistant is an agent now', 'Its name and switch: PUT /v1/projects/<project>/ai/agents/assistant { name, enabled } (the Studio: Settings › AI › Agents); its persona: an instruction of the assistant agent (POST …/ai/instructions { level: "agent", agent: "assistant" })')
  if (unknown.includes('contexts')) throw invalid('contexts', 'AI context entries are instructions now', 'POST /v1/projects/<project>/ai/instructions (Settings › AI › Instructions): activation always, or on_request for reference material')
  if (unknown.length) throw invalid(unknown[0], `unknown field (fields: ${ALL_FIELDS.join(', ')})`)
  const next: ProjectAiSettings = structuredClone(current)

  if ('enabled' in body) {
    if (typeof body.enabled !== 'boolean') throw invalid('enabled', 'must be true or false')
    next.enabled = body.enabled
  }
  if ('models' in body) next.models = validateModels(app, body.models, current.models)
  if ('connection' in body) {
    const choice = CONNECTION_CHOICES.find((c) => c === body.connection)
    if (!choice) throw invalid('connection', `must be one of ${CONNECTION_CHOICES.join(', ')}`, 'auto: the project\'s own models, else the organization\'s connection, else the server\'s; organization: the organization\'s connection; instance: never the organization\'s')
    next.connection = choice
  }
  if ('budget' in body) next.budget = validateBudget(body.budget)
  if ('logRetentionDays' in body) {
    const v = body.logRetentionDays
    if (typeof v !== 'number' || !Number.isInteger(v) || v < 7 || v > 3650) throw invalid('logRetentionDays', 'must be a whole number of days from 7 to 3650', 'The default is 90')
    next.logRetentionDays = v
  }
  if ('roles' in body) next.roles = validateRoles(app, projectId, body.roles)
  if ('knowledge' in body) next.knowledge = validateKnowledge(app, projectId, body.knowledge)
  if ('suggestions' in body) next.suggestions = validateSuggestions(app, projectId, body.suggestions)
  if ('privateMedia' in body) {
    if (typeof body.privateMedia !== 'boolean') throw invalid('privateMedia', 'must be true or false', 'true lets AI tags and transcripts send the media of private datasets to the AI provider; private files (form uploads) are never sent')
    next.privateMedia = body.privateMedia
  }

  const changed = ALL_FIELDS.filter((f) => JSON.stringify((current as unknown as Record<string, unknown>)[f]) !== JSON.stringify((next as unknown as Record<string, unknown>)[f]))
  if (!who.instanceAdmin) {
    const denied = changed.filter((f) => (INSTANCE_AI_FIELDS as readonly string[]).includes(f))
    if (denied.length) {
      throw new SepareError(403, 'forbidden', `Only an instance admin may change ${denied.join(', ')}`, {
        details: { required: 'instance admin', fields: denied },
        hint: `Ask an instance admin to change ${denied.join(', ')} (Server admin › AI › Projects). Project admins change connection, roles, knowledge, privateMedia and suggestions`,
      })
    }
    if (changed.length && !who.projectAdmin) throw new SepareError(403, 'forbidden', 'Missing permission: admin', { details: { required: 'admin', fields: changed }, hint: 'A project admin or owner changes the project\'s AI connection, roles, knowledge and privateMedia' })
  }
  return { settings: next, changed }
}

const MODEL_FIELDS = ['provider', 'model', 'vision', 'priceInput', 'priceOutput', 'visionDetected']
const MODEL_EXAMPLE = '{ "provider": "openrouter", "model": "anthropic/claude-sonnet-5-5" }'

function price(field: string, v: unknown): number | null {
  if (v === null || v === undefined) return null
  if (typeof v !== 'number' || !Number.isFinite(v) || v < 0 || v > 100_000) throw invalid(field, 'must be null or a price in USD per million tokens (0 to 100000)', 'For example 3 for 3 USD per million input tokens; null uses the provider\'s own cost report')
  return Math.round(v * 1e6) / 1e6
}

/**
 * The project's own model set: null (the instance chain) or 1–10 entries naming a connection of Server admin › AI and any model
 * id. `visionDetected` is the server's (kept for an entry that stays; detected again on save for new ones).
 */
function validateModels(app: App, v: unknown, current: ProjectAiModel[] | null): ProjectAiModel[] | null {
  if (v === null) return null
  if (!Array.isArray(v) || !v.length) throw invalid('models', 'must be null (the instance default) or a non-empty list of models', `Each model is ${MODEL_EXAMPLE}; the first answers, the rest are fallbacks`)
  if (v.length > MAX_PROJECT_MODELS) throw invalid('models', `at most ${MAX_PROJECT_MODELS} models (the main model and ${MAX_PROJECT_MODELS - 1} fallbacks)`)
  const conns = instanceConnections(app)
  const connHint = conns.length ? `Connections of Server admin › AI: ${conns.map((c) => `${c.id} (${c.label})`).join(', ')}` : 'Add a provider in Server admin › AI first'
  const out: ProjectAiModel[] = []
  for (const [i, raw] of v.entries()) {
    const at = `models[${i}]`
    if (!isObj(raw)) throw invalid(at, 'must be an object', `For example ${MODEL_EXAMPLE}`)
    const extra = Object.keys(raw).filter((k) => !MODEL_FIELDS.includes(k))
    if (extra.length) throw invalid(`${at}.${extra[0]}`, `unknown field (${MODEL_FIELDS.slice(0, 5).join(', ')})`)
    if (typeof raw.provider !== 'string' || !conns.some((c) => c.id === raw.provider)) {
      throw invalid(`${at}.provider`, raw.provider === undefined || raw.provider === '' ? 'is required: the id of a connection of Server admin › AI' : `${JSON.stringify(raw.provider)} is not a connection of Server admin › AI`, connHint)
    }
    const model = typeof raw.model === 'string' ? raw.model.trim() : ''
    if (!model || model.length > 200 || !/^[\w.:/@+-]+$/.test(model)) {
      throw invalid(`${at}.model`, 'must be a model id of 1 to 200 characters (letters, digits and . : / @ + - _)', 'For example claude-sonnet-5-5, gpt-5.5, anthropic/claude-sonnet-5-5 (OpenRouter) or llama3.3:70b; POST /v1/instance/ai/models { "provider": "<id>" } lists a connection\'s models')
    }
    if (raw.vision !== undefined && raw.vision !== null && typeof raw.vision !== 'boolean') throw invalid(`${at}.vision`, 'must be true, false or null (as the provider says)')
    if (out.some((m) => m.provider === raw.provider && m.model === model)) throw invalid(at, `${raw.provider} ${model} is listed twice`)
    const before = current?.find((m) => m.provider === raw.provider && m.model === model)
    out.push({ provider: raw.provider, model, vision: (raw.vision as boolean | null | undefined) ?? null, visionDetected: before?.visionDetected ?? null,
      priceInput: price(`${at}.priceInput`, raw.priceInput), priceOutput: price(`${at}.priceOutput`, raw.priceOutput) })
  }
  return out
}

/** Exported for the test route (a draft model set). */
export const validateProjectModels = (app: App, v: unknown, current: ProjectAiModel[] | null) => validateModels(app, v, current)

/** Also the spending cap of an organization's connection (src/ai/instance.ts passes its own error). */
export function validateBudget(v: unknown, invalid: (field: string, message: string, hint?: string) => SepareError = invalidSetting): AiBudget | null {
  if (v === null) return null
  const hint = 'For example { "limitUsd": 25, "period": "month" }: 25 USD per calendar month (UTC). Periods: day (resets at 00:00 UTC), week (Monday 00:00 UTC), month (the 1st, 00:00 UTC). A limit of 0, or null, is unlimited'
  if (!isObj(v)) throw invalid('budget', 'must be null (unlimited) or { limitUsd, period }', hint)
  const extra = Object.keys(v).filter((k) => k !== 'limitUsd' && k !== 'period')
  if (extra.length) throw invalid(`budget.${extra[0]}`, 'unknown field (limitUsd, period)', hint)
  const l = v.limitUsd
  if (typeof l !== 'number' || !Number.isFinite(l) || l < 0 || l > MAX_BUDGET) throw invalid('budget.limitUsd', `must be a number of US dollars from 0 (unlimited) to ${MAX_BUDGET}; negative limits are refused`, hint)
  const period = v.period ?? 'month'
  if (!(BUDGET_PERIODS as readonly string[]).includes(period as string)) throw invalid('budget.period', `must be one of ${BUDGET_PERIODS.join(', ')}`, hint)
  return { limitUsd: Math.round(l * 100) / 100, period: period as BudgetPeriod }
}

function validateRoles(app: App, projectId: string, v: unknown): string[] {
  if (!Array.isArray(v)) throw invalid('roles', 'must be a list of role names and custom role ids', `Built-in roles: ${BUILTIN_ROLES.join(', ')}`)
  if (v.length > MAX_ROLES) throw invalid('roles', `at most ${MAX_ROLES} roles`)
  const out: string[] = []
  for (const [i, r] of v.entries()) {
    if (typeof r !== 'string' || !r.trim()) throw invalid(`roles[${i}]`, 'must be a role name or a custom role id')
    const name = r.trim()
    let id: string | null = (BUILTIN_ROLES as string[]).includes(name) ? name : null
    if (!id) {
      // feat/org-roles: a project role, or a role of the project's organization (Identity.roleRef resolves both).
      try { const ref = app.identity.roleRef(projectId, name); id = ref.roleId ?? ref.orgRoleId } catch { /* unknown below */ }
    }
    if (!id) {
      const oid = app.identity.orgs.ofProject(projectId)
      const customs = [...app.identity.store.roles(projectId), ...(oid ? app.identity.store.orgRoles(oid) : [])].map((x) => `${x.id} (${x.name})`)
      throw invalid(`roles[${i}]`, `unknown role ${JSON.stringify(name)}`, `Built-in roles: ${BUILTIN_ROLES.join(', ')}${customs.length ? `; custom roles: ${customs.join(', ')}` : ''}`)
    }
    if (!out.includes(id)) out.push(id)
  }
  return out
}

/** TES-844: the slugs of the project's custom agents (the suggestion rules may name one). */
const customAgentSlugs = (app: App, projectId: string): string[] =>
  (stmt(app.admin.db, "SELECT slug FROM ai_agents WHERE project_id = ? AND kind = 'custom' ORDER BY slug").all(projectId) as { slug: string }[]).map((r) => String(r.slug))

const SUGGESTION_EXAMPLE = '[{ "type": "post", "field": "seo.description", "mode": "apply", "agent": "seo-reviewer" }, { "type": "*", "field": "slug", "mode": "hide" }]'
/** TES-773: the suggestion rules: at most 50, a document type or "*", a field path or "*", show | hide | apply; TES-844: a custom agent's slug or "*" (default). */
function validateSuggestions(app: App, projectId: string, v: unknown): SuggestionRule[] {
  if (v === null) return []
  if (!Array.isArray(v) || v.length > MAX_SUGGESTION_RULES) throw invalid('suggestions', `must be a list of at most ${MAX_SUGGESTION_RULES} rules`, `For example ${SUGGESTION_EXAMPLE}`)
  const types = new Set(app.schemas.get(projectId).documentTypes().map((t) => t.name))
  const out: SuggestionRule[] = []
  let agents: string[] | undefined
  for (const [i, r] of v.entries()) {
    const at = `suggestions[${i}]`
    if (!isObj(r) || Object.keys(r).some((k) => !['type', 'field', 'mode', 'agent'].includes(k))) throw invalid(at, 'must be { type, field, mode, agent? }', `For example ${SUGGESTION_EXAMPLE}`)
    if (typeof r.type !== 'string' || (r.type !== '*' && !types.has(r.type))) throw invalid(`${at}.type`, `must be a document type or "*"`, `Types: ${[...types].join(', ')}`)
    if (typeof r.field !== 'string' || (r.field !== '*' && !/^[A-Za-z_][\w]*(\.[A-Za-z_][\w]*)*$/.test(r.field)) || r.field.length > 200) throw invalid(`${at}.field`, 'must be a field path such as seo.description, or "*"')
    if (!(SUGGESTION_MODES as readonly unknown[]).includes(r.mode)) throw invalid(`${at}.mode`, `must be one of ${SUGGESTION_MODES.join(', ')}`, 'show: a proposal in the Inbox; hide: dropped; apply: written into the draft at once (revertible from the run)')
    // TES-844: the rules cover custom agents only: "*" (every custom agent) or one custom agent's slug.
    const agent = r.agent === undefined || r.agent === null || r.agent === '' ? '*' : r.agent
    if (typeof agent !== 'string' || (agent !== '*' && !(agents ??= customAgentSlugs(app, projectId)).includes(agent))) {
      throw invalid(`${at}.agent`, 'must be "*" (every custom agent) or the slug of one of this project\'s custom agents', `Custom agents: ${(agents ??= customAgentSlugs(app, projectId)).join(', ') || '(none yet)'}. The Studio assistant and the AI actions always show their proposals`)
    }
    if (out.some((x) => x.type === r.type && x.field === r.field && x.agent === agent)) throw invalid(at, `${r.type} ${r.field}${agent === '*' ? '' : ` for ${agent}`} has a rule already`)
    out.push({ type: r.type, field: r.field, mode: r.mode as SuggestionMode, agent })
  }
  return out
}

function validateKnowledge(app: App, projectId: string, v: unknown): ProjectAiSettings['knowledge'] {
  if (!isObj(v) || !Array.isArray(v.sources)) throw invalid('knowledge', 'must be { sources: [{ dataset, types? }] }')
  const extra = Object.keys(v).filter((k) => k !== 'sources')
  if (extra.length) throw invalid(`knowledge.${extra[0]}`, 'unknown field (sources)')
  if (v.sources.length > MAX_SOURCES) throw invalid('knowledge.sources', `at most ${MAX_SOURCES} sources`)
  const datasets = app.admin.datasets(projectId).map((d) => d.name)
  const docTypes = app.schemas.get(projectId).documentTypes().map((t) => t.name)
  const out: { dataset: string; types?: string[] }[] = []
  for (const [i, s] of v.sources.entries()) {
    const at = `knowledge.sources[${i}]`
    if (!isObj(s)) throw invalid(at, 'must be { dataset, types? }')
    const bad = Object.keys(s).filter((k) => k !== 'dataset' && k !== 'types')
    if (bad.length) throw invalid(`${at}.${bad[0]}`, 'unknown field (dataset, types)')
    if (typeof s.dataset !== 'string' || !datasets.includes(s.dataset)) throw invalid(`${at}.dataset`, `no dataset named ${JSON.stringify(s.dataset)}`, `Datasets: ${datasets.join(', ')}`)
    if (out.some((o) => o.dataset === s.dataset)) throw invalid(`${at}.dataset`, `${s.dataset} is listed twice`, 'List each dataset once, with all its types')
    let types: string[] | undefined
    if (s.types !== undefined && s.types !== null) {
      if (!Array.isArray(s.types) || s.types.some((t) => typeof t !== 'string')) throw invalid(`${at}.types`, 'must be a list of document type names (leave it out for every type)')
      const unknownType = (s.types as string[]).find((t) => !docTypes.includes(t))
      if (unknownType) throw invalid(`${at}.types`, `${JSON.stringify(unknownType)} is not a document type`, `Document types: ${docTypes.join(', ') || 'none yet'}`)
      types = [...new Set(s.types as string[])]
    }
    out.push({ dataset: s.dataset, ...(types?.length ? { types } : {}) })
  }
  return { sources: out }
}
