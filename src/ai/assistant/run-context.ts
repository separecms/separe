// TES-770 / TES-772: "Continue in chat" on an AI agent run or an automation run. The Studio opens the assistant with
// the run as context (a chip the person can remove): every message sends `run: { kind, id }`, and the assistant reads
// what the run did (its task, status, answer or error, steps, the documents it wrote or was handed) with the person's
// own access, as the run pages show it. An agent run: its starter or a project admin (GET …/ai/runs/:id), with the
// agents module on. An automation run: automations:read (GET …/automation-runs/:id), with the automations module on,
// its step inputs and outputs redacted for the reader as there. Anything else is 404, as on those routes.
//
// The run's text goes into the context block of the newest message as data (never the system prompt), and is stored
// with the person's message (in its location) so the transcript shows what the question was about. A run that read
// untrusted input (tainted), and every automation run started by an outside event, taint the turn.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import { can, principalKey } from '../../auth/permissions.ts'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { moduleEnabled } from '../../modules.ts'
import { automations } from '../../automations/service.ts'
import { agentOfProject } from '../agents.ts'
import { stricter } from '../runtime/taint.ts'
import { RunStore } from '../runtime/store.ts'
import { RUN_KINDS, type RunContext, type RunKind, type RunRef } from './run-text.ts'

export { runContextText, type RunContext, type RunRef } from './run-text.ts'

/** Characters of the run's text the model reads (its answer, steps and error are cut to fit). */
export const RUN_CONTEXT_CHARS = 12_000
const PART = 3_000
const STEPS = 40

const invalid = (problem: string) => new SepareError(400, 'invalid_run', `run ${problem}`, { details: { field: 'run' },
  hint: 'Send run as { kind: "agent" | "automation", id } (an AI agent run, GET …/ai/runs; an automation run, GET …/automation-runs), or leave it out' })

/** The run of a request body: null when left out; 400 invalid_run for a wrong shape. */
export function parseRunRef(raw: unknown): RunRef | null {
  if (raw === undefined || raw === null) return null
  if (!isObj(raw)) throw invalid('must be an object { kind, id }')
  const extra = Object.keys(raw).filter((k) => k !== 'kind' && k !== 'id')
  if (extra.length) throw invalid(`has unknown key ${JSON.stringify(extra[0].slice(0, 40))}`)
  if (!(RUN_KINDS as readonly unknown[]).includes(raw.kind)) throw invalid(`kind must be one of ${RUN_KINDS.join(', ')}`)
  if (typeof raw.id !== 'string' || !raw.id.trim() || raw.id.length > 100) throw invalid('id must be a run id')
  return { kind: raw.kind as RunKind, id: raw.id.trim() }
}

const cut = (s: string, n = PART) => (s.length > n ? `${s.slice(0, n)}…` : s)
const json = (v: unknown, n = 600) => cut(typeof v === 'string' ? v : JSON.stringify(v ?? null), n)
const notFound = (r: RunRef) => new SepareError(404, 'not_found', `${r.kind === 'agent' ? 'AI run' : 'Automation run'} ${r.id} not found`, {
  hint: r.kind === 'agent' ? 'People see the AI runs they started, project admins every run (GET …/ai/runs)' : 'Automation runs need automations:read (GET …/automation-runs)' })

/** The run as the person may read it, for the model. 404 when it does not exist for them. */
export function runContext(app: App, ctx: Ctx, ref: RunRef): RunContext {
  return ref.kind === 'agent' ? agentRun(app, ctx, ref) : automationRun(app, ctx, ref)
}

function agentRun(app: App, ctx: Ctx, ref: RunRef): RunContext {
  const pid = ctx.project.id
  const runs = new RunStore(app.admin.db)
  const r = runs.get(ref.id)
  // The rule of GET …/ai/runs/:id: its starter or a project admin; background runs only with the agents module on.
  if (!r || r.projectId !== pid || !(principalKey(ctx.access.principal) === r.starter || can(ctx.access, 'admin')) || (r.background && !moduleEnabled(app, 'agents', pid))) throw notFound(ref)
  const agent = r.agentId ? agentOfProject(app, pid, r.agentId) : null
  const name = agent?.name ?? 'A deleted agent'
  const steps = runs.steps(r.id)
  const writes = r.background ? runs.writes(r.id) : []
  const answer = isObj(r.result) && typeof r.result.answer === 'string' ? r.result.answer : ''
  const lines = [
    `Agent: ${name}${r.background ? '' : ' (an assistant turn)'}`,
    `Status: ${r.status}${r.dryRun ? ' (a dry run: nothing was saved)' : ''}; started ${r.createdAt}${r.finishedAt ? `, ended ${r.finishedAt}` : ''}; trigger ${r.trigger}`,
    `Cost: ${r.costUsd.toFixed(4)} USD in ${r.steps} steps and ${r.toolCalls} tool calls`,
    `Task: ${cut(r.task)}`,
    ...(r.documents.length ? [`Documents it was handed: ${r.documents.join(', ')}`] : []),
    ...(r.error ? [`Error: ${r.error.code}: ${r.error.message}${r.error.hint ? ` (hint: ${r.error.hint})` : ''}`] : []),
    ...(r.waiting ? [`Waiting for: ${r.waiting.kind} ${r.waiting.id}`] : []),
    ...(answer ? [`Its answer:\n${cut(answer)}`] : []),
    ...(writes.length ? [`Documents it wrote: ${writes.slice(0, 30).map((w) => `${w.documentId}${w.type ? ` (${w.type})` : ''}${w.before === null ? ' created' : ''}`).join(', ')}`] : []),
    `Steps (oldest first${steps.length > STEPS ? `, the last ${STEPS} of ${steps.length}` : ''}):`,
    ...steps.slice(-STEPS).map((s) => `- ${s.kind} ${s.name}: ${s.status}${s.argsSummary ? ` (${cut(s.argsSummary, 200)})` : ''}${s.error ? `, error: ${cut(s.error, 300)}` : ''}`),
  ]
  return { ...ref, label: `${name} run`, status: r.status, text: cut(lines.join('\n'), RUN_CONTEXT_CHARS), taint: stricter(r.taint, r.threadId ? runs.threadTaint(r.threadId) : null) }
}

function automationRun(app: App, ctx: Ctx, ref: RunRef): RunContext {
  if (!moduleEnabled(app, 'automations', ctx.project.id)) throw notFound(ref)
  const svc = automations(app)
  let run: ReturnType<typeof svc.getRun>
  try { run = svc.getRun({ project: ctx.project, access: ctx.access }, ref.id) } catch (e) {
    const se = e as SepareError
    if (se?.status === 404 || se?.status === 403) throw notFound(ref) // no permission reads as "not found", like the route's list
    throw e
  }
  let title = run.automationId
  try { title = svc.get({ project: ctx.project, access: ctx.access }, run.automationId).title || title } catch { /* a deleted automation keeps its id */ }
  const lines = [
    `Automation: ${title} (${run.automationId}, version ${run.version})`,
    `Status: ${run.status}${run.dryRun ? ' (a dry run)' : ''}; started ${run.startedAt}${run.finishedAt ? `, ended ${run.finishedAt}` : ''}`,
    `Trigger: ${run.trigger.type}${run.trigger.summary ? ` (${run.trigger.summary})` : ''}${run.trigger.documentId ? `, document ${run.trigger.documentId}` : ''}`,
    ...(run.error ? [`Error: ${json(run.error, 800)}`] : []),
    ...(run.waiting ? [`Waiting: ${json(run.waiting, 300)}`] : []),
    `Steps (in order${run.steps.length > STEPS ? `, the last ${STEPS} of ${run.steps.length}` : ''}):`,
    ...run.steps.slice(-STEPS).map((s) => `- ${s.stepId} (${s.type}): ${s.status}${s.error ? `, error ${s.error.code}: ${cut(s.error.message, 300)}` : ''}${s.output !== undefined ? `, output ${json(s.output, 400)}` : ''}`),
  ]
  // A run an outside event started (a form, an incoming hook, a content change) carries input nobody here wrote.
  const outside = run.trigger.type !== 'manual' && run.trigger.type !== 'schedule'
  return { ...ref, label: `${title} run`, status: run.status, text: cut(lines.join('\n'), RUN_CONTEXT_CHARS), taint: outside ? 'outside' : null }
}
