// TES-021: delta-GROQ for webhook filters and projections: before(), after(), delta::operation(),
// delta::changedAny(selector), delta::changedOnly(selector). A selector is a path: `title`, `slug.current`,
// `authors[].name`, `authors[role == "editor"].name`, `body[0]`, or a tuple of paths `(title, slug)`.
import type { Node } from './parser.ts'
import { QueryError } from './lexer.ts'
import { isObj } from '../lib/json.ts'

export interface DeltaContext {
  before: Record<string, unknown> | null
  after: Record<string, unknown> | null
  operation: 'create' | 'update' | 'delete'
}

type Step = { k: 'key'; name: string } | { k: 'each' } | { k: 'filter'; cond: Node } | { k: 'index'; i: number }
type EvalIn = (node: Node, value: unknown) => unknown

const IGNORED = ['_rev', '_updatedAt'] // changes of these never count (as in Sanity)

function selectorItems(n: Node): Node[] { return n.t === 'tuple' ? n.items : [n] }

function steps(n: Node): Step[] {
  switch (n.t) {
    case 'this': return []
    case 'attr': return [...(n.base ? steps(n.base) : []), { k: 'key', name: n.name }]
    case 'flat': return [...steps(n.base), { k: 'each' }]
    case 'filter': return [...steps(n.base), { k: 'filter', cond: n.cond }]
    case 'element':
      if (n.index.t === 'lit' && typeof n.index.v === 'number') return [...steps(n.base), { k: 'index', i: n.index.v }]
  }
  throw new QueryError('A delta:: selector is a path such as title, slug.current, items[].name or (title, slug)')
}

/** delta::changedAny(sel): true when any selected value differs between before() and after(). */
export function changedAny(sel: Node, d: DeltaContext, evalIn: EvalIn): boolean {
  return selectorItems(sel).some((n) => {
    steps(n) // validates the selector shape
    return !same(evalIn(n, d.before), evalIn(n, d.after))
  })
}

/** delta::changedOnly(sel): true when something changed and every change is inside the selected values. */
export function changedOnly(sel: Node, d: DeltaContext, evalIn: EvalIn): boolean {
  const paths = selectorItems(sel).map(steps)
  const strip = (doc: Record<string, unknown> | null) => {
    if (!doc) return null
    const copy = structuredClone(doc)
    for (const k of IGNORED) delete copy[k]
    return copy
  }
  const b = strip(d.before), a = strip(d.after)
  if (same(b, a)) return false // nothing changed
  if (!b || !a) return false // created or deleted: the whole document changed
  for (const p of paths) { mask(b, p, evalIn); mask(a, p, evalIn) }
  return same(b, a)
}

const MASK = '\u0000separe:masked'
function mask(v: unknown, path: Step[], evalIn: EvalIn): void {
  if (!path.length) return
  const [step, ...rest] = path
  if (step.k === 'key') {
    if (!isObj(v) || !(step.name in v)) { if (isObj(v) && !rest.length) v[step.name] = MASK; return }
    if (!rest.length) v[step.name] = MASK
    else mask(v[step.name], rest, evalIn)
    return
  }
  if (!Array.isArray(v)) return
  const at = (i: number) => {
    if (!rest.length) v[i] = MASK
    else mask(v[i], rest, evalIn)
  }
  if (step.k === 'index') { const i = step.i < 0 ? v.length + step.i : step.i; if (i >= 0 && i < v.length) at(i); return }
  for (let i = 0; i < v.length; i++) if (step.k === 'each' || evalIn(step.cond, v[i]) === true) at(i)
}

function same(a: unknown, b: unknown): boolean {
  if (a === b) return true
  if (a === null || b === null || typeof a !== 'object' || typeof b !== 'object') return false
  return stable(a) === stable(b)
}
function stable(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(stable).join(',')}]`
  if (isObj(v)) return `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${stable(v[k])}`).join(',')}}`
  return JSON.stringify(v) ?? 'null'
}
