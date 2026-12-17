// TES-281: logic steps: if, switch, forEach (sequential, or with.concurrency 2–10 items at a time), set, transform,
// filter, delay, stop, fail. parallel, approval and waitFor live in ./flow.ts.
import { SepareError } from '../../lib/errors.ts'
import { limits } from '../engine.ts' // 0.17: constants
import { isObj } from '../../lib/json.ts'
import { evaluateCondition, evaluateExpr, isExpr, assertNoSecrets, tryExplain, type ConditionExplanation } from '../expr.ts'
import { parseDuration, addDuration, durationMs } from '../time.ts'
import { defineStepRunner, type StepContext } from './index.ts'
import { isConditionObject } from '../definition/values.ts'
import type { SwitchStep, ForEachStep } from '../definition/types.ts'

/** Max items of a forEach (limits.maxForEach, 1000). */
export const maxForEach = () => limits.maxForEach
/** Longest delay: one year. */
const MAX_DELAY_MS = 366 * 864e5

/** The condition: a TES-857 condition object (rules), GROQ text ("$trigger.x > 3"), or an expression's result. */
function condition(ctx: StepContext, input: Record<string, unknown>): boolean {
  const raw = ctx.step.with?.condition
  if (typeof raw === 'string' || isConditionObject(raw)) return evaluateCondition(raw, ctx.scope, ctx.expr)
  return input.condition === true
}

/** TES-774: the condition's checks and the values they read, so a run shows why it matched or not. */
function explain(ctx: StepContext): { explain?: ConditionExplanation } {
  const raw = ctx.step.with?.condition
  const e = typeof raw === 'string' || isExpr(raw) || isConditionObject(raw) ? tryExplain(raw, ctx.scope, ctx.expr) : undefined
  return e ? { explain: e } : {}
}

defineStepRunner('if', (ctx, input) => {
  const result = condition(ctx, input)
  ctx.branch(result ? 'then' : 'else')
  return { result, branch: result ? 'then' : 'else', ...explain(ctx) }
})

defineStepRunner('switch', (ctx, input) => {
  const s = ctx.step as SwitchStep
  const key = input.value === null || input.value === undefined ? 'null' : typeof input.value === 'object' ? JSON.stringify(input.value) : String(input.value)
  const hit = isObj(s.cases) && Object.hasOwn(s.cases, key) ? key : null
  ctx.branch(hit !== null ? `cases.${hit}` : 'default')
  // TES-774: the keys the value was compared with, so a run shows why the default branch ran.
  return { value: input.value ?? null, case: hit, ...(hit === null ? { cases: isObj(s.cases) ? Object.keys(s.cases) : [] } : {}) }
})

defineStepRunner('forEach', (ctx, input) => {
  const s = ctx.step as ForEachStep
  let items: unknown
  if (typeof input.query === 'string') {
    items = ctx.app.content.query(ctx.ctx, input.query, isObj(input.params) ? input.params : {}, 'published').result
  } else items = input.items
  if (items === null || items === undefined) items = []
  if (!Array.isArray(items)) {
    // A step output such as query's { result: [...] } holds the list one level down: name the field to use.
    const field = isObj(items) ? Object.keys(items).find((k) => Array.isArray((items as Record<string, unknown>)[k])) : undefined
    throw new SepareError(422, 'foreach_not_array', 'forEach needs an array in with.items (or a with.query returning one)', { details: { got: Array.isArray(items) ? 'array' : typeof items, ...(field ? { arrayField: field } : {}) },
      hint: field ? `with.items is an object; its "${field}" field is the list (e.g. { "expr": "$steps.<id>.${field}" })` : 'Point with.items at a list, or use with.query' })
  }
  const max = maxForEach()
  if (items.length > max) throw new SepareError(422, 'foreach_too_large', `forEach got ${items.length} items; the limit is ${max}`, { hint: 'Slice the list ([0...100]) or filter it' })
  assertNoSecrets(items, 'forEach')
  const concurrency = input.concurrency === undefined || input.concurrency === null ? 1 : Number(input.concurrency)
  if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 10) throw new SepareError(422, 'invalid_input', 'forEach: concurrency must be an integer from 1 to 10', { details: { concurrency: input.concurrency } })
  if (Array.isArray(s.body) && s.body.length && items.length) ctx.loop(items, { concurrency })
  return { count: items.length, results: [] }
})

defineStepRunner('set', (ctx, input) => {
  assertNoSecrets(input, 'set')
  for (const [k, v] of Object.entries(input)) ctx.scope.vars[k] = v
  return input
})

defineStepRunner('transform', (ctx, input) => {
  assertNoSecrets(input, 'transform')
  if (typeof input.projection === 'string') return evaluateExpr(input.projection, ctx.scope, ctx.expr, input.input ?? null)
  return input.value ?? null
})

defineStepRunner('filter', (ctx, input) => {
  const passed = condition(ctx, input)
  if (!passed) ctx.stopRun('filter')
  return { passed, ...explain(ctx) }
})

defineStepRunner('delay', (ctx, input) => {
  const now = ctx.now()
  // Resumed after the wait (or after a crash during it): the stored row knows when it ends.
  const prev = ctx.previous
  if (prev && isObj(prev.output) && typeof prev.output.until === 'string') {
    if (Date.parse(prev.output.until) <= now) return { until: prev.output.until }
    ctx.wait(prev.output.until, 'delay')
    return { until: prev.output.until }
  }
  let until: number
  if (input.until !== undefined && input.until !== null) {
    until = Date.parse(String(input.until))
    if (!Number.isFinite(until)) throw new SepareError(422, 'invalid_date', 'delay.until must be an ISO date-time', { details: { until: input.until } })
  } else if (typeof input.duration === 'string') {
    const d = parseDuration(input.duration, 'delay.duration')
    if (d.sign < 0) throw new SepareError(422, 'invalid_duration', 'delay.duration cannot be negative')
    until = addDuration(now, d, 'UTC')
  } else {
    const n = (k: string) => (input[k] === undefined ? 0 : Number(input[k]))
    const ms = ((n('days') * 24 + n('hours')) * 60 + n('minutes')) * 60_000 + n('seconds') * 1000
    if (!Number.isFinite(ms) || ms < 0) throw new SepareError(422, 'invalid_duration', 'delay needs duration, seconds, minutes, hours, days or until', { hint: '{ "duration": "PT10M" } or { "until": { "expr": "$trigger.document.eventDate" } }' })
    until = now + ms
  }
  if (until - now > MAX_DELAY_MS) throw new SepareError(422, 'delay_too_long', 'A delay can wait at most one year', { details: { until: new Date(until).toISOString() } })
  const iso = new Date(Math.max(until, now)).toISOString()
  if (ctx.dryRun) { ctx.mark('simulated'); return { until: iso, skipped: true } }
  if (until > now) ctx.wait(iso, 'delay')
  return { until: iso }
})

defineStepRunner('stop', (ctx, input) => {
  const reason = typeof input.reason === 'string' ? input.reason.slice(0, 500) : null
  ctx.stopRun(reason ?? 'stop')
  return { reason }
})

defineStepRunner('fail', (_ctx, input) => {
  const code = typeof input.code === 'string' && /^[a-z][a-z0-9_]{0,63}$/.test(input.code) ? input.code : 'automation_failed'
  throw new SepareError(422, code, String(input.message ?? 'The automation failed').slice(0, 1000))
})

export { isExpr, durationMs }
