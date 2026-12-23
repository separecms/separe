// TES-551 (M5): eval cases (CRUD), the estimate of an eval run and its start (design §11.3). Evals belong to the agents
// module (decision 6): a case is a task of a custom agent, run as a dry run on the real model. Who may: members with
// content:read read cases and results; project admins write cases and start eval runs (which cost money: the start
// needs confirm, and run_ai_evals' dryRun returns the estimate). The runs themselves: ./runner.ts.
import { createHash } from 'node:crypto'
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import { principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj, type Obj } from '../../lib/json.ts'
import { nowIso } from '../../lib/ids.ts'
import { stmt } from '../../store/sqlite/db.ts'
import { requireModule } from '../../modules.ts'
import { getAgent, listAgents, type AgentProfile } from '../agents.ts'
import { checkInstruction, type Instruction } from '../instructions/model.ts'
import { assertTakesInstructions, checkScope, instructionStore, scopeColumns, type InstructionScope } from '../instructions/service.ts'
import { agentRunner } from '../runtime/runner.ts'
import { assistant } from '../assistant/service.ts'
import { MAX_CASES_PER_AGENT, MAX_CASES_PER_RUN, checkCase, type EvalCase } from './model.ts'
import { evalStore, type DraftInfo, type EvalRun, type EvalVariant } from './store.ts'

const caseNotFound = (id: string) => new SepareError(404, 'ai_eval_case_not_found', `Eval case ${id} not found`, { hint: 'GET …/ai/evals/cases (MCP list_ai_eval_cases) lists them' })
export const evalRunNotFound = (id: string) => new SepareError(404, 'ai_eval_run_not_found', `Eval run ${id} not found`, { hint: 'GET …/ai/evals/runs lists them' })

/**
 * The agent a case belongs to: a custom agent (its case runs as a dry run in the background) or, TES-769, the built-in
 * assistant (its case runs as a turn of the person who starts the eval; it never writes without a click). The built-in
 * actions agent has no runs of its own to evaluate.
 */
function evalAgent(app: App, pid: string, ref: unknown): AgentProfile {
  if (typeof ref !== 'string' || !ref) throw new SepareError(400, 'invalid_ai_eval_case', 'agent: the agent the case tests is required', { details: { field: 'agent' }, hint: 'A custom agent\'s slug or id, or "assistant" (GET …/ai/agents lists them)' })
  const a = getAgent(app, pid, ref)
  if (!evaluable(a)) throw new SepareError(422, 'ai_eval_agent_not_custom', `The built-in ${a.name} agent cannot be evaluated`, { hint: 'Evals run custom agents (the agents module) and the assistant; create an agent in Settings › AI › Agents' })
  return a
}
/** Custom agents and the built-in assistant have eval cases. */
export const evaluable = (a: Pick<AgentProfile, 'kind' | 'slug'>) => a.kind === 'custom' || a.slug === 'assistant'

export function caseView(app: App, c: EvalCase, agents?: Map<string, AgentProfile>) {
  const a = (agents ?? new Map(listAgents(app, c.projectId).map((x) => [x.id, x]))).get(c.agentId)
  return { ...c, agent: a ? { id: a.id, slug: a.slug, name: a.name } : null }
}

export function listCases(app: App, pid: string, agent?: string | null) {
  requireModule(app, 'agents', pid)
  const agentId = agent ? getAgent(app, pid, agent).id : null
  const agents = new Map(listAgents(app, pid).map((x) => [x.id, x]))
  return { cases: evalStore(app).cases(pid, agentId).map((c) => caseView(app, c, agents)) }
}

export function getCase(app: App, pid: string, id: string): EvalCase {
  const c = evalStore(app).getCase(id)
  if (!c || c.projectId !== pid) throw caseNotFound(id)
  return c
}

/** Create (id null) or change a case. `dryRun` validates and saves nothing. */
export function saveCase(app: App, access: Access, body: Obj, id: string | null, o: { dryRun?: boolean } = {}) {
  const pid = access.projectId
  requireModule(app, 'agents', pid)
  const prev = id ? getCase(app, pid, id) : null
  const c = checkCase(body, prev)
  const agent = body.agent !== undefined ? evalAgent(app, pid, body.agent) : prev ? getAgent(app, pid, prev.agentId) : evalAgent(app, pid, undefined)
  if (c.input.dataset && !app.admin.dataset(pid, c.input.dataset)) throw new SepareError(404, 'not_found', `Dataset ${c.input.dataset} not found`)
  if (!prev && evalStore(app).countCases(agent.id) >= MAX_CASES_PER_AGENT) throw new SepareError(409, 'ai_eval_case_limit', `An agent has at most ${MAX_CASES_PER_AGENT} eval cases`, { hint: 'Delete cases that no longer help' })
  const sourceRunId = !prev && typeof body.sourceRunId === 'string' && body.sourceRunId ? body.sourceRunId : prev?.sourceRunId ?? null
  if (o.dryRun) return { case: { ...c, agent: { id: agent.id, slug: agent.slug, name: agent.name } }, dryRun: true as const }
  const by = principalKey(access.principal)
  const saved = prev ? evalStore(app).updateCase(prev.id, { agentId: agent.id, ...c, by }) : evalStore(app).insertCase({ projectId: pid, agentId: agent.id, ...c, sourceRunId, by })
  app.activity.record({ action: prev ? 'ai.eval_case_updated' : 'ai.eval_case_created', category: 'agents', projectId: pid, actor: access, target: { type: 'ai_eval_case', id: saved.id, label: saved.title },
    summary: `${prev ? 'Changed' : 'Added'} the eval case "${saved.title}"`, details: { id: saved.id, agent: agent.slug, checks: saved.checks.map((x) => x.kind) } })
  return { case: caseView(app, saved), created: !prev }
}

export function deleteCase(app: App, access: Access, id: string, o: { dryRun?: boolean } = {}) {
  requireModule(app, 'agents', access.projectId)
  const c = getCase(app, access.projectId, id)
  if (o.dryRun) return { dryRun: true, deleted: false, case: caseView(app, c) }
  evalStore(app).deleteCase(id)
  app.activity.record({ action: 'ai.eval_case_deleted', category: 'agents', projectId: access.projectId, actor: access, target: { type: 'ai_eval_case', id, label: c.title }, summary: `Deleted the eval case "${c.title}"`, details: { id } })
  return { deleted: true, id }
}

/**
 * A run as a case: its task and input, and checks that describe what it did (the tools it called, no publish). The
 * person edits the checks before saving ("Turn into an eval case"). TES-551: an assistant turn becomes a case of the
 * assistant (its message, the document it was asked from, and whether it proposed a change); only the person who asked
 * turns their own turn into a case (a conversation is that person's).
 */
export function caseFromRun(app: App, access: Access, runId: string) {
  requireModule(app, 'agents', access.projectId)
  const run = agentRunner(app).runs.get(runId)
  const notFound = () => new SepareError(404, 'ai_run_not_found', `Run ${runId} not found`, { hint: 'Background runs of custom agents and your own assistant turns become eval cases' })
  if (!run || run.projectId !== access.projectId || !run.agentId) throw notFound()
  const agent = getAgent(app, access.projectId, run.agentId)
  const assistantTurn = !run.background && agent.slug === 'assistant'
  if (!(run.background && agent.kind === 'custom') && !assistantTurn) throw notFound()
  if (assistantTurn && (!run.userId || principalKey(access.principal) !== `user:${run.userId}`)) throw notFound()
  const steps = agentRunner(app).runs.steps(run.id).filter((x) => x.kind === 'tool' && x.status === 'ok')
  const tools = [...new Set(steps.map((x) => x.name))].slice(0, 5)
  const store = assistantTurn ? assistant(app).store : null
  const documentId = store && run.threadId ? store.get(run.threadId)?.documentId ?? null : null
  const proposed = store && run.threadId ? (store.messages(run.threadId).find((m) => m.runId === run.id)?.proposals.length ?? 0) > 0 : false
  const input = assistantTurn ? (documentId ? { input: { documentId } } : {}) : run.input !== null && run.input !== undefined ? { input: run.input } : {}
  const checks = assistantTurn
    ? [...tools.map((tool) => ({ kind: 'tool_called', tool })), proposed ? { kind: 'proposed' } : { kind: 'no_writes' }]
    : [...tools.map((tool) => ({ kind: 'tool_called', tool })), { kind: 'tool_not_called', tool: 'publish' }]
  return {
    case: { title: run.task.split('\n')[0].slice(0, 100) || 'From a run', agent: agent.slug, input: { task: run.task, ...input, ...(run.dataset ? { dataset: run.dataset } : {}) },
      checks: checks.length ? checks : [{ kind: 'max_tool_calls', max: 10 }], sourceRunId: run.id },
  }
}

// ------------------------------------------------------------------------------------------------ the estimate

export interface StartInput { agent?: unknown; cases?: unknown; judge?: unknown; compare?: unknown }
export interface Plan { cases: EvalCase[]; variants: EvalVariant[]; judge: boolean; draft: { row: Instruction; info: DraftInfo } | null; agentId: string | null }

/** Which cases, which variants, the draft instruction (compare). */
export function planEval(app: App, access: Access, input: StartInput): Plan {
  const pid = access.projectId
  requireModule(app, 'ai', pid)
  requireModule(app, 'agents', pid)
  if (input.judge !== undefined && typeof input.judge !== 'boolean') throw new SepareError(400, 'bad_request', 'judge must be true or false')
  const store = evalStore(app)
  let draft: Plan['draft'] = null
  let agentIds: string[] | null = null
  if (input.compare !== undefined && input.compare !== null) {
    draft = draftOf(app, pid, input.compare)
    // An agent's instruction reaches that agent only; the others reach every agent of the project.
    if (draft.row.level === 'agent') agentIds = [draft.row.agentId!]
  }
  let agentId: string | null = null
  if (typeof input.agent === 'string' && input.agent) { const a = evalAgent(app, pid, input.agent); agentId = a.id; agentIds = agentIds ? agentIds.filter((x) => x === a.id) : [a.id] }
  let cases: EvalCase[]
  if (Array.isArray(input.cases) && input.cases.length) {
    cases = input.cases.map((id) => getCase(app, pid, String(id)))
  } else {
    if (input.cases !== undefined && !Array.isArray(input.cases)) throw new SepareError(400, 'bad_request', 'cases must be a list of case ids')
    const custom = new Set(listAgents(app, pid).filter(evaluable).map((a) => a.id))
    cases = store.cases(pid).filter((c) => c.enabled && custom.has(c.agentId) && (!agentIds || agentIds.includes(c.agentId)))
  }
  if (!cases.length) throw new SepareError(422, 'ai_eval_no_cases', 'No eval cases to run', { hint: draft ? 'Add eval cases to the agents this instruction reaches (Settings › AI › Agents › <agent> › Evals; eval cases are written in the Studio)' : 'Add eval cases first: a person writes them in the Studio (Settings › AI › Agents › <agent> › Evals)' })
  if (cases.length > MAX_CASES_PER_RUN) throw new SepareError(422, 'ai_eval_too_many_cases', `An eval run takes at most ${MAX_CASES_PER_RUN} cases (${cases.length} match)`, { hint: 'Name the cases, or one agent' })
  return { cases, variants: draft ? ['current', 'draft'] : ['current'], judge: input.judge === true, draft, agentId }
}

/** The edited instruction an eval compares with the saved one: an existing project, dataset or agent instruction, or a new one. */
function draftOf(app: App, pid: string, v: unknown): { row: Instruction; info: DraftInfo } {
  if (!isObj(v) || !isObj(v.draft)) throw new SepareError(400, 'bad_request', 'compare must be { instructionId?, level?, dataset?, agent?, draft: { title, body, … } }', { hint: 'draft is the edited instruction as the editor would save it' })
  const store = instructionStore(app)
  let prev: Instruction | null = null
  let scope: InstructionScope
  if (typeof v.instructionId === 'string' && v.instructionId) {
    prev = store.get(v.instructionId)
    if (!prev || prev.projectId !== pid) throw new SepareError(404, 'ai_instruction_not_found', `Instruction ${v.instructionId} not found in this project`, { hint: 'Evals compare the project\'s own instructions (project, dataset and agent levels)' })
    scope = prev.level === 'dataset' ? { level: 'dataset', projectId: pid, dataset: prev.dataset! } : prev.level === 'agent' ? { level: 'agent', projectId: pid, agentId: prev.agentId! } : { level: 'project', projectId: pid }
  } else {
    const level = v.level ?? (v.agent ? 'agent' : v.dataset ? 'dataset' : 'project')
    scope = level === 'dataset' ? { level: 'dataset', projectId: pid, dataset: String(v.dataset ?? '') } : level === 'agent' ? { level: 'agent', projectId: pid, agentId: getAgent(app, pid, String(v.agent ?? '')).id } : { level: 'project', projectId: pid }
  }
  scope = checkScope(app, scope)
  if (!prev) assertTakesInstructions(app, scope)
  const c = checkInstruction(scope.level, v.draft, prev)
  const now = nowIso()
  const row: Instruction = {
    ...(prev ?? { id: 'draft', createdBy: null, createdAt: now, lastUsedAt: null, proposal: null, origin: 'person', version: 0 } as Instruction), ...scopeColumns(scope, app),
    slug: c.slug, title: c.title, description: c.description, body: c.body, activation: c.activation, appliesTo: c.appliesTo, locked: c.locked, replaces: c.replaces, enabled: c.enabled,
    status: 'active', expiresAt: c.expiresAt, version: (prev?.version ?? 0) + 1, updatedBy: null, updatedAt: now,
  }
  const hash = createHash('sha256').update(JSON.stringify([row.title, row.body, row.activation, row.appliesTo, row.enabled])).digest('hex').slice(0, 16)
  return { row, info: { instructionId: prev?.id ?? null, level: row.level, slug: row.slug, chars: row.body.length, hash } }
}

/**
 * What an eval run may cost: each case runs once per variant, each run is capped at its agent's maxRunUsd (`upToUsd`);
 * `typicalUsd` comes from the agent's recent runs. Judge calls are counted, with the cost of earlier judge calls when
 * there were some.
 */
export function estimate(app: App, pid: string, plan: Plan) {
  const db = app.admin.db
  const agents = new Map(listAgents(app, pid).map((a) => [a.id, a]))
  let upTo = 0, typical = 0, typicalKnown = true
  const perAgent = new Map<string, number | null>()
  const recentMax = new Map<string, number>()
  for (const c of plan.cases) {
    const a = agents.get(c.agentId)
    if (!perAgent.has(c.agentId)) {
      // Background runs of a custom agent (they have a loop state); the assistant's turns (TES-769) have none.
      const own = a?.kind === 'custom' ? 'AND state IS NOT NULL' : ''
      const r = stmt(db, `SELECT AVG(cost_usd) AS avg, MAX(cost_usd) AS max, COUNT(*) AS n FROM (SELECT cost_usd FROM ai_runs WHERE agent_id = ? ${own} AND status = 'succeeded' ORDER BY created_at DESC LIMIT 20) recent`).get(c.agentId) as { avg: number | null; max: number | null; n: number }
      perAgent.set(c.agentId, Number(r.n) > 0 && r.avg !== null ? Number(r.avg) : null)
      recentMax.set(c.agentId, Number(r.max ?? 0))
    }
    // A custom agent's run is capped at its maxRunUsd; an assistant turn has no cap of its own: its costliest recent turn.
    upTo += (a?.kind === 'custom' ? a.limits.maxRunUsd : recentMax.get(c.agentId) ?? 0) * plan.variants.length
    const t = perAgent.get(c.agentId)
    if (t === null || t === undefined) typicalKnown = false; else typical += t * plan.variants.length
  }
  const judgeCalls = plan.judge ? plan.cases.reduce((n, c) => n + c.checks.filter((x) => x.kind === 'judge').length, 0) * plan.variants.length : 0
  const j = stmt(db, `SELECT AVG(cost_usd) AS avg FROM (SELECT cost_usd FROM ai_calls WHERE project_id = ? AND feature = 'eval' AND cost_usd IS NOT NULL ORDER BY ts DESC LIMIT 50) recent`).get(pid) as { avg: number | null }
  const judgeEach = j.avg === null ? null : Number(j.avg)
  const round = (x: number) => Math.round(x * 1e4) / 1e4
  return {
    cases: plan.cases.length, variants: plan.variants, runs: plan.cases.length * plan.variants.length, judge: plan.judge, judgeCalls,
    upToUsd: round(upTo + (judgeEach ?? 0) * judgeCalls), typicalUsd: typicalKnown ? round(typical + (judgeEach ?? 0) * judgeCalls) : null, judgeEachUsd: judgeEach === null ? null : round(judgeEach),
    note: 'Each case runs once per variant: a custom agent\'s as a dry run (no content changes) that counts towards its runs per day and its budget, the assistant\'s as a turn of yours whose proposals and held calls are discarded. upToUsd is the agents\' per-run limit (for the assistant its costliest recent turn); typicalUsd comes from their recent runs.',
  }
}

// ------------------------------------------------------------------------------------------------ runs

/** An eval run as the API shows it (a run whose lease ran out while running is marked failed first). */
export function evalRunView(app: App, r: EvalRun) {
  if (r.status === 'running' && r.leaseUntil && Date.parse(r.leaseUntil) < Date.now() && !activeEvals.has(r.id)) {
    evalStore(app).finishRun(r.id, 'failed', { error: 'interrupted: the server stopped while it ran' })
    r = evalStore(app).getRun(r.id)!
  }
  return r
}
/** Eval runs this process works on (their promises: tests and the CLI wait for them). */
export const activeEvals = new Map<string, Promise<void>>()

export function getEvalRun(app: App, pid: string, id: string) {
  const r = evalStore(app).getRun(id)
  if (!r || r.projectId !== pid) throw evalRunNotFound(id)
  return evalRunView(app, r)
}
export function listEvalRuns(app: App, pid: string, limit?: number) {
  requireModule(app, 'agents', pid)
  return { runs: evalStore(app).runs(pid, limit).map((r) => { const v = evalRunView(app, r); const { results: _r, ...rest } = v; return { ...rest, cases: v.results.length } }) }
}
