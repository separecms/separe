// TES-551 (M6, design §6.8): multi-agent runs. A custom agent's background run hands a bounded task to another custom
// agent of the same project with the agent-run tool delegate_to_agent, and gets the child's result back (its report,
// not its transcript, so the parent's context stays small).
//
//   - The child is a run of its own (ai_runs, parent_run_id, root_run_id, depth, delegation_key): durable, resumed
//     after a restart, visible as a tree on the runs page and over the API. The parent waits (waiting.kind child_run)
//     and is woken when the child ends; it checks again every DELEGATION.recheckMs in case a wake was lost.
//   - The child runs with its own instructions, tools and limits, and never with more rights than the parent's run and
//     the person it acts for: it works with its own access capped to every agent's above it (capToAbove: the
//     permissions all of them hold, the datasets all of them reach, every type scope of each; computed before every
//     step, so a narrowed parent narrows the child at once). An agent with a higher role (an editor under a
//     contributor) is not refused: it works as the lower one. The capped access must stay within the starter's
//     (checked when it starts and before every step), its autonomy is the lower of its own and the parent's, its ask-first list is its
//     own united with every ancestor's and the starter's policy, the fixed floor and the kill switches hold as for any
//     run, a tainted parent taints the child and a tainted child taints the parent when its result comes back.
//   - Limits (fixed in code; the agent's limits.maxDelegations lowers the fan-out per agent, 0 turns delegation off):
//     depth (a top-level run is 0; a run at DELEGATION.maxDepth cannot delegate), fan-out (children per run), the
//     runs below one top-level run, and no cycles (an agent never delegates to itself or to an agent above it).
//   - Budget slices: a child reserves a slice of what its parent has left (the parent's reservation minus its own spend
//     and what its other children hold); it cannot spend past it (its own run budget), the unspent part returns when it
//     ends, and its spend counts in the parent's tree (treeSpend) and in its own agent's usage.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import type { Tool, ToolContext } from '../../mcp/registry.ts'
import { ANN, registerToolProvider } from '../../mcp/registry.ts'
import { inDatasetScope, intersectScope } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { stopOf } from './turn-end.ts' // TES-932
import { isObj } from '../../lib/json.ts'
import { moduleEnabled } from '../../modules.ts'
import { getAgent, listAgents, agentOfProject, type AgentProfile } from '../agents.ts'
import { agentAccess, beyond, heldTo, ownerProblem, pauseAgent, refAccess } from '../custom-agents.ts'
import { agentsStopped } from '../kill.ts'
import { overBudget } from '../budget.ts'
import { projectAiSettings } from '../access.ts'
import { AUTONOMY_LEVELS, type Autonomy } from '../autonomy.ts'
import { inheritTaint, stricter } from './taint.ts'
import type { Run, RunStore, StarterRef } from './store.ts'

/** The tool's name (the runner runs it itself: the parent waits for the child). */
export const DELEGATE_TOOL = 'delegate_to_agent'
/** The fixed limits of delegation (design §6.8: depth 2 and 3 children per run in the first version). */
export const DELEGATION = {
  /** A top-level run is depth 0; its children 1; theirs 2. A run at this depth cannot delegate. */
  maxDepth: 2,
  /** Children one run may start, over its whole life (the agent's limits.maxDelegations may lower it). */
  maxChildren: 3,
  /** Delegated runs below one top-level run. */
  maxTreeRuns: 10,
  /** How often a waiting parent checks its child again (a lost wake-up never leaves it waiting). */
  recheckMs: 60_000,
  /** Characters of the child's report the parent reads. */
  maxAnswerChars: 8_000,
}

/** The lower of two autonomy levels (suggest < approve < auto). */
export function lowerAutonomy(a: Autonomy, b: Autonomy): Autonomy {
  return AUTONOMY_LEVELS[Math.min(AUTONOMY_LEVELS.indexOf(a), AUTONOMY_LEVELS.indexOf(b))]
}

/** How many children this agent's runs may start (its limits.maxDelegations, at most DELEGATION.maxChildren). */
export const maxChildrenOf = (a: Pick<AgentProfile, 'limits'>) => Math.max(0, Math.min(DELEGATION.maxChildren, a.limits.maxDelegations ?? DELEGATION.maxChildren))

const limitError = (limit: 'depth' | 'children' | 'tree', message: string, hint: string, details: Record<string, unknown> = {}) =>
  new SepareError(422, 'ai_delegation_limit', message, { details: { limit, ...details }, hint })

/** The runs above a run, its parent first (at most DELEGATION.maxDepth). */
export function ancestorsOf(runs: { get(id: string): Run | null }, run: Run): Run[] {
  const out: Run[] = []
  let cur = run
  for (let i = 0; i <= DELEGATION.maxDepth && cur.parentRunId; i++) {
    const p = runs.get(cur.parentRunId)
    if (!p) break
    out.push(p)
    cur = p
  }
  return out
}

/**
 * A delegated run's access (design §6.8: Access(parent run) ∩ child agent scope): its agent's credential capped to the
 * access of every agent above it. null when an agent above is gone or has no credential (the run cannot go on).
 * Writes still carry the child's own credential and name; only what they may do narrows.
 */
export function capToAbove(app: App, pid: string, acc: Access, above: Pick<Run, 'agentId'>[]): Access | null {
  let out = acc
  for (const r of above) {
    const a = r.agentId ? agentOfProject(app, pid, r.agentId) : null
    const outer = a ? agentAccess(app, a) : null
    if (!outer) return null
    out = { ...heldTo(out, outer), perms: new Set([...out.perms].filter((p) => outer.perms.has(p))), datasets: intersectScope(out.datasets, outer.datasets),
      extraTypes: [...(out.extraTypes ?? []), outer.types, ...(outer.userTypes ? [outer.userTypes] : []), ...(outer.extraTypes ?? [])] }
  }
  return out
}

/** TES-583: the write scopes a run's changes are held to: its agent's, of the agents above it and of whoever started it. null: someone in the chain is gone. */
export function runWriteScopes(app: App, runs: RunStore, run: Run): Access['writeScopes'] | null {
  const agent = run.agentId ? agentOfProject(app, run.projectId, run.agentId) : null
  const own = agent ? agentAccess(app, agent) : null
  const capped = own && capToAbove(app, run.projectId, own, run.parentRunId ? ancestorsOf(runs, run) : [])
  const starter = run.starterAs ? refAccess(app, run.starterAs as StarterRef, run.projectId) : null
  return capped && starter ? heldTo(capped, starter).writeScopes : null
}

/** The agents a run of `self` may hand work to now: the project's enabled custom agents, not itself. */
export function delegateTargets(app: App, projectId: string, self: Pick<AgentProfile, 'id'>): AgentProfile[] {
  return listAgents(app, projectId).filter((a) => a.kind === 'custom' && a.enabled && a.id !== self.id)
}

export interface DelegateArgs { agent: string; task: string; input?: unknown; dataset?: string; budgetUsd?: number }
export interface DelegationHost {
  runs: RunStore
  /** Checks the agent's runs per day and period budget, then creates the run, in one transaction (the runner's). */
  reserveAndCreate(agent: AgentProfile, reserve: number, create: () => Run): Run
  kick(): void
}

/** Read and check the tool's arguments (the model's): 400 invalid_arguments with what to fix. */
export function readDelegateArgs(a: unknown): DelegateArgs {
  const b = isObj(a) ? a : {}
  const bad = (m: string, hint: string) => new SepareError(400, 'invalid_arguments', m, { hint })
  if (typeof b.agent !== 'string' || !b.agent.trim()) throw bad('agent is required', 'The slug of the agent to hand the task to (the tool description lists them)')
  if (typeof b.task !== 'string' || !b.task.trim() || b.task.length > 8000) throw bad('task must be a text of 1 to 8,000 characters', 'Say what the other agent should do and what to report back')
  if (b.input !== undefined && Buffer.byteLength(JSON.stringify(b.input ?? null)) > 64 * 1024) throw bad('input is limited to 64 KB', 'Pass ids and let the other agent read the documents')
  if (b.dataset !== undefined && typeof b.dataset !== 'string') throw bad('dataset must be a dataset name', 'Leave it out to work in your own dataset')
  if (b.budgetUsd !== undefined && (typeof b.budgetUsd !== 'number' || !Number.isFinite(b.budgetUsd) || b.budgetUsd < 0.01)) throw bad('budgetUsd must be at least 0.01 US dollars', 'Leave it out to give the other agent what its limits and your budget allow')
  return { agent: b.agent.trim(), task: b.task.trim(), ...(b.input !== undefined ? { input: b.input } : {}), ...(typeof b.dataset === 'string' ? { dataset: b.dataset } : {}), ...(typeof b.budgetUsd === 'number' ? { budgetUsd: b.budgetUsd } : {}) }
}

/**
 * Start the child run of one delegate_to_agent call: every check of a new run, with the parent's run in place of the
 * person who starts it. Throws a SepareError the parent's model reads (limits, cycles, rights, budget). The caller
 * looked for an existing child of this call first (byDelegation).
 */
export function startChild(app: App, host: DelegationHost, o: {
  parent: Run; parentAgent: AgentProfile; parentAccess: Access; starterAccess: Access; autonomy: Autonomy; key: string; args: DelegateArgs
}): Run {
  const { parent, parentAgent, args } = o
  const pid = parent.projectId
  const runs = host.runs
  // The limits first: they need no lookups and explain the most.
  if (parent.depth >= DELEGATION.maxDepth) {
    throw limitError('depth', `This run is ${parent.depth} delegation${parent.depth === 1 ? '' : 's'} deep; at most ${DELEGATION.maxDepth} levels are allowed`, 'Do the task yourself, or report back what is left so the agent above you or a person decides', { max: DELEGATION.maxDepth, depth: parent.depth })
  }
  const maxChildren = maxChildrenOf(parentAgent)
  const children = runs.children(parent.id)
  if (children.length >= maxChildren) {
    throw limitError('children', maxChildren === 0 ? `The ${parentAgent.name} agent does not delegate (its limits.maxDelegations is 0)` : `This run already delegated ${children.length} task${children.length === 1 ? '' : 's'}; its limit is ${maxChildren}`,
      maxChildren === 0 ? 'Do the task yourself; a project admin can raise limits.maxDelegations' : 'Do the rest yourself, or finish with a report of what is left', { max: maxChildren, used: children.length })
  }
  const rootId = parent.rootRunId ?? parent.id
  const tree = runs.delegatedUnder(rootId).length
  if (tree >= DELEGATION.maxTreeRuns) {
    throw limitError('tree', `The runs below this task's top-level run reached ${DELEGATION.maxTreeRuns}`, 'Do the rest yourself, or finish with a report of what is left', { max: DELEGATION.maxTreeRuns, used: tree, rootRunId: rootId })
  }
  let agent: AgentProfile
  try { agent = getAgent(app, pid, args.agent) } catch {
    throw new SepareError(404, 'ai_agent_not_found', `No agent ${JSON.stringify(args.agent)} in this project`, { hint: `Pick one of: ${delegateTargets(app, pid, parentAgent).map((a) => a.slug).join(', ') || '(none: no other custom agent is on)'}` })
  }
  if (agent.kind !== 'custom') throw new SepareError(422, 'ai_agent_not_runnable', `The built-in ${agent.name} agent does not take delegated tasks`, { hint: 'Delegate to a custom agent; the assistant answers people in the Studio' })
  const chain = [parent, ...ancestorsOf(runs, parent)]
  if (chain.some((r) => r.agentId === agent.id)) {
    throw new SepareError(422, 'ai_delegation_cycle', agent.id === parentAgent.id ? `The ${agent.name} agent cannot delegate to itself` : `The ${agent.name} agent is already working above this run: delegating to it would make a cycle`,
      { details: { agent: agent.slug, chain: chain.map((r) => r.agentId) }, hint: 'Delegate to another agent, or do the task yourself' })
  }
  const stopped = agentsStopped(app, pid)
  if (stopped) throw stopped
  if (!agent.enabled) {
    throw new SepareError(403, 'ai_agent_disabled', `The ${agent.name} agent is turned off`, { details: { agent: agent.slug }, hint: 'Delegate to an agent that is on, or do the task yourself' })
  }
  const childAcc = agentAccess(app, agent)
  if (!childAcc) throw new SepareError(409, 'ai_agent_credential_missing', `The ${agent.name} agent has no credential`, { hint: 'A project admin saves the agent again' })
  const op = ownerProblem(app, agent, childAcc)
  if (op) { pauseAgent(app, agent, op); throw new SepareError(403, 'ai_agent_disabled', `The ${agent.name} agent was turned off: ${op.message}`, { details: { agent: agent.slug }, hint: 'Delegate to another agent' }) }
  // Never more rights than the parent's run and the person (or credential) it works for: the child works capped to the
  // agents above it (a higher role works as the lower one), and that must stay within the starter's.
  const chainAbove = [parent, ...ancestorsOf(runs, parent)]
  const above = capToAbove(app, pid, childAcc, chainAbove)
  if (!above) throw new SepareError(409, 'ai_agent_credential_missing', 'An agent above this run has no credential', { hint: 'A project admin saves that agent again' })
  const capped = heldTo(above, o.starterAccess) // the starter's write scopes hold every run below theirs
  const narrowed = beyond(app, pid, childAcc, capped)
  const overStarter = beyond(app, pid, capped, o.starterAccess)
  if (overStarter.length) {
    throw new SepareError(403, 'ai_agent_exceeds_starter', `The ${agent.name} agent can do more than whoever started this run: ${overStarter.join('; ')}`, { details: { agent: agent.slug, beyond: overStarter },
      hint: 'Delegate to an agent with less access, or do the task yourself' })
  }
  const dataset = args.dataset ?? parent.dataset ?? app.project(pid).settings.defaultDataset
  if (!app.admin.dataset(pid, dataset)) throw new SepareError(404, 'not_found', `Dataset ${dataset} not found`, { hint: 'Leave dataset out to work in your own' })
  if (!inDatasetScope(capped, dataset) || !inDatasetScope(o.parentAccess, dataset)) {
    throw new SepareError(403, 'forbidden', `The ${agent.name} agent or you cannot work in dataset ${dataset}`, { details: { required: `dataset:${dataset}` }, hint: 'Leave dataset out to work in your own' })
  }
  // The slice: what the parent has left (its reservation minus its own spend and what its children hold).
  const held = runs.treeSpend(parent.id).heldUsd
  const remaining = Math.round((parent.reservedUsd - held) * 1e6) / 1e6
  if (remaining < 0.01) {
    throw new SepareError(402, 'ai_budget_exceeded', `This run has ${Math.max(0, remaining).toFixed(4)} of its ${parent.reservedUsd.toFixed(2)} USD left: not enough to hand out`, { details: { scope: 'run', remainingUsd: Math.max(0, remaining), limitUsd: parent.reservedUsd },
      hint: 'Finish with what you have and report what is left' })
  }
  const slice = Math.round(Math.min(args.budgetUsd ?? Infinity, agent.limits.maxRunUsd, remaining) * 1e6) / 1e6
  const pErr = overBudget(app, pid, projectAiSettings(app, pid).budget)
  if (pErr) throw new SepareError(pErr.status, pErr.code, pErr.message, { details: { scope: 'project', ...(isObj(pErr.details) ? pErr.details : {}) }, hint: pErr.hint })
  const autonomy = lowerAutonomy(agent.autonomy, o.autonomy)
  const child = host.reserveAndCreate(agent, slice, () => runs.createQueued({
    projectId: pid, dataset, agentId: agent.id, agentVersion: agent.version, trigger: parent.trigger, parentRunId: parent.id,
    starter: parent.starter, userId: parent.userId, task: args.task, input: args.input, autonomy, dryRun: parent.dryRun, budgetUsd: slice,
    starterAs: parent.starterAs as StarterRef | null, reservedUsd: slice, state: { messages: [], pending: [], round: 0, toolCalls: 0, writes: 0, answer: [], model: null, final: false, proposals: [] },
    delegation: { rootRunId: rootId, depth: parent.depth + 1, key: o.key },
  }))
  // A tainted parent taints the child: its task was written after reading the untrusted input.
  inheritTaint(runs, child.id, stricter(parent.taint, runs.get(parent.id)?.taint), { tool: parent.id, reason: 'parent_run', of: { runId: parent.id } })
  app.activity.record({ action: 'ai.run_delegated', category: 'agents', projectId: pid, dataset, actor: { ...o.parentAccess }, target: { type: 'ai_run', id: child.id, label: agent.name },
    summary: `The ${parentAgent.name} agent handed a task to the ${agent.name} agent`, details: { runId: child.id, parentRunId: parent.id, rootRunId: rootId, depth: child.depth, agent: agent.slug, from: parentAgent.slug, budgetUsd: slice, dryRun: child.dryRun, ...(narrowed.length ? { narrowed } : {}) } })
  host.kick()
  return child
}

/** What the parent's model reads when its child ended (the child's report, not its transcript), as JSON. */
export function childReport(app: App, child: Run): Record<string, unknown> {
  const agent = child.agentId ? agentOfProject(app, child.projectId, child.agentId) : null
  const r = (isObj(child.result) ? child.result : {}) as { answer?: string; proposals?: string[]; writes?: number }
  const stopped = stopOf(child) // TES-932
  const answer = typeof r.answer === 'string' ? r.answer : ''
  return {
    runId: child.id, agent: agent?.slug ?? null, status: child.status,
    answer: answer.length > DELEGATION.maxAnswerChars ? `${answer.slice(0, DELEGATION.maxAnswerChars)} …(cut at ${DELEGATION.maxAnswerChars} characters)` : answer,
    proposals: r.proposals?.length ?? 0, writes: r.writes ?? child.writes, costUsd: child.costUsd,
    ...(child.error ? { error: { code: child.error.code, message: child.error.message } } : {}),
    ...(stopped ? { stoppedAt: stopped.limit, ...(stopped.left ? { left: stopped.left } : {}), hint: 'It stopped at a limit before it finished; what it saved or proposed stays. Do the part that is left yourself, hand it over again as a smaller task, or report it as not done' }
      : child.status !== 'succeeded' ? { hint: 'The other agent did not finish: do the task yourself or report what is left' } : {}),
  }
}

/** The end of a run that waits for its children: the parent of a run that ended wakes, its active children end. */
export const PARENT_ENDED = (parent: Pick<Run, 'id' | 'status'>) => ({ code: 'ai_parent_run_ended', message: `The run that delegated this task ended (${parent.status})`, hint: 'Start the task again as a run of its own' })

// ------------------------------------------------------------------------------------------------ the tool

/**
 * delegate_to_agent, offered to custom agents' runs only (surface agent_run, never to MCP clients or the assistant):
 * to a run of an agent whose limits.maxDelegations is above 0, when another custom agent of the project is on. The
 * runner runs it (runner.ts): this definition is the schema and the description the model reads.
 */
export const registerDelegateTools = () => registerToolProvider((tc: ToolContext): Tool[] => {
  const { app } = tc
  const p = tc.access.principal
  const selfId = p.kind === 'token' ? p.token.agentId ?? null : null
  if (!selfId || !moduleEnabled(app, 'agents', tc.project.id)) return []
  const self = agentOfProject(app, tc.project.id, selfId)
  if (!self || maxChildrenOf(self) === 0) return []
  const targets = delegateTargets(app, tc.project.id, self)
  if (!targets.length) return []
  const list = targets.map((a) => `${a.slug} (${a.name}${a.description ? `: ${a.description.slice(0, 160)}` : ''})`).join('; ')
  return [{
    name: DELEGATE_TOOL, toolset: 'ai', title: 'Delegate to an agent', group: 'delegation', module: 'agents', perm: 'content:read', surfaces: ['agent_run'], maxResultChars: DELEGATION.maxAnswerChars + 1_000,
    annotations: { title: 'Delegate to an agent', ...ANN.write },
    description: `Hand a bounded task to another AI agent of this project and wait for its report: it works with its own instructions and tools, never with more access than you (an agent with more works within yours), and its report comes back as this tool's result (not its transcript). ` +
      `Agents: ${list}. Write a self-contained task (what to do, which documents, what to report back); the other agent does not see your conversation. ` +
      `It spends a slice of your run's budget (budgetUsd, default what its limits and your budget allow; the unspent part comes back). At most ${self.limits.maxDelegations ?? DELEGATION.maxChildren} delegations per run and ${DELEGATION.maxDepth} levels deep; an agent never delegates back up.`,
    inputSchema: { type: 'object', additionalProperties: false, required: ['agent', 'task'], properties: {
      agent: { type: 'string', enum: targets.map((a) => a.slug), description: 'The agent to hand the task to (its slug)' },
      task: { type: 'string', maxLength: 8000, description: 'What it should do and report back, self-contained' },
      input: { type: 'object', description: 'Data for the task (JSON, at most 64 KB; it reads it as data)' },
      dataset: { type: 'string', description: 'Dataset (default: yours)' },
      budgetUsd: { type: 'number', description: 'At most this much of your budget for it (USD)' },
    } },
    run: () => { throw new SepareError(400, 'bad_request', `${DELEGATE_TOOL} runs only inside an agent run`, { hint: 'Over MCP or HTTP, start a run of the other agent (start_ai_run, POST …/ai/runs)' }) },
  }]
})

/** When a waiting parent looks at its child again. */
export const recheckAt = (now: number) => new Date(now + DELEGATION.recheckMs).toISOString()
