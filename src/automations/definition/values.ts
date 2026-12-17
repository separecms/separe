// TES-857: the value forms of an automation a person edits in the Studio without code, shared by the engine, the
// validator and the Studio (alias @separecms/automation-values). Pure and dependency-free.
//
// - Text with values: any string of a step's `with` may hold placeholders `{{ $trigger.document.title }}` (a GROQ-lite
//   expression that starts with `$`, or a function call that reads one: `{{ coalesce($trigger.document.title, "Untitled") }}`;
//   other braces such as `{{input}}` stay text). A string that is one placeholder and nothing else gives the raw value (a list,
//   a number, an object); otherwise each value is written as text. `\{{` keeps the braces as text.
// - Conditions: a rule `{ field, op, value? }` or a group `{ all: [...] }`, `{ any: [...] }`, `{ not: condition }`, the
//   same shape as the schema's field conditions (src/schema/fields/shared/conditions.ts). `field` is an expression
//   ("$trigger.document.category", or a field of the document itself in document conditions: "stock"); `value` may
//   hold placeholders.
// - Recipients: `{ roles?, users?, emails? }`: project roles, members (user ids or their email addresses) and addresses.

// ------------------------------------------------------------------------------------------------ text with values

/** A placeholder: `{{ $… }}` or `{{ fn(…$…) }}`. Group 1 is a backslash that escapes it, group 2 the expression. */
export const PLACEHOLDER = /(\\?)\{\{\s*(\$[^{}]*?|[a-z][a-zA-Z0-9]*(?:::[a-zA-Z0-9]+)?\([^{}]*?\$[^{}]*?)\s*\}\}/g
export type TextPart = { text: string } | { expr: string }

/** The text and the values of a string, in order (escaped placeholders are text). */
export function textParts(s: string): TextPart[] {
  const out: TextPart[] = []
  let last = 0
  let text = ''
  for (const m of s.matchAll(PLACEHOLDER)) {
    text += s.slice(last, m.index)
    if (m[1]) text += m[0].slice(1)
    else {
      if (text) out.push({ text })
      text = ''
      out.push({ expr: m[2] })
    }
    last = m.index! + m[0].length
  }
  text += s.slice(last)
  if (text) out.push({ text })
  return out
}

/** Back to a string: values as placeholders, text with `{{ $` escaped. */
export function joinParts(parts: TextPart[]): string {
  return parts.map((p) => ('expr' in p ? `{{ ${p.expr} }}` : textParts(p.text).some((x) => 'expr' in x) ? p.text.replace(/\{\{/g, '\\{{') : p.text)).join('')
}

export const hasPlaceholders = (s: string): boolean => textParts(s).some((p) => 'expr' in p)

/** The expression when the string is exactly one placeholder (its raw value is used), else null. */
export function onlyPlaceholder(s: string): string | null {
  const parts = textParts(s.trim())
  return parts.length === 1 && 'expr' in parts[0] ? parts[0].expr : null
}

/** How a value reads inside text: lists joined with commas, references by id, rich text as plain text. */
export function textOf(v: unknown, depth = 0): string {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (depth > 3) return ''
  if (Array.isArray(v)) {
    if (v.some((x) => isRec(x) && x._type === 'block')) return v.filter((x) => isRec(x) && Array.isArray(x.children)).map((b) => ((b as Rec).children as Rec[]).map((c) => (typeof c.text === 'string' ? c.text : '')).join('')).join('\n\n')
    return v.map((x) => textOf(x, depth + 1)).filter(Boolean).join(', ')
  }
  if (isRec(v)) {
    for (const k of ['title', 'name', 'label', 'current', 'email', '_ref', '_id']) if (typeof v[k] === 'string') return v[k] as string
    return JSON.stringify(v)
  }
  return String(v)
}

// ------------------------------------------------------------------------------------------------ conditions

/** The comparisons a condition rule may use: the schema's field-condition operators plus text, date and change tests. */
export const AUTOMATION_CONDITION_OPS = [
  '==', '!=', 'contains', 'notContains', 'startsWith', 'endsWith', 'empty', 'notEmpty', '>', '>=', '<', '<=', 'in', 'notIn',
  'before', 'after', 'olderThan', 'newerThan', 'changed',
] as const
export type AutomationConditionOp = (typeof AUTOMATION_CONDITION_OPS)[number]
export interface ConditionRule { field: string; op: AutomationConditionOp; value?: unknown }
export type AutomationCondition = ConditionRule | { all: AutomationCondition[] } | { any: AutomationCondition[] } | { not: AutomationCondition }

/** What each operator needs as its value, and its words in the Studio. */
export const OP_INFO: Record<AutomationConditionOp, { label: string; value: 'none' | 'one' | 'list' | 'duration' | 'date'; kinds: ValueKind[] }> = {
  '==': { label: 'is', value: 'one', kinds: ['text', 'number', 'boolean', 'date', 'list', 'any'] },
  '!=': { label: 'is not', value: 'one', kinds: ['text', 'number', 'boolean', 'date', 'list', 'any'] },
  contains: { label: 'contains', value: 'one', kinds: ['text', 'list', 'any'] },
  notContains: { label: 'does not contain', value: 'one', kinds: ['text', 'list', 'any'] },
  startsWith: { label: 'starts with', value: 'one', kinds: ['text', 'any'] },
  endsWith: { label: 'ends with', value: 'one', kinds: ['text', 'any'] },
  empty: { label: 'is empty', value: 'none', kinds: ['text', 'number', 'date', 'list', 'any'] },
  notEmpty: { label: 'is not empty', value: 'none', kinds: ['text', 'number', 'date', 'list', 'any'] },
  '>': { label: 'is more than', value: 'one', kinds: ['number', 'any'] },
  '>=': { label: 'is at least', value: 'one', kinds: ['number', 'any'] },
  '<': { label: 'is less than', value: 'one', kinds: ['number', 'any'] },
  '<=': { label: 'is at most', value: 'one', kinds: ['number', 'any'] },
  in: { label: 'is one of', value: 'list', kinds: ['text', 'number', 'any'] },
  notIn: { label: 'is none of', value: 'list', kinds: ['text', 'number', 'any'] },
  before: { label: 'is before', value: 'date', kinds: ['date', 'any'] },
  after: { label: 'is after', value: 'date', kinds: ['date', 'any'] },
  olderThan: { label: 'is more than … ago', value: 'duration', kinds: ['date', 'any'] },
  newerThan: { label: 'is within the last …', value: 'duration', kinds: ['date', 'any'] },
  changed: { label: 'changed', value: 'none', kinds: ['text', 'number', 'boolean', 'date', 'list', 'any'] },
}
export type ValueKind = 'text' | 'number' | 'boolean' | 'date' | 'list' | 'any'

const OPS = new Set<string>(AUTOMATION_CONDITION_OPS)
const MAX_DEPTH = 6
type Rec = Record<string, unknown>
const isRec = (v: unknown): v is Rec => typeof v === 'object' && v !== null && !Array.isArray(v)

/** True for a rule or an all / any / not group (not for GROQ text, booleans or `{ expr }`). */
export function isConditionObject(v: unknown): v is AutomationCondition {
  return isRec(v) && (Array.isArray(v.all) || Array.isArray(v.any) || isRec(v.not) || (typeof v.field === 'string' && typeof v.op === 'string'))
}

export interface ConditionShapeIssue { path: string; message: string }
/** Shape check (the validator also parses each `field` as GROQ and checks the values). */
export function checkConditionShape(cond: unknown, path: string, depth = 0): ConditionShapeIssue[] {
  if (!isRec(cond)) return [{ path, message: 'A condition is { field, op, value? }, { all: [...] }, { any: [...] } or { not: condition }' }]
  if (depth > MAX_DEPTH) return [{ path, message: `Conditions nest at most ${MAX_DEPTH} levels deep` }]
  const keys = Object.keys(cond)
  if ('not' in cond) return keys.length !== 1 ? [{ path, message: 'A "not" group has no other keys' }] : checkConditionShape(cond.not, `${path}.not`, depth + 1)
  for (const g of ['all', 'any'] as const) {
    if (!(g in cond)) continue
    if (keys.length !== 1) return [{ path, message: `An "${g}" group has no other keys` }]
    const list = cond[g]
    if (!Array.isArray(list)) return [{ path: `${path}.${g}`, message: `"${g}" must be a list of conditions` }]
    return list.flatMap((c, i) => checkConditionShape(c, `${path}.${g}[${i}]`, depth + 1))
  }
  const out: ConditionShapeIssue[] = []
  for (const k of keys) if (k !== 'field' && k !== 'op' && k !== 'value') out.push({ path: `${path}.${k}`, message: `Unknown condition key "${k}" (use field, op, value, or all / any / not)` })
  if (typeof cond.field !== 'string' || !cond.field.trim()) out.push({ path: `${path}.field`, message: 'A rule has nothing to check yet: pick a value (field: an expression such as "$trigger.document.title")' })
  if (typeof cond.op !== 'string' || !OPS.has(cond.op)) out.push({ path: `${path}.op`, message: `op must be one of: ${AUTOMATION_CONDITION_OPS.join(' ')}` })
  else {
    const need = OP_INFO[cond.op as AutomationConditionOp].value
    if (need !== 'none' && (!('value' in cond) || cond.value === '' || cond.value === null)) out.push({ path: `${path}.value`, message: `"${OP_INFO[cond.op as AutomationConditionOp].label}" needs a value to compare with` })
    else if (need === 'list' && !Array.isArray(cond.value) && !(typeof cond.value === 'string' && onlyPlaceholder(cond.value))) out.push({ path: `${path}.value`, message: `"${OP_INFO[cond.op as AutomationConditionOp].label}" needs a list of values` })
    else if (need === 'duration' && (typeof cond.value !== 'string' || !/^P(?!$)(\d+Y)?(\d+M)?(\d+W)?(\d+D)?(T(?=\d)(\d+H)?(\d+M)?(\d+S)?)?$/.test(cond.value))) out.push({ path: `${path}.value`, message: 'Give a length of time, e.g. P7D (7 days) or PT2H (2 hours)' })
  }
  return out
}

/** Every rule of a condition, with its path. */
export function conditionRules(cond: unknown, path = '', depth = 0): { rule: ConditionRule; path: string }[] {
  if (!isRec(cond) || depth > MAX_DEPTH) return []
  if (Array.isArray(cond.all)) return cond.all.flatMap((c, i) => conditionRules(c, `${path}.all[${i}]`, depth + 1))
  if (Array.isArray(cond.any)) return cond.any.flatMap((c, i) => conditionRules(c, `${path}.any[${i}]`, depth + 1))
  if (isRec(cond.not)) return conditionRules(cond.not, `${path}.not`, depth + 1)
  return typeof cond.field === 'string' ? [{ rule: cond as unknown as ConditionRule, path }] : []
}

// ------------------------------------------------------------------------------------------------ recipients

/** Who gets a message: project roles, members (user ids or member emails, placeholders allowed) and email addresses. */
export interface Recipients { roles?: string[]; users?: string[]; emails?: string[] }
export const isRecipients = (v: unknown): v is Recipients =>
  isRec(v) && Object.keys(v).length > 0 && Object.keys(v).every((k) => ['roles', 'users', 'emails'].includes(k) && (Array.isArray(v[k]) || typeof v[k] === 'string'))
