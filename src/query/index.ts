import { parse, type Node } from './parser.ts'
import { env } from '../config.ts'
import { evaluate, type DatasetView, type EvalEnv } from './evaluate.ts'

import { QueryError } from './lexer.ts'
import { projectScoped, typeTag, untypedTag } from '../cache/tags.ts'
export { QueryError }
export { parse } from './parser.ts'
export type { DatasetView, Doc } from './evaluate.ts'

/** Build a DatasetView from a plain list of documents (used by tests and perspectives). */
export { viewFromDocs, filterView, perspectiveViews } from './views.ts'

interface PreparedQuery {
  ast: Node
  /** The result depends on the clock: now(), or separe::visible() without an explicit date. */
  timeDependent: boolean
  /** TES-021: the result depends on who runs it ($identity or identity()); the result cache keys it by principal. */
  usesIdentity: boolean
}

// TES-195: parse() caches the trees by query text; what prepareQuery derives is kept with the cached tree.
const PREPARED = new WeakMap<Node, PreparedQuery>()
/** The longest query text a caller may send. */
export const MAX_QUERY_LENGTH = 10_000

/**
 * `maxLength`: TES-482 (N2) the server's own queries (the rows of a database view) may be longer than a caller's,
 * since they carry the compiled expressions of the computed columns, filters and sorts; the evaluation budget still
 * bounds what they cost.
 */
export function prepareQuery(query: string, maxLength = MAX_QUERY_LENGTH): PreparedQuery {
  if (query.length > maxLength) throw new QueryError(`Query is longer than ${maxLength.toLocaleString('en-US')} characters`)
  const ast = parse(query)
  let p = PREPARED.get(ast)
  if (!p) { p = { ast, timeDependent: usesClock(ast), usesIdentity: usesIdentity(ast) }; PREPARED.set(ast, p) }
  return p
}

function usesClock(n: unknown): boolean {
  if (Array.isArray(n)) return n.some(usesClock)
  if (!n || typeof n !== 'object') return false
  const node = n as { t?: string; name?: string; args?: unknown[] }
  if (node.t === 'call' && (node.name === 'now' || node.name === 'separe::now' || (node.name === 'separe::visible' && (node.args?.length ?? 0) < 2))) return true
  for (const v of Object.values(node)) if (v && typeof v === 'object' && usesClock(v)) return true
  return false
}

function usesIdentity(n: unknown): boolean {
  if (Array.isArray(n)) return n.some(usesIdentity)
  if (!n || typeof n !== 'object') return false
  const node = n as { t?: string; name?: string }
  if ((node.t === 'param' || node.t === 'call') && node.name === 'identity') return true
  for (const v of Object.values(node)) if (v && typeof v === 'object' && usesIdentity(v)) return true
  return false
}

export type { DeltaContext } from './delta.ts'

export function runQuery(
  query: string,
  data: DatasetView,
  params: Record<string, unknown> = {},
  opts: { defaultLocale?: string; fallbacks?: Record<string, string[]>; urlOf?: EvalEnv['urlOf']; budget?: number; identity?: string | null; userProfile?: EvalEnv['userProfile']; maxLength?: number; timeZone?: string | null } = {},
): unknown {
  const { ast } = prepareQuery(query, opts.maxLength)
  const limit = opts.budget ?? queryBudget()
  const result = evaluate(ast, { data, params, now: new Date().toISOString(), timeZone: opts.timeZone, defaultLocale: opts.defaultLocale, fallbacks: opts.fallbacks, urlOf: opts.urlOf, budget: limit > 0 ? { left: limit, limit } : undefined, identity: opts.identity, userProfile: opts.userProfile })
  if (limit > 0) assertResultSize(result, maxResultBytes())
  return result
}

/** WS-S (TES-216): largest serialized result a query may produce (SEPARE_QUERY_MAX_RESULT_MB, default 256). */
export function maxResultBytes(): number {
  return env.positive('SEPARE_QUERY_MAX_RESULT_MB') * 1024 * 1024
}

/**
 * Results share document objects (`*{"all": *}` is N references to the same N documents), so evaluation can be cheap
 * while the JSON response is N² documents. Estimate the serialized size with an early exit before serializing.
 */
export function assertResultSize(result: unknown, max: number): void {
  let bytes = 0
  const stack: unknown[] = [result]
  while (stack.length) {
    const v = stack.pop()
    if (typeof v === 'string') bytes += v.length + 2
    else if (Array.isArray(v)) { bytes += 2 + 8 * v.length; for (let i = 0; i < v.length; i++) stack.push(v[i]) }
    else if (v && typeof v === 'object') { for (const k in v as Record<string, unknown>) { bytes += k.length + 4; stack.push((v as Record<string, unknown>)[k]) } }
    else bytes += 5
    if (bytes > max) throw new QueryError(`Query result is too large (more than ${Math.round(max / 1048576)} MB). Add a slice like [0...100] or project fewer fields.`, -1, 'query_too_expensive')
  }
}

/**
 * WS-S (TES-216): evaluation steps a single query may use (SEPARE_QUERY_BUDGET, default 20 million; 0 = unlimited).
 * A step is one expression evaluation or one element scanned or produced. Typical page queries use a few thousand;
 * the default stops cross products such as *{"all": *} on large datasets before they exhaust CPU or memory.
 */
export function queryBudget(): number {
  const v = env.num('SEPARE_QUERY_BUDGET') // 0 = no budget
  return v >= 0 ? v : env.num('SEPARE_QUERY_BUDGET', {})
}

export { evaluateIn } from './evaluate.ts'

/**
 * Type hints of a query for cache tags. `types` are the types that restrict a subquery (`*[...]`): `_type == "x"`,
 * `_type in [...]`, or a parameter that `params` resolves, as a top-level conjunct of its filter (used as tags, so a
 * change to any of them purges). A `_type` test elsewhere, such as an array filter in a projection
 * (`sections[_type == "hero"]`, an object type), names no document type and is not a tag. `typed` is true only when every subquery (`*[...]`) is restricted by type and nothing is dereferenced
 * (`->`): only then can a change to a document of another type not affect the result. A filter is restricted by type
 * when one of its top-level `&&` conjuncts compares `_type` with a string, a parameter that `params` resolves, or a list
 * of them, or when it is an `||` of filters that all are. A `_type` test under `!`, beside an untyped `||` branch or
 * against a parameter missing from `params` does not count. Otherwise the result must also carry
 * `separe:<projectId>:untyped`, which every change purges (e.g. `*[_id == "home"][0]{ sections[_type == "hero"] }`,
 * `*[_type == "post"]{ author->name }`, `*[_type == "post" || featured]`). TES-607: `sdk/next/fetch.js` (`inferTypes`,
 * `isTypedQuery`) implements the same rule; test/cache-tags.test.ts keeps the two in step.
 */
export function typeHints(query: string, params?: Record<string, unknown> | null): { types: string[]; typed: boolean } {
  const types = new Set<string>()
  // Blank out string literals and comments (same length) so brackets, stars, arrows and operators inside them are ignored.
  const code = blankLiterals(query)
  let subqueries = 0
  let typed = !code.includes('->')
  for (let i = 0; i < code.length; i++) {
    if (code[i] !== '*') continue
    let j = i + 1
    while (j < code.length && /\s/.test(code[j])) j++
    if (code[j] !== '[') {
      // `*` without a filter reads every document, unless it is a multiplication (an operand before it).
      let k = i - 1
      while (k >= 0 && /\s/.test(code[k])) k--
      if (k < 0 || '(,:[=|{!&'.includes(code[k])) typed = false
      continue
    }
    let depth = 0, end = j
    for (; end < code.length; end++) { if (code[end] === '[') depth++; else if (code[end] === ']' && --depth === 0) break }
    subqueries++
    const restricted = typesOfFilter(code, query, j + 1, end, params ?? undefined)
    if (restricted) for (const t of restricted) types.add(t)
    else typed = false
  }
  return hinted(types, typed && subqueries > 0)
}

/**
 * At most this many type tags (TES-607): a CDN header keeps 66 keys and Next.js 128 tags, and a dropped type tag would
 * leave the entry stale. A query naming more types (`_type in $types` with a long list) is tagged untyped instead.
 */
export const MAX_TYPE_TAGS = 32
const hinted = (types: Set<string>, typed: boolean) => (types.size > MAX_TYPE_TAGS ? { types: [], typed: false } : { types: [...types], typed })

/** The query with the contents of string literals and `//` comments replaced by spaces (same length and positions). */
function blankLiterals(query: string): string {
  let out = ''
  for (let i = 0; i < query.length;) {
    const c = query[i]
    if (c === '"' || c === "'") {
      let j = i + 1
      while (j < query.length && query[j] !== c) j += query[j] === '\\' ? 2 : 1
      if (j >= query.length) { out += c + ' '.repeat(query.length - i - 1); break }
      out += c + ' '.repeat(j - i - 1) + c
      i = j + 1
    } else if (c === '/' && query[i + 1] === '/') {
      let j = i
      while (j < query.length && query[j] !== '\n') j++
      out += ' '.repeat(j - i)
      i = j
    } else { out += c; i++ }
  }
  return out
}

/** `code[s, e)` split at `op` outside brackets, as [start, end) ranges. */
function splitTop(code: string, s: number, e: number, op: string): [number, number][] {
  const parts: [number, number][] = []
  let depth = 0, from = s
  for (let i = s; i < e; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') depth--
    else if (depth === 0 && code.startsWith(op, i)) { parts.push([from, i]); from = i + op.length; i += op.length - 1 }
  }
  parts.push([from, e])
  return parts
}

/** True when the bracket at `s` closes at `e - 1`, so `code[s, e)` is one bracketed group. */
function wraps(code: string, s: number, e: number): boolean {
  let depth = 0
  for (let i = s; i < e; i++) {
    const c = code[i]
    if (c === '(' || c === '[' || c === '{') depth++
    else if ((c === ')' || c === ']' || c === '}') && --depth === 0) return i === e - 1
  }
  return false
}

function trim(code: string, s: number, e: number): [number, number] {
  while (s < e && /\s/.test(code[s])) s++
  while (e > s && /\s/.test(code[e - 1])) e--
  return [s, e]
}

/** The types a filter restricts documents to, or null when it does not restrict them by type (see typeHints). */
function typesOfFilter(code: string, query: string, s0: number, e0: number, params: Record<string, unknown> | undefined): string[] | null {
  const [s, e] = trim(code, s0, e0)
  if (s >= e) return null
  const anyOf = splitTop(code, s, e, '||')
  if (anyOf.length > 1) {
    const out: string[] = []
    for (const [a, b] of anyOf) {
      const t = typesOfFilter(code, query, a, b, params)
      if (!t) return null
      out.push(...t)
    }
    return out
  }
  const allOf = splitTop(code, s, e, '&&')
  if (allOf.length > 1) {
    // One restricting conjunct bounds the result; the union of all of them is a safe superset.
    let out: string[] | null = null
    for (const [a, b] of allOf) {
      const t = typesOfFilter(code, query, a, b, params)
      if (t) (out ??= []).push(...t)
    }
    return out
  }
  if (code[s] === '(' && wraps(code, s, e)) return typesOfFilter(code, query, s + 1, e - 1, params)
  const text = code.slice(s, e)
  const left = /^(?:@\s*\.\s*)?_type(?:\s*==|\s+in\b)/.exec(text)
  if (left) return typesOfOperand(code, query, s + left[0].length, e, params, !left[0].endsWith('=='))
  const right = /==\s*(?:@\s*\.\s*)?_type$/.exec(text)
  if (right) return typesOfOperand(code, query, s, s + right.index, params, false)
  return null
}

/** The types a `_type` comparison operand names: a string, a parameter that `params` resolves, or (for `in`) a list of them. */
function typesOfOperand(code: string, query: string, s0: number, e0: number, params: Record<string, unknown> | undefined, list: boolean): string[] | null {
  const [s, e] = trim(code, s0, e0)
  const raw = query.slice(s, e)
  const str = /^"([^"\\]*)"$|^'([^'\\]*)'$/.exec(raw)
  if (str) return list ? null : [(str[1] ?? str[2])!]
  const param = /^\$(\w+)$/.exec(raw)
  if (param) {
    const v = params && Object.hasOwn(params, param[1]) ? params[param[1]] : undefined
    if (!list) return typeof v === 'string' ? [v] : null
    return Array.isArray(v) && v.every((x) => typeof x === 'string') ? (v as string[]) : null
  }
  if (!list || code[s] !== '[' || !wraps(code, s, e)) return null
  const out: string[] = []
  for (const [a, b] of splitTop(code, s + 1, e - 1, ',')) {
    if (!code.slice(a, b).trim()) continue
    const t = typesOfOperand(code, query, a, b, params, false)
    if (!t) return null
    out.push(...t)
  }
  return out
}

/** Cache tags for revalidation, in the project's namespace (src/cache/tags.ts): type hints from the query and its
 *  params (`separe:<projectId>:type:<type>`), `separe:<projectId>:untyped` when the result may depend on documents of
 *  any type (see typeHints), and the ids found in the result (`separe:<projectId>:doc:<id>`). */
export function cacheTagsFor(projectId: string, query: string, result: unknown, params?: Record<string, unknown> | null): string[] {
  const tags = new Set<string>()
  const hints = typeHints(query, params)
  for (const t of hints.types) tags.add(typeTag(projectId, t))
  if (!hints.typed) tags.add(untypedTag(projectId))
  const walk = (v: unknown, depth: number) => {
    if (depth > 3 || tags.size > 64) return
    if (Array.isArray(v)) for (const x of v) walk(x, depth + 1)
    else if (v && typeof v === 'object') {
      const id = (v as Record<string, unknown>)._id
      if (typeof id === 'string') tags.add(projectScoped(projectId, `doc:${id}`))
    }
  }
  walk(result, 0)
  return [...tags]
}
