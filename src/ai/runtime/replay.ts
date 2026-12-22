// TES-772: replay an AI run. A replay is a new background run of the same agent with the same task, input, documents
// and dataset, linked to the run it replays (ai_runs.replay_of, origin { kind: "replay" }), so a person can see what the
// agent would do with another model or other instructions before changing the agent:
//
//   mode       dry_run (the default: tools that change something only check the change), proposals (every change
//              waits as a proposal; the project's "apply" rules for suggestions never apply to a replay) or live (the
//              autonomy of the run it replays, never above the agent's now)
//   model      one of the models the project may use (its own set, else the server's), as "<connection>/<model>"
//   instructions  the agent's own instructions for this run only (nothing is stored; the agent keeps its own)
//
// The replay is started by the caller, with every check of a run (ai:use, the starter covers the agent, budgets, runs
// per day, kill switches, the fixed floor). Only the run's starter or a project admin replays it (as for reading it). A
// replay of a run that read untrusted input starts tainted. Documents of the run that are gone are left out.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import { can, principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { requireModule } from '../../modules.ts'
import { agentOfProject, type AgentProfile } from '../agents.ts'
import { agentInstructions } from '../custom-agents.ts'
import { projectAiSettings } from '../access.ts'
import { projectConnection } from '../connection.ts'
import { describeProjectModels, instanceModelKeys } from '../instance.ts'
import { agentRunner, runNotFound } from './runner.ts'
import { inheritTaint } from './taint.ts'
import { REPLAY_MODES, RunStore, type ReplayMode, type Run } from './store.ts'

const ACTIVE = ['queued', 'running', 'waiting']
const FIELDS = ['mode', 'model', 'instructions', 'budgetUsd', 'options']

/**
 * The models a replay may pick: the project's own set, else the server's chain, and the agent's own models. TES-864: on the
 * organization's connection only that connection's models.
 */
export function replayModels(app: App, projectId: string, agent: AgentProfile | null): { key: string; provider: string; model: string; role: string }[] {
  const s = projectAiSettings(app, projectId)
  const org = projectConnection(app, projectId, s).organizationId
  const base = s.models && !org ? describeProjectModels(app, s.models).filter((m) => !m.missing).map((m) => ({ key: m.key, provider: m.providerId, model: m.model, role: m.role as string }))
    : instanceModelKeys(app, org).filter((m) => m.model).map((m) => ({ key: m.key, provider: m.providerId, model: m.model!, role: m.role as string }))
  const own = (Array.isArray(agent?.models) && !org ? agent!.models : []).filter(isObj).filter((m) => typeof m.provider === 'string' && typeof m.model === 'string')
    .map((m) => ({ key: `${m.provider}/${m.model}`, provider: String(m.provider), model: String(m.model), role: 'agent' }))
  const out = new Map<string, { key: string; provider: string; model: string; role: string }>()
  for (const m of [...own, ...base]) if (!out.has(m.key)) out.set(m.key, m)
  return [...out.values()]
}

/** A background run the caller may read and act on (its starter, or a project admin); 404 otherwise. */
export function readableRun(app: App, access: Access, runId: string): Run {
  requireModule(app, 'agents', access.projectId)
  const run = new RunStore(app.admin.db).get(runId)
  if (!run || run.projectId !== access.projectId || !run.background) throw runNotFound(runId, access.projectId)
  if (principalKey(access.principal) !== run.starter && !can(access, 'admin')) throw runNotFound(runId, access.projectId)
  return run
}

/** The dataset and the documents an old run was handed that are still there and readable by the caller (the rest is left out, not an error). */
export function keptDocuments(app: App, access: Access, run: Run): { dataset: string; keep: string[]; dropped: string[] } {
  const project = app.project(run.projectId)
  const dataset = run.dataset ?? project.settings.defaultDataset
  const ds = app.admin.dataset(run.projectId, dataset) ? app.dataset(project, dataset) : null
  const docs = ds ? app.store.load(ds) : null
  const ctx = ds ? { project, ds, access } : null
  const keep = run.documents.filter((id) => { const d = docs?.get(`drafts.${id}`) ?? docs?.get(id); return !!d && !!ctx && app.content.canRead(ctx, d) })
  return { dataset, keep, dropped: run.documents.filter((id) => !keep.includes(id)) }
}

/** What a replay of the run may change: the modes, the models, and the agent's current instructions. */
export function replayOptions(app: App, access: Access, runId: string) {
  const run = readableRun(app, access, runId)
  const agent = run.agentId ? agentOfProject(app, run.projectId, run.agentId) : null
  return {
    run: { id: run.id, status: run.status, task: run.task, dataset: run.dataset, documents: run.documents, model: (run.result as { model?: string } | null)?.model ?? null },
    agent: agent ? { id: agent.id, slug: agent.slug, name: agent.name, enabled: agent.enabled } : null,
    instructions: agent && agent.kind === 'custom' ? agentInstructions(app, agent.id) : '',
    modes: [...REPLAY_MODES], defaultMode: 'dry_run' as ReplayMode,
    models: replayModels(app, run.projectId, agent),
    replays: new RunStore(app.admin.db).list(run.projectId, { replayOf: run.id, limit: 20 }).map((r) => ({ id: r.id, status: r.status, createdAt: r.createdAt, costUsd: r.costUsd, origin: r.origin })),
  }
}

/** Replay a run: a new run of its agent, linked to it. Returns the queued run. */
export function replayRun(app: App, access: Access, runId: string, body: Record<string, unknown>): Run {
  const run = readableRun(app, access, runId)
  const extra = Object.keys(body).filter((k) => !FIELDS.includes(k))
  if (extra.length) throw new SepareError(400, 'bad_request', `Unknown field ${extra[0]} (${FIELDS.join(', ')})`, { hint: '{ "mode": "dry_run" | "proposals" | "live", "model"?: "<connection>/<model>", "instructions"?: "…" }' })
  if (ACTIVE.includes(run.status)) throw new SepareError(409, 'ai_run_conflict', 'The run is still active', { details: { status: run.status }, hint: 'Wait for it to end (or cancel it), then replay it' })
  const agent = run.agentId ? agentOfProject(app, run.projectId, run.agentId) : null
  if (!agent || agent.kind !== 'custom') throw new SepareError(409, 'ai_agent_not_found', 'The agent of this run was deleted', { hint: 'Start a run of another agent with the same task (POST …/ai/runs)' })
  const mode = (body.mode ?? 'dry_run') as ReplayMode
  if (!(REPLAY_MODES as readonly unknown[]).includes(mode)) throw new SepareError(400, 'bad_request', `mode must be one of ${REPLAY_MODES.join(', ')}`, { hint: 'dry_run (default) only checks changes; proposals makes every change a proposal; live works as the run did' })
  let model: { provider: string; model: string } | null = null
  if (body.model !== undefined && body.model !== null && body.model !== '') {
    const choices = replayModels(app, run.projectId, agent)
    const m = typeof body.model === 'string' ? choices.find((c) => c.key === body.model) : undefined
    if (!m) {
      throw new SepareError(422, 'ai_model_not_allowed', `The model ${JSON.stringify(body.model)} is not one this project may use`, { details: { models: choices.map((c) => c.key) },
        hint: choices.length ? `Pick one of ${choices.map((c) => c.key).join(', ')} (GET …/ai/runs/<id>/replay lists them)` : 'This project has no model to pick: an instance admin sets them in Server admin › AI' })
    }
    model = { provider: m.provider, model: m.model }
  }
  let instructions: string | null = null
  if (body.instructions !== undefined && body.instructions !== null) {
    if (typeof body.instructions !== 'string' || body.instructions.length > 8000) throw new SepareError(400, 'bad_request', 'instructions must be a text of at most 8,000 characters', { hint: 'The agent\'s instructions for this replay only; leave it out to keep its own' })
    if (body.instructions !== agentInstructions(app, agent.id)) instructions = body.instructions
  }
  const { dataset: dsName, keep, dropped } = keptDocuments(app, access, run)
  const r = agentRunner(app).startRun(access, {
    agent: agent.id, task: run.task, input: run.input ?? undefined, documents: keep.length ? keep : undefined, dataset: dsName, dryRun: mode === 'dry_run',
    autonomy: mode === 'proposals' ? 'suggest' : run.autonomy, budgetUsd: typeof body.budgetUsd === 'number' ? body.budgetUsd : undefined,
    origin: { kind: 'replay', runId: run.id, mode, ...(model ? { model } : {}), ...(instructions !== null ? { instructions } : {}), ...(dropped.length ? { dropped } : {}) },
  })
  inheritTaint(agentRunner(app).runs, r.id, run.taint, { tool: run.id, reason: 'replay', of: { runId: run.id } })
  app.activity.record({ action: 'ai.run_replayed', category: 'agents', projectId: run.projectId, dataset: dsName, actor: access, target: { type: 'ai_run', id: r.id, label: agent.name },
    summary: `Replayed a run of the ${agent.name} agent (${mode.replace('_', ' ')}${model ? `, ${model.model}` : ''}${instructions !== null ? ', other instructions' : ''})`,
    details: { runId: r.id, replayOf: run.id, mode, model: model ? `${model.provider}/${model.model}` : null, instructions: instructions !== null, ...(dropped.length ? { dropped } : {}) } })
  return agentRunner(app).runs.get(r.id)!
}
