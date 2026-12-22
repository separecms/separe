// TES-551: the project's AI agents and their runs (M1: the built-in agents and the assistant's runs; M2: custom agents,
// background runs, approvals, revert and the kill switches, the `agents` module).
//
//   GET             /v1/projects/:pid/ai/agents                       content:read (custom agents only while the agents module is on)
//   POST            /v1/projects/:pid/ai/agents                       admin, agents module: create a custom agent (dryRun)
//   GET|PUT         /v1/projects/:pid/ai/agents/pause                 read: content:read; write: admin  { paused }
//   GET             /v1/projects/:pid/ai/agents/:id                   content:read (custom: with its spend in the budget period and, TES-772, its activity: the last 7 days and its latest runs)
//   PUT             /v1/projects/:pid/ai/agents/:id                   admin (built-in: name, description, enabled; custom: every field) (dryRun); { enabled } is one agent's kill switch
//   DELETE          /v1/projects/:pid/ai/agents/:id                   admin, custom agents (?dryRun=true)
//   GET             /v1/projects/:pid/ai/runs                         ?agent= &status= &trigger= &thread= &kind=background|assistant &parent= &tree= &document= &active=1 &dataset= &report=1 (the starter's own, or every run for admins)
//   POST            /v1/projects/:pid/ai/runs                         agents module  { agent, task, input?, documents?, dataset?, dryRun?, budgetUsd? } → 202
//   GET             /v1/projects/:pid/ai/runs/:id                     the starter or admins: steps (TES-772: with cost, summary, target), held calls, writes, the runs it delegated to (TES-551 M6), its report (TES-772)
//   GET             /v1/projects/:pid/ai/runs/:id/events              the starter or admins: progress as SSE (welcome, step, run, end; Last-Event-ID resumes)
//   POST            /v1/projects/:pid/ai/runs/:id/cancel              the starter or admins
//   POST            /v1/projects/:pid/ai/runs/:id/pause               TES-844: the starter or admins (a working run parks after its step)
//   POST            /v1/projects/:pid/ai/runs/:id/resume              TES-844: the starter or admins
//   POST            /v1/projects/:pid/ai/runs/:id/take-over           TES-844: the starter or admins with content:write: the run ends, result.handover lists its drafts, proposals and next steps
//   POST            /v1/projects/:pid/ai/runs/:id/revert              the starter or admins  { dryRun?, confirm?, step? } (TES-772: step reverts one tool call)
//   GET|POST        /v1/projects/:pid/ai/runs/:id/replay              TES-772: the starter or admins: the options; replay it { mode?, model?, instructions?, budgetUsd? } → 202
//   POST            /v1/projects/:pid/ai/runs/:id/continue            TES-932: the starter or admins: go on with a run that stopped at a limit { budgetUsd? } → 202
//   GET|PUT         /v1/organizations/:oid/ai/agents/pause            read: who sees the organization; write: its administrators
//   GET|PUT         /v1/instance/ai/agents/pause                      instance admins
//   GET|POST        /v1/organizations/:oid/ai/agent-templates         TES-551 (M6): read: who sees the organization; write: its administrators (dryRun)
//   GET|PUT|DELETE  /v1/organizations/:oid/ai/agent-templates/:id     the same (?dryRun=true on DELETE)
//   GET             /v1/projects/:pid/ai/agent-templates              admin, agents module: the organization's templates this project can copy, and (TES-844) builtIn: the gallery's ready agents
//   POST            /v1/projects/:pid/ai/agents/from-template         admin, agents module  { template, params? (built-in), slug?, name?, enabled?, dryRun? } → 201
//   POST            /v1/projects/:pid/ai/agents/:id/update-from-template   admin  { take?, dryRun? }: the template's current fields, the project's overrides kept (src/ai/agent-templates.ts)
//   GET             /v1/projects/:pid/ai/recipes                     admin, agents module: the workflow recipes (src/ai/recipes.ts)
//   POST            /v1/projects/:pid/ai/recipes/:id/install         admin (+ automations:write), not an agent  { dryRun? } → 201
import { heldBecause, taintView } from '../../ai/runtime/taint-view.ts' // TES-935
import type { Context } from 'hono'
import type { App } from '../context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can, principalKey } from '../../auth/permissions.ts'
import { SepareError, unauthorized } from '../../lib/errors.ts'
import { moduleEnabled, requireModule } from '../../modules.ts'
import { getAgent, listAgents, updateAgent, type AgentProfile } from '../../ai/agents.ts'
import { agentAccess, createAgent, customView, deleteAgent, updateCustomAgent, agentTokenOf, wouldHave } from '../../ai/custom-agents.ts'
import { createTemplate, deleteTemplate, getTemplate, instantiateTemplate, listTemplates, projectTemplates, templateView, updateFromTemplate, updateTemplate } from '../../ai/agent-templates.ts' // TES-551 (M6)
import { TEAM_RECIPES, getRecipe, installRecipe, recipeView } from '../../ai/recipes.ts' // TES-551 (M6)
import { createFromAgentTemplate, getAgentTemplate, listAgentTemplates } from '../../ai/agent-gallery.ts' // TES-844
import { agentToolList, MAX_AGENT_TOOLS } from '../../mcp/server.ts'
import { agentAbilities } from '../../ai/abilities.ts' // TES-935
import { pauseState, pausesOf, setAgentsPaused, type PauseLevel } from '../../ai/kill.ts'
import { agentRunner, runNotFound } from '../../ai/runtime/runner.ts'
import { revertRun } from '../../ai/runtime/revert.ts'
import { replayOptions, replayRun } from '../../ai/runtime/replay.ts' // TES-772
import { canContinue, continueRun } from '../../ai/runtime/continue.ts' // TES-932
import { stopOf } from '../../ai/runtime/turn-end.ts'
import { runApprovals } from '../../ai/runtime/approvals.ts'
import { proposalStore } from '../../ai/proposals.ts' // TES-771
import { RUN_SORTS, RUN_STATUSES, RUN_TRIGGERS, type Run, type RunStep } from '../../ai/runtime/store.ts'
import { agentActivity, reportLine, runReport, withTitles } from '../../ai/runtime/report.ts' // TES-772
import { titleReader } from '../../agent/review.ts' // TES-772: the report names documents by their titles
import { aiCallPreview } from '../../agent/ai-call-tasks.ts' // TES-933
import { callsOfRun } from '../../ai/log.ts' // TES-772: the cost of each model call of a run
import { redactWhole } from '../../lib/redact.ts'
import { callScope } from '../../activity/scope.ts' // an MCP tool call (start_ai_run): trigger mcp
import { parseResume, runEvents, RUN_EVENTS, type RunSubscriber } from '../../ai/runtime/events.ts' // TES-551 (M2 leftover)
import { principalRecheck, sseStream } from '../sse.ts'
import type { Principal } from '../../auth/permissions.ts'
import type { Env, Http, Helpers } from './shared.ts'
import { dryRunOf, noStore, objectBody } from './shared.ts'
import { readPeriod } from '../../lib/period.ts' // TES-798

/** TES-772: the agent page's activity: the last days it counts, and how many latest runs it lists. */
const ACTIVITY_DAYS = 7
const ACTIVITY_RECENT = 5

export function registerAiAgents(http: Http, app: App, h: Helpers) {
  const body = (c: Context<Env>) => objectBody(h, c)
  const dryOf = dryRunOf
  const nocache = noStore
  const projectAccess = (c: Context<Env>): Access => {
    const a = h.access(c, c.req.param('pid')!)
    if (a.principal.kind === 'anonymous') throw unauthorized()
    return a
  }
  const runner = () => agentRunner(app)
  /** Custom agents exist for callers only while the agents module is on (hard rule 10). */
  const visible = (a: AgentProfile) => a.kind !== 'custom' || moduleEnabled(app, 'agents', a.projectId)
  const agentOf = (a: Access, id: string) => {
    const agent = getAgent(app, a.projectId, id)
    if (!visible(agent)) throw new SepareError(404, 'ai_agent_not_found', `No agent ${JSON.stringify(id)} in this project`, { hint: 'Custom agents need the agents module (Server admin › Modules & plugins)' })
    return agent
  }
  const viewOf = (agent: AgentProfile, viewer: Access, withSpend = false) => ({ ...customView(app, agent, viewer), ...(withSpend && agent.kind === 'custom' ? { spend: runner().agentSpend(agent) } : {}) })
  /**
   * TES-713: how many tools a custom agent's runs are offered, and the ones its toolsets, allow and deny add beyond
   * MAX_AGENT_TOOLS (cut by name): the read says so, and the Studio warns.
   */
  const toolListOf = (agent: AgentProfile) => {
    if (agent.kind !== 'custom') return {}
    const acc = agentAccess(app, agent)
    if (!acc) return {}
    const r = agentToolList(app, app.project(agent.projectId), acc, agent.tools)
    return { toolList: { offered: r.tools.length, max: MAX_AGENT_TOOLS, leftOut: r.leftOut } }
  }

  /** TES-935: a custom agent's Can / Asks first / Cannot and the private types it gets nothing from, as its settings (saved or checked) give them. */
  const withAbilities = <T extends { agent: object }>(pid: string, r: T): T => {
    const a = r.agent as Pick<AgentProfile, 'kind' | 'role' | 'scope' | 'tools' | 'autonomy' | 'requireApproval' | 'trust'>
    return a.kind === 'custom' && a.role ? { ...r, agent: { ...r.agent, abilities: agentAbilities(app, wouldHave(app, pid, a.role, a.scope), { ...a, projectId: pid }) } } : r
  }

  // ---------------------------------------------------------------------------------------------- kill switches
  const pauseBody = async (c: Context<Env>) => {
    const b = await body(c)
    if (typeof b.paused !== 'boolean') throw new SepareError(400, 'bad_request', 'paused must be true or false', { hint: 'Send { "paused": true } to stop every agent run below this level' })
    return b.paused
  }
  /** Pause or resume a level; pausing ends the active runs below it (running ones before their next step). */
  const pause = (level: PauseLevel, id: string | null, paused: boolean, actor: Access | Access['principal'], who: string | null) => {
    const state = setAgentsPaused(app, level, id, paused, actor, who)
    const stopped = paused ? runner().stopActive({ code: 'ai_agents_paused', message: `AI agents were paused (${level})` }, level === 'project' ? { projectId: id! } : level === 'organization' ? { organizationId: id! } : {}) : 0
    return { ...state, stoppedRuns: stopped }
  }
  http.get('/v1/instance/ai/agents/pause', (c) => { h.levelCaller(c, 'instance'); nocache(c); return c.json(pauseState(app, 'instance')) })
  http.put('/v1/instance/ai/agents/pause', async (c) => {
    const u = h.levelCaller(c, 'instance').user!
    return c.json(pause('instance', null, await pauseBody(c), c.get('principal'), `user:${u.id}`))
  })
  http.get('/v1/organizations/:oid/ai/agents/pause', (c) => {
    const t = h.levelCaller(c, 'organization', { organization: 'read' }) // TES-714: a switch, no project data
    nocache(c)
    return c.json(pauseState(app, 'organization', t.organizationId!))
  })
  http.put('/v1/organizations/:oid/ai/agents/pause', async (c) => {
    const t = h.levelCaller(c, 'organization', { write: true })
    const p = t.principal
    return c.json(pause('organization', t.organizationId, await pauseBody(c), p, p.kind === 'user' ? `user:${p.user.id}` : null))
  })
  http.get('/v1/projects/:pid/ai/agents/pause', (c) => {
    const a = h.levelCaller(c, 'project', { project: 'content:read' }).access!
    nocache(c)
    return c.json({ ...pauseState(app, 'project', a.projectId), levels: pausesOf(app, a.projectId) })
  })
  http.put('/v1/projects/:pid/ai/agents/pause', async (c) => {
    const a = h.levelCaller(c, 'project').access!
    requireModule(app, 'agents', a.projectId) // after the permission (a 403 before a 404)
    if (agentTokenOf(a)) throw new SepareError(403, 'self_modification', 'An AI agent cannot pause or resume agents', { hint: 'A person does this' })
    return c.json(pause('project', a.projectId, await pauseBody(c), a, principalKey(a.principal)))
  })

  // ---------------------------------------------------------------------------------------------- agents
  http.get('/v1/projects/:pid/ai/agents', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    nocache(c)
    return c.json({ agents: listAgents(app, a.projectId).filter(visible).map((x) => viewOf(x, a)), module: { agents: moduleEnabled(app, 'agents', a.projectId) }, paused: pausesOf(app, a.projectId).find((x) => x.paused) ?? null })
  })
  http.post('/v1/projects/:pid/ai/agents', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const { dry, rest } = dryOf(c, await body(c))
    const r = createAgent(app, a, rest, { dryRun: dry })
    return c.json(withAbilities(a.projectId, r), dry ? 200 : 201)
  })
  http.get('/v1/projects/:pid/ai/agents/:id', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    nocache(c)
    const agent = agentOf(a, c.req.param('id')!)
    return c.json(withAbilities(a.projectId, { agent: { ...viewOf(agent, a, true), ...toolListOf(agent), ...activityOf(agent, a) } }))
  })
  http.put('/v1/projects/:pid/ai/agents/:id', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const agent = agentOf(a, c.req.param('id')!)
    const { dry, rest } = dryOf(c, await body(c))
    if (agent.kind === 'custom') {
      const r = updateCustomAgent(app, a, agent, rest, { dryRun: dry })
      if (!dry && r.changed.includes('enabled') && !r.agent.enabled) runner().stopActive({ code: 'ai_agent_disabled', message: `The ${agent.name} agent was turned off` }, { projectId: a.projectId, agentId: agent.id })
      return c.json(withAbilities(a.projectId, r))
    }
    if (agentTokenOf(a)) throw new SepareError(403, 'self_modification', 'An AI agent cannot change agents', { hint: 'A person does this' })
    const r = updateAgent(app, a, agent.id, rest, { dryRun: dry })
    return c.json({ agent: viewOf(r.agent, a), changed: r.changed, ...(dry ? { dryRun: true } : {}) })
  })
  http.delete('/v1/projects/:pid/ai/agents/:id', { dryRun: true }, (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const agent = agentOf(a, c.req.param('id')!)
    const dry = c.req.query('dryRun') === 'true'
    const r = deleteAgent(app, a, agent, { dryRun: dry })
    if (!dry) runner().stopActive({ code: 'ai_agent_not_found', message: 'The agent was deleted' }, { projectId: a.projectId, agentId: agent.id })
    return c.json(r)
  })

  // ---------------------------------------------------------------------------------------------- organization templates (M6)
  /** An organization's templates exist only while the agents module is on for it. */
  const orgTemplates = (c: Context<Env>, need: 'read' | 'administrator') => {
    const t = h.levelCaller(c, 'organization', { write: need !== 'read', organization: need, limited: false, module: 'agents' })
    const p = t.principal
    if (need !== 'read' && p.kind === 'user' && p.agent) throw new SepareError(403, 'self_modification', 'An AI agent cannot change agent templates', { hint: 'A person does this' })
    return t.org!
  }
  http.get('/v1/organizations/:oid/ai/agent-templates', (c) => {
    const caller = orgTemplates(c, 'read'); nocache(c)
    const admin = caller.role === 'administrator'
    return c.json({ templates: listTemplates(app, caller.organization.id).map((t) => templateView(app, t, { copies: admin })) })
  })
  http.post('/v1/organizations/:oid/ai/agent-templates', { dryRun: true }, async (c) => {
    const caller = orgTemplates(c, 'administrator')
    const { dry, rest } = dryOf(c, await body(c))
    const r = createTemplate(app, c.get('principal'), caller.organization.id, rest, { dryRun: dry })
    return c.json(r, dry ? 200 : 201)
  })
  http.get('/v1/organizations/:oid/ai/agent-templates/:id', (c) => {
    const caller = orgTemplates(c, 'read'); nocache(c)
    return c.json({ template: templateView(app, getTemplate(app, caller.organization.id, c.req.param('id')!), { copies: caller.role === 'administrator' }) })
  })
  http.put('/v1/organizations/:oid/ai/agent-templates/:id', { dryRun: true }, async (c) => {
    const caller = orgTemplates(c, 'administrator')
    const { dry, rest } = dryOf(c, await body(c))
    return c.json(updateTemplate(app, c.get('principal'), caller.organization.id, c.req.param('id')!, rest, { dryRun: dry }))
  })
  http.delete('/v1/organizations/:oid/ai/agent-templates/:id', { dryRun: true }, (c) => {
    const caller = orgTemplates(c, 'administrator')
    return c.json(deleteTemplate(app, c.get('principal'), caller.organization.id, c.req.param('id')!, { dryRun: c.req.query('dryRun') === 'true' }))
  })
  http.get('/v1/projects/:pid/ai/agent-templates', (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    requireModule(app, 'agents', a.projectId)
    nocache(c)
    // TES-844: builtIn: the gallery's ready agents, their parameters filled from this project (src/ai/agent-gallery.ts).
    return c.json({ templates: projectTemplates(app, a.projectId).map((t) => templateView(app, t)), builtIn: listAgentTemplates(app, a), organizationId: app.admin.project(a.projectId)?.organizationId ?? null })
  })
  http.post('/v1/projects/:pid/ai/agents/from-template', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    const { dry, rest } = dryOf(c, await body(c))
    // TES-844: an organization template wins over a built-in one of the same id or slug.
    const id = typeof rest.template === 'string' ? rest.template : ''
    const builtIn = getAgentTemplate(id)
    if (builtIn && !projectTemplates(app, a.projectId).some((t) => t.id === id || t.slug === id)) {
      const extra = Object.keys(rest).filter((k) => !['template', 'params', 'slug', 'name', 'enabled'].includes(k))
      if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field ${extra[0]}`, { hint: 'template, params, slug, name, enabled; change the rest on the agent afterwards' })
      return c.json(withAbilities(a.projectId, createFromAgentTemplate(app, a, builtIn, rest, { dryRun: dry })), dry ? 200 : 201)
    }
    const r = instantiateTemplate(app, a, rest, { dryRun: dry })
    return c.json(withAbilities(a.projectId, r), dry ? 200 : 201)
  })
  http.post('/v1/projects/:pid/ai/agents/:id/update-from-template', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    if (agentTokenOf(a)) throw new SepareError(403, 'self_modification', 'An AI agent cannot change agents', { hint: 'A person does this' })
    const agent = agentOf(a, c.req.param('id')!)
    const { dry, rest } = dryOf(c, await body(c))
    return c.json(updateFromTemplate(app, a, agent, { dryRun: dry, take: rest.take }))
  })

  // ---------------------------------------------------------------------------------------------- workflow recipes (M6)
  http.get('/v1/projects/:pid/ai/recipes', (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    requireModule(app, 'agents', a.projectId)
    nocache(c)
    return c.json({ recipes: TEAM_RECIPES.map((r) => recipeView(app, a.projectId, r)) }) // TES-774: templates are in …/automations/templates
  })
  http.get('/v1/projects/:pid/ai/recipes/:id', (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    requireModule(app, 'agents', a.projectId)
    nocache(c)
    const r = getRecipe(c.req.param('id')!)
    return c.json({ recipe: { ...recipeView(app, a.projectId, r), definition: { agents: r.agents, automation: r.automation } } })
  })
  http.post('/v1/projects/:pid/ai/recipes/:id/install', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'admin')
    if (agentTokenOf(a)) throw new SepareError(403, 'self_modification', 'An AI agent cannot install agents', { hint: 'A person does this' })
    const { dry } = dryOf(c, await body(c))
    const r = installRecipe(app, a, c.req.param('id')!, { dryRun: dry })
    return c.json(r, dry ? 200 : 201)
  })

  // ---------------------------------------------------------------------------------------------- runs
  const runs = () => runner().runs
  /** The starter reads their own runs; project admins read every run of the project. */
  function mayRead(a: Access, starter: string) { return principalKey(a.principal) === starter || can(a, 'admin') }
  /**
   * TES-772: what a custom agent did, from the runs the viewer may read: the last ACTIVITY_DAYS (how many succeeded,
   * what they cost) and its latest runs with their report line.
   */
  function activityOf(agent: AgentProfile, a: Access) {
    if (agent.kind !== 'custom') return {}
    const own = can(a, 'admin') ? {} : { starter: principalKey(a.principal) ?? '-' }
    const from = new Date(Date.now() - ACTIVITY_DAYS * 86_400_000).toISOString()
    const week = runs().list(a.projectId, { agentId: agent.id, background: true, from, limit: 500, ...own }).filter((r) => mayRead(a, r.starter))
    const recent = runs().list(a.projectId, { agentId: agent.id, background: true, limit: ACTIVITY_RECENT, ...own }).filter((r) => mayRead(a, r.starter))
    return { activity: agentActivity(app.admin.db, runs(), week, recent, ACTIVITY_DAYS) }
  }
  /** TES-772: a step as the run timeline shows it: a model call with what it cost (from the AI log). */
  /** TES-772: a step's target that is a document id (a write names its document by its arguments) shows the document's
   *  title for the viewer, with the id in `targetId`; anything else (words searched, a type, a title) stays as it is. */
  const DOC_ID = /^(drafts\.)?[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
  const stepsOut = (r: Run, steps: RunStep[], titleOf: (dataset: string, documentId: string) => string | null) => {
    const calls = steps.some((s) => s.callId) ? callsOfRun(app, r.id) : new Map()
    // TES-772: the documents each step wrote (revert per step): how many, and how many a person reverted.
    const wrote = new Map<number, { writes: number; reverted: number }>()
    if (r.background) for (const w of runs().stepWrites(r.id)) { const x = wrote.get(w.seq) ?? { writes: 0, reverted: 0 }; x.writes++; if (w.revertedAt) x.reverted++; wrote.set(w.seq, x) }
    return steps.map((s) => {
      const c = calls.get(s.seq)
      const w = wrote.get(s.seq)
      const title = s.kind !== 'model' && r.dataset && s.target && DOC_ID.test(s.target) ? titleOf(r.dataset, s.target) : null
      return { ...s, ...(title ? { target: title, targetId: s.target } : {}), ...(c ? { costUsd: c.costUsd, tokens: { in: c.tokensIn, out: c.tokensOut, cached: c.tokensCached } } : {}), ...(w ? { wrote: w.writes, reverted: w.reverted } : {}) }
    })
  }
  /** A run as GET …/runs/:id and the events stream show it (without the lease holder and the starter reference). */
  const runOut = (r: Run, names: Map<string, AgentProfile>, reader: Access) => {
    const { leaseHolder: _l, starterAs: _s, delegationKey: _k, ...run } = r
    const agent = r.agentId ? names.get(r.agentId) : undefined
    return { ...run, taintSource: taintView(app, reader, runs(), r), stopped: stopOf(r), agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name, kind: agent.kind } : null }
  }
  const listView = (r: Run, names: Map<string, AgentProfile>) => {
    const { task: _t, input: _i, result: _r, leaseHolder: _l, starterAs: _s, delegationKey: _k, ...rest } = r
    const agent = r.agentId ? names.get(r.agentId) : undefined
    return { ...rest, stopped: stopOf(r), agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name, kind: agent.kind } : null }
  }
  const startedFrom = (a: Access) => (callScope() ? 'mcp' as const : a.principal.kind === 'user' ? 'studio' as const : 'api' as const)
  http.get('/v1/projects/:pid/ai/runs', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const q = c.req.query()
    if (q.status && !(RUN_STATUSES as readonly string[]).includes(q.status)) throw new SepareError(400, 'bad_request', `status must be one of ${RUN_STATUSES.join(', ')}`)
    if (q.trigger && !(RUN_TRIGGERS as readonly string[]).includes(q.trigger)) throw new SepareError(400, 'bad_request', `trigger must be one of ${RUN_TRIGGERS.join(', ')}`)
    if (q.kind && q.kind !== 'background' && q.kind !== 'assistant') throw new SepareError(400, 'bad_request', 'kind must be background or assistant')
    // TES-779: the list header's search and sort (the runs list of the Studio, list_ai_runs).
    if (q.sort && !(RUN_SORTS as readonly string[]).includes(q.sort)) throw new SepareError(400, 'bad_request', `sort must be one of ${RUN_SORTS.join(', ')}`, { hint: 'Sort by time (newest first) or cost; order=asc reverses it.' })
    if (q.order && q.order !== 'asc' && q.order !== 'desc') throw new SepareError(400, 'bad_request', 'order must be asc or desc')
    const period = readPeriod(q) // TES-798: started from / to (ISO)
    const agents = listAgents(app, a.projectId)
    const agentId = q.agent ? agents.find((x) => x.id === q.agent || x.slug === q.agent)?.id ?? '-' : undefined
    // While the agents module is off, background runs are hidden with the rest of the module.
    const background = !moduleEnabled(app, 'agents', a.projectId) ? false : q.kind === 'background' ? true : q.kind === 'assistant' ? false : undefined
    // TES-772: report=1 adds each run's report line (at most 50 runs then: each reads its records).
    const withReport = q.report === '1' || q.report === 'true'
    const limit = Math.min(Math.max(Number(q.limit ?? 200) || 200, 1), withReport ? 50 : 500)
    const list = runs().list(a.projectId, { threadId: q.thread || undefined, status: q.status || undefined, agentId, trigger: q.trigger || undefined, background, limit,
      parentRunId: q.parent || undefined, rootRunId: q.tree || undefined, ...(can(a, 'admin') ? {} : { starter: principalKey(a.principal) ?? '-' }),
      // TES-772: the runs handed a document (the editor's run chip: document=<id>&active=1)
      document: q.document ? q.document.replace(/^drafts\./, '') : undefined, active: q.active === '1' || q.active === 'true', dataset: q.dataset || undefined,
      q: q.q || undefined, sort: q.sort as 'time' | 'cost' | undefined, order: q.order as 'asc' | 'desc' | undefined, ...period })
      .filter((r) => mayRead(a, r.starter))
    nocache(c)
    const names = new Map(agents.map((x) => [x.id, x]))
    return c.json({ runs: list.map((r) => ({ ...listView(r, names), ...(withReport ? { report: reportLine(runReport(app.admin.db, runs(), r)) } : {}) })) })
  })
  http.post('/v1/projects/:pid/ai/runs', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const b = await body(c)
    const run = runner().startRun(a, { agent: String(b.agent ?? ''), task: String(b.task ?? ''), input: b.input, documents: b.documents, dataset: typeof b.dataset === 'string' ? b.dataset : undefined,
      dryRun: b.dryRun === true, budgetUsd: b.budgetUsd as number | undefined, trigger: startedFrom(a) })
    return c.json({ run: listView(run, new Map(listAgents(app, a.projectId).map((x) => [x.id, x]))) }, 202)
  })
  http.get('/v1/projects/:pid/ai/runs/:id', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const r = runs().get(c.req.param('id')!)
    if (!r || r.projectId !== a.projectId || !mayRead(a, r.starter) || (r.background && !moduleEnabled(app, 'agents', a.projectId))) throw runNotFound(c.req.param('id')!, a.projectId)
    if (principalKey(a.principal) !== r.starter) {
      app.activity.record({ action: 'ai.run_viewed', category: 'agents', projectId: r.projectId, actor: a, target: { type: 'ai_run', id: r.id, label: 'AI run' }, details: { runId: r.id, starter: r.starter } })
    }
    nocache(c)
    const names = new Map(listAgents(app, a.projectId).map((x) => [x.id, x]))
    // TES-551 (M6): the runs it delegated to (each with what its own tree spent), and what the whole tree below it spent.
    const children = r.background ? runs().children(r.id) : []
    const steps = runs().steps(r.id)
    const titleOf = titleReader(app, a) // TES-772: documents by their titles, as the viewer may read them
    // TES-933: its held calls in words (this page already shows their arguments to whoever may read the run).
    const calls = r.background ? runApprovals(app.admin.db).list(a.projectId, { runId: r.id }).map((x) => ({ ...x, preview: aiCallPreview(app, a, x, true) })) : []
    const callOf = (id: string) => ((p) => p?.headline ?? p?.title ?? null)(calls.find((x) => x.id === id)?.preview)
    return c.json({
      run: runOut(r, names, a),
      steps: stepsOut(r, steps, titleOf),
      report: withTitles(runReport(app.admin.db, runs(), r, steps), titleOf, callOf), // TES-772
      ...(r.background ? {
        approvals: calls.map(({ preview, ...x }) => ({ ...x, because: heldBecause(app, a, runs(), x), args: redactWhole(x.args), ...(preview ? { preview } : {}), taskId: `aicall:${x.id}` })),
        writes: runs().writes(r.id).map(({ before: _b, ...w }) => ({ ...w, created: _b === null })),
        // TES-771: what became of its proposals: applied (some fields, some edited by the reviewer) or rejected with a reason.
        proposals: proposalStore(app.admin.db).forRun(r.id).map((x) => ({ id: x.id, taskId: `aiprop:${x.id}`, documentId: x.documentId, status: proposalStore(app.admin.db).statusOf(x), decidedAt: x.decidedAt, decision: x.decision ? { ...x.decision, schema: undefined } : null })),
        children: children.map((x) => ({ ...listView(x, names), treeCostUsd: runs().treeSpend(x.id).spentUsd })),
        // TES-772: the runs that replay this one (newest first).
        replays: runs().list(a.projectId, { replayOf: r.id, limit: 20 }).filter((x) => mayRead(a, x.starter)).map((x) => ({ ...listView(x, names), report: reportLine(runReport(app.admin.db, runs(), x)) })),
        // TES-932: whether Continue is offered (it stopped at a limit and nothing went on with it yet), and the run that goes on with it.
        canContinue: canContinue(app, r),
        continuation: ((x) => (x && mayRead(a, x.starter) ? { ...listView(x, names), report: reportLine(runReport(app.admin.db, runs(), x)) } : null))(runs().continuation(r.id)),
        tree: { rootRunId: r.rootRunId ?? r.id, depth: r.depth, treeCostUsd: runs().treeSpend(r.id).spentUsd, runs: runs().delegatedUnder(r.rootRunId ?? r.id).length + 1 },
      } : {}),
    })
  })
  // TES-551 (M2 leftover, design §6.6): the run's progress as Server-Sent Events (src/ai/runtime/events.ts), for the
  // same readers as GET …/runs/:id: its starter and project admins. The reader's access is checked again on every
  // heartbeat; a run that is not readable does not exist (404).
  http.get('/v1/projects/:pid/ai/runs/:id/events', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const id = c.req.param('id')!
    const r = runs().get(id)
    const readable = (acc: Access, run: Run | null): run is Run => !!run && run.projectId === acc.projectId && can(acc, 'content:read') && mayRead(acc, run.starter) && (!run.background || moduleEnabled(app, 'agents', acc.projectId))
    if (!readable(a, r)) throw runNotFound(id, a.projectId)
    const hub = runEvents(app, runs())
    const slot = hub.admit(streamKey(c.get('principal')))
    if (!slot) {
      throw new SepareError(429, 'too_many_connections', `Too many open run event streams (at most ${RUN_EVENTS.maxPerUser} per user or token)`, {
        details: { limit: RUN_EVENTS.maxPerUser }, hint: 'Close run pages you no longer watch, or read GET …/ai/runs/<id> instead', headers: { 'Retry-After': '10' } })
    }
    if (principalKey(a.principal) !== r.starter) {
      app.activity.record({ action: 'ai.run_viewed', category: 'agents', projectId: r.projectId, actor: a, target: { type: 'ai_run', id: r.id, label: 'AI run' }, details: { runId: r.id, starter: r.starter, via: 'events' } })
    }
    const current = principalRecheck(app, c, (p) => (p.kind === 'user' ? p : null))
    const check = (): boolean => { const pr = current(); return !!pr && readable(app.identity.access(pr, a.projectId), runs().get(id)) }
    const names = () => new Map(listAgents(app, a.projectId).map((x) => [x.id, x]))
    const from = parseResume(c.req.query('after') ?? c.req.header('last-event-id'))
    nocache(c)
    return sseStream(c, {
      slot, maxAgeMs: RUN_EVENTS.maxAgeMs, check, closeEvent: 'reconnect',
      open: (sink) => {
        const sub: RunSubscriber = { runId: id, send: sink.send, end: sink.end, beat: sink.beat, close: sink.close, top: 0, open: new Set(), sig: '', view: (run) => runOut(run, names(), a) }
        const unsubscribe = hub.subscribe(sub)
        hub.open(sub, from)
        return unsubscribe
      },
    })
  })
  http.post('/v1/projects/:pid/ai/runs/:id/cancel', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    requireModule(app, 'agents', a.projectId)
    return c.json({ run: runner().cancel(a, c.req.param('id')!) })
  })
  // TES-844: pause, resume and take over (the starter or admins, like cancel); taking over continues the work by hand.
  http.post('/v1/projects/:pid/ai/runs/:id/pause', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    requireModule(app, 'agents', a.projectId)
    return c.json({ run: runner().pause(a, c.req.param('id')!) })
  })
  http.post('/v1/projects/:pid/ai/runs/:id/resume', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    requireModule(app, 'agents', a.projectId)
    return c.json({ run: runner().resume(a, c.req.param('id')!) })
  })
  http.post('/v1/projects/:pid/ai/runs/:id/take-over', (c) => {
    const a = projectAccess(c); h.need(a, 'content:write')
    requireModule(app, 'agents', a.projectId)
    return c.json({ run: runner().takeOver(a, c.req.param('id')!) })
  })
  http.post('/v1/projects/:pid/ai/runs/:id/revert', { dryRun: true }, async (c) => {
    const a = projectAccess(c); h.need(a, 'content:write')
    const b = await body(c)
    if (b.confirm !== undefined && typeof b.confirm !== 'boolean') throw new SepareError(400, 'bad_request', 'confirm must be true or false')
    const dry = b.dryRun === true || c.req.query('dryRun') === 'true'
    if (b.step !== undefined && (typeof b.step !== 'number' || !Number.isInteger(b.step))) throw new SepareError(400, 'bad_request', 'step must be the number (seq) of a step of the run', { hint: 'GET …/ai/runs/<id> lists its steps; leave step out to revert the whole run' })
    return c.json(revertRun(app, a, c.req.param('id')!, { dryRun: dry, confirm: b.confirm === true, ...(typeof b.step === 'number' ? { step: b.step } : {}) }))
  })
  // TES-932: go on with a run that stopped at a limit (a new run, linked to it).
  http.post('/v1/projects/:pid/ai/runs/:id/continue', async (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const b = await body(c)
    const run = continueRun(app, a, c.req.param('id')!, { budgetUsd: b.budgetUsd, trigger: startedFrom(a) })
    return c.json({ run: listView(run, new Map(listAgents(app, a.projectId).map((x) => [x.id, x]))) }, 202)
  })
  // TES-772: replay a run with another model or other instructions (a dry run by default).
  http.get('/v1/projects/:pid/ai/runs/:id/replay', (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    nocache(c)
    return c.json(replayOptions(app, a, c.req.param('id')!))
  })
  http.post('/v1/projects/:pid/ai/runs/:id/replay', async (c) => {
    const a = projectAccess(c); h.need(a, 'content:read')
    const run = replayRun(app, a, c.req.param('id')!, await body(c))
    return c.json({ run: listView(run, new Map(listAgents(app, a.projectId).map((x) => [x.id, x]))) }, 202)
  })
}

/** Who a stream counts against (the per-user cap). */
const streamKey = (p: Principal): string =>
  p.kind === 'user' ? `user:${p.user.id}` : p.kind === 'token' ? `token:${p.token.id}` : p.kind === 'personal' ? `personal:${p.credential.id}` : p.kind === 'organization' ? `org:${p.token.id}` : p.kind === 'instance' ? `token:${p.token.id}` : 'anonymous'
