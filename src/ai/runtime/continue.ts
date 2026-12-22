// TES-932: continue a run that stopped at a limit. The continuation is a new background run of the same agent with the
// same task, input, documents and dataset that goes on from the stopped run's saved state (its transcript and summary),
// linked to it (origin { kind: "continue" }). A new run, because a run that ended stays ended: its report, its cost, its
// emails and its revert keep their meaning, and the continuation gets every check of a start (ai:use, the starter covers
// the agent, kill switches, runs per day, budgets) and a fresh allowance of every limit.
//
// Nothing that happened runs again: the finished calls are results in the transcript, a call that had not run is answered
// "not run", and the model reads which documents are saved or proposed already. A stopped run is continued once, unless
// that continuation ended before it did anything. What started the run still holds: a goal's fixes stay proposals, a
// replay keeps its model and instructions, and a run that read untrusted input continues tainted.
import type { App } from '../../server/context.ts'
import type { Access } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { agentOfProject } from '../agents.ts'
import { wrapData } from '../assistant/prompt.ts'
import { proposalStore } from '../proposals.ts'
import { keptDocuments, readableRun } from './replay.ts'
import { agentRunner, initialState, type LoopState } from './runner.ts'
import { startOrigin, type Run, type RunStore, type RunTrigger } from './store.ts'
import { stopOf } from './turn-end.ts'

const ACTIVE = ['queued', 'running', 'waiting']
/** Documents the continued model is told about (the newest). */
const LISTED = 50

/** A continuation that ended before it changed, proposed or finished anything: the stopped run may be continued again. */
const didNothing = (r: Run) => !ACTIVE.includes(r.status) && r.status !== 'succeeded' && !stopOf(r) && !r.writes && !(r.result as { proposals?: string[] } | null)?.proposals?.length

/** The run and the runs it goes on with, newest first. */
function chain(runs: RunStore, run: Run): Run[] {
  const out = [run]
  for (let r: Run | null = run; r?.continues && out.length < 100;) { r = runs.get(r.continues); if (r) out.push(r) }
  return out
}

/** May a run read what `from` stored: itself, or a run it goes on with. */
export const continuesFrom = (runs: RunStore, run: Run, from: Run): boolean => chain(runs, run).some((r) => r.id === from.id)

/** Where the continuation starts: the stopped run's transcript, its open calls answered, and what is done already. */
function resumed(app: App, runs: RunStore, run: Run, old: LoopState): LoopState {
  const earlier = chain(runs, run).flatMap((r) => runs.subtree(r.id))
  const saved = [...new Set(earlier.flatMap((r) => runs.writes(r.id).map((w) => w.documentId.replace(/^drafts\./, ''))))]
  const proposals = earlier.flatMap((r) => proposalStore(app.admin.db).forRun(r.id).map((p) => ({ document: p.documentId, status: proposalStore(app.admin.db).statusOf(p) })))
  const done = saved.length || proposals.length
    ? `\nAlready saved or proposed, so do not do it again:\n${wrapData('run_done', JSON.stringify({ saved: saved.slice(-LISTED), proposed: proposals.slice(-LISTED) }))}` : ''
  return {
    ...initialState(), summary: old.summary ?? null,
    messages: [
      ...old.messages,
      ...(old.pending ?? []).map((c) => ({ role: 'tool' as const, toolCallId: c.id, name: c.name, isError: true,
        content: wrapData(`tool:${c.name}`, JSON.stringify({ error: 'not_run', message: 'The run stopped before this call finished. Read the document first if you are not sure, then make the call again if it is still needed.' })) })),
      { role: 'user', content: `[Separe] The run had stopped at a limit and was continued with a fresh allowance. Go on where it stopped and finish the task; everything above already happened.${done}\nEnd with one report of the whole task: what was done before and now.` },
    ],
    ...(old.askedUsd !== undefined ? { askedUsd: old.askedUsd } : {}),
  }
}

/** Why a run cannot be continued, or null. */
function refusal(app: App, run: Run, state: LoopState | null): SepareError | null {
  const conflict = (message: string, hint: string, details: Record<string, unknown> = {}) => new SepareError(409, 'ai_run_conflict', message, { details: { status: run.status, ...details }, hint })
  if (ACTIVE.includes(run.status)) return conflict('The run is still active', 'Wait for it to end; a paused run goes on with resume')
  const stopped = stopOf(run)
  if (!stopped || !Array.isArray(state?.messages)) return conflict(run.status === 'succeeded' ? 'The run finished: there is nothing to continue' : 'Only a run that stopped at a limit can be continued', 'Replay the run, or start a new one with the task that is left')
  if (run.parentRunId) return conflict('Another agent delegated this run, and its report went back there', 'Continue the top-level run instead', { rootRunId: run.rootRunId })
  const agent = run.agentId ? agentOfProject(app, run.projectId, run.agentId) : null
  if (!agent || agent.kind !== 'custom') return new SepareError(409, 'ai_agent_not_found', 'The agent of this run was deleted', { hint: 'Start a run of another agent with the same task (POST …/ai/runs)' })
  const other = agentRunner(app).runs.continuation(run.id)
  if (other && !didNothing(other)) return conflict('The run was continued already', `Follow run ${other.id}${stopOf(other) ? ', and continue that one' : ''}`, { runId: other.id })
  return null
}
/** Whether Continue is offered for a run (the caller's rights are checked when it starts). */
export const canContinue = (app: App, run: Run): boolean => !!stopOf(run) && refusal(app, run, agentRunner(app).runs.state<LoopState>(run.id)) === null

/** Continue a stopped run: a new run that goes on with it. Returns the queued run. */
export function continueRun(app: App, access: Access, runId: string, o: { budgetUsd?: unknown; trigger?: RunTrigger } = {}): Run {
  const run = readableRun(app, access, runId)
  const runner = agentRunner(app)
  const saved = runner.runs.state<LoopState>(run.id)
  const no = refusal(app, run, saved)
  if (no) throw no
  const state = saved!
  const agent = agentOfProject(app, run.projectId, run.agentId!)!
  const { dataset, keep } = keptDocuments(app, access, run)
  const next = runner.startRun(access, {
    agent: agent.id, task: run.task, input: run.input ?? undefined, documents: keep.length ? keep : undefined, dataset, dryRun: run.dryRun, autonomy: run.autonomy,
    budgetUsd: (o.budgetUsd ?? state.askedUsd) as number | undefined, trigger: o.trigger, origin: { kind: 'continue', runId: run.id, from: startOrigin(run.origin) },
    ...(run.taint ? { taintedBy: run.id, taintReason: 'continue' as const, taintLevel: run.taint } : {}),
    state: resumed(app, runner.runs, run, state),
    // In the transaction that creates it: two clicks (or a person and an agent) never continue one run twice.
    check: () => { const now = refusal(app, run, saved); if (now) throw now },
  })
  app.activity.record({ action: 'ai.run_continued', category: 'agents', projectId: run.projectId, dataset, actor: access, target: { type: 'ai_run', id: next.id, label: agent.name },
    summary: `Continued a run of the ${agent.name} agent that had stopped at a limit`, details: { runId: next.id, continues: run.id, limit: stopOf(run)!.limit } })
  return next
}
