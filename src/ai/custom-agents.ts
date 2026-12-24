// TES-551 (M2): custom AI agents, the `agents` module. A custom agent is a named
// actor of a project with its own instructions (level agent), tools from the MCP registry, model, autonomy, budget,
// limits and identity. Project admins create, change and delete them (the Studio and its HTTP routes; TES-856: Studio only for agents).
//
// Identity and the permission rule (the design's "an agent never gets more than its starter", enforced in code):
//   - Every custom agent has its own credential: an api_tokens row with agent_id set, the agent's role (viewer,
//     contributor or editor; never admin), its datasets and its type scope (`scope`). The credential has no usable
//     secret and is managed only through its agent (the token routes refuse it). Every write of a run carries it.
//   - Its owner is the person or credential that last set its role, scope or autonomy, or turned it on. The agent's
//     access must stay within the owner's: checked on every save and again before every step of every run; an owner
//     who lost access (removed, demoted, revoked) pauses the agent (enabled false, `paused` says why).
//   - A run also stays within the access of whoever started it (a person, a token, an automation's run-as credential):
//     checked when it starts and before every step (src/ai/runtime/runner.ts). The run stops when it no longer holds.
//   - A credential that belongs to an agent never creates, changes or deletes an agent (403 self_modification), and
//     the agent tools are on the fixed floor for runs (admin.agents): an agent cannot raise its own autonomy.
//   - autonomy "auto" only when the agent's role may publish (editor), set by a project admin (these routes need admin).
import type { App } from '../server/context.ts'
import type { Access } from '../auth/permissions.ts'
import type { ApiToken, Permission, TypeScope } from '../store/types.ts'
import { can, inDatasetScope, normalizeTypes, principalKey, resolveAccess, scopeWithin, tokenRolePermissions, assertKnownTypes, assertCan } from '../auth/permissions.ts'
import { assertNoIdentity, joinWriteScopes, parseWriteScope, writeScopeJson, writeScopesWithin } from '../auth/write-scope.ts' // TES-583
import { writeLimitOf, writeScopeWarnings } from '../content/write-scope.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { isObj } from '../lib/json.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { moduleEnabled, requireModule } from '../modules.ts'
import { privateTypes } from '../content/visibility.ts'
import { originOf } from '../agent/origin.ts'
import { normalizePolicy, PUBLIC_MEDIA, PUBLIC_MEDIA_RUNS } from '../mcp/policy.ts'
import { credentialFromRef } from '../mcp/credential.ts'
import { assertKnownToolsets } from '../mcp/toolsets.ts' // TES-713
import { AUTONOMY_LEVELS, TRUST_LEVELS, trustOverride, type Autonomy, type TrustLevel } from './autonomy.ts'
import { providers } from '../mcp/registry.ts' // TES-844: a trust entry that names a tool is judged by the tool's group
import { BUDGET_PERIODS, type AiBudget } from './budget.ts'
import { validateProjectModels } from './settings.ts'
import { agentFieldsText, agentView, getAgent, listAgents, type AgentLimits, type AgentProfile, type QuietHours } from './agents.ts'
import { instructionStore, saveInstruction, deleteInstruction } from './instructions/service.ts'
import { AGENT_INSTRUCTIONS_SLUG, assertTemplateUnlocked, lockingTemplate } from './agent-template-lock.ts' // TES-551 (M6)
import { people, FORMER_MEMBER, UNNAMED_MEMBER } from '../content/people.ts' // security review: no emails in agent views

export const AGENT_ROLES = ['viewer', 'contributor', 'editor'] as const
export type AgentRole = (typeof AGENT_ROLES)[number]
/**
 * Per-run limits of a new custom agent. TES-932: the run's budget (maxRunUsd) guards what it spends; the counts are high
 * enough for an article or a translation (which took 40 rounds and 12,000 output tokens per call for about 0.01 USD) and
 * stop a run that goes nowhere. maxOutputTokens includes the model's reasoning. The Studio shows the same numbers
 * (admin/src/lib/ai-agents.ts DEFAULT_LIMITS).
 */
export const CUSTOM_LIMITS: AgentLimits = { maxSteps: 40, maxToolCalls: 120, maxOutputTokens: 12_000, maxRunMinutes: 20, maxWritesPerRun: 20, runsPerDay: 20, maxRunUsd: 0.5, maxDelegations: 3 }
/** The allowed range of each limit. */
export const LIMIT_RANGES: Record<keyof AgentLimits, [number, number]> = {
  maxSteps: [1, 50], maxToolCalls: [1, 200], maxOutputTokens: [256, 32_000], maxRunMinutes: [1, 120], maxWritesPerRun: [0, 500], runsPerDay: [1, 1000], maxRunUsd: [0.01, 100], maxDelegations: [0, 3],
}
/**
 * What waits for a person by default (besides the fixed floor): publishing, admin changes (webhooks, tokens, …), media,
 * and automations (running, building or enabling one: they act as their own credential).
 */
export const DEFAULT_REQUIRE_APPROVAL = ['content.publish', 'admin', 'media', 'automations']
/** A new agent's own budget: its share inside the project's. */
export const DEFAULT_AGENT_BUDGET: AiBudget = { limitUsd: 5, period: 'day' }
/** The agent-level instruction that holds what the Studio and the API call the agent's instructions. */
export { AGENT_INSTRUCTIONS_SLUG }
const SLUG = /^[a-z][a-z0-9-]{1,39}$/
const RESERVED = new Set(['assistant', 'actions', 'craft', 'digest', 'new', 'runs', 'pause', 'all']) // TES-819: digest is a module's built-in agent
const NAME = /^[a-z][a-z0-9_.-]{0,63}$/
const FIELDS = ['slug', 'name', 'description', 'icon', 'enabled', 'role', 'tools', 'scope', 'models', 'autonomy', 'requireApproval', 'budget', 'limits', 'instructions', /** TES-773 */ 'trust', 'quietHours']
const READ_ONLY = ['id', 'kind', 'builtin', 'identity', 'version', 'createdAt', 'updatedAt', 'owner', 'paused', 'credential']

const bad = (field: string, message: string, hint?: string) => new SepareError(400, 'invalid_ai_agent', `${field}: ${message}`, { details: { field }, hint: hint ?? 'docs/guides/custom-agents.md#fields lists every field of an agent' })

// ------------------------------------------------------------------------------------------------ identity

/** A principal an agent's owner or a run's starter can be: a person, a project token or a personal agent credential. */
export interface PrincipalRef { kind: 'user' | 'token' | 'personal'; id: string }
export const refKey = (r: PrincipalRef) => `${r.kind}:${r.id}`
export function parseRef(v: unknown): PrincipalRef | null {
  if (typeof v !== 'string') return null
  const m = /^(user|token|personal):(.+)$/.exec(v)
  return m ? { kind: m[1] as PrincipalRef['kind'], id: m[2] } : null
}

/** The token that is this agent's credential, or null when it was lost. */
export const agentCredential = (app: App, a: Pick<AgentProfile, 'id' | 'projectId'>): ApiToken | null => app.admin.tokens(a.projectId).find((t) => t.agentId === a.id) ?? null

/**
 * A credential that belongs to an agent (the agent itself, in a run), or TES-551 (M3) a token linked to one (it acts as
 * the agent): neither manages agents, starts, cancels or reverts runs, nor decides tasks.
 */
export const agentTokenOf = (a: Pick<Access, 'principal'>): string | null => (a.principal.kind === 'token' ? a.principal.token.agentId ?? a.principal.token.actsAsAgentId ?? null : null)

/** The agent's access now (its credential, resolved like any token), or null when the credential is gone. */
export function agentAccess(app: App, a: Pick<AgentProfile, 'id' | 'projectId'>): Access | null {
  const t = agentCredential(app, a)
  return t ? app.identity.access({ kind: 'token', token: t, via: 'agent' }, a.projectId) : null
}

/**
 * Who `access` is as an owner or starter. 403 for callers that cannot own or start an agent: anonymous callers, a
 * "see as" session, organization and instance tokens (they act through a project view), and agents' own credentials.
 */
export function principalRef(app: App, access: Access, what: 'own' | 'start'): PrincipalRef {
  const p = access.principal
  if (agentTokenOf(access)) {
    throw new SepareError(403, 'self_modification', what === 'own' ? 'An AI agent cannot create or change agents' : 'An AI agent cannot start agent runs', {
      hint: 'A person (or another credential) does this: an agent never changes its own or another agent\'s tools, autonomy or budget' })
  }
  const refuse = (why: string) => new SepareError(403, 'forbidden', `${what === 'own' ? 'Managing AI agents' : 'Starting AI agent runs'} needs a person or a project credential: ${why}`, {
    hint: 'Sign in to the Studio, or use a project API token, a personal agent token or an OAuth connection' })
  if (p.kind === 'user') {
    if (p.seeAs) throw refuse('not while seeing Separe as another user')
    return { kind: 'user', id: p.user.id }
  }
  if (p.kind === 'token') {
    if (p.token.credential === 'personal') return { kind: 'personal', id: p.token.id }
    if (p.token.credential === 'organization' || p.token.credential === 'instance' || p.token.organizationId) throw refuse('an organization or instance token acts only through a project view')
    if (!app.admin.tokens(access.projectId).some((t) => t.id === p.token.id)) throw refuse('the token is not a token of this project')
    return { kind: 'token', id: p.token.id }
  }
  throw refuse(`a ${p.kind} credential`)
}

/** The access of an owner or starter now; null when it is gone (a removed or disabled person, a revoked or expired token). */
export function refAccess(app: App, ref: PrincipalRef, projectId: string): Access | null {
  if (ref.kind === 'user') {
    const user = app.admin.userById(ref.id)
    if (!user || user.status !== 'active') return null
    const a = app.identity.userAccess(projectId, user)
    return a && a.perms.size ? a : null
  }
  if (ref.kind === 'token') {
    const t = app.admin.tokens(projectId).find((x) => x.id === ref.id)
    if (!t || t.agentId) return null
    const row = app.admin.db.prepare('SELECT expires_at FROM api_tokens WHERE id = ? AND project_id = ?').get(ref.id, projectId) as { expires_at: string | null } | undefined
    if (!row || (row.expires_at && row.expires_at <= nowIso())) return null
  }
  const cred = credentialFromRef(app, { kind: ref.kind, id: ref.id }, projectId)
  const a = cred?.access(projectId) ?? null
  return a && a.perms.size ? a : null
}

/**
 * What `inner` may do that `outer` may not (empty when inner is within outer): permissions in each dataset inner
 * reaches, datasets, and document types (private content included). `ai:use` is not compared (it is decided per project).
 */
export function beyond(app: App, projectId: string, inner: Access, outer: Access): string[] {
  const out: string[] = []
  const datasets = app.admin.datasets(projectId).map((d) => d.name).filter((n) => inDatasetScope(inner, n))
  // TES-585: a permission of a module that is off grants nothing there, so it is not compared (discussions).
  const inert = (p: string) => p.startsWith('discussions:') && !moduleEnabled(app, 'workspace.discussions', projectId)
  for (const p of [...inner.perms].filter((x) => x !== 'ai:use' && !inert(x))) {
    const where = datasets.filter((d) => !can(outer, p as Permission, d))
    if (where.length) out.push(`${p} on ${where.join(', ')}`)
  }
  const schema = app.schemas.get(projectId)
  if (!writeScopesWithin(inner.writeScopes, outer.writeScopes)) out.push('changes without a write limit') // TES-583
  if (!scopeWithin({ ...inner, writeScopes: outer.writeScopes }, outer, schema.documentTypes().map((t) => t.name), privateTypes(schema))) out.push('document types')
  return [...new Set(out)]
}

/** TES-583: `inner`, whose changes also stay inside the write scopes of `outer` (whoever started its run, the agent above it). */
export const heldTo = (inner: Access, outer: Pick<Access, 'writeScopes'>): Access => ({ ...inner, writeScopes: joinWriteScopes(inner.writeScopes, outer.writeScopes) })

/** The access a credential with this role and scope would have (for the checks before it exists, and src/ai/abilities.ts). */
export function wouldHave(app: App, projectId: string, role: AgentRole, scope: AgentProfile['scope']): Access {
  const token = { id: 'tok_agent_check', projectId, label: 'check', prefix: '', role, permissions: tokenRolePermissions(role), datasets: scope.datasets ?? null,
    createdBy: null, createdAt: nowIso(), lastUsedAt: null, types: scopeTypes(scope), writeScope: scope.writeScope ?? null } as ApiToken
  return resolveAccess({ kind: 'token', token }, projectId, () => undefined)
}
const scopeTypes = (scope: AgentProfile['scope']): TypeScope => normalizeTypes({ read: scope.types?.read ?? ['*'], write: scope.types?.write ?? null })

/** Why the agent may not act now because of its owner, or null (the owner still covers the agent's access). */
export function ownerProblem(app: App, a: AgentProfile, agentAcc: Access | null = agentAccess(app, a)): { code: string; message: string } | null {
  if (a.kind !== 'custom') return null
  const ref = parseRef(a.ownerId)
  if (!ref) return { code: 'ai_agent_owner_removed', message: 'The agent has no owner' }
  const owner = refAccess(app, ref, a.projectId)
  if (!owner) return { code: 'ai_agent_owner_removed', message: `${ownerLabel(app, ref)}, who set up the agent, no longer has access to the project` }
  if (!agentAcc) return null
  const more = beyond(app, a.projectId, agentAcc, owner)
  return more.length ? { code: 'ai_agent_owner_demoted', message: `${ownerLabel(app, ref)}, who set up the agent, no longer has ${more.join('; ')}` } : null
}

/** "Jana Novak", "token Website build (tok_…)". */
/**
 * Who owns an agent, in words that never hold an email (security review: GET …/ai/agents is read by every member and
 * by read-only tokens). People follow the label rules of person values (src/content/people.ts) for `viewer`; without a
 * viewer (the pause reason, stored), the account name or "A member". Tokens are named to admins only.
 */
export function ownerLabel(app: App, ref: PrincipalRef, projectId?: string, viewer?: Access): string {
  if (ref.kind === 'user') {
    const project = projectId ? app.admin.project(projectId) : null
    if (viewer && project) return people(app, project, viewer).label(ref.id).name
    const u = app.admin.userById(ref.id)
    return u ? (u.name && !u.name.includes('@') ? u.name : UNNAMED_MEMBER) : FORMER_MEMBER
  }
  if (viewer && !can(viewer, 'admin')) return ref.kind === 'token' ? 'A project token' : 'A personal agent token'
  if (ref.kind === 'token' && projectId) { const t = app.admin.tokens(projectId).find((x) => x.id === ref.id); return t ? `token ${t.label}` : 'A revoked token' }
  return ref.kind === 'token' ? `token ${ref.id}` : `agent credential ${ref.id}`
}

/** Turn an agent off because its owner lost access (src/ai/runtime/runner.ts stops its runs). */
export function pauseAgent(app: App, a: AgentProfile, problem: { code: string; message: string }) {
  const paused = { ...problem, at: nowIso() }
  stmt(app.admin.db, 'UPDATE ai_agents SET enabled = 0, paused = ?, updated_at = ? WHERE id = ? AND enabled = 1').run(JSON.stringify(paused), paused.at, a.id)
  app.activity.record({ action: 'ai.agent_paused', category: 'settings', projectId: a.projectId, target: { type: 'ai_agent', id: a.id, label: a.name },
    summary: `The ${a.name} agent was turned off: ${problem.message}`, details: { agent: a.slug, code: problem.code } })
}

// ------------------------------------------------------------------------------------------------ validation

export interface Input {
  slug: string; name: string; description: string; icon: string | null; enabled: boolean; role: AgentRole
  tools: AgentProfile['tools']; scope: AgentProfile['scope']; models: unknown[] | null; autonomy: Autonomy; requireApproval: string[]
  budget: AiBudget | null; limits: AgentLimits; instructions: string | null
  /** TES-773 */ trust: Record<string, TrustLevel>; quietHours: QuietHours | null
}

function names(field: string, v: unknown, max: number): string[] {
  if (v === undefined || v === null) return []
  if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !NAME.test(x))) throw bad(field, `must be a list of at most ${max} names`, field === 'tools.toolsets' ? 'For example ["core", "releases"]: core, all, a toolset or a plugin\'s name' : 'Tool names, for example ["get_document", "edit_document"]')
  return [...new Set(v as string[])]
}

/** Check an agent's fields (TES-551 M6: the organization templates check theirs with it too). */
export function validate(app: App, access: Access, b: Record<string, unknown>, prev: AgentProfile | null): Input {
  const unknown = Object.keys(b).filter((k) => !FIELDS.includes(k) && !READ_ONLY.includes(k) && k !== 'agent')
  if (unknown.length) throw bad(unknown[0], `unknown field (fields: ${FIELDS.join(', ')})`)
  const has = (k: string) => k in b && b[k] !== undefined
  // slug
  let slug = prev?.slug ?? ''
  if (has('slug') && b.slug !== slug) {
    if (prev) throw bad('slug', 'cannot change (it names the agent in automations and URLs)', 'Create a new agent with the new slug, then delete this one')
    if (typeof b.slug !== 'string' || !SLUG.test(b.slug) || RESERVED.has(b.slug)) throw bad('slug', 'must be 2 to 40 lowercase letters, digits and dashes, starting with a letter (not assistant or actions)', 'For example "seo-reviewer"')
    slug = b.slug
  }
  const name = has('name') ? (typeof b.name === 'string' ? b.name.trim() : '') : prev?.name ?? ''
  if (!name || name.length > 60) throw bad('name', 'must be a name of 1 to 60 characters', 'For example "SEO reviewer"')
  if (!slug) slug = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40)
  if (!prev && (!SLUG.test(slug) || RESERVED.has(slug))) throw bad('slug', `"${slug}" is not a valid slug`, 'Send a slug: 2 to 40 lowercase letters, digits and dashes, starting with a letter')
  const description = has('description') ? b.description : prev?.description ?? ''
  if (typeof description !== 'string' || description.length > 500) throw bad('description', 'must be a text of at most 500 characters')
  const icon = has('icon') ? b.icon : prev?.icon ?? null
  if (icon !== null && (typeof icon !== 'string' || icon.length > 40)) throw bad('icon', 'must be an icon name of at most 40 characters, or null')
  const enabled = has('enabled') ? b.enabled : prev?.enabled ?? false
  if (typeof enabled !== 'boolean') throw bad('enabled', 'must be true or false')
  const role = (has('role') ? b.role : prev?.role ?? 'contributor') as AgentRole
  if (!(AGENT_ROLES as readonly string[]).includes(role)) throw bad('role', `must be one of ${AGENT_ROLES.join(', ')}`, 'viewer reads; contributor writes drafts and uploads media; editor also publishes. An agent is never an admin')
  // tools
  let tools = prev?.tools ?? { toolsets: ['core'] }
  if (has('tools')) {
    if (!isObj(b.tools)) throw bad('tools', 'must be { toolsets, allow?, deny? }', 'For example { "toolsets": ["core"], "deny": ["delete_document"] }')
    const extra = Object.keys(b.tools).filter((k) => !['toolsets', 'allow', 'deny'].includes(k))
    if (extra.length) throw bad(`tools.${extra[0]}`, 'unknown field (toolsets, allow, deny)')
    const toolsets = names('tools.toolsets', b.tools.toolsets, 20)
    assertKnownToolsets(app, toolsets) // TES-713: 422 unknown_toolset, never a silent name
    tools = { toolsets: toolsets.length ? toolsets : ['core'], ...(b.tools.allow ? { allow: names('tools.allow', b.tools.allow, 100) } : {}), ...(b.tools.deny ? { deny: names('tools.deny', b.tools.deny, 100) } : {}) }
  }
  // scope
  let scope = prev?.scope ?? {}
  if (has('scope')) {
    if (!isObj(b.scope)) throw bad('scope', 'must be { datasets?, types?, writeScope? }', 'For example { "datasets": ["production"], "types": { "read": ["*"], "write": ["post"] } }')
    const extra = Object.keys(b.scope).filter((k) => !['datasets', 'types', 'writeScope'].includes(k))
    if (extra.length) throw bad(`scope.${extra[0]}`, 'unknown field (datasets, types, writeScope)')
    const datasets = b.scope.datasets === undefined || b.scope.datasets === null ? null : b.scope.datasets
    if (datasets !== null) {
      if (!Array.isArray(datasets) || !datasets.length || datasets.some((d) => typeof d !== 'string')) throw bad('scope.datasets', 'must be null (every dataset) or a list of dataset names')
      const known = app.admin.datasets(access.projectId).map((d) => d.name)
      const missing = (datasets as string[]).filter((d) => !known.includes(d))
      if (missing.length) throw bad('scope.datasets', `unknown dataset ${missing[0]}`, `Datasets: ${known.join(', ')}`)
    }
    let types: AgentProfile['scope']['types'] | undefined
    if (b.scope.types !== undefined && b.scope.types !== null) {
      if (!isObj(b.scope.types)) throw bad('scope.types', 'must be { read?, write? }')
      const t = normalizeTypes({ read: (b.scope.types.read ?? ['*']) as string[] | null, write: (b.scope.types.write ?? null) as string[] | null })
      assertKnownTypes(t, app.schemas.get(access.projectId).documentTypes().map((x) => x.name))
      types = { read: t.read ?? undefined, write: t.write ?? undefined }
    }
    const writeScope = parseWriteScope(b.scope.writeScope) // TES-583
    assertNoIdentity(writeScope, 'an AI agent')
    scope = { ...(datasets ? { datasets: [...new Set(datasets as string[])] } : {}), ...(types ? { types } : {}), ...(writeScope ? { writeScope } : {}) }
  }
  // models: the server's money, so instance admins only (null = the project's models).
  let models = prev?.models ?? null
  if (has('models') && JSON.stringify(b.models) !== JSON.stringify(models)) {
    if (b.models !== null && !(access.principal.kind === 'user' && access.principal.user.isInstanceAdmin)) {
      throw new SepareError(403, 'forbidden', 'Only instance admins choose an agent\'s own models', { details: { field: 'models' }, hint: 'Leave models null: the agent uses the project\'s models (Server admin › AI › Projects)' })
    }
    models = b.models === null ? null : validateProjectModels(app, b.models, null)
  }
  const autonomy = (has('autonomy') ? b.autonomy : prev?.autonomy ?? 'approve') as Autonomy
  if (!(AUTONOMY_LEVELS as readonly string[]).includes(autonomy)) throw bad('autonomy', `must be one of ${AUTONOMY_LEVELS.join(', ')}`, 'suggest: proposals only; approve: drafts, and its requireApproval list waits in the Inbox; auto: acts within its limits (the fixed floor still waits)')
  if (autonomy === 'auto' && role !== 'editor') {
    throw new SepareError(422, 'ai_autonomy_not_allowed', 'autonomy "auto" needs an agent whose role may publish (editor)', { details: { role },
      hint: 'Keep "approve" (the default: publishing waits in the Inbox), or give the agent the editor role first' })
  }
  const requireApproval = has('requireApproval') ? normalizePolicy({ requireApproval: b.requireApproval }).requireApproval : prev?.requireApproval ?? DEFAULT_REQUIRE_APPROVAL
  let budget: AiBudget | null = prev ? prev.budget as AiBudget | null : DEFAULT_AGENT_BUDGET
  if (has('budget')) {
    if (b.budget === null) budget = null
    else {
      if (!isObj(b.budget) || Object.keys(b.budget).some((k) => k !== 'limitUsd' && k !== 'period')) throw bad('budget', 'must be null (only the project\'s budget) or { limitUsd, period }', 'For example { "limitUsd": 5, "period": "day" }')
      const l = b.budget.limitUsd
      if (typeof l !== 'number' || !Number.isFinite(l) || l <= 0 || l > 100_000) throw bad('budget.limitUsd', 'must be a number of US dollars above 0 (null for no budget of its own)')
      const period = b.budget.period ?? 'day'
      if (!(BUDGET_PERIODS as readonly string[]).includes(period as string)) throw bad('budget.period', `must be one of ${BUDGET_PERIODS.join(', ')}`)
      budget = { limitUsd: Math.round(l * 100) / 100, period: period as AiBudget['period'] }
    }
  }
  let limits: AgentLimits = { ...CUSTOM_LIMITS, ...(prev?.limits ?? {}) }
  if (has('limits')) {
    if (!isObj(b.limits)) throw bad('limits', 'must be an object of numbers', `Keys: ${Object.keys(LIMIT_RANGES).join(', ')}`)
    for (const [k, v] of Object.entries(b.limits)) {
      const range = LIMIT_RANGES[k as keyof AgentLimits]
      if (!range) throw bad(`limits.${k}`, `unknown limit (${Object.keys(LIMIT_RANGES).join(', ')})`)
      const isMoney = k === 'maxRunUsd'
      if (typeof v !== 'number' || !Number.isFinite(v) || (!isMoney && !Number.isInteger(v)) || v < range[0] || v > range[1]) throw bad(`limits.${k}`, `must be ${isMoney ? 'a number' : 'a whole number'} from ${range[0]} to ${range[1]}`)
      limits = { ...limits, [k]: isMoney ? Math.round(v * 100) / 100 : v }
    }
  }
  // TES-773: trust per action (a tool name or a policy entry → propose, notify or silent) and quiet hours.
  let trust: Record<string, TrustLevel> = prev?.trust ?? {}
  if (has('trust')) {
    if (b.trust === null) trust = {}
    else {
      if (!isObj(b.trust) || Object.keys(b.trust).length > 50) throw bad('trust', 'must be an object of at most 50 entries: { "<tool or group>": "propose" | "notify" | "silent" }', 'For example { "content.write": "notify", "content.publish": "propose" }; null clears it')
      const next: Record<string, TrustLevel> = {}
      for (const [k, v] of Object.entries(b.trust)) {
        if (!NAME.test(k)) throw bad(`trust.${k}`, 'must be a tool name or a policy entry such as content.write')
        if (!(TRUST_LEVELS as readonly unknown[]).includes(v)) throw bad(`trust.${k}`, `must be one of ${TRUST_LEVELS.join(', ')}`, 'propose: a proposal a person applies; notify: it acts and tells the starter; silent: it acts. The fixed floor and "Ask a person first" still hold')
        next[k] = v as TrustLevel
      }
      trust = next
    }
  }
  // TES-844: a trust entry the ask-first list overrides never decides (the list wins), so it is refused, like the Studio
  // locks it: remove the wider ask-first entry, or the trust entry. Checked when one of the three changes.
  if (has('trust') || has('requireApproval') || has('autonomy')) {
    let tools: Map<string, { group: string; also?: string[] }> | null = null
    const toolOf = (name: string) => {
      if (!access.projectId || !/^[a-z][a-z0-9_]*$/.test(name)) return null
      tools ??= new Map(providers.flatMap((pr) => { try { return pr({ app, project: app.project(access.projectId), access, digest: '' } as never) } catch { return [] } })
        .map((t) => [t.name, { group: String(t.group ?? ''), also: (t as { also?: string[] }).also }] as const))
      return tools.get(name) ?? null
    }
    const o = trustOverride(autonomy, requireApproval, trust, toolOf)
    if (o) {
      throw new SepareError(409, 'ai_trust_overridden', `trust.${o.entry} (${o.level}) never decides: "Ask a person first" lists ${o.by === o.entry ? 'the same entry' : `${o.by}, which covers it`}, and that list wins`, {
        details: { field: `trust.${o.entry}`, entry: o.entry, level: o.level, requireApproval: o.by },
        hint: o.by === PUBLIC_MEDIA && !requireApproval.includes(PUBLIC_MEDIA) ? `Every agent asks before it makes media public: add "${PUBLIC_MEDIA_RUNS}" to requireApproval to let it act, or remove trust.${o.entry}`
          : o.by === o.entry ? `Keep one of the two: remove ${o.entry} from requireApproval, or remove trust.${o.entry}` : `Remove ${o.by} from requireApproval (then ${o.entry} follows its trust entry), or remove trust.${o.entry}` })
    }
  }
  let quietHours: QuietHours | null = prev?.quietHours ?? null
  if (has('quietHours')) quietHours = b.quietHours === null ? null : quietHoursOf(b.quietHours)
  let instructions: string | null = null
  if (has('instructions')) {
    if (typeof b.instructions !== 'string' || b.instructions.length > 8000) throw bad('instructions', 'must be a text of at most 8,000 characters', 'Longer reference material goes into on-request instructions (POST …/ai/instructions with level agent)')
    instructions = b.instructions
  }
  return { slug, name, description: (description as string).trim(), icon: icon as string | null, enabled, role, tools, scope, models, autonomy, requireApproval, budget, limits, instructions, trust, quietHours }
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/
/** TES-773: { from: "HH:MM", to: "HH:MM", timezone } (an IANA zone; from after to spans midnight). */
function quietHoursOf(v: unknown): QuietHours {
  const hint = 'For example { "from": "20:00", "to": "07:00", "timezone": "Europe/Bratislava" }; null turns quiet hours off'
  if (!isObj(v) || Object.keys(v).some((k) => !['from', 'to', 'timezone'].includes(k))) throw bad('quietHours', 'must be { from, to, timezone } or null', hint)
  if (typeof v.from !== 'string' || !HHMM.test(v.from)) throw bad('quietHours.from', 'must be a time HH:MM', hint)
  if (typeof v.to !== 'string' || !HHMM.test(v.to) || v.to === v.from) throw bad('quietHours.to', 'must be a time HH:MM other than from', hint)
  const timezone = v.timezone ?? 'UTC'
  try { if (typeof timezone !== 'string') throw new Error(); new Intl.DateTimeFormat('en', { timeZone: timezone }) } catch { throw bad('quietHours.timezone', 'must be an IANA time zone such as Europe/Bratislava or UTC', hint) }
  return { from: v.from, to: v.to, timezone: timezone as string }
}

// ------------------------------------------------------------------------------------------------ writes

/** Only project admins, and never an agent's own credential. */
function assertManager(access: Access) {
  if (agentTokenOf(access)) throw new SepareError(403, 'self_modification', 'An AI agent cannot create, change or delete agents', { hint: 'A person or another credential manages agents' })
  assertCan(access, 'admin')
}

/** The instructions text of an agent (its own agent-level instruction AGENT_INSTRUCTIONS_SLUG). */
export function agentInstructions(app: App, agentId: string): string {
  return instructionStore(app).ofScope('agent', agentId).find((i) => i.slug === AGENT_INSTRUCTIONS_SLUG)?.body ?? ''
}

/** The public shape of a custom agent: the built-in view plus its role, owner, pause reason and instructions. */
/** TES-583: the write limit in words, and advice on it (a field or language the project does not have). */
function limitText(app: App, a: AgentProfile, viewer: Access) {
  const project = app.project(a.projectId)
  const warnings = writeScopeWarnings(app.schemas.get(a.projectId), project, a.scope.writeScope!)
  return { ...writeLimitOf(app.content, { project, ds: app.dataset(project), access: viewer }, a.scope.writeScope), ...(warnings.length ? { warnings } : {}) }
}

export function customView(app: App, a: AgentProfile, viewer: Access) {
  const ref = parseRef(a.ownerId)
  const cred = a.kind === 'custom' ? agentCredential(app, a) : null
  return {
    ...agentView(a), role: a.role, paused: a.paused,
    ...(a.scope.writeScope ? limitText(app, a, viewer) : {}),
    owner: ref ? { kind: ref.kind, id: can(viewer, 'admin') ? ref.id : null, label: ownerLabel(app, ref, a.projectId, viewer) } : null,
    credential: cred && can(viewer, 'admin') ? { id: cred.id, label: cred.label } : null,
    ...(a.kind === 'custom' ? { instructions: agentInstructions(app, a.id) } : {}),
    // TES-551 (M6): the organization template it was copied from; locked: its instructions are binding here.
    // The base (what it last took, src/ai/agent-templates.ts) stays internal.
    ...(a.kind === 'custom' ? { template: a.template ? { templateId: a.template.templateId, organizationId: a.template.organizationId, slug: a.template.slug, version: a.template.version, locked: !!lockingTemplate(app, a.id) } : null } : {}),
  }
}

function syncInstructions(app: App, access: Access, a: AgentProfile, text: string) {
  const row = instructionStore(app).ofScope('agent', a.id).find((i) => i.slug === AGENT_INSTRUCTIONS_SLUG)
  const editor = { actor: access, principal: access.principal }
  const scope = { level: 'agent' as const, projectId: a.projectId, agentId: a.id }
  if (!text.trim()) { if (row) deleteInstruction(app, editor, scope, row.id); return }
  if (row?.body === text) return
  saveInstruction(app, editor, scope, { slug: AGENT_INSTRUCTIONS_SLUG, title: `Instructions of ${a.name}`, description: `What ${a.name} does and how`, body: text, activation: 'always' }, row?.id ?? null)
}

/** The agent's access as `input` would set it must stay within the editor's own. */
function assertWithin(app: App, access: Access, input: Input) {
  const more = beyond(app, access.projectId, wouldHave(app, access.projectId, input.role, input.scope), access)
  if (more.length) {
    throw new SepareError(403, 'ai_agent_exceeds_owner', `The agent would be able to do more than you: ${more.join('; ')}`, { details: { beyond: more },
      hint: 'Give the agent a lower role or a narrower scope (datasets, types, writeScope), or ask someone who has that access' })
  }
}

const saveVersion = (app: App, a: AgentProfile, by: string | null) =>
  stmt(app.admin.db, 'INSERT INTO ai_agent_versions (agent_id, version, data, saved_by, saved_at) VALUES (?,?,?,?,?)').run(a.id, a.version, JSON.stringify(a), by, nowIso())

/** Create a custom agent. dryRun checks everything and saves nothing. */
export function createAgent(app: App, access: Access, body: Record<string, unknown>, opts: { dryRun?: boolean; /** TES-551 (M6): a copy of an organization template */ template?: AgentProfile['template'] } = {}) {
  requireModule(app, 'agents', access.projectId)
  assertManager(access)
  const ref = principalRef(app, access, 'own')
  const input = validate(app, access, body, null)
  if (listAgents(app, access.projectId).some((x) => x.slug === input.slug)) {
    throw new SepareError(409, 'ai_agent_slug_taken', `An agent with the slug "${input.slug}" exists`, { details: { slug: input.slug }, hint: 'Pick another slug, or change that agent (PUT …/ai/agents/<slug>)' })
  }
  assertWithin(app, access, input)
  const now = nowIso()
  const draft: AgentProfile = { id: '(new)', projectId: access.projectId, slug: input.slug, name: input.name, description: input.description, icon: input.icon, kind: 'custom', enabled: input.enabled,
    identity: 'own', credentialId: null, tools: input.tools, scope: input.scope, models: input.models, autonomy: input.autonomy, requireApproval: input.requireApproval, budget: input.budget,
    limits: input.limits, role: input.role, ownerId: refKey(ref), paused: null, version: 1, createdAt: now, updatedAt: now, template: opts.template ?? null, trust: input.trust, quietHours: input.quietHours }
  if (opts.dryRun) return { agent: { ...customView(app, draft, access), instructions: input.instructions ?? '' }, created: true, dryRun: true }
  const id = newId('agt')
  tx(app.admin.db, () => {
    stmt(app.admin.db, `INSERT INTO ai_agents (id, project_id, slug, name, description, icon, kind, enabled, identity, tools, scope, models, autonomy, require_approval, budget, limits, version, created_at, updated_at, role, owner_id)
      VALUES (?,?,?,?,?,?,'custom',?,'own',?,?,?,?,?,?,?,1,?,?,?,?)`).run(id, access.projectId, input.slug, input.name, input.description, input.icon, input.enabled ? 1 : 0, JSON.stringify(input.tools),
      JSON.stringify(input.scope), input.models ? JSON.stringify(input.models) : null, input.autonomy, JSON.stringify(input.requireApproval), input.budget ? JSON.stringify(input.budget) : null,
      JSON.stringify(input.limits), now, now, input.role, refKey(ref))
    if (opts.template) stmt(app.admin.db, 'UPDATE ai_agents SET template = ? WHERE id = ?').run(JSON.stringify(opts.template), id)
    stmt(app.admin.db, 'UPDATE ai_agents SET trust = ?, quiet_hours = ? WHERE id = ?').run(JSON.stringify(input.trust), input.quietHours ? JSON.stringify(input.quietHours) : null, id) // TES-773
    const t = app.admin.createToken({ projectId: access.projectId, label: `Agent: ${input.name}`, permissions: tokenRolePermissions(input.role), role: input.role, datasets: input.scope.datasets ?? null,
      createdBy: ref.kind === 'user' ? ref.id : null, types: scopeTypes(input.scope), writeScope: input.scope.writeScope ?? null, origin: originOf(app, access.principal), agentId: id })
    stmt(app.admin.db, 'UPDATE ai_agents SET credential_id = ? WHERE id = ?').run(t.token.id, id)
  })
  let agent = getAgent(app, access.projectId, id)
  if (input.instructions !== null) syncInstructions(app, access, agent, input.instructions)
  agent = getAgent(app, access.projectId, id)
  saveVersion(app, agent, principalKey(access.principal))
  app.activity.record({ action: 'ai.agent_created', category: 'settings', projectId: access.projectId, actor: access, target: { type: 'ai_agent', id, label: agent.name },
    summary: `Created the ${agent.name} agent (${agent.role}, autonomy ${agent.autonomy})`, details: { agent: agent.slug, role: agent.role, autonomy: agent.autonomy, enabled: agent.enabled, toolsets: agent.tools.toolsets } })
  return { agent: customView(app, agent, access), created: true }
}

/** Change a custom agent. Role, scope, autonomy or turning it on make the editor its owner. dryRun saves nothing. */
export function updateCustomAgent(app: App, access: Access, a: AgentProfile, body: Record<string, unknown>, opts: { dryRun?: boolean; /** TES-551: an update from its organization template */ fromTemplate?: { slug: string; version: number } } = {}) {
  requireModule(app, 'agents', access.projectId)
  assertManager(access)
  const ref = principalRef(app, access, 'own')
  const input = validate(app, access, body, a)
  const same = (k: string, v: unknown) => JSON.stringify((a as unknown as Record<string, unknown>)[k]) === JSON.stringify(v)
  const changed = FIELDS.filter((k) => k !== 'instructions' && k !== 'slug' && !same(k, (input as unknown as Record<string, unknown>)[k]))
  const instructionsChanged = input.instructions !== null && input.instructions !== agentInstructions(app, a.id)
  if (instructionsChanged) changed.push('instructions')
  // TES-551 (M6): a copy of a locking organization template keeps its instructions (checked on a dry run too).
  if (instructionsChanged) assertTemplateUnlocked(app, a.id, [AGENT_INSTRUCTIONS_SLUG])
  const rebind = ['role', 'scope', 'autonomy'].some((k) => changed.includes(k)) || (input.enabled && !a.enabled)
  if (rebind || input.enabled) assertWithin(app, access, input)
  const next: AgentProfile = { ...a, name: input.name, description: input.description, icon: input.icon, enabled: input.enabled, role: input.role, tools: input.tools, scope: input.scope, models: input.models,
    autonomy: input.autonomy, requireApproval: input.requireApproval, budget: input.budget, limits: input.limits, ownerId: rebind ? refKey(ref) : a.ownerId, paused: input.enabled ? null : a.paused,
    trust: input.trust, quietHours: input.quietHours }
  if (!changed.length || opts.dryRun) return { agent: { ...customView(app, next, access), ...(input.instructions !== null ? { instructions: input.instructions } : {}) }, changed, ...(opts.dryRun ? { dryRun: true } : {}) }
  const now = nowIso()
  tx(app.admin.db, () => {
    stmt(app.admin.db, `UPDATE ai_agents SET name = ?, description = ?, icon = ?, enabled = ?, tools = ?, scope = ?, models = ?, autonomy = ?, require_approval = ?, budget = ?, limits = ?, role = ?, owner_id = ?, paused = ?,
      trust = ?, quiet_hours = ?, version = version + 1, updated_at = ? WHERE id = ?`).run(next.name, next.description, next.icon, next.enabled ? 1 : 0, JSON.stringify(next.tools), JSON.stringify(next.scope), next.models ? JSON.stringify(next.models) : null,
      next.autonomy, JSON.stringify(next.requireApproval), next.budget ? JSON.stringify(next.budget) : null, JSON.stringify(next.limits), next.role, next.ownerId, next.paused ? JSON.stringify(next.paused) : null,
      JSON.stringify(next.trust), next.quietHours ? JSON.stringify(next.quietHours) : null, now, a.id)
    const cred = agentCredential(app, a)
    if (cred) {
      stmt(app.admin.db, 'UPDATE api_tokens SET label = ?, role = ?, permissions = ?, datasets = ?, types = ?, write_scope = ? WHERE id = ?').run(`Agent: ${next.name}`, next.role, JSON.stringify(tokenRolePermissions(next.role!)),
        next.scope.datasets?.length ? JSON.stringify(next.scope.datasets) : null, JSON.stringify(scopeTypes(next.scope)), writeScopeJson(next.scope.writeScope), cred.id)
    } else {
      // The credential was lost (a database restore): a new one, bound to the editor.
      const t = app.admin.createToken({ projectId: a.projectId, label: `Agent: ${next.name}`, permissions: tokenRolePermissions(next.role!), role: next.role!, datasets: next.scope.datasets ?? null,
        createdBy: ref.kind === 'user' ? ref.id : null, types: scopeTypes(next.scope), writeScope: next.scope.writeScope ?? null, origin: originOf(app, access.principal), agentId: a.id })
      stmt(app.admin.db, 'UPDATE ai_agents SET credential_id = ?, owner_id = ? WHERE id = ?').run(t.token.id, refKey(ref), a.id)
    }
  })
  if (instructionsChanged) syncInstructions(app, access, next, input.instructions!)
  const saved = getAgent(app, a.projectId, a.id)
  saveVersion(app, saved, principalKey(access.principal))
  app.activity.record({ action: 'ai.agent_updated', category: 'settings', projectId: a.projectId, actor: access, target: { type: 'ai_agent', id: a.id, label: saved.name },
    summary: opts.fromTemplate ? `Updated the ${saved.name} agent from its organization template, version ${opts.fromTemplate.version} (${agentFieldsText(changed)})` : `Changed the ${saved.name} agent (${agentFieldsText(changed)})`,
    details: { agent: a.slug, fields: changed, enabled: saved.enabled, role: saved.role, autonomy: saved.autonomy, version: saved.version, ...(opts.fromTemplate ? { template: opts.fromTemplate.slug, templateVersion: opts.fromTemplate.version } : {}) } })
  return { agent: customView(app, saved, access), changed }
}

/** Delete a custom agent: its credential and instructions go with it; its runs stay (their active ones are cancelled by the caller). */
export function deleteAgent(app: App, access: Access, a: AgentProfile, opts: { dryRun?: boolean } = {}) {
  requireModule(app, 'agents', access.projectId)
  assertManager(access)
  if (a.kind !== 'custom') throw new SepareError(409, 'ai_agent_builtin', `The built-in ${a.name} agent cannot be deleted`, { hint: 'Turn it off instead (enabled: false)' })
  if (opts.dryRun) return { deleted: false, dryRun: true, agent: customView(app, a, access) }
  tx(app.admin.db, () => {
    stmt(app.admin.db, 'DELETE FROM api_tokens WHERE agent_id = ?').run(a.id)
    stmt(app.admin.db, 'DELETE FROM ai_agents WHERE id = ?').run(a.id)
  })
  app.activity.record({ action: 'ai.agent_deleted', category: 'settings', projectId: a.projectId, actor: access, target: { type: 'ai_agent', id: a.id, label: a.name },
    summary: `Deleted the ${a.name} agent`, details: { agent: a.slug } })
  return { deleted: true, agent: { id: a.id, slug: a.slug, name: a.name } }
}
