// Conditional logic for fields (WS-L; TES-517 C8: Sanity-style `hidden`, `readOnly` and `validation.required`, each
// `true` or a condition). Pure and dependency-free: the server's validator and the Studio's editor import the same
// module, so "hidden" means the same thing on both sides.
//
// A condition is a rule `{ field, op, value? }`, `{ all: [...] }` (every one true), `{ any: [...] }` (at least one) or
// `{ not: condition }`. Field paths: `name` (sibling, dots go deeper: `cta.kind`), `^.name` (the parent object's
// sibling, `^.^.name` …) and `/a.b` (from the document root).

export const CONDITION_OPS = ['==', '!=', '>', '>=', '<', '<=', 'in', 'notIn', 'contains', 'empty', 'notEmpty', 'matches'] as const
export type ConditionOp = (typeof CONDITION_OPS)[number]

export interface ConditionRule { field: string; op: ConditionOp; value?: unknown }
interface ConditionAll { all: Condition[] }
interface ConditionAny { any: Condition[] }
interface ConditionNot { not: Condition }
export type Condition = ConditionRule | ConditionAll | ConditionAny | ConditionNot
/** `hidden`, `readOnly` and `validation.required`: `true` (always), `false` or omitted (never), or a condition (while it holds). */
export type ConditionalFlag = boolean | Condition

export interface ConditionScope {
  /** Objects that contain the field, innermost first: `[parent, grandparent, …]`. */
  parents: readonly unknown[]
  /** The whole document (for `/a.b` paths). */
  root: unknown
  /** Maps a stored value before it is compared, e.g. picks the default locale of a localized value. */
  read?: (value: unknown) => unknown
  /**
   * TES-463: tests a `matches` pattern. The server passes one with a time limit (src/lib/safe-regex.ts) that reports
   * a timeout; without it (the Studio) the pattern runs natively. An invalid pattern never matches.
   */
  match?: (pattern: string, value: string) => boolean
}

interface ConditionIssue { path: string; message: string }

const OPS = new Set<string>(CONDITION_OPS)
const NO_VALUE = new Set<string>(['empty', 'notEmpty'])
const PATH_RE = /^(?:\/|(?:\^\.)*)[a-zA-Z][a-zA-Z0-9_]*(?:\.[a-zA-Z][a-zA-Z0-9_]*)*$/
const MAX_DEPTH = 6

type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

/** Resolves a condition field path against a scope (undefined when any segment is missing). */
export function resolveConditionPath(path: string, scope: ConditionScope): unknown {
  let base: unknown
  let rest = path
  if (rest.startsWith('/')) { base = scope.root; rest = rest.slice(1) } else {
    let up = 0
    while (rest.startsWith('^.')) { up++; rest = rest.slice(2) }
    base = scope.parents[up]
  }
  let cur = base
  for (const seg of rest.split('.')) {
    if (!isRec(cur)) return undefined
    cur = cur[seg]
  }
  return scope.read ? scope.read(cur) : cur
}

/** References and slugs compare by their id / current value, so `{ op: '==', value: 'author-ada' }` just works. */
function scalar(v: unknown): unknown {
  if (isRec(v)) {
    if (typeof v._ref === 'string') return v._ref
    if (typeof v.current === 'string') return v.current
    if (typeof v.id === 'string' && v._type === 'userRef') return v.id
  }
  return v
}

export function isEmptyValue(v: unknown): boolean {
  if (v === undefined || v === null || v === '') return true
  if (Array.isArray(v)) return v.length === 0
  if (isRec(v)) return Object.keys(v).filter((k) => k !== '_type' && k !== '_key').length === 0
  return false
}

function same(a: unknown, b: unknown): boolean {
  a = scalar(a)
  b = scalar(b)
  if (a === b) return true
  if (typeof a === 'object' && a !== null && typeof b === 'object' && b !== null) return JSON.stringify(a) === JSON.stringify(b)
  return false
}

function compare(a: unknown, b: unknown): number | undefined {
  if (typeof a === 'number' && typeof b === 'number') return a - b
  if (typeof a === 'string' && typeof b === 'string') return a < b ? -1 : a > b ? 1 : 0
  return undefined
}

function test(rule: ConditionRule, scope: ConditionScope): boolean {
  const actual = resolveConditionPath(rule.field, scope)
  const expected = rule.value
  switch (rule.op) {
    case '==': return Array.isArray(actual) && !Array.isArray(expected) ? actual.some((x) => same(x, expected)) : same(actual, expected)
    case '!=': return !test({ ...rule, op: '==' }, scope)
    case 'in': {
      if (!Array.isArray(expected)) return false
      return Array.isArray(actual) ? actual.some((x) => expected.some((e) => same(x, e))) : expected.some((e) => same(actual, e))
    }
    case 'notIn': return !test({ ...rule, op: 'in' }, scope)
    case 'contains':
      if (typeof actual === 'string') return expected !== undefined && expected !== null && actual.includes(String(expected))
      return Array.isArray(actual) && actual.some((x) => same(x, expected))
    case 'empty': return isEmptyValue(actual)
    case 'notEmpty': return !isEmptyValue(actual)
    case 'matches': {
      if (typeof actual !== 'string' || typeof expected !== 'string') return false
      if (scope.match) return scope.match(expected, actual)
      try { return new RegExp(expected).test(actual) } catch { return false }
    }
    case '>': case '>=': case '<': case '<=': {
      const c = compare(scalar(actual), scalar(expected))
      if (c === undefined) return false
      return rule.op === '>' ? c > 0 : rule.op === '>=' ? c >= 0 : rule.op === '<' ? c < 0 : c <= 0
    }
  }
  return false
}

/** True when the condition holds. A missing or malformed condition counts as true (never hides a field by accident). */
export function evaluateCondition(cond: Condition | undefined | null, scope: ConditionScope, depth = 0): boolean {
  if (!cond || !isRec(cond) || depth > MAX_DEPTH) return true
  if ('all' in cond && Array.isArray(cond.all)) return cond.all.every((c) => evaluateCondition(c, scope, depth + 1))
  if ('any' in cond && Array.isArray(cond.any)) return cond.any.length === 0 || cond.any.some((c) => evaluateCondition(c, scope, depth + 1))
  if ('not' in cond && isRec(cond.not)) return !evaluateCondition(cond.not as unknown as Condition, scope, depth + 1)
  if (typeof (cond as ConditionRule).field === 'string' && OPS.has((cond as ConditionRule).op)) return test(cond as ConditionRule, scope)
  return true
}

/** Field paths a condition reads (for dependency tracking in editors and for meta-validation). */
export function conditionFields(cond: Condition | undefined | null, depth = 0): string[] {
  if (!cond || !isRec(cond) || depth > MAX_DEPTH) return []
  if ('all' in cond && Array.isArray(cond.all)) return cond.all.flatMap((c) => conditionFields(c, depth + 1))
  if ('any' in cond && Array.isArray(cond.any)) return cond.any.flatMap((c) => conditionFields(c, depth + 1))
  if ('not' in cond) return conditionFields(cond.not as unknown as Condition, depth + 1)
  return typeof (cond as ConditionRule).field === 'string' ? [(cond as ConditionRule).field] : []
}

/** Shape check of a condition (schema meta-validation). */
export function checkCondition(cond: unknown, path: string, depth = 0): ConditionIssue[] {
  if (!isRec(cond)) return [{ path, message: 'A condition is { field, op, value? }, { all: [...] }, { any: [...] } or { not: condition }' }]
  if (depth > MAX_DEPTH) return [{ path, message: `Conditions nest at most ${MAX_DEPTH} levels deep` }]
  const keys = Object.keys(cond)
  if ('not' in cond) return keys.length !== 1 ? [{ path, message: 'A "not" group has no other keys' }] : checkCondition(cond.not, `${path}.not`, depth + 1)
  for (const group of ['all', 'any'] as const) {
    if (!(group in cond)) continue
    if (keys.length !== 1) return [{ path, message: `A "${group}" group has no other keys` }]
    const list = cond[group]
    if (!Array.isArray(list) || list.length === 0) return [{ path: `${path}.${group}`, message: `"${group}" must be a non-empty array of conditions` }]
    return list.flatMap((c, i) => checkCondition(c, `${path}.${group}[${i}]`, depth + 1))
  }
  const out: ConditionIssue[] = []
  for (const k of keys) if (k !== 'field' && k !== 'op' && k !== 'value') out.push({ path: `${path}.${k}`, message: `Unknown condition key "${k}" (use field, op, value, or all / any / not)` })
  if (typeof cond.field !== 'string' || !PATH_RE.test(cond.field)) {
    out.push({ path: `${path}.field`, message: 'field must be a field name ("hasCta"), a nested path ("cta.kind"), "^.name" for the parent object or "/a.b" from the document root' })
  }
  if (typeof cond.op !== 'string' || !OPS.has(cond.op)) out.push({ path: `${path}.op`, message: `op must be one of: ${CONDITION_OPS.join(' ')}` })
  else if (!NO_VALUE.has(cond.op) && !('value' in cond)) out.push({ path: `${path}.value`, message: `op "${cond.op}" needs a value` })
  else if ((cond.op === 'in' || cond.op === 'notIn') && !Array.isArray(cond.value)) out.push({ path: `${path}.value`, message: `op "${cond.op}" needs an array value` })
  else if (cond.op === 'matches') {
    if (typeof cond.value !== 'string') out.push({ path: `${path}.value`, message: 'op "matches" needs a regular expression string' })
    else { try { new RegExp(cond.value) } catch { out.push({ path: `${path}.value`, message: 'Invalid regular expression' }) } }
  }
  return out
}

/** True when `v` has the shape of a condition (a rule or an all / any / not group), as opposed to `true` / `false`. */
export function isCondition(v: unknown): v is Condition {
  return isRec(v) && ('all' in v || 'any' in v || 'not' in v || typeof v.field === 'string')
}

/** Whether a `hidden`, `readOnly` or `required` flag is on: `true`, or a condition that holds. Anything else is off. */
export function flagOn(flag: unknown, scope: ConditionScope): boolean {
  return flag === true || (isCondition(flag) && evaluateCondition(flag, scope))
}

/** Shape check of a `hidden`, `readOnly` or `required` flag (schema meta-validation). */
export function checkFlag(flag: unknown, path: string): ConditionIssue[] {
  if (flag === undefined || typeof flag === 'boolean') return []
  if (!isRec(flag)) return [{ path, message: 'Use true, false or a condition ({ field, op, value? }, { all: [...] }, { any: [...] } or { not: condition })' }]
  return checkCondition(flag, path)
}

const INVERSE: Partial<Record<ConditionOp, ConditionOp>> = { '==': '!=', '!=': '==', in: 'notIn', notIn: 'in', empty: 'notEmpty', notEmpty: 'empty' }

/**
 * The opposite of a condition, written as plainly as possible: `==` becomes `!=`, `all` becomes `any` of the opposites
 * (and back), and anything without an exact opposite is wrapped in `{ not }`. Turns a "show when" rule (ACF, older
 * schemas) into a `hidden` condition.
 */
export function negateCondition(cond: Condition): Condition {
  if ('not' in cond) return cond.not
  if ('all' in cond) return { any: cond.all.map(negateCondition) }
  if ('any' in cond) return { all: cond.any.map(negateCondition) }
  const op = INVERSE[cond.op]
  return op ? { ...cond, op } : { not: cond }
}
