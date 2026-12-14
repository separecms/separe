// TES-281: the automation runner. Runs are durable: the interpreter state (frames, step outputs, variables, attempts)
// is saved with each step's row after every step, so a restart resumes running steps and delay waits.
//  - Workers claim runs with a lease (automation_runs.lease_holder/lease_until) inside BEGIN IMMEDIATE (an advisory
//    lock on Postgres), so a step runs in one process at a time even when several share the database; a crashed
//    holder's lease expires and another worker resumes the run (at least once).
//  - Each attempt of a step has an idempotency key runId:stepId[@iteration]:attempt. A resumed attempt keeps its key:
//    content writes use a transaction id derived from it (a write that already committed is not repeated) and
//    http.request sends it as Idempotency-Key.
//  - Retries with exponential backoff, step and run timeouts, onError stop | continue | goto:<step>, concurrency per
//    automation, a step limit per run, payload limits and run retention.
//  - Time triggers (schedule, date.relative) fire from the worker tick under the scheduler lease "automations".
//  - 0.10 (WS-F): parallel steps and concurrent forEach run their branches as threads inside the run (state.frames →
//    Fork.threads, each with its own frames), within the run's lease; approval and waitFor steps wait durably and are
//    woken early when their task is decided or their event arrives.
import { createHash, randomUUID } from 'node:crypto'
import { holderId } from '../store/leases.ts'
import { workUnderLease } from '../lib/leased-work.ts'
import { moduleEnabled, moduleResolver } from '../modules.ts' // 0.17 (WS-C)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import type { AgentTag, Dataset, Project } from '../store/types.ts'
import type { Access } from '../auth/permissions.ts'
import { resolveAccess, can } from '../auth/permissions.ts'
import { SepareError, clientError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { queryBudget } from '../query/index.ts'
import type { AutomationDefinition, ParallelStep, Step, StepTypeMeta, RunStatus } from './definition/types.ts'
import { AutomationStore, type RunRow, type RunState, type Frame, type StepRow, type StepDetail, type AutomationRow, type RunWaiting, type Thread } from './store.ts'
import { resolveValue, plain, secretsIn, scrubSecrets, type Scope, type ExprContext } from './expr.ts'
import { stepRunner, type StepContext } from './steps/index.ts'
import { stepTypes } from './meta.ts'
import type { AutomationSecrets } from './secrets.ts'
import { onRunFinished } from './alerts.ts' // WS-K (0.10)
import { outsideAiCall } from '../ai/runtime/scope.ts' // TES-551 (security review)
import './steps/logic.ts'
import './steps/content.ts'
import './steps/ai.ts'
import './steps/outbound.ts'
import './steps/flow.ts'
import './steps/submissions.ts' // TES-589

// ------------------------------------------------------------------ limits (0.17: constants; tests may change them)
export const limits = {
  /** Chain depth of automation-triggered automations (a run whose writes would start depth ≥ this does not start). */
  maxDepth: 3,
  maxSteps: 1000,
  runsPerMinute: 60,
  maxQueued: 10_000,
  /** Largest $trigger scope and step output (JSON), in bytes. */
  maxPayload: 256 * 1024,
  leaseMs: 60_000,
  intervalMs: 2000,
  parallel: 4,
  /** Max items of a forEach step. */
  maxForEach: 1000,
  /** How long a run started from the API waits inline before it answers "running". */
  inlineMs: 10_000,
}
const DEFAULT_TIMEOUT_S = 3600
const MAX_TIMEOUT_S = 86_400
const DEFAULT_STEP_TIMEOUT_S = 60
const MAX_STEP_TIMEOUT_S = 600
const TIME_LEASE = 'automations'
/** TES-774: AI steps a dry run may run on the model (DryRunInput.ai): they write only when not in a dry run. ai.agent stays mocked. */
export const AI_IN_DRY_RUNS = new Set(['ai.action', 'ai.saved_action', 'ai.classify', 'ai.extract'])
/** TES-774: earlier attempts kept on a retried step (retry.attempts is at most 10). */
const MAX_ATTEMPTS_SHOWN = 10
/** forEach with.concurrency: at most this many items at a time. */
const MAX_CONCURRENCY = 10

/** How a thread of the interpreter ended (or paused). */
type Outcome =
  | { kind: 'done' } | { kind: 'stopped' } | { kind: 'cancelled' } | { kind: 'abort' } | { kind: 'timeout' }
  | { kind: 'wait'; wait: RunWaiting }
  | { kind: 'failed'; error: { code: string; message: string; stepId?: string; hint?: string } }
/** What a thread sees of its surroundings. */
interface ThreadEnv {
  /** The root thread (state.frames) may jump anywhere; branch threads only within their own frames. */
  root: boolean
  /** Iteration indices of the enclosing loops and forEach items (step rows are keyed by them). */
  prefix: number[]
  /** Outputs of the enclosing forEach items (innermost last): $steps inside an item reads them over state.steps. */
  locals: Record<string, unknown>[]
  /** Where this thread's step outputs go (the innermost forEach item), or null for state.steps. */
  local: Record<string, unknown> | null
  /** $item and $index from an enclosing concurrent forEach. */
  item?: { value: unknown; index: number }
  /** The enclosing fork is being cancelled (a branch failed or stopped the run). */
  cancelled: () => boolean
  signal?: AbortSignal
}

// ------------------------------------------------------------------ compiled definitions
interface Compiled {
  def: AutomationDefinition
  byId: Map<string, Step>
  lists: Map<string, string[]>
  /** Where a step lives: its list key and position (the first list that names it). */
  loc: Map<string, { list: string; pos: number }>
}

const BRANCH_FIELDS = ['then', 'else', 'default', 'body'] as const
const isList = (v: unknown): v is string[] => Array.isArray(v) && v.every((x) => typeof x === 'string')

export function compile(def: AutomationDefinition): Compiled {
  const steps = Array.isArray(def.steps) ? def.steps : []
  const byId = new Map(steps.map((s) => [s.id, s]))
  const lists = new Map<string, string[]>()
  const referenced = new Set<string>()
  for (const s of steps) {
    const r = s as unknown as Record<string, unknown>
    for (const f of BRANCH_FIELDS) if (Array.isArray(r[f])) { lists.set(`${s.id}.${f}`, (r[f] as string[]).filter((x) => byId.has(x))); for (const x of r[f] as string[]) referenced.add(x) }
    if (r.cases && typeof r.cases === 'object') for (const [k, v] of Object.entries(r.cases as Record<string, string[]>)) if (Array.isArray(v)) { lists.set(`${s.id}.cases.${k}`, v.filter((x) => byId.has(x))); for (const x of v) referenced.add(x) }
    if (s.type === 'parallel' && Array.isArray(r.branches)) (r.branches as unknown[]).forEach((b, i) => { if (isList(b)) { lists.set(`${s.id}.branches.${i}`, b.filter((x) => byId.has(x))); for (const x of b) referenced.add(x) } })
  }
  lists.set('root', steps.filter((s) => !referenced.has(s.id)).map((s) => s.id))
  const loc = new Map<string, { list: string; pos: number }>()
  for (const key of ['root', ...[...lists.keys()].filter((k) => k !== 'root')]) lists.get(key)!.forEach((id, pos) => { if (!loc.has(id)) loc.set(id, { list: key, pos }) })
  return { def, byId, lists, loc }
}

/** The frames that start at `stepId` (retry from a step): its branch ancestors continue after it; loops restart. */
export function framesFor(c: Compiled, stepId: string): Frame[] {
  const at = c.loc.get(stepId)
  if (!at) return [{ list: 'root', index: 0 }]
  if (at.list === 'root') return [{ list: 'root', index: at.pos }]
  const owner = at.list.split('.')[0]
  if (at.list.endsWith('.body') || /\.branches\.\d+$/.test(at.list)) return framesFor(c, owner) // inside a loop or a parallel branch: run the whole step again
  const parent = framesFor(c, owner)
  parent[parent.length - 1].index++
  return [...parent, { list: at.list, index: at.pos }]
}

export const initialState = (): RunState => ({ frames: [{ list: 'root', index: 0 }], steps: {}, vars: {}, attempts: {}, seq: 0, executed: 0, activeMs: 0 })

const metaOf = (() => {
  let map: Map<string, StepTypeMeta> | null = null
  // Plugin step types register after the first lookup (WS-K): fall back to the live list.
  return (type: string) => { map ??= new Map(stepTypes.map((t) => [t.type, t])); return map.get(type) ?? stepTypes.find((t) => t.type === type) }
})()

/** Errors worth retrying: server-side and transient failures, not permissions or bad input. */
function retryable(e: unknown): boolean {
  if (!(e instanceof SepareError)) return true
  return e.status >= 500 || e.status === 429 || e.status === 408 || e.code === 'http_error' && e.status >= 500
}

const jsonSize = (v: unknown) => (v === undefined ? 0 : Buffer.byteLength(JSON.stringify(v) ?? ''))
const deterministicTx = (key: string) => createHash('sha256').update(`automation:${key}`).digest('base64url').slice(0, 22)

interface EnqueueInput {
  project: Project
  automation: AutomationRow
  def: AutomationDefinition
  version: number
  dataset: string
  triggerType: string
  summary: string
  documentId?: string | null
  scope: unknown
  depth?: number
  dedupeKey?: string | null
  startedBy?: string | null
  dueAt?: string
}

export class AutomationEngine {
  app: App
  store: AutomationStore
  secrets: AutomationSecrets
  /** The lease holder id (src/store/leases.ts): host, pid and process start, so a holder that died is noticed. */
  holder = holderId(`auto-${randomUUID().slice(0, 8)}`)
  /** Clock (ms); tests replace it. */
  now: () => number = () => Date.now()
  #active = new Map<string, Promise<void>>()
  #defs = new Map<string, AutomationDefinition>()
  #stopJob?: () => void
  #kick?: ReturnType<typeof setTimeout>
  #busy = false
  #stopped = true
  #lastRetention = 0
  /** Called after a run changes state (tests, live updates). */
  onRunUpdate?: (run: RunRow) => void
  /** Called before each time-trigger pass (the service fires schedules and timers). */
  onTimeTick?: (now: number) => void
  /**
   * TES-450: called before a run executes as the automation's run-as credential; an error (the automation was paused
   * because the person who enabled it lost access) fails the run instead.
   */
  runAsGuard?: (run: RunRow) => { code: string; message: string; hint?: string } | null

  constructor(app: App, store: AutomationStore, secrets: AutomationSecrets) {
    this.app = app
    this.store = store
    this.secrets = secrets
  }

  // ---------------------------------------------------------------- definitions
  /**
   * A saved version (versions never change; the cache key includes the automation's creation time because an id can
   * be reused after a delete). `stamp` is that creation time when the caller has the row.
   */
  definition(projectId: string, automationId: string, version: number, stamp?: string): AutomationDefinition | null {
    const created = stamp ?? this.store.automation(projectId, automationId)?.createdAt
    if (!created) return null
    const key = `${projectId}/${automationId}@${version}#${created}`
    let d = this.#defs.get(key)
    if (!d) {
      d = this.store.version(projectId, automationId, version)?.definition
      if (!d) return null
      if (this.#defs.size > 500) this.#defs.clear()
      this.#defs.set(key, d)
    }
    return d
  }

  // ---------------------------------------------------------------- enqueue
  /**
   * Create a queued run. Safe inside the content commit transaction (it only inserts). Returns null when the event is
   * dropped (queue full, duplicate dedupe key). Chain depth and payload limits create a failed run instead, so loops
   * and oversized events are visible in the history.
   */
  enqueue(e: EnqueueInput): RunRow | null {
    const now = this.now()
    const depth = e.depth ?? 0
    const base = {
      id: `run_${randomUUID().replace(/-/g, '').slice(0, 20)}`, projectId: e.project.id, automationId: e.automation.id, version: e.version, dataset: e.dataset,
      dryRun: false, triggerType: e.triggerType, triggerSummary: e.summary, documentId: e.documentId ?? null, depth, perform: [] as string[],
      dedupeKey: e.dedupeKey ?? null, startedBy: e.startedBy ?? null, startedAt: new Date(now).toISOString(), waiting: null,
    }
    const fail = (code: string, message: string, hint: string) => {
      const ok = this.store.insertRun({ ...base, status: 'failed', scope: null, state: null, error: { code, message, hint }, dueAt: null, finishedAt: base.startedAt })
      return ok ? this.store.run(base.id)! : null
    }
    if (depth >= limits.maxDepth) {
      return fail('chain_depth_exceeded', `Not started: this event comes from a chain of ${depth} automation runs (limit ${limits.maxDepth})`,
        'Automations triggering each other in a loop? Narrow the trigger filter, or keep ignoreOwnWrites on (at most 3 levels).')
    }
    if (jsonSize(e.scope) > limits.maxPayload) {
      return fail('payload_too_large', `Not started: the trigger payload is larger than ${Math.round(limits.maxPayload / 1024)} KB`, 'Large documents: read what the steps need with a query step instead')
    }
    if (this.store.queuedCount(e.project.id, e.automation.id) >= limits.maxQueued) {
      console.warn(`[separe] automation ${e.project.id}/${e.automation.id}: ${limits.maxQueued} runs queued, dropping event ${e.summary}`)
      return null
    }
    // Rate limit: at most N runs per minute; later events wait for a later minute instead of being dropped.
    const recent = this.store.recentCount(e.project.id, e.automation.id, new Date(now - 60_000).toISOString())
    const defer = Math.floor(recent / limits.runsPerMinute) * 60_000
    const dueAt = e.dueAt ?? new Date(now + defer).toISOString()
    const ok = this.store.insertRun({ ...base, status: 'queued', scope: e.scope ?? null, state: null, error: null, dueAt })
    if (!ok) return null
    this.kick()
    return this.store.run(base.id)!
  }

  /** A run that never started (trigger filter error, …): recorded as failed so the problem is visible. */
  recordFailure(e: EnqueueInput, error: { code: string; message: string; hint?: string }): RunRow | null {
    const now = new Date(this.now()).toISOString()
    const id = `run_${randomUUID().replace(/-/g, '').slice(0, 20)}`
    const ok = this.store.insertRun({ id, projectId: e.project.id, automationId: e.automation.id, version: e.version, dataset: e.dataset, status: 'failed', dryRun: false, triggerType: e.triggerType,
      triggerSummary: e.summary, documentId: e.documentId ?? null, scope: null, state: null, error, waiting: null, depth: e.depth ?? 0, perform: [], dueAt: null, dedupeKey: e.dedupeKey ?? null,
      startedBy: e.startedBy ?? null, startedAt: now, finishedAt: now })
    return ok ? this.store.run(id)! : null
  }

  // ---------------------------------------------------------------- run-as
  /** The run-as content context: the credential's access, tagged with this automation (origin, run, depth). */
  runCtx(run: Pick<RunRow, 'id' | 'projectId' | 'automationId' | 'dataset' | 'depth'>, credentialId: string | null, override?: Access): Ctx {
    const project = this.app.project(run.projectId)
    const ds: Dataset = this.app.dataset(project, run.dataset)
    let access: Access
    if (override) access = override
    else {
      const token = credentialId ? this.app.admin.tokens(project.id).find((t) => t.id === credentialId) : undefined
      if (!token) throw new SepareError(409, 'run_as_missing', 'The run-as credential of this automation no longer exists', { hint: 'Enable the automation again (a new credential is created), or set runAs.credential to an agent token of this project' })
      // TES-551 (security review): an AI agent's credential acts only inside its own runs.
      // TES-551 (M3, security review): nor a token linked to an agent (its link was made after the automation was enabled).
      if (token.agentId || token.actsAsAgentId) throw new SepareError(422, 'run_as_agent_credential', 'The run-as credential of this automation belongs to an AI agent or acts as one', { hint: 'Run the agent with an ai.agent step instead; enable the automation without runAs to have a credential created' })
      access = resolveAccess({ kind: 'token', token, via: 'automation' }, project.id, () => undefined, this.app.identity.aiContext?.(project.id))
    }
    const tag: AgentTag = { ...(access.agent ?? { kind: 'token' as const }), via: 'automation', automation: run.automationId, runId: run.id, depth: run.depth + 1 }
    return { project, ds, access: { ...access, agent: tag } }
  }

  // ---------------------------------------------------------------- execution
  /** Claim and execute a run in this process; resolves when it finishes, waits, or is taken over. */
  async execute(runId: string, opts: { def?: AutomationDefinition; access?: Access; credential?: string | null } = {}): Promise<void> {
    if (this.#active.has(runId)) return this.#active.get(runId)
    const row = this.store.run(runId)
    if (!row) return
    const def = opts.def ?? this.definition(row.projectId, row.automationId, row.version)
    const concurrency = Math.max(1, Math.min(100, Number(def?.settings?.concurrency ?? 5) || 5))
    const claimed = this.store.claim(runId, this.holder, this.now(), limits.leaseMs, concurrency)
    if (!claimed) return
    // TES-551 (security review): an automation started inside an AI agent's tool call runs outside the run's AI call scope.
    return workUnderLease(this.#active, runId, {
      wrap: outsideAiCall,
      leaseMs: limits.leaseMs,
      extend: () => this.store.extendLease(runId, this.holder, this.now() + limits.leaseMs),
      work: async () => {
        if (!def) { this.#finish(claimed, 'failed', { code: 'definition_missing', message: `Version ${row.version} of ${row.automationId} no longer exists` }); return }
        await this.#loop(claimed, def, opts)
      },
      fail: (e) => this.#finish(claimed, 'failed', { ...clientError(e, `automation run ${runId}`) }),
    })
  }

  /** The one place where the engine ends a run (terminal status); open approval tasks and event waits end with it. */
  #finish(run: RunRow, status: RunStatus, error: RunRow['error'] = null, state?: RunState) {
    this.store.transaction(() => {
      if (this.store.saveRun(run.id, this.holder, { status, error, ...(state ? { state } : {}), waiting: null, dueAt: null, finishedAt: nowIso(), leaseHolder: null, leaseUntil: null })) this.store.closeRun(run.id)
    })
    const r = this.store.run(run.id)
    if (r) { this.onRunUpdate?.(r); onRunFinished(this, r); this.#recordFailure(r) } // WS-K: failure alerts (src/automations/alerts.ts)
  }

  /**
   * TES-774: a real run that ended failed (after its step retries) or timed out is an activity entry
   * `automation.run.failed` (the Inbox turns it into a notification): the automation, the run, the step and the error code.
   */
  #recordFailure(r: RunRow) {
    if (r.dryRun || (r.status !== 'failed' && r.status !== 'timed_out')) return
    try {
      const title = this.store.automation(r.projectId, r.automationId)?.title ?? null
      this.app.activity.record({ action: 'automation.run.failed', projectId: r.projectId, dataset: r.dataset, target: { type: 'automation', id: r.automationId, label: title }, outcome: 'failed',
        details: { automationId: r.automationId, runId: r.id, stepId: r.error?.stepId ?? null, errorCode: r.error?.code ?? null, status: r.status, title, message: r.error?.message ?? null } })
    } catch (e) { console.error(`[separe] automation failure entry ${r.projectId}/${r.id}:`, (e as Error).message) }
  }

  async #loop(run: RunRow, def: AutomationDefinition, opts: { access?: Access; credential?: string | null }) {
    const c = compile(def)
    const state: RunState = run.state ?? initialState()
    const automation = this.store.automation(run.projectId, run.automationId)
    const credential = opts.credential !== undefined ? opts.credential : automation?.runAs ?? null
    let ctx: Ctx
    if (!opts.access && opts.credential === undefined) {
      const denied = this.runAsGuard?.(run) ?? null
      if (denied) { this.#finish(run, 'failed', denied, state); return }
    }
    try { ctx = this.runCtx(run, credential, opts.access) } catch (e) { this.#finish(run, 'failed', { ...clientError(e, 'automation run-as') }, state); return }
    const timeoutMs = Math.min(Number(def.settings?.timeoutSeconds ?? DEFAULT_TIMEOUT_S) || DEFAULT_TIMEOUT_S, MAX_TIMEOUT_S) * 1000
    const perspective = (def.trigger as { perspective?: string }).perspective === 'drafts' ? 'drafts' : 'published'
    let slice = this.now()
    const save = (step: StepRow | null, patch: Parameters<AutomationStore['saveRun']>[2] = {}) => {
      const now = this.now()
      state.activeMs += now - slice
      slice = now
      let ok = false
      this.store.transaction(() => {
        ok = this.store.saveRun(run.id, this.holder, { state, leaseUntil: now + limits.leaseMs, ...patch })
        if (ok && step) this.store.putStep(step)
      })
      return ok
    }

    // The interpreter runs threads: the root (state.frames) and, inside a parallel step or a concurrent forEach, one
    // thread per branch or item (Fork.threads), each with its own frames. Threads share the run state; JavaScript runs
    // one step at a time, so every save writes a consistent snapshot of all of them.
    const runThread = async (frames: Frame[], env: ThreadEnv): Promise<Outcome> => {
      const iterationOf = () => [...env.prefix, ...frames.filter((f) => f.loop).map((f) => f.loop!.i)].join('.')
      const scopeFor = (): Scope => {
        const loop = [...frames].reverse().find((f) => f.loop)?.loop
        const item = loop ? { value: loop.items[loop.i], index: loop.i } : env.item
        const steps = env.locals.length ? Object.assign({}, state.steps, ...env.locals) : state.steps
        return { trigger: run.scope ?? null, steps, vars: state.vars, ...(item ? { item: item.value, index: item.index } : {}),
          automation: { id: def.id, title: def.title, version: run.version }, run: { id: run.id, attempt: 1, dryRun: run.dryRun, depth: run.depth } }
      }
      const put = (stepId: string, output: unknown) => { if (env.local) env.local[stepId] = output; else state.steps[stepId] = output }
      const goto = (target: string): boolean => {
        const at = c.loc.get(target)
        if (!at) return false
        for (let i = frames.length - 1; i >= 0; i--) {
          if (frames[i].list === at.list) { frames.length = i + 1; frames[i].index = at.pos; return true }
        }
        if (!env.root) return false // a branch cannot jump out of its thread (the validator refuses such jumps)
        frames.length = 0
        frames.push({ list: at.list, index: at.pos })
        return true
      }
      const endBranch = () => {
        const f = frames[frames.length - 1]
        if (frames.length > 1 && !f.loop) frames.pop()
        else f.index = Number.MAX_SAFE_INTEGER
      }
      const badJump = (stepId: string, target: string): Outcome => ({ kind: 'failed', error: { code: 'bad_jump', message: `Step ${stepId} cannot jump to ${target} from inside a parallel branch or a concurrent forEach`, stepId, hint: 'Jump only within the same branch' } })

      for (;;) {
        if (env.cancelled()) return { kind: 'cancelled' }
        const status = this.store.run(run.id)?.status
        if (status !== 'running') return { kind: 'abort' } // cancelled (or finished elsewhere)
        if (state.activeMs + (this.now() - slice) > timeoutMs) return { kind: 'timeout' }
        const frame = frames[frames.length - 1]
        if (!frame) return { kind: 'done' }
        if (frame.fork) {
          const r = await runFork(frames, frame, env, scopeFor())
          if (r === 'continue') continue
          if (r.kind === 'goto') { if (!goto(r.target)) return badJump(frame.fork?.stepId ?? '', r.target); continue }
          return r
        }
        const list = c.lists.get(frame.list) ?? []
        if (frame.index >= list.length) {
          if (frame.loop) {
            const owner = frame.loop.stepId
            if (frame.loop.i + 1 < frame.loop.items.length) { frame.loop.i++; frame.loop.results.push({}); frame.index = 0; continue }
            const out = { count: frame.loop.items.length, results: frame.loop.results }
            frames.pop()
            const output = jsonSize(out) > limits.maxPayload ? { count: frame.loop.items.length, results: null, truncated: true } : out
            put(owner, output)
            const row = this.store.step(run.id, owner, iterationOf())
            if (!save(row ? { ...row, output } : null)) return { kind: 'abort' }
            continue
          }
          frames.pop()
          continue
        }
        const stepId = list[frame.index]
        const step = c.byId.get(stepId)!
        const iteration = iterationOf()
        const previous = this.store.step(run.id, stepId, iteration)
        const seq = previous?.seq ?? ++state.seq
        const started = new Date(this.now()).toISOString()
        if (step.disabled) {
          frame.index++
          if (!save({ runId: run.id, stepId, iteration, seq, type: step.type, status: 'skipped', attempt: 0, input: null, output: null, error: null, dryRun: null, startedAt: started, finishedAt: started, durationMs: 0 })) return { kind: 'abort' }
          continue
        }
        const key = `${stepId}@${iteration}`
        const attempt = state.attempts[key] ?? 1
        state.attempts[key] = attempt
        // Mark the attempt as running first: a crash now resumes this very attempt (same key) after the lease expires.
        const resumed = previous && previous.attempt === attempt && (previous.status === 'waiting' || previous.status === 'running') ? previous : undefined
        // A step that checks its wait again (approval, waitFor, delay) does not count against the steps-per-run limit.
        if (!(resumed?.status === 'waiting') && ++state.executed > limits.maxSteps) {
          return { kind: 'failed', error: { code: 'too_many_steps', message: `The run executed more than ${limits.maxSteps} steps`, stepId, hint: 'A next/goto loop? Add an exit condition (at most 1000 steps per run)' } }
        }
        const meta = metaOf(step.type)
        const runner = stepRunner(step.type)
        const dryStep = run.dryRun && !run.perform.includes(stepId)
        const scope = scopeFor()
        scope.run.attempt = attempt
        const budgetLimit = queryBudget()
        const exprCtx: ExprContext = {
          view: this.app.content.viewFor(ctx, perspective), identity: ctx.access.author, budget: budgetLimit > 0 ? { left: budgetLimit, limit: budgetLimit } : undefined,
          secret: (name) => this.secrets.reveal(run.projectId, name), secretHosts: (name) => this.secrets.hosts(run.projectId, name), defaultLocale: ctx.project.settings.i18n.defaultLanguage, fallbacks: ctx.project.settings.i18n.fallbacks,
          now: new Date(this.now()).toISOString(),
        }
        const control: { branch?: string | null; loop?: unknown[]; concurrency?: number; fork?: { failFast: boolean }; stop?: string; wait?: RunWaiting; mode?: 'ran' | 'simulated' | 'skipped' } = {}
        const pass = state.passes?.[key] ?? 0
        const idempotencyKey = `${run.id}:${stepId}${iteration ? `@${iteration}` : ''}${pass ? `#${pass}` : ''}:${attempt}`
        const t0 = this.now()
        // TES-774: a retry keeps the earlier attempts (each with its error and timing) visible on the step.
        const carried: StepDetail | null = resumed ? resumed.detail ?? null
          : previous && previous.status === 'failed' && previous.attempt === attempt - 1
            ? { attempts: [...(previous.detail?.attempts ?? []), { attempt: previous.attempt, error: previous.error ? { code: previous.error.code, message: previous.error.message, ...(previous.error.hint ? { hint: previous.error.hint } : {}) } : null, startedAt: previous.startedAt, finishedAt: previous.finishedAt, durationMs: previous.durationMs }].slice(-MAX_ATTEMPTS_SHOWN) }
            : null
        const runningRow: StepRow = { runId: run.id, stepId, iteration, seq, type: step.type, status: 'running', attempt, input: resumed?.input ?? null, output: resumed?.output ?? null, error: null, dryRun: null, startedAt: resumed?.startedAt ?? started, finishedAt: null, durationMs: null, detail: carried }
        if (!save(runningRow)) return { kind: 'abort' }
        let input: Record<string, unknown> = {}
        let output: unknown
        let failure: unknown = null
        const ac = new AbortController()
        const onAbort = () => ac.abort()
        env.signal?.addEventListener('abort', onAbort)
        try {
          if (!meta || !runner) throw new SepareError(422, 'unknown_step_type', `Step type ${step.type} is not available on this server`)
          for (const perm of meta.needs) if (!can(ctx.access, perm as never, ctx.ds.name)) throw new SepareError(403, 'forbidden', `The run-as credential lacks ${perm} (step ${stepId}, ${step.type})`, { details: { required: perm, step: stepId }, hint: 'Give the credential the permission, or disable and enable the automation again as someone who has it' })
          input = (resolveValue(step.with ?? {}, scope, exprCtx) ?? {}) as Record<string, unknown>
          runningRow.input = plain(input)
          // TES-560 (src/ai/provenance.ts): once an AI step of this run succeeded, the run's later writes may carry the
          // model's text (an ai.extract result in a content.patch): they are AI writes (an AI tag, the `_ai` stamp).
          const aiRan = this.store.steps(run.id).some((x) => x.type.startsWith('ai.') && x.status === 'succeeded')
          const sc: Ctx = aiRan ? { ...ctx, access: { ...ctx.access, agent: { ...ctx.access.agent!, kind: 'llm', action: ctx.access.agent!.action ?? 'automation' } } } : ctx
          const sctx: StepContext = {
            app: this.app, def, step, ctx: sc, scope, expr: exprCtx, dryRun: dryStep, store: this.store,
            run: { id: run.id, automationId: run.automationId, version: run.version, depth: run.depth, dryRun: run.dryRun, attempt, iteration, documentId: run.documentId, dataset: run.dataset },
            idempotencyKey, transactionId: deterministicTx(idempotencyKey), stableKey: `${run.id}:${stepId}@${iteration}${pass ? `#${pass}` : ''}`, tag: sc.access.agent!, signal: ac.signal, now: () => this.now(),
            previous: resumed,
            branch: (f) => { control.branch = f },
            loop: (items, o) => { control.loop = items; control.concurrency = Math.min(Math.max(Math.floor(Number(o?.concurrency ?? 1)) || 1, 1), MAX_CONCURRENCY) },
            fork: (o) => { control.fork = o },
            stopRun: (r) => { control.stop = r ?? 'stop' },
            wait: (until, reason, extra) => { control.wait = { stepId, until, reason, kind: extra?.kind ?? (reason === 'delay' ? 'delay' : undefined), ...(extra?.taskId ? { taskId: extra.taskId } : {}), ...(extra?.waitId ? { waitId: extra.waitId } : {}) } },
            mark: (m) => { control.mode = m },
          }
          // TES-774: a dry run asked to run its AI steps on the model runs them in dry-run mode (their writes stay simulated).
          if (dryStep && meta.dryRun === 'skip' && !(state.ai && AI_IN_DRY_RUNS.has(step.type))) {
            output = runner.mock ? runner.mock(input) : { mocked: true }
            control.mode = 'skipped'
            // TES-589: what the mocked AI step would cost (model price × input size); never fails the dry run.
            if (runner.estimate && output && typeof output === 'object') {
              let estimate: unknown
              try { estimate = await runner.estimate(sctx, input) } catch (e) { estimate = { usd: null, maxUsd: null, priced: false, error: { code: (e as { code?: string }).code ?? 'estimate_failed', message: (e as Error).message } } }
              output = { ...(output as Record<string, unknown>), estimate }
            }
          }
          else {
            const timeoutS = Math.min(Number(step.timeoutSeconds ?? DEFAULT_STEP_TIMEOUT_S) || DEFAULT_STEP_TIMEOUT_S, MAX_STEP_TIMEOUT_S)
            let timer: ReturnType<typeof setTimeout> | undefined
            try {
              output = await Promise.race([
                Promise.resolve().then(() => runner.run(sctx, input)),
                new Promise((_, reject) => { timer = setTimeout(() => { ac.abort(); reject(new SepareError(504, 'step_timeout', `Step ${stepId} took longer than ${timeoutS} s`, { hint: 'Raise the step\'s timeoutSeconds (max 600)' })) }, timeoutS * 1000); timer.unref?.() }),
              ])
            } finally { clearTimeout(timer) }
          }
          output = scrubSecrets(plain(output), secretsIn(input))
          if (jsonSize(output) > limits.maxPayload) throw new SepareError(422, 'payload_too_large', `The output of ${stepId} is larger than ${Math.round(limits.maxPayload / 1024)} KB`, { hint: 'Project fewer fields or slice lists' })
        } catch (e) { failure = e } finally { env.signal?.removeEventListener('abort', onAbort) }

        const finished = new Date(this.now()).toISOString()
        const durationMs = this.now() - t0
        const mode = run.dryRun ? (control.mode ?? 'ran') : null
        if (failure === null) {
          if (control.wait) {
            // Durable wait: the step stays current; the run resumes at `until` (in any process), or earlier when a task
            // is decided or an event arrives, and the step checks again.
            const row: StepRow = { ...runningRow, status: 'waiting', output, finishedAt: null, durationMs, dryRun: mode }
            if (!save(row)) return { kind: 'abort' }
            return { kind: 'wait', wait: control.wait }
          }
          put(stepId, output)
          delete state.attempts[key]
          state.passes = { ...state.passes, [key]: pass + 1 }
          if (frame.loop) frame.loop.results[frame.loop.i][stepId] = output
          frame.index++
          if (typeof step.next === 'string') { if (!goto(step.next)) return badJump(stepId, step.next) }
          else if (step.next === null) endBranch()
          if (control.branch) { const k = `${stepId}.${control.branch}`; if (c.lists.get(k)?.length) frames.push({ list: k, index: 0 }) }
          if (control.loop?.length) {
            if ((control.concurrency ?? 1) > 1) frames.push({ list: `${stepId}.fork`, index: 0, fork: { stepId, kind: 'forEach', threads: [], failFast: true, items: control.loop, concurrency: control.concurrency, next: 0 } })
            else frames.push({ list: `${stepId}.body`, index: 0, loop: { stepId, items: control.loop, i: 0, results: [{}] } })
          }
          if (control.fork) {
            const branches = ((step as ParallelStep).branches ?? []).map((_, i) => `${stepId}.branches.${i}`)
            frames.push({ list: `${stepId}.fork`, index: 0, fork: { stepId, kind: 'parallel', failFast: control.fork.failFast, threads: branches.map((list) => ({ frames: [{ list, index: 0 }], status: 'running' })) } })
          }
          // A forked step stays running until its branches have ended (runFork finishes its row).
          const forked = !!control.fork || (!!control.loop?.length && (control.concurrency ?? 1) > 1)
          const row: StepRow = { ...runningRow, status: forked ? 'running' : 'succeeded', output, finishedAt: forked ? null : finished, durationMs, dryRun: mode }
          if (!save(row)) return { kind: 'abort' }
          if (control.stop) return { kind: 'stopped' }
          continue
        }

        // ------------------------------------------------ failure
        const err = { ...clientError(failure, `automation step ${stepId}`) }
        const scrubbed = scrubSecrets(err, secretsIn(input))
        const retries = Math.min(Math.max(Number(step.retry?.attempts ?? 0) || 0, 0), 10)
        if (!run.dryRun && retryable(failure) && attempt <= retries && !env.cancelled()) {
          const backoff = Math.min((Number(step.retry?.backoffSeconds ?? 10) || 10) * 2 ** (attempt - 1), 3600) * 1000
          const until = new Date(this.now() + backoff).toISOString()
          state.attempts[key] = attempt + 1
          if (!save({ ...runningRow, status: 'failed', error: scrubbed, finishedAt: finished, durationMs, dryRun: mode, detail: { ...runningRow.detail, retry: { at: until, next: attempt + 1, of: retries + 1 } } })) return { kind: 'abort' }
          return { kind: 'wait', wait: { stepId, until, reason: 'retry', kind: 'delay' } }
        }
        const onError = step.onError ?? def.settings?.onError ?? 'stop'
        const row: StepRow = { ...runningRow, status: env.cancelled() ? 'cancelled' : 'failed', error: scrubbed, finishedAt: finished, durationMs, dryRun: mode }
        delete state.attempts[key]
        state.passes = { ...state.passes, [key]: pass + 1 }
        if (env.cancelled()) { save(row); return { kind: 'cancelled' } }
        if (onError === 'continue') {
          put(stepId, { error: scrubbed })
          frame.index++
          if (!save({ ...row, detail: { ...row.detail, fallback: { onError: 'continue' } } })) return { kind: 'abort' }
          continue
        }
        if (typeof onError === 'string' && onError.startsWith('goto:') && c.byId.has(onError.slice(5))) {
          put(stepId, { error: scrubbed })
          state.vars.error = { stepId, ...scrubbed }
          if (!goto(onError.slice(5))) return badJump(stepId, onError.slice(5))
          if (!save({ ...row, detail: { ...row.detail, fallback: { onError: 'goto', to: onError.slice(5) } } })) return { kind: 'abort' }
          continue
        }
        if (!save(row)) return { kind: 'abort' } // the lease was lost: another worker owns the run now
        return { kind: 'failed', error: { code: scrubbed.code, message: scrubbed.message, stepId, ...(scrubbed.hint ? { hint: scrubbed.hint } : {}) } }
      }
    }

    /**
     * A fork (parallel step, concurrent forEach): run its threads until each has ended or waits. Returns 'continue'
     * when the owner step is done (its output stored, the fork frame popped), a jump of the owner's onError, or the
     * outcome that ends the parent thread (wait, failure, stop, abort).
     */
    const runFork = async (frames: Frame[], frame: Frame, env: ThreadEnv, parentScope: Scope): Promise<'continue' | Outcome | { kind: 'goto'; target: string }> => {
      const fork = frame.fork!
      const owner = fork.stepId
      const step = c.byId.get(owner)
      const prefix = [...env.prefix, ...frames.filter((f) => f.loop).map((f) => f.loop!.i)]
      const parentItem = parentScope.item !== undefined || parentScope.index !== undefined ? { value: parentScope.item, index: parentScope.index ?? 0 } : env.item
      const ac = new AbortController()
      const onAbort = () => ac.abort()
      env.signal?.addEventListener('abort', onAbort)
      const childEnv = (t: Thread): ThreadEnv => ({
        root: false,
        prefix: t.item !== undefined ? [...prefix, t.item] : prefix,
        locals: t.local ? [...env.locals, t.local] : env.locals,
        local: t.local ?? env.local,
        item: t.item !== undefined ? { value: fork.items![t.item], index: t.item } : parentItem,
        cancelled: () => !!fork.cancelling || env.cancelled(),
        signal: ac.signal,
      })
      const now = this.now()
      // A waiting branch checks again on every wake (a delay simply waits again; an approval or event may be ready, also
      // deep inside nested forks), except a retry backoff: its step would run again before the backoff ends.
      const runnable = (t: Thread) => t.status === 'running' || (t.status === 'waiting' && (t.wait?.reason !== 'retry' || !t.wait?.until || Date.parse(t.wait.until) <= now))
      const inflight = new Map<Thread, Promise<void>>()
      let stop: Outcome | null = null
      const cancelAll = (why: 'failed' | 'stopped') => { if (!fork.cancelling) { fork.cancelling = why; ac.abort() } }
      const settle = (t: Thread, o: Outcome) => {
        switch (o.kind) {
          case 'done': t.status = 'succeeded'; t.wait = null; break
          case 'wait': t.status = 'waiting'; t.wait = o.wait; break
          case 'failed': t.status = 'failed'; t.error = o.error; t.wait = null; if (fork.failFast) cancelAll('failed'); break
          case 'stopped': t.status = 'stopped'; t.wait = null; cancelAll('stopped'); break
          case 'cancelled': t.status = 'cancelled'; t.wait = null; break
          default: stop ??= o // abort, timeout: the whole run stops here
        }
      }
      const launch = (t: Thread) => {
        t.status = 'running'
        inflight.set(t, runThread(t.frames, childEnv(t)).catch((e): Outcome => ({ kind: 'failed', error: { ...clientError(e, `automation branch of ${owner}`) } }))
          .then((o) => settle(t, o)).finally(() => inflight.delete(t)))
      }
      try {
        for (const t of fork.threads) if (!fork.cancelling && runnable(t)) launch(t)
        for (;;) {
          if (fork.kind === 'forEach' && !fork.cancelling && !stop) {
            const busy = () => fork.threads.filter((t) => t.status === 'running' || t.status === 'waiting').length
            while (busy() < (fork.concurrency ?? 1) && (fork.next ?? 0) < (fork.items?.length ?? 0)) {
              const i = fork.next ?? 0
              fork.next = i + 1
              const t: Thread = { frames: [{ list: `${owner}.body`, index: 0 }], status: 'running', item: i, local: {} }
              fork.threads.push(t)
              launch(t)
            }
          }
          if (!inflight.size) break
          await Promise.race(inflight.values())
        }
      } finally { env.signal?.removeEventListener('abort', onAbort) }
      if (stop) return stop
      if (fork.cancelling) {
        for (const t of fork.threads) if (t.status === 'waiting' || t.status === 'running') { this.#releaseWaits(t); t.status = 'cancelled'; t.wait = null }
      }
      const waiting = fork.threads.filter((t) => t.status === 'waiting')
      if (waiting.length) {
        if (!save(null)) return { kind: 'abort' }
        const first = waiting.map((t) => t.wait!).sort((a, b) => (a.until ?? '￿').localeCompare(b.until ?? '￿'))[0]
        return { kind: 'wait', wait: first }
      }
      if (fork.cancelling === 'stopped') {
        // A branch stopped the run (stop, filter): it ends successfully, like a stop outside a branch.
        frames.pop()
        const at = [...env.prefix, ...frames.filter((f) => f.loop).map((f) => f.loop!.i)].join('.')
        const r = this.store.step(run.id, owner, at)
        if (!save(r ? { ...r, status: 'succeeded', finishedAt: new Date(this.now()).toISOString() } : null)) return { kind: 'abort' }
        return { kind: 'stopped' }
      }
      // Every branch ended: the owner's output, in branch or item order.
      const ordered = fork.kind === 'forEach' ? [...fork.threads].sort((a, b) => (a.item ?? 0) - (b.item ?? 0)) : fork.threads
      let output: Record<string, unknown> = fork.kind === 'parallel'
        ? { branches: ordered.map((t) => ({ status: t.status, ...(t.error ? { error: t.error } : {}) })) }
        : { count: fork.items?.length ?? 0, results: ordered.map((t) => t.local ?? {}) }
      if (jsonSize(output) > limits.maxPayload) output = fork.kind === 'forEach' ? { count: fork.items?.length ?? 0, results: null, truncated: true } : { branches: (output.branches as { status: string }[]).map((b) => ({ status: b.status })) }
      frames.pop()
      const put = (o: unknown) => { if (env.local) env.local[owner] = o; else state.steps[owner] = o }
      const iteration = [...env.prefix, ...frames.filter((f) => f.loop).map((f) => f.loop!.i)].join('.')
      const row = this.store.step(run.id, owner, iteration)
      const failed = ordered.find((t) => t.status === 'failed')
      const ended = { finishedAt: new Date(this.now()).toISOString(), durationMs: row?.startedAt ? Math.max(0, this.now() - Date.parse(row.startedAt)) : null }
      if (!failed) {
        put(output)
        if (!save(row ? { ...row, ...ended, output, status: 'succeeded' } : null)) return { kind: 'abort' }
        return 'continue'
      }
      // A failed branch fails the owner step; its onError (or settings.onError) decides what happens next.
      const which = fork.kind === 'forEach' ? `item ${failed.item}` : `branch ${fork.threads.indexOf(failed) + 1}`
      const error = { code: failed.error?.code ?? 'branch_failed', message: `${owner}: ${which} failed${failed.error?.stepId ? ` at ${failed.error.stepId}` : ''}: ${failed.error?.message ?? 'failed'}`, ...(failed.error?.hint ? { hint: failed.error.hint } : {}) }
      const failedRow = row ? { ...row, ...ended, output, status: 'failed' as const, error } : null
      const onError = step?.onError ?? def.settings?.onError ?? 'stop'
      if (onError === 'continue' || (typeof onError === 'string' && onError.startsWith('goto:') && c.byId.has(onError.slice(5)))) {
        put({ ...output, error })
        if (onError !== 'continue') state.vars.error = { stepId: owner, ...error }
        const fallback = onError === 'continue' ? { onError: 'continue' as const } : { onError: 'goto' as const, to: onError.slice(5) }
        if (!save(failedRow ? { ...failedRow, detail: { ...failedRow.detail, fallback } } : null)) return { kind: 'abort' }
        return onError === 'continue' ? 'continue' : { kind: 'goto', target: onError.slice(5) }
      }
      if (!save(failedRow)) return { kind: 'abort' }
      return { kind: 'failed', error: { ...error, stepId: failed.error?.stepId ?? owner } }
    }

    const out = await runThread(state.frames, { root: true, prefix: [], locals: [], local: null, cancelled: () => false })
    switch (out.kind) {
      case 'done': case 'stopped': state.done = true; this.#finish(run, 'succeeded', null, state); return
      case 'failed': this.#finish(run, 'failed', out.error, state); return
      case 'timeout': this.#finish(run, 'timed_out', { code: 'run_timeout', message: `The run took longer than ${timeoutMs / 1000} s`, hint: 'Raise settings.timeoutSeconds or split the work' }, state); return
      case 'wait': {
        // Suspend. A task decided or an event matched while this process was still busy wakes the run at once; the
        // check and the save are one transaction, so a decision committed by another process is never missed.
        const until = out.wait.until ?? null
        let ok = false
        this.store.transaction(() => {
          const ready = this.#readyWaits(state, out.wait)
          ok = save(null, { status: 'waiting', waiting: out.wait, dueAt: ready ? new Date(this.now()).toISOString() : until, leaseHolder: null, leaseUntil: null }) && ready
        })
        const r = this.store.run(run.id); if (r) this.onRunUpdate?.(r)
        if (ok) this.kick()
        return
      }
      default: return // abort: cancelled, or another worker owns the run
    }
  }

  /** True when an approval or event wait of the run can continue now (decided, expired-by-decision, or matched). */
  #readyWaits(state: RunState, root: RunWaiting): boolean {
    const waits: RunWaiting[] = [root]
    const walk = (frames: Frame[]) => { for (const f of frames) if (f.fork) for (const t of f.fork.threads) { if (t.status === 'waiting' && t.wait) waits.push(t.wait); walk(t.frames) } }
    walk(state.frames)
    for (const w of waits) {
      if (w.kind === 'approval' && w.taskId && this.store.task(w.taskId)?.status !== 'open') return true
      if (w.kind === 'event' && w.waitId) { const row = this.store.wait(w.waitId); if (!row || row.event !== null) return true }
    }
    return false
  }

  /** A cancelled branch: cancel its approval tasks and drop its event waits (nested forks included). */
  #releaseWaits(t: Thread) {
    const waits: RunWaiting[] = t.wait ? [t.wait] : []
    const walk = (frames: Frame[]) => { for (const f of frames) if (f.fork) for (const x of f.fork.threads) { if (x.wait) waits.push(x.wait); walk(x.frames) } }
    walk(t.frames)
    for (const w of waits) {
      if (w.taskId) this.store.closeTask(w.taskId, { status: 'cancelled' })
      if (w.waitId) this.store.deleteWait(w.waitId)
    }
  }

  // ---------------------------------------------------------------- worker
  /** One worker pass: time triggers under the lease, then claim and start due runs. */
  tick(): void {
    if (this.#busy) return
    // 0.17: nothing runs while the module is off. TES-517 (B14): run logs are still pruned (personal data in payloads).
    const on = moduleEnabled(this.app, 'automations')
    this.#busy = true
    try {
      const now = this.now()
      if (this.store.acquireLease(TIME_LEASE, this.holder, Math.max(limits.leaseMs, limits.intervalMs * 4), now)) {
        // TES-608: time triggers are checked while the module is off too, so schedules and date.relative timers that
        // come due then are skipped (moved on without a run) instead of all firing when it is turned on again.
        try { this.onTimeTick?.(now) } catch (e) { console.error('[separe] automation triggers', e) }
        if (now - this.#lastRetention > 3600_000) { this.#lastRetention = now; try { this.prune() } catch (e) { console.error('[separe] automation retention', e) } }
      }
      const free = on ? limits.parallel - this.#active.size : 0
      if (free > 0) {
        for (const r of this.#dueRuns(now, free)) {
          if (this.#active.size >= limits.parallel) break
          void this.execute(r.id).catch((e) => console.error('[separe] automation run', e))
        }
      }
    } finally { this.#busy = false }
  }

  /**
   * TES-608: due runs of projects where the module is on. Runs of a project (or organization) that turned the module
   * off stay as they are and continue when it is on again, but they must not hold up other projects. Two queries,
   * whatever the number of switched-off projects: the projects with due runs (earliest first, one row each, with
   * their stored switches, so no look-up per project), then the runs of the first projects that are on, enough to
   * fill the batch (at most `want * 2` ids, so the list stays short).
   */
  #dueRuns(now: number, want: number): { id: string; projectId: string }[] {
    const iso = new Date(now).toISOString()
    const on = moduleResolver(this.app, 'automations')
    const pick: string[] = []
    let count = 0
    for (const p of this.store.dueRunProjects(iso, now)) {
      if (!on({ project: p.projectModules, organization: p.organizationModules })) continue
      pick.push(p.projectId)
      count += p.count
      if (count >= want * 2 || pick.length >= want * 2) break
    }
    return this.store.dueRuns(iso, now, want * 2, pick)
  }

  /** Run a pass soon (after a commit enqueued runs); coalesced. */
  kick() {
    if (this.#stopped || this.#kick) return
    this.#kick = setTimeout(() => { this.#kick = undefined; try { this.tick() } catch (e) { console.error('[separe] automation worker', e) } }, 5)
    this.#kick.unref?.()
  }

  /** Tests: run passes until nothing is due or active. */
  async drain(maxPasses = 200): Promise<void> {
    for (let i = 0; i < maxPasses; i++) {
      this.tick()
      if (!this.#active.size) {
        const now = this.now()
        if (!moduleEnabled(this.app, 'automations') || !this.#dueRuns(now, 1).length) return
      }
      await Promise.all([...this.#active.values()])
      await new Promise((r) => setImmediate(r))
    }
  }

  /** Wait for runs executing in this process (tests, shutdown). */
  async idle(): Promise<void> { while (this.#active.size) await Promise.all([...this.#active.values()]) }

  get activeCount() { return this.#active.size }

  start(): () => void {
    this.#stopped = false
    // firstMs 0: resume runs left by a previous process.
    this.#stopJob = this.app.jobs.every('automation-runs', { intervalMs: limits.intervalMs, firstMs: 0, run: () => { this.tick() }, stop: () => this.stop() })
    return () => this.stop()
  }

  stop() {
    this.#stopped = true
    const stopJob = this.#stopJob
    this.#stopJob = undefined
    stopJob?.()
    clearTimeout(this.#kick)
    this.#kick = undefined
    try { this.store.releaseLease(TIME_LEASE, this.holder) } catch { /* database closed */ }
  }

  /** Run retention: finished runs older than settings.keepRunsDays (default 30) of their automation. */
  prune(): number {
    let n = 0
    const now = this.now()
    for (const { projectId, automationId } of this.store.runAutomationIds()) {
      const a = this.store.automation(projectId, automationId)
      const def = a ? this.definition(projectId, automationId, a.activeVersion ?? a.draftVersion) : null
      const days = Math.min(Math.max(Number(def?.settings?.keepRunsDays ?? 30) || 30, 1), 3650)
      n += this.store.pruneRuns(projectId, automationId, new Date(now - days * 864e5).toISOString())
    }
    // Dry runs (tests from the Studio and agents) are kept 7 days at most.
    n += this.store.pruneDryRuns(new Date(now - 7 * 864e5).toISOString(), new Date(now - 3600_000).toISOString())
    return n
  }
}
