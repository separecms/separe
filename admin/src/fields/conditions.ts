// L2 (TES-183), TES-517 C8: conditional logic in the editor: `hidden`, `readOnly` and `validation.required` take true
// or a condition. Evaluation is the shared pure module, so the editor hides exactly what the server's validator skips.
// Localized values compare in the editor's current locale.
import { isObj } from '@/lib/schema'
import { evaluateCondition, isCondition, type Condition, type ConditionRule } from './conditionsCore'

export type { Condition, ConditionRule }
export { CONDITION_OPS, conditionFields } from './conditionsCore'

/** Objects from the document root down to the object that holds the field (arrays are skipped). */
export interface Scope { root: Record<string, any>; chain: Record<string, any>[]; locale?: string; defaultLocale?: string }

const LOCALE_ID = /^[a-z]{2,3}(?:[-_][A-Za-z0-9]{2,8})*$/
/** A localized value (`{ en: …, sk: … }`) reads as the current locale's value. */
export function unlocalize(v: unknown, locale?: string, defaultLocale?: string): unknown {
  if (!isObj(v) || v._type || v._key || v._ref) return v
  const keys = Object.keys(v)
  if (!keys.length || !keys.every((k) => LOCALE_ID.test(k))) return v
  return (locale && v[locale] !== undefined ? v[locale] : defaultLocale ? v[defaultLocale] : undefined) ?? v[keys[0]]
}

/** true when there is no condition. */
export function holds(cond: unknown, s: Scope): boolean {
  if (cond === undefined || cond === null) return true
  return evaluateCondition(cond as Condition, { parents: [...s.chain].reverse(), root: s.root, read: (v) => unlocalize(v, s.locale, s.defaultLocale) })
}

/** A conditional `hidden`, `readOnly` or `required` that is on here (false for `true`, `false` and nothing). */
export function conditionOn(flag: unknown, s: Scope | undefined): boolean {
  return !!s && isCondition(flag) && holds(flag, s)
}

// ---------------------------------------------------------------- builder shape: OR of AND groups

export const opNeedsValue = (op: string) => op !== 'empty' && op !== 'notEmpty'

/** The most compact condition for OR-groups of AND-rules (undefined when empty). */
export function fromGroups(groups: ConditionRule[][]): Condition | undefined {
  const gs = groups.filter((g) => g.length)
  if (!gs.length) return undefined
  const and = (g: ConditionRule[]): Condition => (g.length === 1 ? g[0] : { all: g })
  return gs.length === 1 ? and(gs[0]) : { any: gs.map(and) }
}
