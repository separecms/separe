// TES-482 (N2): computed properties, Notion's rollups and formulas. Both are virtual top-level fields of a document type:
// nothing is stored, the value is computed at read time from one GROQ-lite expression.
//
//   { "name": "openTasks", "type": "rollup", "options": { "relation": "tasks", "calc": "count", "where": "status != \"done\"" } }
//   { "name": "overdue", "type": "formula", "options": { "expression": "openTasks > 0 && due < now()", "returns": "boolean" } }
//
// - A rollup reads the documents of a relation (a reference field, an array of references or an inverse relation of
//   the same type), optionally narrowed by `where` (a GROQ-lite condition on the related document; `^` is this one),
//   and calculates over one `property` of them (`calc`, ROLLUP_CALCS).
// - A formula is a GROQ-lite expression over the document's own fields (`@` is the document). It may name the type's
//   rollups, other formulas and inverse relations (0.93: bound once each, see bindFormula; they used to be copied in
//   full wherever they were named, so a formula that named a large one twice doubled in size).
// - 0.93: `now()` in a formula or a rollup's `where` compiles to `separe::now()`, the current time in the project's
//   time zone (settings.timeZone; UTC without one), so a formula's "today" follows the project's midnight.
// - Compiled once per schema version: the expanded schema (SchemaIndex) carries each field's `groq` and `returns`, so
//   views, get_document { format: "text" }, the Studio and websites run the same expression. No rollup of a rollup (the property of a
//   rollup is never a computed field of the related type), and formulas may not depend on themselves.
// - Permissions: the expression always runs inside the reader's own query over the reader's DatasetView (views,
//   get_document { format: "text" }, /query), so it counts only documents the reader may read: private types, read scopes (`types.read`),
//   the dataset, private documents and templates (which are in no view; the rollup also skips `_template` itself).
//   publicSchema (src/content/visibility.ts) removes the rollups over private types from what anonymous readers see.
// Meta-validation (checkComputed, from src/schema/meta.ts) reports each problem with a stable `code` and a `hint`.
// Docs: docs/guides/notion-style-pages/connected-pages.md#rollups-and-formulas, docs/reference/schema/field-types.md#rollup.
import type { FieldDef, TypeDef } from './types.ts'
import type { MetaIssue } from './fields/registry.ts'
import type { Node } from '../query/parser.ts'
import { parse } from '../query/parser.ts'
import { getFieldType } from './fields/registry.ts'
import { relationTargets, inverseFilter } from './inverse.ts'
import { isObj } from '../lib/json.ts'
import { IDENT } from '../lib/names.ts'

export const ROLLUP_CALCS = ['count', 'count_values', 'sum', 'avg', 'min', 'max', 'earliest', 'latest', 'percent_checked', 'percent_empty', 'show_original'] as const
export type RollupCalc = (typeof ROLLUP_CALCS)[number]
export const FORMULA_RETURNS = ['string', 'number', 'boolean', 'date'] as const
export type FormulaReturns = (typeof FORMULA_RETURNS)[number]
/** What a computed field's value is: a formula's `returns`, or what a rollup's calc gives (`list`: show_original). */
export type ComputedReturns = FormulaReturns | 'list'
export const isComputedType = (type: unknown): boolean => type === 'rollup' || type === 'formula'
/** Field types whose value is computed at read time (nothing stored): rollups, formulas and inverse relations. */
export const isVirtualType = (type: unknown): boolean => isComputedType(type) || type === 'inverse'

/** What each calc needs of the property, and what it returns. */
export const CALC_INFO: Record<RollupCalc, { title: string; needs: 'none' | 'any' | 'number' | 'date' | 'boolean'; returns: ComputedReturns }> = {
  count: { title: 'Count all', needs: 'none', returns: 'number' },
  count_values: { title: 'Count values', needs: 'any', returns: 'number' },
  sum: { title: 'Sum', needs: 'number', returns: 'number' },
  avg: { title: 'Average', needs: 'number', returns: 'number' },
  min: { title: 'Min', needs: 'number', returns: 'number' },
  max: { title: 'Max', needs: 'number', returns: 'number' },
  earliest: { title: 'Earliest date', needs: 'date', returns: 'date' },
  latest: { title: 'Latest date', needs: 'date', returns: 'date' },
  percent_checked: { title: 'Percent checked', needs: 'boolean', returns: 'number' },
  percent_empty: { title: 'Percent empty', needs: 'any', returns: 'number' },
  show_original: { title: 'Show original', needs: 'any', returns: 'list' },
}

/** The most values show_original lists per document. */
export const SHOW_ORIGINAL_MAX = 100

/** The option keys (written in `options`, or on the field itself). */
const ROLLUP_KEYS = ['relation', 'property', 'calc', 'where'] as const
const FORMULA_KEYS = ['expression', 'returns'] as const

const opt = (f: FieldDef, key: string): unknown => {
  const v = (f as unknown as Record<string, unknown>)[key]
  return v !== undefined ? v : f.options?.[key]
}

export interface RollupOptions { relation?: unknown; property?: unknown; calc?: unknown; where?: unknown }
export interface FormulaOptions { expression?: unknown; returns?: unknown }
export const rollupOptions = (f: FieldDef): RollupOptions => Object.fromEntries(ROLLUP_KEYS.map((k) => [k, opt(f, k)]))
export const formulaOptions = (f: FieldDef): FormulaOptions => Object.fromEntries(FORMULA_KEYS.map((k) => [k, opt(f, k)]))

/** The computed fields of a type (expanded schema: each with `groq` and `returns` when it compiled). */
export const computedFields = (t: TypeDef | undefined): FieldDef[] => (Array.isArray(t?.fields) ? t!.fields : []).filter((f) => isObj(f) && isComputedType(f.type))

// ------------------------------------------------------------------------------------------------ issue codes

/** Stable codes of the problems checkComputed reports (docs/reference/validation-codes.md#schema-meta-validation). */
export const COMPUTED_CODES = {
  invalid: 'computed_field_invalid',
  relation: 'rollup_unknown_relation',
  property: 'rollup_unknown_property',
  calc: 'rollup_calc_mismatch',
  nested: 'rollup_of_rollup',
  where: 'rollup_where_invalid',
  parse: 'formula_parse_error',
  unknown: 'formula_unknown_field',
  cycle: 'formula_cycle',
  returns: 'formula_returns_mismatch',
  tooLarge: 'computed_too_large',
  scope: 'computed_in_scope',
} as const

/**
 * The longest compiled expression of one field (characters). A formula holds the expressions of the computed fields it
 * reads, each once (bindFormula, 0.93), so its size grows with what it reads; past this the field is refused
 * (`computed_too_large`). A website query projects one or a few of them, under the 10 KB query limit; views build
 * their own queries without that limit (src/views/service.ts).
 */
export const COMPILED_MAX = 4000
/** The longest `where` of a rollup and `expression` of a formula (characters). */
export const WHERE_MAX = 500
export const EXPRESSION_MAX = 2000

interface Issue { code: string; message: string; hint: string; at?: string }

// ------------------------------------------------------------------------------------------------ kinds

/** What a field of a related document holds, for the calcs (and for a formula's type check). */
type ValueKind = 'number' | 'boolean' | 'date' | 'string' | 'reference' | 'list' | 'object' | 'computed'

const BUILT_IN_KINDS: Record<string, ValueKind> = { _id: 'string', _type: 'string', _createdAt: 'date', _updatedAt: 'date' }

function kindOfField(f: FieldDef): ValueKind {
  if (isVirtualType(f.type)) return 'computed'
  if (f.type === 'date' || f.type === 'datetime') return 'date'
  if (f.type === 'reference') return 'reference'
  if (f.type === 'array') return 'list'
  if (f.type === 'slug') return 'string'
  const prim = getFieldType(f.type)?.primitive
  if (prim === 'number' || prim === 'boolean' || prim === 'string') return prim
  return 'object'
}

/** The value expression of a property (a slug compares by its current value). */
const valueExpr = (f: FieldDef | undefined, name: string): string => (f?.type === 'slug' ? `${name}.current` : name)

// ------------------------------------------------------------------------------------------------ relations

interface Relation { types: string[]; list(filter: string): string }

/**
 * A relation of the type by field name: a reference field, an array of references or an inverse relation (expanded
 * schema). `list(filter)` is the GROQ-lite list of the related documents in a projection of this document, filtered by
 * `filter` (a condition on the related document; `^` is this document).
 */
function relationOf(t: TypeDef, name: string): Relation | string {
  const f = (t.fields ?? []).find((x) => isObj(x) && x.name === name)
  const names = relationNames(t)
  const known = names.length ? `Relations of ${t.name}: ${names.join(', ')}` : `${t.name} has no relation: add a reference field (or an inverse relation from another type) first`
  if (!f) return `"${t.name}" has no field "${name}". ${known}`
  if (f.type === 'inverse' && isObj(f.from) && typeof f.from.type === 'string') {
    const from = f.from
    return { types: [from.type], list: (filter) => `*[${inverseFilter(from, '^._id')} && ${filter}]` }
  }
  if (f.localized) return `"${name}" is localized; a rollup reads a relation that is the same in every language. ${known}`
  const rel = relationTargets(f)
  if (!rel) return `"${name}" is ${f.type === 'array' ? 'an array of other values' : `a ${f.type} field`}, not a relation. ${known}`
  return { types: rel.targets, list: rel.multiple ? (filter) => `${name}[]${rel.via ? `.${rel.via}` : ''}->[${filter}]` : (filter) => `[${name}->][${filter}]` }
}

/** The names a rollup's relation can take on this type (expanded schema). */
export function relationNames(t: TypeDef): string[] {
  return (t.fields ?? []).filter((f) => isObj(f) && !f.localized && ((f.type === 'inverse' && isObj(f.from)) || relationTargets(f))).map((f) => f.name)
}

// ------------------------------------------------------------------------------------------------ GROQ-lite helpers

/** Function names a computed expression may call (GROQ-lite's, without delta::, identity() and boost()). */
const FUNCTIONS = new Set(['select', 'defined', 'coalesce', 'count', 'length', 'references', 'lower', 'upper', 'string', 'now', 'round', 'dateTime',
  'pt::text', 'string::startsWith', 'string::split', 'array::join', 'array::compact', 'array::unique', 'math::sum', 'math::avg', 'math::min', 'math::max',
  'geo', 'geo::latLng', 'geo::distance', 'geo::contains', 'geo::intersects', 'separe::locale', 'separe::visible', 'separe::path', 'separe::ancestors', 'separe::descendants', 'separe::now'])

/** A problem with an expression that parses: parameters and functions a computed field cannot use (and `*` in formulas). */
function exprProblem(n: Node, opts: { everything?: boolean } = {}): string | null {
  let problem: string | null = null
  walk(n, (x) => {
    if (problem) return
    if (x.t === 'param') problem = `$${x.name}: a computed field has no parameters`
    else if (x.t === 'call' && !FUNCTIONS.has(x.name)) problem = x.name === 'identity' ? 'identity() is not available: a computed value is the same for every reader' : `Unknown function ${x.name}()`
    else if (x.t === 'everything' && !opts.everything) problem = '"*" reads every document; a formula reads the document\'s own fields (use a rollup for related documents)'
  })
  return problem
}

/** Every node of a tree, depth first. */
function walk(n: unknown, fn: (n: Node) => void) {
  if (Array.isArray(n)) { for (const x of n) walk(x, fn); return }
  if (!n || typeof n !== 'object') return
  if (typeof (n as { t?: unknown }).t === 'string') fn(n as Node)
  for (const v of Object.values(n)) if (v && typeof v === 'object') walk(v, fn)
}

/**
 * The tree with every attribute `name` at the document's scope (`name`, `@.name`, not inside a filter, projection or
 * order, where `@` is another value) replaced by `swap(name)` when it returns a node. Never modifies the input (parsed
 * trees are cached).
 */
function substitute(n: Node, swap: (name: string) => Node | undefined): Node {
  const top = (x: Node): Node => {
    if (x.t === 'attr' && (x.base === null || x.base.t === 'this')) { const s = swap(x.name); if (s) return s }
    switch (x.t) {
      case 'attr': return x.base ? { ...x, base: top(x.base) } : x
      case 'array': return { ...x, items: x.items.map((it) => ({ ...it, e: top(it.e) })) }
      case 'filter': return { ...x, base: top(x.base) } // the condition reads the elements
      case 'element': return { ...x, base: top(x.base), index: top(x.index) }
      case 'slice': return { ...x, base: top(x.base), from: top(x.from), to: top(x.to) }
      case 'deref': case 'flat': return { ...x, base: top(x.base) }
      case 'project': return { ...x, base: top(x.base) }
      case 'order': case 'score': return { ...x, base: top(x.base) }
      case 'bin': case 'pair': return { ...x, l: top(x.l), r: top(x.r) }
      case 'not': case 'neg': return { ...x, e: top(x.e) }
      case 'call': return { ...x, args: x.args.map(top) }
      case 'tuple': return { ...x, items: x.items.map(top) }
      case 'object': return { ...x, entries: x.entries.map((e) => ('key' in e ? { ...e, e: top(e.e) } : 'spread' in e ? { spread: top(e.spread) } : { cond: top(e.cond), then: top(e.then) })) }
      default: return x
    }
  }
  return top(n)
}

/** The names a formula reads at the document's scope, with how often each is named. */
function topNames(n: Node): Map<string, number> {
  const out = new Map<string, number>()
  substitute(n, (name) => { out.set(name, (out.get(name) ?? 0) + 1); return undefined })
  return out
}

/** Does the tree call now()? */
function callsNow(n: Node): boolean {
  let found = false
  walk(n, (x) => { if (x.t === 'call' && x.name === 'now' && !x.args.length) found = true })
  return found
}

/**
 * 0.93: a copy of the tree with every `now()` as `separe::now()`, the current time in the project's time zone (the
 * evaluator reads it from EvalEnv.timeZone). Never modifies the input (parsed trees are cached).
 */
function zonedNow(n: Node): Node {
  const copy = structuredClone(n)
  walk(copy, (x) => { if (x.t === 'call' && x.name === 'now' && !x.args.length) (x as { name: string }).name = 'separe::now' })
  return copy
}

/**
 * 0.93: a copy of the tree evaluated `by` scopes deeper than it was written for: every `^` that reaches past the
 * expression's own scopes (`^` at its top level, `^.^` inside one filter …) gets `by` more levels, so it still reads
 * the same value. The scopes are the ones the evaluator opens (src/query/evaluate.ts): a filter's condition, a
 * projection, order terms and score arguments.
 */
function shiftParents(n: Node, by: number): Node {
  const copy = structuredClone(n)
  const go = (x: unknown, depth: number) => {
    if (Array.isArray(x)) { for (const y of x) go(y, depth); return }
    if (!x || typeof x !== 'object') return
    const node = x as Node
    if (node.t === 'parent') { if (node.n > depth) (node as { n: number }).n += by; return }
    if (node.t === 'filter') { go(node.base, depth); go(node.cond, depth + 1); return }
    if (node.t === 'project') { go(node.base, depth); go(node.obj, depth + 1); return }
    if (node.t === 'order') { go(node.base, depth); for (const t of node.terms) go(t.e, depth + 1); return }
    if (node.t === 'score') { go(node.base, depth); go(node.args, depth + 1); return }
    for (const v of Object.values(node)) if (v && typeof v === 'object') go(v, depth)
  }
  go(copy, 0)
  return copy
}

/**
 * Names an expression reads where `@` is not the value it is about: inside a filter, projection, order or score
 * (`tasks[myCount > 0]`), after a dereference (`author->postCount`) or through `^` (`^.overdue`). A computed field named
 * there is not computed (only the top level is inlined), so it would silently read as null.
 */
function scopedNames(n: Node): Set<string> {
  const out = new Set<string>()
  const go = (x: unknown, depth: number) => {
    if (Array.isArray(x)) { for (const y of x) go(y, depth); return }
    if (!x || typeof x !== 'object') return
    const node = x as Node
    if (node.t === 'attr') {
      if ((node.base === null || node.base.t === 'this') && depth > 0) out.add(node.name)
      else if (node.base && (node.base.t === 'deref' || node.base.t === 'parent')) out.add(node.name)
      if (node.base) go(node.base, depth)
      return
    }
    if (node.t === 'filter') { go(node.base, depth); go(node.cond, depth + 1); return }
    if (node.t === 'project') { go(node.base, depth); go(node.obj, depth + 1); return }
    if (node.t === 'order') { go(node.base, depth); for (const t of node.terms) go(t.e, depth + 1); return }
    if (node.t === 'score') { go(node.base, depth); go(node.args, depth + 1); return }
    for (const v of Object.values(node)) if (v && typeof v === 'object') go(v, depth)
  }
  go(n, 0)
  return out
}

/** Computed fields (rollups, formulas, inverse relations) of every document type, by name: where each one is. */
function computedNames(byName: Map<string, TypeDef>): Map<string, string[]> {
  const out = new Map<string, string[]>()
  for (const t of byName.values()) {
    if (t?.type !== 'document' || !Array.isArray(t.fields)) continue
    for (const f of t.fields) if (isObj(f) && isVirtualType(f.type)) { const l = out.get(f.name) ?? []; l.push(`${t.name}.${f.name}`); out.set(f.name, l) }
  }
  return out
}

/** The issue for computed fields named where they are not computed (scopedNames), or null. */
function scopeIssue(names: Iterable<string>, computed: Map<string, string[]>, at: string): Issue | null {
  const hits = [...names].filter((n) => computed.has(n))
  if (!hits.length) return null
  return { code: COMPUTED_CODES.scope, at, message: `${hits.map((n) => `"${n}" (computed: ${computed.get(n)!.join(', ')})`).join(', ')} is read inside a filter, a projection, after -> or through ^, where it is not computed and reads as null`,
    hint: 'Name a computed field only at the top level of a formula (its own document). For a value of related documents, add a rollup over a stored field' }
}

const POSTFIX_SAFE = new Set(['everything', 'this', 'parent', 'attr', 'param', 'lit', 'array', 'object', 'filter', 'element', 'slice', 'deref', 'project', 'flat', 'call'])

/** Binding powers of the infix operators (src/query/parser.ts). */
const BP: Record<string, number> = { '||': 3, '&&': 4, '==': 5, '!=': 5, '<': 5, '<=': 5, '>': 5, '>=': 5, in: 5, match: 5, '+': 7, '-': 7, '*': 8, '/': 8, '%': 8, '**': 9 }

/** An operand parsed at binding power `min`: in parentheses only when it would not parse back as the same tree. */
function operand(x: Node, min: number): string {
  const bare = x.t === 'bin' ? (BP[x.op] ?? 0) >= min : x.t === 'pair' ? min <= 2 : x.t === 'order' || x.t === 'score' ? min <= 1 : x.t !== 'tuple'
  return bare ? printGroq(x) : `(${printGroq(x)})`
}

/** GROQ-lite text of a tree, parenthesized only where precedence needs it (parses back to the same tree). */
export function printGroq(n: Node): string {
  const post = (x: Node) => (POSTFIX_SAFE.has(x.t) ? printGroq(x) : `(${printGroq(x)})`)
  switch (n.t) {
    case 'everything': return '*'
    case 'this': return '@'
    case 'parent': return Array.from({ length: n.n }, () => '^').join('.')
    case 'attr': {
      if (!IDENT.test(n.name)) throw new Error(`Cannot print the attribute "${n.name}"`)
      if (n.base === null) return n.name
      // `ref->name` parses as an attribute of the dereferenced value, so print it the same way.
      return n.base.t === 'deref' ? `${post(n.base.base)}->${n.name}` : `${post(n.base)}.${n.name}`
    }
    case 'param': return `$${n.name}`
    case 'lit': return n.v === null ? 'null' : JSON.stringify(n.v)
    case 'array': return `[${n.items.map((it) => (it.spread ? `...${operand(it.e, 3)}` : operand(it.e, 1))).join(', ')}]`
    case 'object': return `{${n.entries.map((e) => ('key' in e ? `${JSON.stringify(e.key)}: ${operand(e.e, 1)}` : 'spread' in e ? (e.spread.t === 'this' ? '...' : `...${operand(e.spread, 3)}`) : `${operand(e.cond, 3)} => ${operand(e.then, 2)}`)).join(', ')}}`
    case 'filter': return `${post(n.base)}[${printGroq(n.cond)}]`
    case 'element': return `${post(n.base)}[${printGroq(n.index)}]`
    case 'slice': return `${post(n.base)}[${printGroq(n.from)}${n.inclusive ? '..' : '...'}${printGroq(n.to)}]`
    case 'deref': return `${post(n.base)}->`
    case 'project': return `${post(n.base)}${printGroq(n.obj)}`
    case 'flat': return `${post(n.base)}[]`
    case 'bin': { const bp = BP[n.op] ?? 0; return n.op === '**' ? `${operand(n.l, bp + 1)} ** ${operand(n.r, bp)}` : `${operand(n.l, bp)} ${n.op} ${operand(n.r, bp + 1)}` }
    case 'not': return `!${post(n.e)}`
    case 'neg': return `-${post(n.e)}`
    case 'pair': return `${operand(n.l, 3)} => ${operand(n.r, 2)}`
    case 'call': return `${n.name}(${n.args.map((a) => operand(a, 1)).join(', ')})`
    case 'order': return `${operand(n.base, 1)} | order(${n.terms.map((t) => `${operand(t.e, 3)} ${t.desc ? 'desc' : 'asc'}`).join(', ')})`
    case 'score': return `${operand(n.base, 1)} | score(${n.args.map((a) => operand(a, 2)).join(', ')})`
    case 'tuple': return `(${n.items.map(printGroq).join(', ')})`
  }
}

// ------------------------------------------------------------------------------------------------ compiling

export interface Compiled {
  /** The GROQ-lite expression of the value, in a projection of the document (`@` is the document). */
  groq?: string
  returns?: ComputedReturns
  issues: Issue[]
  /**
   * 0.93, formulas: the expression as written (now() zoned), to evaluate where the computed fields it reads (`deps`)
   * are bound in `@` (bindFormula). Rollups and inverse relations need nothing bound: their body is `groq`.
   */
  body?: string
  /** 0.93, formulas: the computed fields (formulas, rollups, inverse relations) it reads, each once, in order. */
  deps?: string[]
}

/** A rollup compiled against its (expanded) type and the schema's types. */
function compileRollup(t: TypeDef, f: FieldDef, byName: Map<string, TypeDef>, computed: Map<string, string[]>): Compiled {
  const o = rollupOptions(f)
  const issues: Issue[] = []
  const shape = 'A rollup is { "type": "rollup", "options": { "relation": "<reference or inverse field>", "calc": "count" | …, "property"?: "<field of the related type>", "where"?: "<GROQ-lite condition>" } }'
  if (typeof o.relation !== 'string' || !o.relation) return { issues: [{ code: COMPUTED_CODES.relation, at: 'relation', message: 'A rollup needs relation: the reference field (or inverse relation) whose documents it reads', hint: relationHint(t) }] }
  if (typeof o.calc !== 'string' || !(ROLLUP_CALCS as readonly string[]).includes(o.calc)) {
    return { issues: [{ code: COMPUTED_CODES.calc, at: 'calc', message: `calc must be one of ${ROLLUP_CALCS.join(', ')}`, hint: shape }] }
  }
  const calc = o.calc as RollupCalc
  const info = CALC_INFO[calc]
  const rel = relationOf(t, o.relation)
  if (typeof rel === 'string') return { issues: [{ code: COMPUTED_CODES.relation, at: 'relation', message: rel, hint: relationHint(t) }] }
  const related = rel.types.map((x) => byName.get(x)).filter((x): x is TypeDef => !!x && x.type === 'document')
  // The property, on the related type(s).
  let value: string | null = null
  if (o.property !== undefined && o.property !== null && o.property !== '') {
    if (typeof o.property !== 'string') return { issues: [{ code: COMPUTED_CODES.property, at: 'property', message: 'property must be a field name of the related type', hint: propertyHint(related) }] }
    const prop = o.property
    let kind: ValueKind | undefined = BUILT_IN_KINDS[prop]
    let def: FieldDef | undefined
    if (!kind) {
      for (const r of related) { def = (r.fields ?? []).find((x) => isObj(x) && x.name === prop); if (def) break }
      if (!def) return { issues: [{ code: COMPUTED_CODES.property, at: 'property', message: `${rel.types.join(' / ') || 'The related type'} has no field "${prop}"`, hint: propertyHint(related) }] }
      kind = kindOfField(def)
      if (kind === 'computed') {
        return { issues: [{ code: COMPUTED_CODES.nested, at: 'property', message: `"${prop}" of ${rel.types.join(' / ')} is computed (${def.type}); a rollup cannot read a rollup, a formula or an inverse relation`, hint: `Roll up a stored field of the related type instead. ${propertyHint(related)}` }] }
      }
      if (def.localized) return { issues: [{ code: COMPUTED_CODES.invalid, at: 'property', message: `"${prop}" is localized; a rollup reads a value that is the same in every language`, hint: propertyHint(related) }] }
    }
    const ok = info.needs === 'none' || info.needs === 'any' || info.needs === kind
    if (!ok) {
      return { issues: [{ code: COMPUTED_CODES.calc, at: 'calc', message: `${calc} needs a ${info.needs} property; "${prop}" is ${article(kind)} ${kind} value`, hint: `${calcsFor(kind).join(', ')} fit a ${kind} property; for ${calc}, pick a ${info.needs} field: ${propertyHint(related, info.needs)}` }] }
    }
    value = valueExpr(def, prop)
    if (calc === 'show_original' && kind === 'list') value = `${value}[]`
  } else if (info.needs !== 'none') {
    return { issues: [{ code: COMPUTED_CODES.property, at: 'property', message: `${calc} needs property: the field of the related documents it calculates over`, hint: propertyHint(related, info.needs === 'any' ? undefined : info.needs) }] }
  }
  // where: a condition on the related document.
  let where = ''
  if (o.where !== undefined && o.where !== null && o.where !== '') {
    if (typeof o.where !== 'string') return { issues: [{ code: COMPUTED_CODES.where, at: 'where', message: 'where must be a GROQ-lite condition (a string)', hint: 'For example "status != \\"done\\"" (the related document is @, this one ^)' }] }
    if (o.where.length > WHERE_MAX) return { issues: [{ code: COMPUTED_CODES.where, at: 'where', message: `where is longer than ${WHERE_MAX} characters`, hint: 'Keep the condition short: a few comparisons of the related document\'s fields' }] }
    let ast: Node
    try { ast = parse(o.where) } catch (e) { return { issues: [{ code: COMPUTED_CODES.where, at: 'where', message: `where does not parse: ${(e as Error).message}`, hint: 'A GROQ-lite condition on the related document, for example status != "done" or due < now()' }] } }
    const p = exprProblem(ast, { everything: true })
    if (p) return { issues: [{ code: COMPUTED_CODES.where, at: 'where', message: `where: ${p}`, hint: 'A condition on the related document\'s own fields, without parameters' }] }
    // No rollup of a rollup through where: a computed field of the related type is not computed there.
    const relatedComputed = [...topNames(ast).keys()].filter((n) => related.some((r) => (r.fields ?? []).some((x) => isObj(x) && x.name === n && isVirtualType(x.type))))
    if (relatedComputed.length) return { issues: [{ code: COMPUTED_CODES.nested, at: 'where', message: `where reads ${relatedComputed.map((n) => `"${n}"`).join(', ')}, computed on ${rel.types.join(' / ')}; a rollup cannot read a rollup, a formula or an inverse relation`, hint: `Filter on stored fields of the related type. ${propertyHint(related)}` }] }
    const scoped = scopeIssue(scopedNames(ast), computed, 'where')
    if (scoped) return { issues: [scoped] }
    where = ` && (${callsNow(ast) ? printGroq(zonedNow(ast)) : o.where})`
  }
  for (const k of Object.keys(f.options ?? {})) if (!(ROLLUP_KEYS as readonly string[]).includes(k)) issues.push({ code: COMPUTED_CODES.invalid, at: k, message: `Unknown rollup option "${k}"`, hint: shape })
  const R = rel.list(`defined(_id) && _template != true${where}`)
  const v = value ?? '_id'
  const empty = `!defined(${v}) || ${v} == "" || ${v} == []`
  const pct = (cond: string) => `select(count(${R}) > 0 => round(count(${R}[${cond}]) * 100 / count(${R}), 1))`
  const expr = ((): string => {
    switch (calc) {
      case 'count': return `count(${R})`
      case 'count_values': return `count(${R}[!(${empty})])`
      case 'sum': return `math::sum(${R}[].${v})`
      case 'avg': return `math::avg(${R}[].${v})`
      case 'min': return `math::min(${R}[].${v})`
      case 'max': return `math::max(${R}[].${v})`
      case 'earliest': return `(${R}[defined(${v})] | order(${v} asc))[0].${v}`
      case 'latest': return `(${R}[defined(${v})] | order(${v} desc))[0].${v}`
      case 'percent_checked': return pct(`${v} == true`)
      case 'percent_empty': return pct(empty)
      case 'show_original': return `array::compact(${R}[].${v})[0...${SHOW_ORIGINAL_MAX}]`
    }
  })()
  try { parse(expr) } catch (e) { return { issues: [...issues, { code: COMPUTED_CODES.where, at: 'where', message: `The rollup does not compile: ${(e as Error).message}`, hint: 'Check where and property' }] } }
  if (expr.length + 2 > COMPILED_MAX) return { issues: [...issues, tooLarge(expr.length + 2)] }
  return { groq: `(${expr})`, returns: info.returns, issues }
}

const tooLarge = (size: number, via?: string): Issue => ({ code: COMPUTED_CODES.tooLarge, at: 'expression',
  message: via ? `The formula names "${via}", which is too large to compile` : `The compiled expression would be about ${size > 1e6 ? 'more than a million' : size.toLocaleString('en')} characters (at most ${COMPILED_MAX.toLocaleString('en')})`,
  hint: 'A formula holds the expressions of the formulas, rollups and inverse relations it reads (each once, however often it names them). Shorten those expressions, or read fewer of them in one formula' })

const article = (k: string) => (/^[aeiou]/.test(k) ? 'an' : 'a')
const calcsFor = (kind: ValueKind) => ROLLUP_CALCS.filter((c) => { const n = CALC_INFO[c].needs; return n === 'none' || n === 'any' || n === kind })
const relationHint = (t: TypeDef) => {
  const names = relationNames(t)
  return names.length ? `relation is one of: ${names.join(', ')} (reference fields and inverse relations of ${t.name})` : `Add a reference field to ${t.name}, or "inverse" on a reference field of another type that points here, then roll up its documents`
}
/** The stored fields of the related types (of one kind), for a hint. */
function propertyHint(related: TypeDef[], kind?: string): string {
  const fields = related.flatMap((r) => (r.fields ?? []).filter((f) => isObj(f) && !isVirtualType(f.type) && f.type !== 'message' && (!kind || kindOfField(f) === kind)).map((f) => f.name))
  const builtIns = Object.entries(BUILT_IN_KINDS).filter(([, k]) => !kind || k === kind).map(([n]) => n)
  const all = [...new Set([...fields, ...builtIns])]
  return all.length ? `Fields: ${all.slice(0, 30).join(', ')}` : 'The related type has no field of that kind'
}

/**
 * A formula compiled against its type. 0.93: the computed fields it names are bound once each (bindFormula), not
 * copied wherever they are named.
 */
function compileFormula(t: TypeDef, f: FieldDef, ctx: { compiled: (name: string, stack: string[]) => Compiled | null; stack: string[]; computed: Map<string, string[]> }): Compiled {
  const o = formulaOptions(f)
  const shape = 'A formula is { "type": "formula", "options": { "expression": "<GROQ-lite over this document>", "returns": "string" | "number" | "boolean" | "date" } }'
  const issues: Issue[] = []
  if (typeof o.returns !== 'string' || !(FORMULA_RETURNS as readonly string[]).includes(o.returns)) {
    issues.push({ code: COMPUTED_CODES.invalid, at: 'returns', message: `returns must be one of ${FORMULA_RETURNS.join(', ')}`, hint: shape })
  }
  if (typeof o.expression !== 'string' || !o.expression.trim()) return { issues: [{ code: COMPUTED_CODES.parse, at: 'expression', message: 'A formula needs expression: a GROQ-lite expression over the document\'s fields', hint: 'For example due < now() && status != "done", or coalesce(price, 0) * quantity' }, ...issues] }
  if (o.expression.length > EXPRESSION_MAX) return { issues: [{ code: COMPUTED_CODES.parse, at: 'expression', message: `expression is longer than ${EXPRESSION_MAX} characters`, hint: 'Split it into formulas that name each other' }, ...issues] }
  let ast: Node
  try { ast = parse(o.expression) } catch (e) { return { issues: [{ code: COMPUTED_CODES.parse, at: 'expression', message: `The expression does not parse: ${(e as Error).message}`, hint: 'GROQ-lite: fields by name, == != < > && || !, + - * /, count(), coalesce(), select(), now(), string::*, math::*' }, ...issues] } }
  const problem = exprProblem(ast)
  if (problem) return { issues: [{ code: COMPUTED_CODES.parse, at: 'expression', message: problem, hint: 'A formula reads the document\'s own fields, its rollups and other formulas, without parameters' }, ...issues] }
  const scoped = scopeIssue(scopedNames(ast), ctx.computed, 'expression')
  if (scoped) return { issues: [scoped, ...issues] }
  for (const k of Object.keys(f.options ?? {})) if (!(FORMULA_KEYS as readonly string[]).includes(k)) issues.push({ code: COMPUTED_CODES.invalid, at: k, message: `Unknown formula option "${k}"`, hint: shape })
  const fields = new Map((t.fields ?? []).filter(isObj).map((x) => [x.name, x]))
  const kinds = new Map<string, ValueKind | ComputedReturns>()
  const deps: string[] = []
  for (const name of topNames(ast).keys()) {
    if (BUILT_IN_KINDS[name]) { kinds.set(name, BUILT_IN_KINDS[name]); continue }
    if (name.startsWith('_')) continue // other system fields (_rev, _lang, _visibility …)
    const x = fields.get(name)
    if (!x) {
      issues.push({ code: COMPUTED_CODES.unknown, at: 'expression', message: `The expression names "${name}", which is not a field of ${t.name}`, hint: `Fields: ${[...fields.keys()].slice(0, 40).join(', ')}` })
      continue
    }
    if (x.type === 'inverse' && typeof x.groq === 'string') { deps.push(name); kinds.set(name, 'list'); continue }
    if (!isComputedType(x.type)) { kinds.set(name, kindOfField(x)); continue }
    if (ctx.stack.includes(name)) {
      issues.push({ code: COMPUTED_CODES.cycle, at: 'expression', message: `The formula depends on itself: ${[...ctx.stack, name].join(' → ')}`, hint: 'Formulas may name each other, but not in a circle; compute the shared part in one formula' })
      continue
    }
    const c = ctx.compiled(name, ctx.stack)
    if (c?.issues.some((i) => i.code === COMPUTED_CODES.cycle)) { issues.push(...c.issues.filter((i) => i.code === COMPUTED_CODES.cycle && !issues.some((j) => j.message === i.message))); continue }
    if (c?.issues.some((i) => i.code === COMPUTED_CODES.tooLarge)) { issues.push(tooLarge(0, name)); continue }
    if (!c?.groq) continue // reported on that field; the name reads as null
    deps.push(name)
    if (c.returns) kinds.set(name, c.returns)
  }
  if (issues.some((i) => i.code === COMPUTED_CODES.cycle || i.code === COMPUTED_CODES.unknown || i.code === COMPUTED_CODES.tooLarge)) return { issues }
  const inferred = inferType(ast, kinds)
  const returns = typeof o.returns === 'string' && (FORMULA_RETURNS as readonly string[]).includes(o.returns) ? o.returns as FormulaReturns : undefined
  if (returns && inferred && !compatible(inferred, returns)) {
    issues.push({ code: COMPUTED_CODES.returns, at: 'returns', message: `The expression gives ${article(inferred)} ${inferred}, but returns is "${returns}"`, hint: inferred === 'list'
      ? 'A list has no returns of its own: count(…) gives a number, array::join(…, ", ") a string, defined(…) a boolean'
      : `Set returns to "${inferred}", or change the expression (count() gives a number, a comparison a boolean)` })
  }
  if (!returns) return { issues }
  const zoned = callsNow(ast) ? zonedNow(ast) : null
  const body = zoned ? printGroq(zoned) : o.expression
  const depOf = (name: string): { body: string; deps: string[] } => {
    const x = fields.get(name)!
    if (x.type === 'inverse') return { body: x.groq as string, deps: [] }
    const c = ctx.compiled(name, ctx.stack)!
    return { body: c.body ?? c.groq!, deps: c.deps ?? [] }
  }
  let text: string
  try { text = deps.length ? bindFormula(f.name, zoned ?? ast, deps, depOf) : body } catch (e) { return { issues: [...issues, { code: COMPUTED_CODES.parse, at: 'expression', message: `The formula does not compile: ${(e as Error).message}`, hint: 'Simplify the expression' }] } }
  if (text.length + 2 > COMPILED_MAX) return { issues: [...issues, tooLarge(text.length + 2)] }
  try { parse(text) } catch (e) { return { issues: [...issues, { code: COMPUTED_CODES.parse, at: 'expression', message: `The formula does not compile: ${(e as Error).message}`, hint: 'Simplify the expression' }] } }
  return { groq: `(${text})`, returns, issues, body, deps }
}

/**
 * 0.93: a formula with the computed fields it reads bound once each, in GROQ-lite's own terms (no copies, so its size
 * grows with what it reads, not with how often it names it): layers of projections over the document, each spreading
 * the one before (`...`) and adding the fields whose own dependencies are bound already, then the formula over the
 * last one:
 *
 *   overdue = openTasks > 0 && due < now()
 *   (@{..., "openTasks": count(*[…])}{"overdue": openTasks > 0 && due < separe::now()}.overdue)
 *
 * The values are the same as with the expressions copied in: a projection keeps `@`'s attributes, each bound field is
 * its own expression over the same document, and every `^` that reaches out of an expression gets one more level
 * (shiftParents), because each layer is a projection evaluated where the formula is.
 */
function bindFormula(name: string, body: Node, deps: string[], depOf: (name: string) => { body: string; deps: string[] }): string {
  const layer = new Map<string, number>()
  const level = (n: string): number => {
    const known = layer.get(n)
    if (known !== undefined) return known
    const l = 1 + Math.max(0, ...depOf(n).deps.map(level)) // no cycles: compileFormula refused them
    layer.set(n, l)
    return l
  }
  for (const d of deps) level(d)
  const top = Math.max(...layer.values())
  let base: Node = { t: 'this' }
  for (let k = 1; k <= top; k++) {
    const entries: (Node & { t: 'object' })['entries'] = [{ spread: { t: 'this' } }]
    for (const [n, l] of layer) if (l === k) entries.push({ key: n, e: shiftParents(parse(depOf(n).body), 1) })
    base = { t: 'project', base, obj: { t: 'object', entries } }
  }
  return printGroq({ t: 'attr', name, base: { t: 'project', base, obj: { t: 'object', entries: [{ key: name, e: shiftParents(body, 1) }] } } })
}

const compatible = (inferred: ComputedReturns | ValueKind, returns: FormulaReturns) =>
  inferred === returns || (inferred === 'date' && returns === 'string') || (inferred === 'string' && returns === 'date')

const COMPARE = new Set(['==', '!=', '<', '<=', '>', '>=', '&&', '||', 'in', 'match'])
const NUMBER_FNS = new Set(['count', 'length', 'round', 'math::sum', 'math::avg', 'math::min', 'math::max', 'geo::distance'])
const STRING_FNS = new Set(['lower', 'upper', 'string', 'pt::text', 'array::join', 'separe::path'])
const BOOLEAN_FNS = new Set(['defined', 'references', 'string::startsWith', 'geo::contains', 'geo::intersects'])
const DATE_FNS = new Set(['now', 'separe::now', 'dateTime'])

/** The type an expression gives, where it can be told without data (null: it depends). */
function inferType(n: Node, kinds: Map<string, ValueKind | ComputedReturns>): ComputedReturns | null {
  const k = (x: Node): ComputedReturns | null => inferType(x, kinds)
  switch (n.t) {
    case 'lit': return typeof n.v === 'number' ? 'number' : typeof n.v === 'boolean' ? 'boolean' : typeof n.v === 'string' ? 'string' : null
    case 'not': return 'boolean'
    case 'neg': return 'number'
    case 'bin': {
      if (COMPARE.has(n.op)) return 'boolean'
      if (n.op === '+') { const l = k(n.l), r = k(n.r); return l === 'number' && r === 'number' ? 'number' : l === 'string' || r === 'string' ? 'string' : null }
      return 'number'
    }
    case 'call': {
      if (NUMBER_FNS.has(n.name)) return 'number'
      if (STRING_FNS.has(n.name)) return 'string'
      if (BOOLEAN_FNS.has(n.name)) return 'boolean'
      if (DATE_FNS.has(n.name)) return 'date'
      if (n.name === 'coalesce' || n.name === 'select') {
        const parts = n.args.map((a) => (a.t === 'pair' ? k(a.r) : k(a))).filter((x) => x !== null)
        const first = parts[0] ?? null
        return first && parts.every((p) => p === first || (n.name === 'coalesce' && p === null)) ? first : null
      }
      return null
    }
    case 'attr': {
      if (n.base !== null && n.base.t !== 'this') return null
      const kind = kinds.get(n.name)
      return kind === 'number' || kind === 'boolean' || kind === 'date' || kind === 'string' || kind === 'list' ? kind : kind === 'reference' || kind === 'object' ? null : null
    }
    default: return null
  }
}

/** Compile every computed field of one expanded type. */
function compileType(t: TypeDef, byName: Map<string, TypeDef>): Map<string, Compiled> {
  const out = new Map<string, Compiled>()
  const defs = new Map(computedFields(t).map((f) => [f.name, f]))
  const computed = computedNames(byName)
  const compiled = (name: string, stack: string[]): Compiled | null => {
    const done = out.get(name)
    if (done) return done
    const f = defs.get(name)
    if (!f || stack.includes(name)) return null
    const c = f.type === 'rollup' ? compileRollup(t, f, byName, computed) : compileFormula(t, f, { compiled, stack: [...stack, name], computed })
    out.set(name, c)
    return c
  }
  for (const name of defs.keys()) compiled(name, [])
  return out
}

/**
 * The expanded types with their computed fields compiled: each rollup and formula that compiles gets `readOnly`,
 * `returns` and `groq` (left without `groq` otherwise: it reads as null). Runs after the inverse relations are added.
 */
export function expandComputed(types: TypeDef[]): TypeDef[] {
  if (!types.some((t) => t?.type === 'document' && Array.isArray(t.fields) && t.fields.some((f) => isObj(f) && isComputedType(f.type)))) return types
  const byName = new Map(types.filter(isObj).map((t) => [t.name, t]))
  return types.map((t) => {
    if (t?.type !== 'document' || !Array.isArray(t.fields) || !t.fields.some((f) => isObj(f) && isComputedType(f.type))) return t
    let all: Map<string, Compiled>
    try { all = compileType(t, byName) } catch { return t }
    return { ...t, fields: t.fields.map((f) => {
      if (!isObj(f) || !isComputedType(f.type)) return f
      const c = all.get(f.name)
      const { groq: _g, returns: _r, ...rest } = f as FieldDef & { returns?: unknown }
      return { ...rest, readOnly: true, ...(c?.returns ? { returns: c.returns } : {}), ...(c?.groq ? { groq: c.groq } : {}) } as FieldDef
    }) }
  })
}

/** Every document type a reference anywhere in these types' fields can point to, and on from there (dereferences chain). */
function referenceClosure(start: Iterable<string>, byName: Map<string, TypeDef>): Set<string> {
  const seen = new Set<string>()
  const queue = [...start]
  const targets = (fields: unknown): string[] => {
    const out: string[] = []
    const go = (f: unknown) => {
      if (!isObj(f)) return
      const d = f as unknown as FieldDef
      if (Array.isArray(d.to)) for (const x of d.to) if (typeof x?.type === 'string') out.push(x.type)
      if (Array.isArray(d.fields)) d.fields.forEach(go)
      if (Array.isArray(d.of)) d.of.forEach(go)
    }
    if (Array.isArray(fields)) fields.forEach(go)
    return out
  }
  while (queue.length) {
    const name = queue.pop()!
    const t = byName.get(name)
    if (!t) continue
    for (const x of [...targets(t.fields), ...((t.fields ?? []).flatMap((f) => (isObj(f) && f.type !== 'inverse' && byName.get(f.type)?.type === 'object' ? targets(byName.get(f.type)!.fields) : [])))]) {
      if (!seen.has(x)) { seen.add(x); queue.push(x) }
    }
  }
  return seen
}

/**
 * TES-482 (N2): the document types each computed field of an (expanded) type can read, from what it compiles to: a
 * rollup reads its relation's types (and, with `->` or `*` in `where`, more); a formula reads what the fields it names
 * read, the source type of an inverse relation it names, and every type a dereference could reach. null: it cannot be
 * told (treat it as reading anything). The public schema leaves out every computed field that reads a private type.
 */
export function computedReads(t: TypeDef, byName: Map<string, TypeDef>): Map<string, Set<string> | null> {
  const out = new Map<string, Set<string> | null>()
  const fields = new Map((t.fields ?? []).filter(isObj).map((f) => [f.name, f]))
  const visit = (name: string, stack: Set<string>): Set<string> | null => {
    if (out.has(name)) return out.get(name)!
    const f = fields.get(name)
    if (!f) return new Set()
    if (f.type === 'inverse') return isObj(f.from) && typeof f.from.type === 'string' ? new Set([f.from.type]) : null
    if (!isComputedType(f.type)) return new Set()
    if (stack.has(name)) return null
    stack.add(name)
    let reads: Set<string> | null = new Set()
    const add = (s: Set<string> | null) => { if (reads && s) for (const x of s) reads.add(x); else reads = null }
    try {
      if (f.type === 'rollup') {
        const o = rollupOptions(f)
        const rel = typeof o.relation === 'string' ? relationOf(t, o.relation) : 'none'
        if (typeof rel === 'string') reads = null
        else {
          add(new Set(rel.types))
          if (typeof o.where === 'string' && o.where) {
            let ast: Node | null = null
            try { ast = parse(o.where) } catch { reads = null }
            if (ast) {
              let deref = false, everything = false
              walk(ast, (x) => { if (x.t === 'deref') deref = true; if (x.t === 'everything') everything = true })
              if (everything) reads = null
              else if (deref) add(referenceClosure(rel.types, byName))
            }
          }
        }
      } else {
        const o = formulaOptions(f)
        let ast: Node | null = null
        try { ast = typeof o.expression === 'string' ? parse(o.expression) : null } catch { /* reads nothing it can name */ }
        if (!ast) reads = null
        else {
          let deref = false, everything = false
          walk(ast, (x) => { if (x.t === 'deref') deref = true; if (x.t === 'everything') everything = true })
          if (everything) reads = null
          if (deref) add(referenceClosure([t.name], byName))
          for (const n of topNames(ast).keys()) add(visit(n, stack))
        }
      }
    } finally { stack.delete(name) }
    out.set(name, reads)
    return reads
  }
  for (const f of computedFields(t)) visit(f.name, new Set())
  return out
}

const TOP_LEVEL = /^types\[(\d+)\]\.fields\[(\d+)\]$/

/**
 * Meta-validation of the computed fields of a schema. `types` as written (for paths), `expanded` with the inverse
 * relations (relations may be inverse fields). Each issue has a stable code and a hint.
 */
export function checkComputed(types: TypeDef[], expanded: TypeDef[]): MetaIssue[] {
  const issues: MetaIssue[] = []
  const byName = new Map(expanded.filter(isObj).map((t) => [t.name, t]))
  types.forEach((t, i) => {
    if (!isObj(t) || !Array.isArray(t.fields) || !t.fields.some((f) => isObj(f) && isComputedType(f.type))) return
    const shown = byName.get(t.name) ?? t
    let compiled: Map<string, Compiled> | null = null
    if (t.type === 'document') { try { compiled = compileType(shown, byName) } catch (e) { issues.push({ path: `types[${i}]`, message: `The computed fields could not be checked: ${(e as Error).message}`, code: COMPUTED_CODES.invalid }) } }
    t.fields.forEach((f, j) => {
      if (!isObj(f) || !isComputedType(f.type)) return
      const p = `types[${i}].fields[${j}]`
      const fail = (code: string, message: string, hint: string, at?: string) => issues.push({ path: at ? `${p}.options.${at}` : p, message, code, hint })
      if (t.type !== 'document') return fail(COMPUTED_CODES.invalid, `A ${f.type} belongs to a document type (an object type has no document to compute it for)`, 'Move the field to the document type')
      if (f.localized) fail(COMPUTED_CODES.invalid, `A ${f.type} cannot be localized (its value is computed)`, 'Remove localized')
      if (f.validation !== undefined || f.initialValue !== undefined) fail(COMPUTED_CODES.invalid, `A ${f.type} has no validation or initialValue (nothing is stored)`, 'Remove validation and initialValue')
      for (const issue of compiled?.get(f.name)?.issues ?? []) fail(issue.code, issue.message, issue.hint, issue.at)
    })
  })
  return issues
}

/** `rollup` and `formula` on a nested field or an array member (called for every field definition by src/schema/meta.ts). */
export function checkComputedPlace(f: { type?: unknown }, path: string, member: boolean): MetaIssue[] {
  if (!isComputedType(f.type) || (!member && TOP_LEVEL.test(path))) return []
  return [{ path: `${path}.type`, message: `A ${String(f.type)} is a top-level field of a document type (not a field inside an object or an array member)`, code: COMPUTED_CODES.invalid, hint: 'Move it to the document type\'s fields' }]
}
