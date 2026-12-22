// TES-935: rules of a standing goal without GROQ: "a field is empty", "older than 90 days", "shorter than 120
// characters". A query check may carry `rules` (and `match`: any or all of them); the server resolves each field
// against the schema and compiles them to the check's `filter`, so a check runs one way whether a person picked rules or
// wrote the filter. What each field kind offers and the condition a rule writes are here, pure and shared with the
// Studio's rows (admin/src/components/ai/agents/GoalRules.tsx imports this file by relative path) and with MCP.
import { filterCondition, type FilterKind } from '../../query/filter-ops.ts'

export const GOAL_RULE_OPS = ['empty', 'not_empty', 'shorter_than', 'longer_than', 'older_than', 'newer_than', '==', '!=', 'match', 'in', '!in', '<', '>', 'true', 'false'] as const
export type GoalRuleOp = (typeof GOAL_RULE_OPS)[number]
/** One rule: `value` is characters for shorter_than and longer_than, days for older_than and newer_than, the value otherwise. */
export interface GoalRule { field: string; op: GoalRuleOp; value?: string | number }
export type GoalMatch = 'any' | 'all'
export const MAX_GOAL_RULES = 10
/** Days back a rule may look (a hundred years). */
export const MAX_RULE_DAYS = 36_500

/** The rules a field kind offers, in menu order. */
export function goalRuleOps(f: { kind: FilterKind; list?: unknown }): GoalRuleOp[] {
  switch (f.kind) {
    case 'string': return f.list ? ['empty', 'not_empty', '==', '!='] : ['empty', 'not_empty', 'shorter_than', 'longer_than', '==', '!=', 'match']
    case 'number': return ['empty', 'not_empty', '<', '>', '==', '!=']
    case 'date': case 'datetime': return ['older_than', 'newer_than', 'empty', 'not_empty', '<', '>']
    case 'boolean': return ['true', 'false', 'empty']
    case 'reference': return ['empty', 'not_empty', '==', '!=']
    case 'references': case 'byline': case 'strings': return ['empty', 'not_empty', 'in', '!in']
    default: return ['empty', 'not_empty']
  }
}
export const ruleNeedsValue = (op: GoalRuleOp) => op !== 'empty' && op !== 'not_empty' && op !== 'true' && op !== 'false'
/** Rules whose value is a whole number: characters or days. */
export const ruleCounts = (op: GoalRuleOp): 'characters' | 'days' | null => (op === 'shorter_than' || op === 'longer_than' ? 'characters' : op === 'older_than' || op === 'newer_than' ? 'days' : null)

/** "Empty" for a field kind: no value, an empty text, an empty list, an image without a file. */
function emptyCondition(kind: FilterKind, path: string, expr: string): string {
  if (kind === 'image') return `!defined(${expr}.asset)`
  if (kind === 'reference') return `!defined(${path}._ref)`
  if (kind === 'string') return `!defined(${expr}) || ${expr} == ""`
  if (kind === 'other') return `!defined(${expr}) || count(${expr}) == 0`
  return filterCondition(kind, path, expr, '!defined')
}

/** The GROQ-lite condition of one checked rule: true for a document that misses the goal. */
export function ruleCondition(f: { kind: FilterKind; path: string; expr: string }, r: GoalRule): string {
  switch (r.op) {
    case 'empty': return emptyCondition(f.kind, f.path, f.expr)
    case 'not_empty': return `!(${emptyCondition(f.kind, f.path, f.expr)})`
    case 'shorter_than': return `length(${f.expr}) < ${r.value}`
    case 'longer_than': return `length(${f.expr}) > ${r.value}`
    case 'older_than': return `dateTime(${f.expr}) < $daysAgo_${r.value}`
    case 'newer_than': return `dateTime(${f.expr}) > $daysAgo_${r.value}`
    case 'match': return filterCondition(f.kind, f.path, f.expr, 'match', JSON.stringify(`*${r.value}*`))
    case 'true': case 'false': return filterCondition(f.kind, f.path, f.expr, r.op)
    default: return filterCondition(f.kind, f.path, f.expr, r.op, JSON.stringify(r.value))
  }
}

/** Several conditions as one filter. */
export const joinRules = (conditions: string[], match: GoalMatch): string =>
  conditions.length === 1 ? conditions[0] : conditions.map((c) => `(${c})`).join(match === 'all' ? ' && ' : ' || ')

/**
 * The parameters a goal's filter may use: `$daysAgo_<n>`, the time n days before the check (GROQ-lite has no date
 * arithmetic). Rules compile to them, and a filter written by hand may use them too.
 */
export function filterParams(filter: string, now: number): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [, n] of filter.matchAll(/\$daysAgo_(\d{1,5})\b/g)) if (Number(n) <= MAX_RULE_DAYS) out[`daysAgo_${n}`] = new Date(now - Number(n) * 86_400_000).toISOString()
  return out
}
