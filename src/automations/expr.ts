// TES-281: values in a step's `with` are literal JSON, `{ "expr": "<GROQ>" }` or `{ "secret": "NAME" }`. Expressions are
// GROQ-lite evaluated against the run scope ($trigger, $steps, $vars, $item, $index, $automation, $run, $identity) and,
// for `*[...]`, the dataset as the run-as credential sees it. Every evaluation is charged against the query cost budget.
// Secrets resolve to SecretValue objects that serialize as "[secret:NAME]", so logs and run records never hold them;
// only the steps that accept secrets (http.request, webhook.send) unwrap them with reveal().
import { prepareQuery, QueryError, type DatasetView } from '../query/index.ts'
import { evaluate, evaluateIn, type EvalEnv } from '../query/evaluate.ts'
import type { Node } from '../query/parser.ts'
import type { DeltaContext } from '../query/delta.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj } from '../lib/json.ts'
import { isEmptyValue } from '../schema/fields/shared/conditions.ts'
import { conditionRules, isConditionObject, onlyPlaceholder, textOf, textParts, OP_INFO, type AutomationCondition, type ConditionRule } from './definition/values.ts'
import { parseDuration, durationMs } from './time.ts'

/** The run scope; each key becomes a GROQ parameter ($trigger, $steps, …). */
export interface Scope {
  trigger: unknown
  steps: Record<string, unknown>
  vars: Record<string, unknown>
  item?: unknown
  index?: number
  automation: { id: string; title?: string; version: number }
  run: { id: string; attempt: number; dryRun: boolean; depth: number }
  /** waitFor filters (0.10): the event being matched ($event), in the scope of that trigger type. */
  event?: unknown
}

export interface ExprContext {
  /** Documents for `*[...]` (the run-as credential's view). */
  view: DatasetView
  /** $identity: the run-as credential id. */
  identity: string | null
  /** Shared evaluation budget (steps + elements produced). */
  budget?: { left: number; limit: number }
  /** Resolves a secret's plain value; absent = secrets are shown as "[secret:NAME]". */
  secret?: (name: string) => string
  /** TES-450: the hosts a secret may be sent to (checked by the steps that send secrets). */
  secretHosts?: (name: string) => string[]
  defaultLocale?: string
  fallbacks?: Record<string, string[]>
  /** before()/after()/delta::* for content triggers. */
  delta?: DeltaContext
  now?: string
}

export class SecretValue {
  readonly name: string
  readonly value: string
  /** TES-450: the hosts this secret may be sent to (besides its own URL's host). */
  readonly hosts: readonly string[]
  constructor(name: string, value: string, hosts: readonly string[] = []) { this.name = name; this.value = value; this.hosts = hosts }
  toJSON() { return `[secret:${this.name}]` }
  toString() { return `[secret:${this.name}]` }
}

const EMPTY_VIEW: DatasetView = { all: () => [], byType: () => [], byId: () => undefined }

export const isExpr = (v: unknown): v is { expr: string } => isObj(v) && typeof v.expr === 'string' && Object.keys(v).length === 1
export const isSecretRef = (v: unknown): v is { secret: string } => isObj(v) && typeof v.secret === 'string' && Object.keys(v).length === 1

function env(scope: Scope, ctx: ExprContext): EvalEnv {
  const params: Record<string, unknown> = { trigger: scope.trigger ?? null, steps: scope.steps, vars: scope.vars, automation: scope.automation, run: scope.run }
  if (scope.item !== undefined) params.item = scope.item
  if (scope.index !== undefined) params.index = scope.index
  if (scope.event !== undefined) params.event = scope.event
  return { data: ctx.view ?? EMPTY_VIEW, params, now: ctx.now ?? new Date().toISOString(), defaultLocale: ctx.defaultLocale, fallbacks: ctx.fallbacks, budget: ctx.budget, identity: ctx.identity, delta: ctx.delta }
}

function exprError(e: unknown, expr: string): unknown {
  if (e instanceof QueryError) {
    if (e.code) return new SepareError(422, e.code, e.message, { details: { expr }, hint: 'Filter by _type/_id first and slice large lists ([0...100]); SEPARE_QUERY_BUDGET sets the limit' })
    return new SepareError(422, 'expression_error', `Expression failed: ${e.message}`, { details: { expr, pos: e.pos },
      hint: 'Expressions are GROQ-lite over $trigger, $steps.<id>, $vars, $item, $automation, $run and $identity, e.g. "$trigger.document.title + \\" (copy)\\""' })
  }
  return e
}

/** Evaluate one GROQ-lite expression in the run scope (with `@` bound to `self` when given). */
export function evaluateExpr(expr: string, scope: Scope, ctx: ExprContext, self?: unknown): unknown {
  try {
    const { ast } = prepareQuery(expr)
    const e = env(scope, ctx)
    return (self === undefined ? evaluate(ast, e) : evaluateIn(ast, e, self)) ?? null
  } catch (e) { throw exprError(e, expr) }
}

/**
 * A condition (trigger filter, if, filter, content.matches, waitFor): GROQ text or `{ expr }` (true only for the boolean
 * true), a TES-857 condition object (rules and all / any / not groups, evaluated natively), or a boolean.
 */
export function evaluateCondition(cond: unknown, scope: Scope, ctx: ExprContext, self?: unknown): boolean {
  if (typeof cond === 'boolean') return cond
  if (isConditionObject(cond)) return conditionResult(cond, scope, ctx, self).result
  const expr = typeof cond === 'string' ? cond : isExpr(cond) ? cond.expr : null
  if (expr === null) return false
  return evaluateExpr(expr, scope, ctx, self) === true
}

// ---------------------------------------------------------------- TES-857: condition objects

const MAX_COND_DEPTH = 6
const lower = (v: unknown) => (typeof v === 'string' ? v.toLowerCase() : v)
/** References, slugs and user values compare by their id or text. */
function scalar(v: unknown): unknown {
  if (isObj(v)) {
    if (typeof v._ref === 'string') return v._ref
    if (typeof v.current === 'string') return v.current
    if (typeof v.id === 'string') return v.id
  }
  return v
}
function same(a: unknown, b: unknown): boolean {
  a = scalar(a); b = scalar(b)
  if (typeof a === 'number' && typeof b === 'string' && b.trim() !== '' && !Number.isNaN(Number(b))) b = Number(b)
  if (typeof b === 'number' && typeof a === 'string' && a.trim() !== '' && !Number.isNaN(Number(a))) a = Number(a)
  if (typeof a === 'boolean' && typeof b === 'string') b = b === 'true' ? true : b === 'false' ? false : b
  if (typeof a === 'string' && typeof b === 'string') return a.toLowerCase() === b.toLowerCase()
  if (a === b) return true
  if ((a === null || a === undefined) && (b === null || b === undefined || b === '')) return true
  return typeof a === 'object' && a !== null && typeof b === 'object' && b !== null && JSON.stringify(a) === JSON.stringify(b)
}
const timeOf = (v: unknown): number | null => (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}/.test(v) ? (Number.isNaN(Date.parse(v)) ? null : Date.parse(v)) : null)
function compare(a: unknown, b: unknown): number | null {
  a = scalar(a); b = scalar(b)
  const ta = timeOf(a), tb = timeOf(b)
  if (ta !== null && tb !== null) return ta - tb
  const na = typeof a === 'number' ? a : typeof a === 'string' && a.trim() !== '' ? Number(a) : NaN
  const nb = typeof b === 'number' ? b : typeof b === 'string' && b.trim() !== '' ? Number(b) : NaN
  if (!Number.isNaN(na) && !Number.isNaN(nb)) return na - nb
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  return null
}
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : v === null || v === undefined || v === '' ? [] : typeof v === 'string' ? v.split(',').map((x) => x.trim()).filter(Boolean) : [v])
const getPath = (v: unknown, path: string): unknown => path.split('.').reduce<unknown>((o, k) => (isObj(o) ? o[k] : undefined), v)

/** Whether a rule holds for the value its field read (`expected`: its value, placeholders resolved). */
function testRule(rule: ConditionRule, actual: unknown, expected: unknown, scope: Scope, ctx: ExprContext): boolean {
  switch (rule.op) {
    case '==': return Array.isArray(actual) && !Array.isArray(expected) ? actual.some((x) => same(x, expected)) : same(actual, expected)
    case '!=': return !testRule({ ...rule, op: '==' }, actual, expected, scope, ctx)
    case 'in': { const l = listOf(expected); return Array.isArray(actual) ? actual.some((x) => l.some((e) => same(x, e))) : l.some((e) => same(actual, e)) }
    case 'notIn': return !testRule({ ...rule, op: 'in' }, actual, expected, scope, ctx)
    case 'contains':
      if (Array.isArray(actual)) return actual.some((x) => same(x, expected) || (typeof scalar(x) === 'string' && typeof expected === 'string' && String(scalar(x)).toLowerCase() === expected.toLowerCase()))
      return expected !== null && expected !== undefined && expected !== '' && String(lower(textOf(actual))).includes(String(lower(textOf(expected))))
    case 'notContains': return !testRule({ ...rule, op: 'contains' }, actual, expected, scope, ctx)
    case 'startsWith': return typeof expected === 'string' && expected !== '' && textOf(actual).toLowerCase().startsWith(expected.toLowerCase())
    case 'endsWith': return typeof expected === 'string' && expected !== '' && textOf(actual).toLowerCase().endsWith(expected.toLowerCase())
    case 'empty': return isEmptyValue(actual)
    case 'notEmpty': return !isEmptyValue(actual)
    case '>': case '>=': case '<': case '<=': case 'before': case 'after': {
      const c = compare(actual, expected)
      if (c === null) return false
      const op = rule.op === 'before' ? '<' : rule.op === 'after' ? '>' : rule.op
      return op === '>' ? c > 0 : op === '>=' ? c >= 0 : op === '<' ? c < 0 : c <= 0
    }
    case 'olderThan': case 'newerThan': {
      const t = timeOf(textOf(actual))
      if (t === null || typeof expected !== 'string') return false
      let ms: number
      try { ms = durationMs(parseDuration(expected)) } catch { return false }
      const cut = Date.parse(ctx.now ?? new Date().toISOString()) - ms
      return rule.op === 'olderThan' ? t < cut : t >= cut
    }
    case 'changed': {
      // Content changes: the field differs between the document before and after the event.
      const t = isObj(scope.trigger) ? scope.trigger : null
      const m = /^\$trigger\.(?:document|after)\.(.+)$/.exec(rule.field.trim()) ?? /^([a-zA-Z_][\w.]*)$/.exec(rule.field.trim())
      if (!t || !m || !('before' in t)) return false
      return JSON.stringify(getPath(t.before, m[1]) ?? null) !== JSON.stringify(getPath(t.after ?? t.document, m[1]) ?? null)
    }
  }
  return false
}

/** A condition object's result and, for explanations, each rule with the value it read. */
function conditionResult(cond: AutomationCondition, scope: Scope, ctx: ExprContext, self?: unknown): ConditionExplanation {
  const checks: ConditionCheck[] = []
  const walk = (c: unknown, depth: number): boolean => {
    if (!isObj(c) || depth > MAX_COND_DEPTH) return false
    if (Array.isArray(c.all)) { let ok = true; for (const x of c.all) if (!walk(x, depth + 1)) ok = false; return ok }
    if (Array.isArray(c.any)) { let ok = c.any.length === 0; for (const x of c.any) if (walk(x, depth + 1)) ok = true; return ok }
    if (isObj(c.not)) return !walk(c.not, depth + 1)
    const rule = c as unknown as ConditionRule
    if (typeof rule.field !== 'string' || !(rule.op in OP_INFO)) return false
    let actual: unknown
    let expected: unknown
    let result: boolean
    try {
      actual = evaluateExpr(rule.field, scope, ctx, self)
      expected = resolveValue(rule.value ?? null, scope, ctx)
      result = testRule(rule, actual, expected, scope, ctx)
    } catch (e) { checks.push({ expr: ruleText(rule), result: { error: (e as Error).message }, values: [] }); return false }
    if (checks.length < MAX_CHECKS) checks.push({ expr: ruleText(rule), result, values: [{ expr: rule.field, value: preview(actual) }, ...(OP_INFO[rule.op].value !== 'none' ? [{ expr: 'value', value: preview(expected) }] : [])] })
    return result
  }
  const result = walk(cond, 0)
  return { expr: conditionText(cond), result, checks, ...(conditionRules(cond).length > MAX_CHECKS ? { truncated: true } : {}) }
}

const ruleText = (r: ConditionRule) => `${r.field} ${OP_INFO[r.op]?.label ?? r.op}${OP_INFO[r.op]?.value === 'none' ? '' : ` ${JSON.stringify(r.value ?? null)}`}`
/** A condition object as one line of text (run logs). */
export function conditionText(c: unknown, depth = 0): string {
  if (!isObj(c) || depth > MAX_COND_DEPTH) return ''
  if (Array.isArray(c.all)) return c.all.map((x) => conditionText(x, depth + 1)).map((t) => (depth ? `(${t})` : t)).join(' and ')
  if (Array.isArray(c.any)) return c.any.map((x) => conditionText(x, depth + 1)).map((t) => `(${t})`).join(' or ')
  if (isObj(c.not)) return `not (${conditionText(c.not, depth + 1)})`
  return typeof c.field === 'string' ? ruleText(c as unknown as ConditionRule) : ''
}

// ---------------------------------------------------------------- TES-774: why a condition matched or not

/** One leaf of a condition's &&/||/! tree: its text, its result and the values it compared. */
export interface ConditionCheck { expr: string; result: unknown; values: { expr: string; value: unknown }[] }
/** What a condition evaluated to, and why: the checks it is made of, with the values they read. */
export interface ConditionExplanation { expr: string; result: boolean; checks: ConditionCheck[]; truncated?: boolean }

const MAX_CHECKS = 20
const BP: Record<string, number> = { '||': 3, '&&': 4, '==': 5, '!=': 5, '<': 5, '<=': 5, '>': 5, '>=': 5, in: 5, match: 5, '+': 7, '-': 7, '*': 8, '/': 8, '%': 8, '**': 9 }

/** GROQ text of a parsed expression (for explanations; layout may differ from the source, the meaning does not). */
export function exprText(n: Node, parentBp = 0): string {
  const t = (x: Node, bp = 0) => exprText(x, bp)
  switch (n.t) {
    case 'everything': return '*'
    case 'this': return '@'
    case 'parent': return '^'.repeat(n.n)
    case 'attr': return n.base ? `${t(n.base, 11)}.${n.name}` : n.name
    case 'param': return `$${n.name}`
    case 'lit': return n.v === undefined ? 'null' : JSON.stringify(n.v)
    case 'array': return `[${n.items.map((i) => `${i.spread ? '...' : ''}${t(i.e)}`).join(', ')}]`
    case 'object': return '{…}'
    case 'filter': return `${t(n.base, 11)}[${t(n.cond)}]`
    case 'element': return `${t(n.base, 11)}[${t(n.index)}]`
    case 'slice': return `${t(n.base, 11)}[${t(n.from)}${n.inclusive ? '..' : '...'}${t(n.to)}]`
    case 'deref': return `${t(n.base, 11)}->`
    case 'project': return `${t(n.base, 11)}{…}`
    case 'flat': return `${t(n.base, 11)}[]`
    case 'not': return `!${t(n.e, 10)}`
    case 'neg': return `-${t(n.e, 10)}`
    case 'call': return `${n.name}(${n.args.map((a) => t(a)).join(', ')})`
    case 'order': return `${t(n.base, 1)} | order(…)`
    case 'bin': {
      const bp = BP[n.op] ?? 5
      const s = `${t(n.l, bp)} ${n.op} ${t(n.r, bp + 1)}`
      return bp < parentBp ? `(${s})` : s
    }
    default: return '…'
  }
}

/** A value small enough for a run log: long text and large objects become a short preview. */
function preview(v: unknown): unknown {
  if (typeof v === 'string') return v.length > 200 ? `${v.slice(0, 200)}…` : v
  if (v === null || typeof v !== 'object') return v ?? null
  const s = JSON.stringify(v) ?? 'null'
  if (s.length <= 400) return JSON.parse(s)
  return Array.isArray(v) ? `[… ${v.length} items]` : `{… ${Object.keys(v).length} fields}`
}

/**
 * TES-774: explain a condition. Splits it at &&, || and ! into checks, evaluates each check and the values it reads
 * (attributes, parameters and calls; literals are left out because the text shows them), so a run can say why it did
 * not match: `$trigger.document.score > 5` was false because `$trigger.document.score` is 3. Every evaluation is
 * charged against the same budget as the condition; an evaluation error is reported as the check's result.
 */
export function explainCondition(expr: string, scope: Scope, ctx: ExprContext, self?: unknown): ConditionExplanation {
  const { ast } = prepareQuery(expr)
  const e = env(scope, ctx)
  const ev = (n: Node): unknown => {
    try { return (self === undefined ? evaluate(n, e) : evaluateIn(n, e, self)) ?? null } catch (err) { return { error: (err as Error).message } }
  }
  const checks: ConditionCheck[] = []
  let truncated = false
  const values = (n: Node, out: { expr: string; value: unknown }[]) => {
    if (out.length >= 4) return
    if (n.t === 'lit' || n.t === 'array' && n.items.every((i) => i.e.t === 'lit')) return
    if (n.t === 'bin' && !['&&', '||'].includes(n.op)) { values(n.l, out); values(n.r, out); return }
    if (n.t === 'not' || n.t === 'neg') { values(n.e, out); return }
    if (n.t === 'call' && ['defined', 'count', 'length', 'lower', 'upper', 'string', 'references'].includes(n.name)) { for (const a of n.args) values(a, out); if (n.name !== 'defined' && n.name !== 'references') out.push({ expr: exprText(n), value: preview(ev(n)) }); return }
    out.push({ expr: exprText(n), value: preview(ev(n)) })
  }
  const walk = (n: Node) => {
    if (checks.length >= MAX_CHECKS) { truncated = true; return }
    if (n.t === 'bin' && (n.op === '&&' || n.op === '||')) { walk(n.l); walk(n.r); return }
    if (n.t === 'not' && n.e.t === 'bin' && (n.e.op === '&&' || n.e.op === '||')) { walk(n.e); return }
    const vals: { expr: string; value: unknown }[] = []
    values(n, vals)
    const text = exprText(n)
    checks.push({ expr: text, result: preview(ev(n)), values: vals.filter((v) => v.expr !== text) })
  }
  walk(ast)
  const result = ev(ast) === true
  return { expr, result, checks, ...(truncated ? { truncated: true } : {}) }
}

/** explainCondition that never throws (a syntax error was already reported by the condition itself). */
export function tryExplain(cond: unknown, scope: Scope, ctx: ExprContext, self?: unknown): ConditionExplanation | undefined {
  try {
    if (isConditionObject(cond)) return conditionResult(cond, scope, ctx, self)
    const expr = typeof cond === 'string' ? cond : isExpr(cond) ? cond.expr : null
    return expr === null ? undefined : explainCondition(expr, scope, ctx, self)
  } catch { return undefined }
}

/** TES-857: a string with `{{ $… }}` placeholders: one placeholder alone gives its raw value, otherwise text. */
export function interpolate(s: string, scope: Scope, ctx: ExprContext): unknown {
  if (!s.includes('{{')) return s
  const only = onlyPlaceholder(s)
  if (only !== null) return evaluateExpr(only, scope, ctx)
  return textParts(s).map((p) => ('expr' in p ? textOf(evaluateExpr(p.expr, scope, ctx)) : p.text)).join('')
}

/**
 * Resolve a `with` value: literals as they are (deeply), expressions evaluated, secrets resolved to SecretValue.
 * The result is safe to JSON.stringify for logs (secrets come out as "[secret:NAME]").
 */
export function resolveValue(value: unknown, scope: Scope, ctx: ExprContext, depth = 0): unknown {
  if (depth > 64) throw new SepareError(422, 'value_too_deep', 'A step value is nested more than 64 levels deep')
  if (isExpr(value)) return evaluateExpr(value.expr, scope, ctx)
  if (typeof value === 'string') return interpolate(value, scope, ctx)
  // A condition object is evaluated by the step that reads it (if, filter, content.find), not resolved here.
  if (isConditionObject(value)) return value
  if (isSecretRef(value)) {
    if (!ctx.secret) return `[secret:${value.secret}]`
    return new SecretValue(value.secret, ctx.secret(value.secret), ctx.secretHosts?.(value.secret) ?? [])
  }
  if (Array.isArray(value)) return value.map((v) => resolveValue(v, scope, ctx, depth + 1))
  if (isObj(value)) {
    const out: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(value)) out[k] = resolveValue(v, scope, ctx, depth + 1)
    return out
  }
  return value
}

/** Replace SecretValue objects by their plain values (only inside steps that accept secrets). */
export function reveal(v: unknown): unknown {
  if (v instanceof SecretValue) return v.value
  if (Array.isArray(v)) return v.map(reveal)
  if (isObj(v)) { const out: Record<string, unknown> = {}; for (const [k, x] of Object.entries(v)) out[k] = reveal(x); return out }
  return v
}

/** Every secret in a resolved value (to redact echoes of their plain values from responses and errors). */
export function secretsIn(v: unknown, out: SecretValue[] = []): SecretValue[] {
  if (v instanceof SecretValue) out.push(v)
  else if (Array.isArray(v)) for (const x of v) secretsIn(x, out)
  else if (isObj(v)) for (const x of Object.values(v)) secretsIn(x, out)
  return out
}

/** Steps that do not accept secrets fail instead of writing a secret into content, mail or a log. */
export function assertNoSecrets(v: unknown, stepType: string): void {
  const s = secretsIn(v)
  if (s.length) throw new SepareError(422, 'secret_not_allowed', `${stepType} cannot use secrets ({ "secret": "${s[0].name}" })`, {
    hint: 'Secrets can only be used in http.request (url, headers, query, json, body) and webhook.send (url, headers, secret)',
  })
}

/** Plain JSON (SecretValue → "[secret:NAME]"); used before storing inputs. */
export const plain = (v: unknown): unknown => (v === undefined ? null : JSON.parse(JSON.stringify(v) ?? 'null'))

/** Replace occurrences of secret plain values in a JSON value (an API echoing a token back must not leak it into a log). */
export function scrubSecrets<T>(v: T, secrets: SecretValue[]): T {
  if (!secrets.length || v === undefined) return v
  let s = JSON.stringify(v)
  if (s === undefined) return v
  for (const x of secrets) {
    if (x.value.length < 4) continue
    const esc = JSON.stringify(x.value).slice(1, -1)
    s = s.split(esc).join(`[secret:${x.name}]`)
  }
  return JSON.parse(s) as T
}
