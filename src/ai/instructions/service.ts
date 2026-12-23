// TES-551 (M1): saving, deleting, restoring and listing instructions, at every level, with the rules of design §4:
// one slug per scope, lock only at instance and organization (and nothing below replaces a locked one), the always-on
// budget of every compiled prompt (24,000 characters), versions, and an
// activity event for every change (the id, slug, level, version and length, never the text).
//
// Who may write is decided by the routes before they call this (one enforcement point; MCP tools call the routes):
// instance: instance admins; organization: organization administrators; project, dataset and agent: project admins.
import { clearApprovals } from '../../inbox/rules.ts' // TES-890
import { AsyncLocalStorage } from 'node:async_hooks'
import type { App } from '../../server/context.ts'
import type { Principal } from '../../auth/permissions.ts'
import { principalKey } from '../../auth/permissions.ts'
import type { ActivityInput } from '../../activity/log.ts'
import { SepareError } from '../../lib/errors.ts'
import { listAgents, getAgent } from '../agents.ts'
import { assertTemplateUnlocked } from '../agent-template-lock.ts' // TES-551 (M6)
import { SURFACES, MAX_ALWAYS_CHARS, MAX_PER_SCOPE, MAX_PER_USER, MAX_USER_CHARS, LEVEL_ORDER, isExpired, renderedChars, tokensOf, checkInstruction, type Instruction, type InstructionLevel, type ProposalInfo, type Surface } from './model.ts'
import { InstructionStore, type InstructionContent } from './store.ts'
import { effectiveRows, inScope, resolveInstructions, type ResolveScope } from './resolve.ts'
import type { ActivityAction } from '../../activity/actions.ts'
import { builtInInstructions } from '../writing-style.ts' // TES-944

export type InstructionScope =
  | { level: 'instance' }
  | { level: 'organization'; organizationId: string }
  | { level: 'project'; projectId: string }
  | { level: 'dataset'; projectId: string; dataset: string }
  | { level: 'agent'; projectId: string; agentId: string }
  /** TES-551 (M4): a person's own preferences (src/ai/memory.ts). */
  | { level: 'user'; userId: string }

export const scopeIdOf = (s: InstructionScope): string => s.level === 'instance' ? 'instance' : s.level === 'organization' ? s.organizationId
  : s.level === 'project' ? s.projectId : s.level === 'dataset' ? `${s.projectId}/${s.dataset}` : s.level === 'user' ? s.userId : s.agentId

const stores = new WeakMap<App, InstructionStore>()
export function instructionStore(app: App): InstructionStore {
  let s = stores.get(app)
  if (!s) stores.set(app, (s = new InstructionStore(app.admin.db)))
  return s
}

/**
 * TES-551 (M5): an edited instruction that replaces the saved one (or joins the rows) while an eval compares it with
 * the saved one (src/ai/evals/runner.ts). Scoped to the async work started inside withInstructionDraft: a background
 * run executed there compiles its prompts with the draft; everything else sees the saved rows.
 */
export interface DraftScope { projectId: string; row: Instruction; used: boolean }
const drafts = new AsyncLocalStorage<DraftScope>()
export function withInstructionDraft<T>(d: DraftScope, fn: () => T): T { return drafts.run(d, fn) }

/** Everything a project can inherit or own. */
export function projectRows(app: App, projectId: string): Instruction[] {
  const p = app.admin.project(projectId)
  const rows = instructionStore(app).forProject(projectId, p?.organizationId ?? null)
  const d = drafts.getStore()
  if (!d || d.projectId !== projectId) return rows
  d.used = true
  return [...rows.filter((r) => r.id !== d.row.id), d.row]
}

/** TES-781: what the instance-scope assistant inherits outside every project: the instance's own rows. */
export function instanceRows(app: App): Instruction[] {
  return instructionStore(app).ofLevel('instance')
}

/** The public shape of an instruction (the agent by slug as well as by id). */
export function instructionView(i: Instruction, extra: Record<string, unknown> = {}) {
  const chars = renderedChars([i])
  return {
    id: i.id, slug: i.slug, title: i.title, description: i.description, body: i.body, level: i.level, scopeId: i.scopeId,
    organizationId: i.organizationId, projectId: i.projectId, dataset: i.dataset, agentId: i.agentId, userId: i.userId, activation: i.activation, appliesTo: i.appliesTo,
    locked: i.locked, replaces: i.replaces, enabled: i.enabled, status: i.status, origin: i.origin, version: i.version,
    chars, tokensEst: tokensOf(chars), createdBy: i.createdBy, updatedBy: i.updatedBy, createdAt: i.createdAt, updatedAt: i.updatedAt,
    // TES-551 (M4): when it was last used, when it expires, and where a proposal came from.
    lastUsedAt: i.lastUsedAt, expiresAt: i.expiresAt, expired: isExpired(i), proposal: i.proposal, ...extra,
  }
}

const notFound = (id: string) => new SepareError(404, 'ai_instruction_not_found', `Instruction ${id} not found in this scope`, { hint: 'GET …/ai/instructions (MCP list_ai_instructions) lists the instructions of a scope' })

/** An instruction of this scope, or 404. */
export function getInScope(app: App, scope: InstructionScope, id: string): Instruction {
  const i = instructionStore(app).get(id)
  if (!i || i.level !== scope.level || i.scopeId !== scopeIdOf(scope)) throw notFound(id)
  return i
}

/** Check a dataset or agent scope against the project (404 for a dataset or agent it does not have). */
export function checkScope(app: App, scope: InstructionScope): InstructionScope {
  if (scope.level === 'dataset' && !app.admin.dataset(scope.projectId, scope.dataset)) {
    throw new SepareError(404, 'not_found', `Dataset ${scope.dataset} not found`, { hint: `Datasets: ${app.admin.datasets(scope.projectId).map((d) => d.name).join(', ')}` })
  }
  if (scope.level === 'agent') return { ...scope, agentId: getAgent(app, scope.projectId, scope.agentId).id }
  return scope
}

/**
 * TES-966: the assistant takes no new instructions of its own: how it answers is a persona, how to write here is a
 * project instruction. The ones it has keep working and stay editable.
 */
export function assertTakesInstructions(app: App, scope: InstructionScope): void {
  if (scope.level !== 'agent' || getAgent(app, scope.projectId, scope.agentId).kind !== 'assistant') return
  throw new SepareError(422, 'ai_agent_setting_unavailable', 'The assistant takes no new instructions of its own', { details: { fields: ['instructions'], agent: 'assistant' },
    hint: 'How it answers is a persona (Settings › AI › Personas): give the persona its text with a project instruction limited to it, { "level": "project", "appliesTo": { "personas": ["<persona id>"] } }. For every persona: { "level": "project", "appliesTo": { "surfaces": ["assistant"] } }' })
}

// ------------------------------------------------------------------------------------------------ the budget

/** The projects whose prompts a change at this scope reaches. */
function reachedProjects(app: App, scope: InstructionScope): string[] {
  if (scope.level === 'user') return [] // a person's preferences have their own budget (MAX_USER_CHARS)
  if (scope.level === 'instance') return app.admin.listProjects().map((p) => p.id)
  if (scope.level === 'organization') return app.admin.listProjects().filter((p) => p.organizationId === scope.organizationId).map((p) => p.id)
  return [scope.projectId]
}

export interface BudgetHit { projectId: string; dataset: string | null; agent: string | null; surface: Surface; chars: number }

/**
 * The always-on characters of every prompt a change reaches, with the change applied (`next` replaces the row with its
 * id, or is added; null deletes `removeId`). Returns the prompts over MAX_ALWAYS_CHARS, the largest first.
 */
export function budgetHits(app: App, scope: InstructionScope, next: Instruction | null, removeId?: string, o: { all?: boolean } = {}): BudgetHit[] {
  const hits: BudgetHit[] = []
  for (const pid of reachedProjects(app, scope)) {
    const project = app.admin.project(pid)
    if (!project) continue
    let rows = instructionStore(app).forProject(pid, project.organizationId ?? null).filter((r) => r.id !== (next?.id ?? removeId))
    if (next) rows = [...rows, next]
    const datasets: (string | null)[] = [null, ...app.admin.datasets(pid).map((d) => d.name)]
    const agents = listAgents(app, pid)
    const agentIds: (string | null)[] = [null, ...agents.map((a) => a.id)]
    for (const dataset of datasets) for (const agentId of agentIds) for (const surface of SURFACES) {
      const r = resolveInstructions(rows, { projectId: pid, organizationId: project.organizationId ?? null, dataset, agentId }, surface)
      const chars = renderedChars([...r.locked, ...r.agent, ...r.inherited])
      if (o.all || chars > MAX_ALWAYS_CHARS) hits.push({ projectId: pid, dataset, agent: agentId ? agents.find((a) => a.id === agentId)?.slug ?? agentId : null, surface, chars })
    }
  }
  return hits.sort((a, b) => b.chars - a.chars)
}

function tooLarge(hits: BudgetHit[]): SepareError {
  return new SepareError(422, 'ai_instructions_too_large', `The always-on instructions of ${hits.length} prompt${hits.length === 1 ? '' : 's'} would be ${hits[0].chars} characters; at most ${MAX_ALWAYS_CHARS}`, {
    details: { limit: MAX_ALWAYS_CHARS, surfaces: hits.slice(0, 20) },
    hint: 'Shorten the text, limit it with appliesTo (surfaces, types), or make reference material on_request: the model then reads it only when it needs it',
  })
}

// ------------------------------------------------------------------------------------------------ writes

export interface Editor { actor: ActivityInput['actor']; principal: Principal }
const by = (e: Editor) => principalKey(e.principal)

export function scopeColumns(scope: InstructionScope, app: App) {
  const projectId = scope.level === 'project' || scope.level === 'dataset' || scope.level === 'agent' ? scope.projectId : null
  if (projectId && !app.admin.project(projectId)) throw new SepareError(404, 'not_found', `Project ${projectId} not found`)
  return {
    level: scope.level as InstructionLevel, scopeId: scopeIdOf(scope), projectId,
    organizationId: scope.level === 'organization' ? scope.organizationId : null,
    dataset: scope.level === 'dataset' ? scope.dataset : null, agentId: scope.level === 'agent' ? scope.agentId : null,
    userId: scope.level === 'user' ? scope.userId : null,
  }
}

/** The more general instructions a row at this scope inherits (what `replaces` may name). */
function inheritedOf(app: App, scope: InstructionScope): Instruction[] {
  const s = instructionStore(app)
  if (scope.level === 'instance' || scope.level === 'user') return []
  if (scope.level === 'organization') return s.ofScope('instance', 'instance')
  const p = app.admin.project(scope.projectId)
  const rs: ResolveScope = { projectId: scope.projectId, organizationId: p?.organizationId ?? null, dataset: scope.level === 'dataset' ? scope.dataset : null, agentId: scope.level === 'agent' ? scope.agentId : null }
  return inScope(s.forProject(scope.projectId, rs.organizationId), rs).filter((i) => LEVEL_ORDER[i.level] < LEVEL_ORDER[scope.level])
}

export interface SaveResult { instruction: ReturnType<typeof instructionView>; created: boolean; dryRun?: true; warnings: { code: string; message: string; details?: unknown }[] }

/**
 * Create (id null) or update an instruction of a scope. `dryRun` checks everything (budget included) and saves
 * nothing.
 */
export function saveInstruction(app: App, editor: Editor, scope: InstructionScope, body: Record<string, unknown>, id: string | null, opts: { dryRun?: boolean; /** restore records its own event */ quiet?: boolean
  /** TES-551 (M4): a proposal (src/ai/memory.ts): saved as pending, origin agent, with where it came from. */
  propose?: ProposalInfo
  /** TES-551 (M4): accepting a proposal: the row becomes active (and its edits a new version). */
  accept?: boolean
  /** TES-770: where a person's direct save came from (a chat of the assistant): stored like a proposal's, the row active. */
  source?: ProposalInfo } = {}): SaveResult {
  scope = checkScope(app, scope)
  const store = instructionStore(app)
  const prev = id ? getInScope(app, scope, id) : null
  if (!prev) assertTakesInstructions(app, scope)
  const origin = opts.propose ? 'agent' as const : 'person' as const
  const c = checkInstruction(scope.level, body, prev)
  // TES-551 (M6): a copy of a locking organization template keeps the template's agent instructions.
  if (scope.level === 'agent') assertTemplateUnlocked(app, scope.agentId, [prev?.slug, c.slug, c.replaces])
  const cols = scopeColumns(scope, app)
  if (!prev) {
    const taken = store.bySlug(cols.level, cols.scopeId, c.slug)
    if (taken) throw new SepareError(409, 'ai_instruction_slug_taken', `This scope already has an instruction "${c.slug}"`, { details: { id: taken.id, slug: c.slug }, hint: `Change that one (PUT …/ai/instructions/${taken.id}), or pick another slug` })
    const max = scope.level === 'user' ? MAX_PER_USER : MAX_PER_SCOPE
    if (store.count(cols.level, cols.scopeId) >= max) throw new SepareError(409, 'ai_instruction_limit', `A ${scope.level === 'user' ? 'person keeps' : 'scope holds'} at most ${max} instructions`, { hint: 'Delete instructions nobody needs, or merge related ones' })
  }
  const warnings: SaveResult['warnings'] = []
  // TES-551 review: binding policy cannot be shadowed: no instruction below takes the slug of a locked inherited one.
  if (!prev) {
    const lockedSame = inheritedOf(app, scope).find((i) => i.locked && i.slug === c.slug)
    if (lockedSame) {
      throw new SepareError(409, 'ai_instruction_locked', `The ${lockedSame.level} instruction "${lockedSame.slug}" is locked: its slug cannot be used here`, {
        details: { id: lockedSame.id, level: lockedSame.level, slug: lockedSame.slug }, hint: 'Pick another slug; the locked instruction applies here as it is, and an instruction of your own adds to it',
      })
    }
  }
  if (c.replaces) {
    const targets = inheritedOf(app, scope).filter((i) => i.slug === c.replaces)
    const locked = targets.find((i) => i.locked)
    if (locked) {
      throw new SepareError(409, 'ai_instruction_locked', `The ${locked.level} instruction "${locked.slug}" is locked: it cannot be replaced or switched off here`, {
        details: { id: locked.id, level: locked.level, slug: locked.slug }, hint: 'Add your own instruction next to it (leave replaces out), or ask its admin to unlock it',
      })
    }
    if (!targets.length) warnings.push({ code: 'ai_instruction_replaces_nothing', message: `No inherited instruction "${c.replaces}" applies here now; this one replaces it once it exists` })
  }
  const now = new Date().toISOString()
  const pendingNow = opts.propose ? true : !!prev && prev.status === 'pending' && !opts.accept
  const draft: Instruction = {
    id: prev?.id ?? '(new)', slug: c.slug, title: c.title, description: c.description, body: c.body, ...cols, activation: c.activation, appliesTo: c.appliesTo,
    locked: c.locked, replaces: c.replaces, enabled: c.enabled, status: pendingNow ? 'pending' : 'active', origin: prev?.origin ?? origin, version: (prev?.version ?? 0) + 1,
    createdBy: prev?.createdBy ?? by(editor), updatedBy: by(editor), createdAt: prev?.createdAt ?? now, updatedAt: now,
    lastUsedAt: prev?.lastUsedAt ?? null, expiresAt: c.expiresAt, proposal: opts.propose ?? opts.source ?? prev?.proposal ?? null,
  }
  // TES-551 (M4): a person's always-on preferences have their own budget; the admins' budget does not count them.
  if (scope.level === 'user' && c.enabled && !pendingNow) {
    const others = store.ofUser(scope.userId).filter((r) => r.id !== prev?.id && r.status === 'active' && r.enabled && !isExpired(r))
    const chars = renderedChars([...others, draft])
    if (chars > MAX_USER_CHARS) {
      throw new SepareError(422, 'ai_instructions_too_large', `Your preferences would be ${chars} characters; at most ${MAX_USER_CHARS}`, { details: { limit: MAX_USER_CHARS, chars },
        hint: 'Shorten them, merge two into one, or turn one off' })
    }
  }
  // A pending proposal is in no prompt: the budget is checked when it is accepted.
  if (c.activation === 'always' && c.enabled && !pendingNow && scope.level !== 'user') {
    const hits = budgetHits(app, scope, draft)
    // A project's own saves stay within its budget. Authority does not run upward: an instance or organization save is
    // never refused for a project's budget; it is saved with a warning, and those projects' prompts keep the higher
    // levels and drop their most specific always-on instructions that no longer fit (src/ai/compiler.ts).
    if (hits.length && (scope.level === 'instance' || scope.level === 'organization')) {
      // TES-551 (M2): the warning names the projects (it listed their ids).
      const projects = [...new Set(hits.map((x) => x.projectId))].map((id) => ({ id, name: app.admin.project(id)?.name ?? id }))
      const named = projects.slice(0, 5).map((x) => `"${x.name}"`).join(', ') + (projects.length > 5 ? ` and ${projects.length - 5} more` : '')
      warnings.push({ code: 'ai_instructions_over_budget', message: `${projects.length === 1 ? 'The project' : `${projects.length} projects:`} ${named} now exceed${projects.length === 1 ? 's' : ''} the ${MAX_ALWAYS_CHARS}-character always-on budget: their most specific always-on instructions that no longer fit are left out of their prompts`,
        details: { limit: MAX_ALWAYS_CHARS, projects, surfaces: hits.slice(0, 20) } })
    } else if (hits.length) throw tooLarge(hits)
  }
  const content: InstructionContent = { title: c.title, description: c.description, body: c.body, activation: c.activation, appliesTo: c.appliesTo, locked: c.locked, enabled: c.enabled, replaces: c.replaces }
  const changed = !prev || JSON.stringify(content) !== JSON.stringify({ title: prev.title, description: prev.description, body: prev.body, activation: prev.activation, appliesTo: prev.appliesTo, locked: prev.locked, enabled: prev.enabled, replaces: prev.replaces })
  // An unchanged text (only the expiry, or nothing) makes no new version: the dry run says so too.
  if (opts.dryRun) return { instruction: instructionView(changed ? draft : { ...draft, version: prev!.version }), created: !prev, dryRun: true, warnings }
  if (prev && !changed && !opts.accept) {
    if (c.expiresAt === prev.expiresAt) return { instruction: instructionView(prev), created: false, warnings }
    // TES-551 (M4): only the expiry changed: no new version.
    store.setExpiry(prev.id, c.expiresAt)
    const r = store.get(prev.id)!
    if (!opts.quiet) record(app, editor, 'ai.instruction_updated', r, { expiresAt: c.expiresAt })
    return { instruction: instructionView(r), created: false, warnings }
  }
  let saved = !prev ? store.insert({ ...cols, slug: c.slug, ...content, status: pendingNow ? 'pending' : 'active', origin, createdBy: by(editor), expiresAt: c.expiresAt, proposal: opts.propose ?? opts.source ?? null })
    : changed ? store.update(prev.id, content, by(editor), { expiresAt: c.expiresAt }) : prev
  // TES-890: an approval of a proposed text was for that text: a changed proposal asks for its approvals again.
  if (prev?.status === 'pending' && changed && !opts.accept && prev.projectId) clearApprovals(app, prev.projectId, `aiinstr:${prev.id}`)
  if (opts.accept && prev) { store.activate(prev.id, by(editor), c.expiresAt); saved = store.get(prev.id)! }
  if (!opts.quiet) record(app, editor, opts.accept ? 'ai.instruction_accepted' : opts.propose ? 'ai.instruction_proposed' : prev ? 'ai.instruction_updated' : 'ai.instruction_created', saved, opts.accept && changed ? { edited: true } : {})
  return { instruction: instructionView(saved), created: !prev, warnings }
}

/** Delete an instruction (and its versions). `dryRun` says what would go. */
export function deleteInstruction(app: App, editor: Editor, scope: InstructionScope, id: string, opts: { dryRun?: boolean } = {}) {
  scope = checkScope(app, scope)
  const prev = getInScope(app, scope, id)
  if (scope.level === 'agent') assertTemplateUnlocked(app, scope.agentId, [prev.slug]) // TES-551 (M6)
  if (opts.dryRun) return { dryRun: true, deleted: false, instruction: instructionView(prev) }
  instructionStore(app).delete(id)
  record(app, editor, 'ai.instruction_deleted', prev)
  return { deleted: true, id, slug: prev.slug }
}

/** Restore an old version: a new version with its content. */
export function restoreInstruction(app: App, editor: Editor, scope: InstructionScope, id: string, version: unknown, opts: { dryRun?: boolean } = {}): SaveResult {
  scope = checkScope(app, scope)
  const prev = getInScope(app, scope, id)
  const n = typeof version === 'number' ? version : Number(version)
  const v = Number.isInteger(n) ? instructionStore(app).version(id, n) : null
  if (!v) throw new SepareError(404, 'ai_instruction_version_not_found', `Instruction ${id} has no version ${String(version)}`, { hint: `GET …/ai/instructions/${id}/versions lists them (at most 100 are kept)` })
  const body = { title: v.title, description: v.description, body: v.body, activation: v.activation, appliesTo: v.appliesTo, locked: v.locked, enabled: v.enabled, replaces: v.replaces }
  const r = saveInstruction(app, editor, scope, body, id, { dryRun: opts.dryRun, quiet: true })
  if (!opts.dryRun && r.instruction.version !== prev.version) record(app, editor, 'ai.instruction_restored', instructionStore(app).get(id)!, { from: n })
  return r
}

export function versionsOf(app: App, scope: InstructionScope, id: string) {
  const i = getInScope(app, checkScope(app, scope), id)
  return { id: i.id, slug: i.slug, version: i.version, versions: instructionStore(app).versions(id) }
}

const ACTION_VERB: Record<string, string> = { 'ai.instruction_created': 'Added', 'ai.instruction_deleted': 'Deleted', 'ai.instruction_restored': 'Restored',
  'ai.instruction_proposed': 'Proposed', 'ai.instruction_accepted': 'Accepted', 'ai.instruction_rejected': 'Rejected', 'ai.instruction_expired': 'Expired' }
export function record(app: App, editor: Editor, action: ActivityAction, i: Instruction, extra: Record<string, unknown> = {}) {
  app.activity.record({
    action, category: 'settings', projectId: i.projectId, organizationId: i.organizationId ?? undefined, dataset: i.dataset, actor: editor.actor,
    target: { type: 'ai_instruction', id: i.id, label: i.title },
    summary: `${ACTION_VERB[action] ?? 'Changed'} the ${i.level} instruction "${i.title}"`,
    details: { id: i.id, slug: i.slug, level: i.level, version: i.version, activation: i.activation, locked: i.locked, enabled: i.enabled, chars: i.body.length, ...extra },
  })
}

// ------------------------------------------------------------------------------------------------ lists

/** Each row with its state for this scope: active, replaced, switched_off, disabled, pending (and by whom). */
function withState(rows: Instruction[], all: Instruction[]) {
  const { hidden } = effectiveRows(all)
  const state = new Map(hidden.map((h) => [h.instruction.id, h]))
  return rows.map((i) => { const h = state.get(i.id); return instructionView(i, { state: h ? h.reason : 'active', ...(h?.by ? { hiddenBy: h.by } : {}) }) })
}

/** The instructions of a level that is not a project (instance, organization). */
export function listScope(app: App, scope: InstructionScope) {
  const rows = instructionStore(app).ofScope(scope.level, scopeIdOf(scope))
  // TES-551 (M2): an organization sees the server's instructions it inherits (read-only there), with their state.
  if (scope.level === 'organization') {
    const inherited = instructionStore(app).ofScope('instance', 'instance')
    const all = [...inherited, ...rows]
    return { level: scope.level, scopeId: scopeIdOf(scope), instructions: withState(rows, all), inherited: withState(inherited, all), builtIn: builtInInstructions(app, { organizationId: scope.organizationId }) }
  }
  return { level: scope.level, scopeId: scopeIdOf(scope), instructions: withState(rows, rows), builtIn: builtInInstructions(app, {}) }
}

/**
 * TES-551 (M2): a project's always-on budget across every prompt it has: each dataset, agent and surface (the
 * project list's over-budget mark measured only the assistant in one dataset). `worst` is the largest prompt.
 */
export function projectBudget(app: App, projectId: string): { limit: number; over: BudgetHit[]; worst: BudgetHit | null; largest: BudgetHit | null } {
  const all = budgetHits(app, { level: 'project', projectId }, null, undefined, { all: true })
  const over = all.filter((h) => h.chars > MAX_ALWAYS_CHARS)
  return { limit: MAX_ALWAYS_CHARS, over: over.slice(0, 20), worst: over[0] ?? null, largest: all[0] ?? null }
}

/**
 * A project's instructions: its own (project, dataset and agent levels; ?dataset and ?agent narrow them) and what it
 * inherits (instance and its organization), each with its state as the given dataset and agent see it.
 */
export function listProject(app: App, projectId: string, f: { dataset?: string | null; agentId?: string | null; level?: InstructionLevel | null } = {}) {
  const project = app.admin.project(projectId)!
  const rows = projectRows(app, projectId)
  const scope: ResolveScope = { projectId, organizationId: project.organizationId ?? null, dataset: f.dataset ?? null, agentId: f.agentId ?? null }
  const reach = inScope(rows, scope)
  const own = rows.filter((i) => i.projectId === projectId && (!f.level || i.level === f.level) && (!f.dataset || i.level !== 'dataset' || i.dataset === f.dataset) && (!f.agentId || i.level !== 'agent' || i.agentId === f.agentId))
  const agents = new Map(listAgents(app, projectId).map((a) => [a.id, a.slug]))
  return {
    projectId, dataset: f.dataset ?? null, agent: f.agentId ? agents.get(f.agentId) ?? f.agentId : null,
    instructions: withState(own, reach).map((i) => (i.agentId ? { ...i, agent: agents.get(i.agentId) ?? null } : i)),
    inherited: withState(rows.filter((i) => i.level === 'instance' || i.level === 'organization'), reach),
    budget: projectBudget(app, projectId),
    builtIn: builtInInstructions(app, { projectId }), // TES-944
  }
}
