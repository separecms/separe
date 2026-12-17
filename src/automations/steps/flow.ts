// TES-281 (WS-F 0.10): flow steps that wait for people and events, and parallel work.
//  - approval: creates a task (automation_tasks) and waits durably until it is decided, expires or is cancelled
//    with the run. Deciding wakes the run; the step runs again (with `previous`) and returns the decision.
//  - waitFor: registers an event wait (automation_waits); the trigger hooks store the first matching event and wake
//    the run. Times out after with.timeout.
//  - parallel: the engine runs `branches` as threads (engine.ts runFork); the runner only asks for the fork.
// Dry runs never create tasks or waits: they return the sample's answer (sample.approval / sample.event) at once.
import { createHash } from 'node:crypto'
import { SepareError } from '../../lib/errors.ts'
import { isObj } from '../../lib/json.ts'
import { parseDuration, addDuration } from '../time.ts'
import { groqRefs } from '../definition/validate.ts'
import { assertNoSecrets, resolveValue, tryExplain } from '../expr.ts'
import { conditionRules, isConditionObject, textParts, type AutomationCondition } from '../definition/values.ts' // TES-857
import { defineStepRunner, type StepContext } from './index.ts'
import { notifyApproval } from '../../email/notices.ts' // TES-530

/** Longest approval or event wait: 90 days. */
export const MAX_WAIT_MS = 90 * 864e5
const DEFAULT_APPROVAL_TIMEOUT = 'P7D'
/** Event types a waitFor step can wait for (the trigger types with the same fields). */
const WAIT_EVENTS = ['content.changed', 'content.matches', 'form.submitted', 'submission.status', 'incoming', 'release.published'] as const

const idFor = (prefix: string, key: string) => `${prefix}_${createHash('sha256').update(key).digest('hex').slice(0, 24)}`
const iso = (ms: number) => new Date(ms).toISOString()

/** `with.timeout` as a deadline (ms), at most 90 days ahead. */
function deadline(ctx: StepContext, value: unknown, field: string): number {
  const d = parseDuration(value, field)
  const now = ctx.now()
  const until = addDuration(now, d, 'UTC')
  if (d.sign < 0 || until <= now) throw new SepareError(422, 'invalid_duration', `${field} must be a positive duration`, { details: { value } })
  if (until - now > MAX_WAIT_MS) throw new SepareError(422, 'invalid_duration', `${field} can be at most P90D`, { details: { value }, hint: 'Wait at most 90 days; chain a second wait if you need longer' })
  return until
}

/** The dry-run answer for this step from the sample: sample.<one> or sample.<many>[stepId]. */
function sampleFor(ctx: StepContext, one: string, many: string): { found: boolean; value: unknown } {
  const t = isObj(ctx.scope.trigger) ? ctx.scope.trigger : {}
  const byStep = t[many]
  if (isObj(byStep) && Object.hasOwn(byStep, ctx.step.id)) return { found: true, value: byStep[ctx.step.id] }
  if (Object.hasOwn(t, one)) return { found: true, value: t[one] }
  return { found: false, value: undefined }
}

// ---------------------------------------------------------------- approval
interface Assignees { roles?: string[]; users?: string[] }

function assigneesOf(v: unknown): Assignees {
  const o = isObj(v) ? v : {}
  const list = (x: unknown, what: string) => {
    if (x === undefined || x === null) return undefined
    if (!Array.isArray(x) || !x.every((s) => typeof s === 'string' && s.length > 0 && s.length <= 200)) throw new SepareError(422, 'invalid_input', `approval: assignees.${what} must be a list of ${what === 'roles' ? 'role names' : 'user ids'}`, { details: { [what]: x } })
    return [...new Set(x as string[])].slice(0, 100)
  }
  const roles = list(o.roles, 'roles'), users = list(o.users, 'users')
  if (!roles?.length && !users?.length) throw new SepareError(422, 'invalid_input', 'approval: assignees needs at least one role or user', { hint: 'Example: "assignees": { "roles": ["editor"] } (owners and admins may always decide)' })
  return { ...(roles?.length ? { roles } : {}), ...(users?.length ? { users } : {}) }
}

defineStepRunner('approval', (ctx, input) => {
  assertNoSecrets(input, 'approval')
  const onTimeout = input.onTimeout === 'approve' || input.onTimeout === 'fail' ? input.onTimeout : 'reject'
  if (ctx.dryRun) {
    ctx.mark('simulated')
    const s = sampleFor(ctx, 'approval', 'approvals')
    const a = isObj(s.value) ? s.value : {}
    const decision = a.decision === 'rejected' || a.decision === 'timed_out' ? a.decision : 'approved'
    return { decision, by: typeof a.by === 'string' ? a.by : null, at: iso(ctx.now()), comment: typeof a.comment === 'string' ? a.comment : null, input: a.input ?? null, taskId: null, timedOut: decision === 'timed_out', dryRun: true }
  }
  const store = ctx.store
  if (!store) throw new SepareError(500, 'internal_error', 'approval needs the automation store')
  const prev = isObj(ctx.previous?.output) ? ctx.previous!.output as { taskId?: string } : {}
  const taskId = typeof prev.taskId === 'string' ? prev.taskId : idFor('task', ctx.stableKey)
  let task = store.task(taskId)
  if (!task) {
    const title = typeof input.title === 'string' ? input.title.trim().slice(0, 200) : ''
    if (!title) throw new SepareError(422, 'invalid_input', 'approval: title is required (what the person approves)', { hint: '"title": { "expr": "\\"Publish \\" + $trigger.document.title" }' })
    const form = input.form === undefined || input.form === null ? undefined : input.form
    if (form !== undefined && (!isObj(form) || (form.type !== undefined && form.type !== 'object'))) throw new SepareError(422, 'invalid_input', 'approval: form must be a JSON Schema of type object')
    const due = deadline(ctx, input.timeout ?? DEFAULT_APPROVAL_TIMEOUT, 'approval.timeout')
    store.insertTask({
      id: taskId, projectId: ctx.ctx.project.id, automationId: ctx.run.automationId, runId: ctx.run.id, stepId: ctx.step.id, iteration: ctx.run.iteration, title,
      ...(typeof input.description === 'string' && input.description ? { description: input.description.slice(0, 4000) } : {}), assignees: assigneesOf(input.assignees), allowAgents: input.allowAgents === true,
      ...(form ? { form: form as Record<string, unknown> } : {}), ...(ctx.run.documentId ? { documentId: ctx.run.documentId } : {}), dueAt: iso(due), createdAt: iso(ctx.now()),
    })
    task = store.task(taskId)!
    // TES-530: the people the approval waits for get one email (their switch tasks.approval; key approval:<task>:<user>).
    try { notifyApproval(ctx.app, ctx.ctx.project, ctx.ctx.ds, task, store.automation(ctx.ctx.project.id, ctx.run.automationId)?.title ?? ctx.run.automationId) } catch (e) { console.error('[separe] approval email:', (e as Error).message) }
  }
  if (task.status === 'open') {
    if (task.dueAt && Date.parse(task.dueAt) > ctx.now()) {
      ctx.wait(task.dueAt, 'approval', { kind: 'approval', taskId })
      return { taskId, status: 'open', until: task.dueAt }
    }
    // Nobody decided in time. A decision committed at the same moment wins (the update only closes an open task).
    store.closeTask(taskId, { status: 'expired', decidedAt: iso(ctx.now()) })
    task = store.task(taskId)!
  }
  if (task.status === 'approved' || task.status === 'rejected') {
    return { decision: task.status, by: task.decidedBy ?? null, at: task.decidedAt ?? null, comment: task.comment ?? null, input: task.input ?? null, taskId, timedOut: false }
  }
  if (task.status === 'expired') {
    if (onTimeout === 'fail') throw new SepareError(422, 'approval_timed_out', `Nobody decided “${task.title}” before ${task.dueAt}`, { details: { taskId }, hint: 'Raise with.timeout, or use onTimeout "reject" (decision "timed_out") to handle it in an if step' })
    return { decision: onTimeout === 'approve' ? 'approved' : 'timed_out', by: null, at: task.decidedAt ?? iso(ctx.now()), comment: null, input: null, taskId, timedOut: true }
  }
  throw new SepareError(409, 'task_cancelled', `The approval task ${taskId} was cancelled`, { details: { taskId } })
})

// ---------------------------------------------------------------- waitFor
/** The part of the run scope a waitFor filter reads (only the $steps and $vars it names), stored with the wait. */
function filterScope(ctx: StepContext, filter: WaitFilter | null): Record<string, unknown> {
  const out: Record<string, unknown> = { trigger: ctx.scope.trigger ?? null, steps: {}, vars: {} }
  if (ctx.scope.item !== undefined) out.item = ctx.scope.item
  if (ctx.scope.index !== undefined) out.index = ctx.scope.index
  if (!filter) return out
  // TES-857: a condition object reads its fields' expressions and the placeholders left in its values.
  const texts = typeof filter === 'string' ? [filter] : conditionRules(filter).flatMap(({ rule }) => [rule.field, ...placeholdersIn(rule.value)])
  const refs = texts.flatMap((text) => {
    const r = groqRefs(text)
    if ('error' in r) throw new SepareError(422, 'groq_syntax', `waitFor.filter is not valid GROQ: ${r.error}`, { details: { filter: text } })
    return r.refs
  })
  for (const ref of refs) {
    const name = ref.path[0]
    if (ref.param === 'steps' && name !== undefined && Object.hasOwn(ctx.scope.steps, name)) (out.steps as Record<string, unknown>)[name] = ctx.scope.steps[name]
    if (ref.param === 'vars' && name !== undefined && Object.hasOwn(ctx.scope.vars, name)) (out.vars as Record<string, unknown>)[name] = ctx.scope.vars[name]
    if (ref.param === 'steps' && name === undefined) out.steps = ctx.scope.steps
    if (ref.param === 'vars' && name === undefined) out.vars = ctx.scope.vars
  }
  return out
}

type WaitFilter = string | AutomationCondition
/** Placeholder expressions in a value (strings, lists, objects). */
const placeholdersIn = (v: unknown): string[] => typeof v === 'string' ? textParts(v).flatMap((p) => ('expr' in p ? [p.expr] : [])) : Array.isArray(v) ? v.flatMap(placeholdersIn) : isObj(v) ? Object.values(v).flatMap(placeholdersIn) : []
/**
 * TES-857: a waitFor condition with its values filled in from this run (they do not change while it waits); a value that
 * reads $event stays a placeholder and is filled in for each event.
 */
function bindValues(ctx: StepContext, c: AutomationCondition): AutomationCondition {
  const walk = (x: unknown): unknown => {
    if (!isObj(x)) return x
    if (Array.isArray(x.all)) return { all: x.all.map(walk) }
    if (Array.isArray(x.any)) return { any: x.any.map(walk) }
    if (isObj(x.not)) return { not: walk(x.not) }
    if (!('value' in x) || placeholdersIn(x.value).some((e) => e.includes('$event'))) return x
    return { ...x, value: resolveValue(x.value as never, ctx.scope, ctx.expr) }
  }
  return walk(c) as AutomationCondition
}

defineStepRunner('waitFor', (ctx, input) => {
  assertNoSecrets(input, 'waitFor')
  const event = isObj(input.event) ? input.event : null
  if (!event || !(WAIT_EVENTS as readonly string[]).includes(String(event.type))) {
    throw new SepareError(422, 'invalid_input', `waitFor: event.type must be one of ${WAIT_EVENTS.join(', ')}`, { details: { event: input.event ?? null }, hint: '"event": { "type": "content.changed", "types": ["post"] }' })
  }
  const filter: WaitFilter | null = typeof input.filter === 'string' && input.filter.trim() ? input.filter : isConditionObject(input.filter) ? bindValues(ctx, input.filter) : null
  const onTimeout = input.onTimeout === 'fail' ? 'fail' : 'continue'
  // TES-774: the why of the step: what it waited for, and, for the event it got, the filter's checks.
  const waitedFor = { type: String(event.type), filter, timeout: input.timeout ?? null }
  const explainFor = (ev: unknown) => (filter ? tryExplain(filter, { ...ctx.scope, event: ev }, ctx.expr, ev) : undefined)
  if (ctx.dryRun) {
    ctx.mark('simulated')
    const s = sampleFor(ctx, 'event', 'events')
    // In a content.changed sample, `event` is the event name ("published"), not an event to wait for.
    const ev = s.found && (isObj(s.value) || s.value === null) ? s.value : null
    if (!ev) return { event: null, timedOut: true, dryRun: true, why: { waitedFor, result: 'no_sample', message: `The test has no event: it counts as timed out. Add one as sample.event (or sample.events.${ctx.step.id}) to test the match.` } }
    // A sample event the filter refuses would not wake the run: the step times out, as it would for real.
    const explain = explainFor(ev)
    if (filter && explain && !explain.result) return { event: null, timedOut: true, dryRun: true, why: { waitedFor, result: 'filter_false', message: 'The filter is false for the sample event: a real run would keep waiting and time out.', explain } }
    return { event: ev, timedOut: false, dryRun: true, why: { waitedFor, result: 'matched', message: filter ? 'The sample event matches the filter.' : 'Any event of this type matches (no filter).', ...(explain ? { explain } : {}) } }
  }
  const store = ctx.store
  if (!store) throw new SepareError(500, 'internal_error', 'waitFor needs the automation store')
  const prev = isObj(ctx.previous?.output) ? ctx.previous!.output as { waitId?: string; until?: string } : {}
  const waitId = typeof prev.waitId === 'string' ? prev.waitId : idFor('wait', ctx.stableKey)
  let w = store.wait(waitId)
  if (!w) {
    // A resumed step keeps its deadline; a new one starts the timeout now.
    const until = typeof prev.until === 'string' ? prev.until : iso(deadline(ctx, input.timeout, 'waitFor.timeout'))
    const dataset = typeof event.dataset === 'string' && event.dataset ? event.dataset : ctx.ctx.ds.name
    store.insertWait({ id: waitId, projectId: ctx.ctx.project.id, automationId: ctx.run.automationId, runId: ctx.run.id, stepId: ctx.step.id, dataset, eventType: String(event.type),
      spec: { event, filter }, scope: filterScope(ctx, filter), until, createdAt: iso(ctx.now()) })
    w = store.wait(waitId)!
  }
  const misses = w.misses ?? null
  if (w.event !== null && w.event !== undefined) {
    store.deleteWait(waitId)
    const explain = explainFor(w.event)
    return { event: w.event, timedOut: false, why: { waitedFor, result: 'matched', matchedAt: w.matchedAt, since: w.createdAt, message: `A ${w.eventType} event matched${filter ? ' the filter' : ''}.`, ...(explain ? { explain } : {}), ...(misses ? { misses } : {}) } }
  }
  if (Date.parse(w.until) <= ctx.now()) {
    store.deleteWait(waitId)
    const message = `No ${w.eventType} event matched before ${w.until}${misses?.count ? `: ${misses.count} arrived, but the filter was false for ${misses.count === 1 ? 'it' : 'each'}` : ': none of that type arrived'}.`
    if (onTimeout === 'fail') throw new SepareError(422, 'wait_timed_out', message, { details: { until: w.until, misses }, hint: 'Raise with.timeout, or use onTimeout "continue" and check $steps.<id>.timedOut' })
    return { event: null, timedOut: true, why: { waitedFor, result: 'timed_out', since: w.createdAt, until: w.until, message, ...(misses ? { misses } : {}) } }
  }
  ctx.wait(w.until, 'event', { kind: 'event', waitId })
  return { waitId, eventType: w.eventType, until: w.until, why: { waitedFor, result: 'waiting', since: w.createdAt, until: w.until, message: `Waiting for a ${w.eventType} event${filter ? ' that matches the filter' : ''} until ${w.until}.` } }
})

// ---------------------------------------------------------------- parallel
defineStepRunner('parallel', (ctx, input) => {
  ctx.fork({ failFast: input.failFast !== false })
  return { branches: [] }
})
