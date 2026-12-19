// Filter operators shared by the Query tool's visual builder (admin/src/screens/query/builder.ts) and saved database
// views (src/views/service.ts, 0.54 TES-448): which operators a field kind offers, and the GROQ-lite condition each
// one writes. Pure, no imports: the Studio imports this file by relative path and test/ runs both under plain Node.

/** The operators, in menu order. */
export const FILTER_OPS = ['==', '!=', '<', '<=', '>', '>=', 'match', 'in', '!in', 'defined', '!defined', 'true', 'false'] as const
export type FilterOp = (typeof FILTER_OPS)[number]
/** What a field holds, as far as filtering and sorting go. */
/** TES-569: `byline`, people with roles (`path[].person._ref`): "includes" a person in any role. */
export type FilterKind = 'string' | 'number' | 'boolean' | 'date' | 'datetime' | 'reference' | 'references' | 'byline' | 'strings' | 'image' | 'other'

/** Operators for a field kind, in menu order (a string with options.list has no "contains"). */
export function filterOpsFor(f: { kind: FilterKind; list?: unknown }): FilterOp[] {
  switch (f.kind) {
    case 'string': return f.list ? ['==', '!=', 'defined', '!defined'] : ['==', '!=', 'match', 'defined', '!defined']
    case 'number': case 'date': case 'datetime': return ['==', '!=', '<', '<=', '>', '>=', 'defined', '!defined']
    case 'boolean': return ['true', 'false', 'defined', '!defined']
    case 'reference': return ['==', '!=', 'defined', '!defined']
    case 'references': case 'byline': case 'strings': return ['in', '!in', 'defined', '!defined'] // TES-863: !in, "is none of"
    default: return ['defined', '!defined']
  }
}

/** Operators that take a value. */
export const opNeedsValue = (op: FilterOp) => op !== 'defined' && op !== '!defined' && op !== 'true' && op !== 'false'

/** Kinds a list can be sorted by. */
export const sortableKind = (kind: FilterKind) => kind === 'string' || kind === 'number' || kind === 'boolean' || kind === 'date' || kind === 'datetime'

/**
 * The GROQ-lite condition of one filter row. `path` is the field path (references compare `path._ref`, arrays of
 * references `path[]._ref`); `expr` the value expression (the path, or a localized value such as `title.en`);
 * `value` the literal or `$param` text of the value (unused by defined, !defined, true and false).
 */
export function filterCondition(kind: FilterKind, path: string, expr: string, op: FilterOp, value = ''): string {
  // TES-863: a list (references, people with roles, strings) is set when it holds something: an empty list is "not set",
  // as a chart's "No value" counts it. "!in" holds for a document without the list too.
  const list = kind === 'references' || kind === 'byline' || kind === 'strings'
  if (list && (op === 'defined' || op === '!defined')) return `count(coalesce(${expr}, [])) ${op === 'defined' ? '>' : '=='} 0`
  if (op === 'defined') return `defined(${expr})`
  if (op === '!defined') return `!defined(${expr})`
  if (op === '!in') return `!(${value} in coalesce(${kind === 'references' ? `${path}[]._ref` : kind === 'byline' ? `${path}[].person._ref` : expr}, []))`
  if (op === 'true' || op === 'false') return `${expr} == ${op}`
  if (kind === 'reference') return `${path}._ref ${op} ${value}`
  if (kind === 'references') return `${value} in ${path}[]._ref`
  if (kind === 'byline') return `${value} in ${path}[].person._ref` // TES-569
  if (kind === 'strings' || op === 'in') return `${value} in ${expr}`
  return `${expr} ${op} ${value}`
}
