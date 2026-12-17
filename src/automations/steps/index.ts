// TES-281: step implementations. Each step type has one runner, registered with defineStepRunner(type, run); the
// metadata (with/output schemas, side effects, needs, dry-run behaviour) lives in the registry (src/automations/meta.ts).
// test/automations-engine.test.ts fails when a registered type has no runner or a runner has no metadata.
import type { App } from '../../server/context.ts'
import type { Ctx } from '../../content/service.ts'
import type { AgentTag } from '../../store/types.ts'
import type { AutomationDefinition, Step } from '../definition/types.ts'
import type { Scope, ExprContext } from '../expr.ts'
import type { StepRow, AutomationStore, RunWaiting } from '../store.ts'

export interface StepContext {
  app: App
  def: AutomationDefinition
  step: Step
  run: { id: string; automationId: string; version: number; depth: number; dryRun: boolean; attempt: number; iteration: string; documentId?: string | null; dataset?: string }
  /** The automation store (built-in flow steps: approval tasks, event waits). Plugin steps get no store access. */
  store?: AutomationStore
  /** The run-as content context (project, dataset, the credential's access tagged as this automation). */
  ctx: Ctx
  scope: Scope
  expr: ExprContext
  /** True when this step must not have side effects (dry run, not listed in `perform`). */
  dryRun: boolean
  /** runId:stepId[@iteration]:attempt — the same on a resumed attempt, so retried side effects deduplicate. */
  idempotencyKey: string
  /** A content transaction id derived from idempotencyKey (writes of a resumed attempt fail as already applied). */
  transactionId: string
  /** Stable per step and iteration across attempts (ids of created documents). */
  stableKey: string
  /** The agent tag writes carry (origin: automation:<id>, run id, chain depth). */
  tag: AgentTag
  signal: AbortSignal
  /** The engine clock (ms; tests move it). */
  now(): number
  /** The stored row of this step when the run resumes (delay waits). */
  previous?: StepRow
  /** Runs a branch of this step next ('then', 'else', 'cases.<key>', 'default'); a missing branch is a no-op. */
  branch(field: string | null): void
  /** Runs the step's body once per item (forEach); concurrency 2–10 runs that many items at a time. */
  loop(items: unknown[], opts?: { concurrency?: number }): void
  /** Runs the step's `branches` concurrently (parallel); the step ends when every branch has ended. */
  fork(opts: { failFast: boolean }): void
  /** Ends the run successfully after this step (filter, stop). */
  stopRun(reason?: string): void
  /**
   * Suspends the run until `until` (delay, approval, waitFor). When the run resumes the step runs again with
   * `previous` (its stored row) and decides whether it still waits. `extra` says what it waits for (Run.waiting).
   */
  wait(until: string, reason: string, extra?: Pick<RunWaiting, 'kind' | 'taskId' | 'waitId'>): void
  /** Dry runs: what happened ('simulated' content dry run). Set by content runners. */
  mark(mode: 'ran' | 'simulated' | 'skipped'): void
}

export type StepRun = (ctx: StepContext, input: Record<string, unknown>) => unknown | Promise<unknown>
/** TES-589: what a skipped (mocked) AI step would cost, shown in dry runs (src/ai/estimate.ts). */
export type StepEstimate = (ctx: StepContext, input: Record<string, unknown>) => unknown | Promise<unknown>
interface StepRunner { type: string; run: StepRun; mock?: (input: Record<string, unknown>, ctx: StepContext) => unknown; estimate?: StepEstimate }

const RUNNERS = new Map<string, StepRunner>()

export function defineStepRunner(type: string, run: StepRun, opts: { mock?: StepRunner['mock']; estimate?: StepEstimate } = {}): StepRunner {
  const r = { type, run, mock: opts.mock, estimate: opts.estimate }
  RUNNERS.set(type, r)
  return r
}

export function stepRunner(type: string): StepRunner | undefined { return RUNNERS.get(type) }
export function stepRunnerTypes(): string[] { return [...RUNNERS.keys()] }
