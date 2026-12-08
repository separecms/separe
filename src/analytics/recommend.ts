// TES-358: recommendations for one GROQ query, computed from its numbers (latency, size, cache, errors, callers) and
// from the shape of the query itself (parsed with the GROQ-lite parser). Each one says what was found, why it costs
// something and a concrete fix, usually with a rewritten example. Used by the query detail report (HTTP, MCP, Studio).
import { parse, type Node } from '../query/parser.ts'

export type RecommendationLevel = 'critical' | 'warning' | 'info'
export interface Recommendation {
  /** Stable code, e.g. `no_projection`, `low_cache_hit_ratio`. */
  code: string
  level: RecommendationLevel
  title: string
  /** What the data or the query shape shows. */
  detail: string
  /** What to change. */
  fix: string
  /** A rewritten query or snippet that applies the fix, when one can be given. */
  example?: string
}

export interface RecommendInput {
  /** The query as last sent (valid GROQ-lite unless it fails to parse). */
  sample: string
  count: number
  errors: number
  p50: number | null
  p95: number | null
  maxMs?: number | null
  avgBytes: number
  cacheHits: number
  cacheMisses: number
  uncached: number
  /** Share of runs by anonymous callers (websites), 0–1; null when unknown. */
  anonymousShare: number | null
  /** The project's slow query threshold (p95, ms). */
  slowQueryMs: number
  /** The most frequent error code and its hint, if the query fails. */
  topError?: { code: string; message?: string | null; hint?: string | null } | null
}

const KB = 1024
const ORDER: Record<RecommendationLevel, number> = { critical: 0, warning: 1, info: 2 }
const pct = (v: number) => `${Math.round(v * 1000) / 10}%`
const ms = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10} s` : `${Math.round(v * 10) / 10} ms`)
const kb = (v: number) => (v >= 1024 * 1024 ? `${Math.round(v / 1024 / 102.4) / 10} MB` : `${Math.round(v / 102.4) / 10} KB`)

/** Recommendations for one query, most severe first. */
export function recommend(q: RecommendInput): Recommendation[] {
  const out: Recommendation[] = []
  let ast: Node | null = null
  try { ast = parse(q.sample) } catch (e) {
    out.push({ code: 'parse_error', level: 'critical', title: 'The query does not parse',
      detail: `GROQ-lite rejects it: ${(e as Error).message}. Every run fails with 400 query_parse_error.`,
      fix: 'Fix the syntax where the message points (an unclosed bracket or brace, a missing comma or quote). Run it in the Query playground until it returns a result, then update the caller.',
      example: '*[_type == "post" && slug.current == $slug][0]{title, "author": author->name}' })
  }
  const shape = ast ? shapeOf(ast) : null
  const typeName = shape?.typeName ?? 'post'

  // ------------------------------------------------------------------------------------------ errors
  const errorRate = q.count ? q.errors / q.count : 0
  // A handful of failures in thousands of runs (a server restart, a short outage) is noise, not advice.
  if (q.errors > 0 && (errorRate >= 0.005 || q.count < 200) && !(out[0]?.code === 'parse_error' && errorRate > 0.99)) {
    const e = q.topError
    out.push({ code: 'failing_runs', level: errorRate >= 0.25 ? 'critical' : errorRate >= 0.01 ? 'warning' : 'info',
      title: errorRate >= 0.99 ? 'Every run fails' : `${pct(errorRate)} of runs fail`,
      detail: `${q.errors} of ${q.count} runs returned an error${e ? `, most often ${e.code}${e.message ? ` (“${e.message.slice(0, 160)}”)` : ''}` : ''}.`,
      fix: e?.hint ? `${e.hint}.`.replace(/\.\.$/, '.') : 'Open the failing runs in the request log to see the error of each; 400 is a query or parameter problem, 403 a token without access to a type or dataset, 422 a query over the evaluation budget.' })
  }

  // ------------------------------------------------------------------------------------------ query shape
  if (shape) {
    if (shape.list && !shape.projected && shape.documents) {
      out.push({ code: 'no_projection', level: q.avgBytes >= 32 * KB ? 'warning' : 'info', title: 'Returns whole documents',
        detail: `The query has no projection, so every field of every matching document is sent${q.avgBytes ? ` (${kb(q.avgBytes)} per run on average)` : ''}, including fields the page never shows.`,
        fix: 'Add a projection with only the fields the caller uses. Smaller results are faster to serialize, cache and send.',
        example: `${shape.flat}{_id, title, "slug": slug.current}` })
    } else if (!shape.list && !shape.projected && shape.documents) {
      out.push({ code: 'no_projection', level: q.avgBytes >= 32 * KB ? 'warning' : 'info', title: 'Returns a whole document',
        detail: `The query returns the complete document${q.avgBytes ? ` (${kb(q.avgBytes)} per run on average)` : ''}.`,
        fix: 'Project only the fields the caller uses.', example: `${shape.flat}{_id, title, "slug": slug.current}` })
    }
    if (shape.documents && !shape.typed) {
      out.push({ code: 'no_type_filter', level: 'info', title: 'The filter does not start with a document type',
        detail: 'Without `_type == "…"` (or an `_id` condition) the filter is tested against every document of the dataset, drafts and assets included.',
        fix: 'Start the filter with the type you are looking for; the server narrows to that type before testing the rest.',
        example: `*[_type == "${typeName}" && …]` })
    }
    if (shape.list && shape.documents && !shape.bounded) {
      out.push({ code: 'unbounded_list', level: q.avgBytes >= 64 * KB || (q.p95 ?? 0) >= q.slowQueryMs ? 'warning' : 'info', title: 'No limit on the number of results',
        detail: 'The list has no slice, so it grows with the content: fine for 20 documents, slow and large for 2,000.',
        fix: 'Slice the result to what the page shows and paginate the rest (`[0...20]`, then `[20...40]` or a filter on the last value seen).',
        example: shape.flatSliced })
    }
    if (shape.derefInList && (!shape.bounded || (shape.sliceSize ?? 0) > 50)) {
      out.push({ code: 'deref_in_list', level: (q.p95 ?? 0) >= q.slowQueryMs ? 'warning' : 'info', title: 'Dereferences inside a long list',
        detail: 'Every `->` looks up another document for each item of the list, so the cost grows with the list length times the references.',
        fix: 'Slice the list first, and project only the fields you need from the referenced document (`author->name` instead of `author->`).',
        example: `*[_type == "${typeName}"][0...20]{title, "author": author->name}` })
    }
    if (shape.subqueryInList) {
      out.push({ code: 'subquery_per_item', level: (q.p95 ?? 0) >= q.slowQueryMs ? 'warning' : 'info', title: 'A query inside the projection runs for every result',
        detail: 'A `*[…]` inside the projection of a list is evaluated once per document of the outer list.',
        fix: 'Slice the outer list and the inner query, filter the inner query by `_type` first, or fetch the related documents in a second query by their ids.',
        example: `*[_type == "${typeName}"][0...10]{title, "related": *[_type == "${typeName}" && references(^._id)][0...3]{title}}` })
    }
    if (shape.literals) {
      out.push({ code: 'literal_values', level: 'info', title: 'Values are written into the query text',
        detail: 'Filters compare against literal strings or numbers. Every value makes a different query text, which is harder to read in logs and risky when the value comes from user input.',
        fix: 'Pass values as parameters (`$slug`) and send them in `params`. The query text stays the same and user input can never change the query.',
        example: shape.flatParams })
    }
  }

  // ------------------------------------------------------------------------------------------ measured
  if (q.p95 !== null && q.p95 >= q.slowQueryMs && q.count >= 3) {
    out.push({ code: 'slow', level: q.p95 >= q.slowQueryMs * 5 ? 'critical' : 'warning', title: `Slow: p95 ${ms(q.p95)}`,
      detail: `One run in twenty takes ${ms(q.p95)} or longer, above the project's slow query threshold of ${ms(q.slowQueryMs)}.`,
      fix: 'Apply the shape fixes above (type filter first, slice, smaller projection, fewer `->` inside lists), then cache the response on the website (Next.js revalidate, a CDN s-maxage).' })
  }
  if (q.p50 && q.p95 && q.count >= 20 && q.p95 >= q.p50 * 4 && q.p95 >= 20) {
    const lookups = q.cacheHits + q.cacheMisses
    const mixed = lookups > 0 && q.cacheHits / lookups > 0.2 && q.cacheMisses / lookups > 0.05
    out.push({ code: 'latency_spread', level: 'info', title: `p95 is ${Math.round(q.p95 / q.p50)}× the median`,
      detail: `Most runs take about ${ms(q.p50)}, but one in twenty takes ${ms(q.p95)} or more.${mixed ? ' The fast runs are cache hits and the slow ones misses: the cost is in evaluating the query.' : ' Some parameter values or moments are much more expensive than others.'}`,
      fix: mixed ? 'Make the uncached evaluation cheaper (see the shape fixes) or keep it cached longer: fewer writes to the dataset, stable parameters, a website cache in front.'
        : 'Open the slowest runs in the request log and compare their parameters and times (a large list for one value, a burst of writes invalidating the cache).' })
  }
  if (q.avgBytes >= 100 * KB) {
    out.push({ code: 'large_response', level: q.avgBytes >= 512 * KB ? 'critical' : 'warning', title: `Large responses: ${kb(q.avgBytes)} on average`,
      detail: 'Large results cost time to evaluate, serialize and send, and fill the query cache.',
      fix: 'Project fewer fields (Portable Text bodies and image metadata are the usual suspects), slice lists, and load details on the page that needs them.' })
  }
  const lookups = q.cacheHits + q.cacheMisses
  if (lookups >= 50 && q.cacheHits / lookups < 0.5 && (q.anonymousShare ?? 0) >= 0.5) {
    out.push({ code: 'low_cache_hit_ratio', level: q.cacheHits / lookups < 0.2 ? 'warning' : 'info', title: `Public read with a low cache hit ratio (${pct(q.cacheHits / lookups)})`,
      detail: `Most runs come from websites without a token, yet only ${pct(q.cacheHits / lookups)} were answered from the query cache.`,
      fix: 'Every content write clears the dataset\'s cache and queries using now() expire within seconds. Pass changing values as stable $params, round time values, and cache the response on the website (ETag / 304, Next.js revalidate).' })
  }
  if (q.uncached > 0 && q.uncached >= q.count * 0.9 && q.count >= 20) {
    out.push({ code: 'cache_bypassed', level: 'info', title: 'The query cache is off for these runs',
      detail: `${q.uncached} runs bypassed the query cache, so every run evaluates the query.`,
      fix: 'Turn the query cache on for the project (settings.cache.query) unless the data must be fresh to the millisecond.' })
  }
  return out.sort((a, b) => ORDER[a.level] - ORDER[b.level])
}

// ------------------------------------------------------------------------------------------------ shape
interface Shape {
  /** The result is a list of documents (not one document or a value). */
  list: boolean
  /** It reads documents (`*[…]`). */
  documents: boolean
  projected: boolean
  bounded: boolean
  sliceSize: number | null
  /** The root filter constrains `_type` or `_id`. */
  typed: boolean
  typeName: string | null
  derefInList: boolean
  subqueryInList: boolean
  literals: boolean
  /** The query on one line (for examples). */
  flat: string
  /** The query with literals in filters replaced by parameters (for the literal_values example). */
  flatParams: string
  /** The query with `[0...20]` before its projection (for the unbounded_list example). */
  flatSliced: string
}

/** What the outermost expression returns and how. */
function shapeOf(ast: Node): Shape {
  let n: Node = ast
  let projected = false, bounded = false, single = false, sliceSize: number | null = null
  let projection: Node | null = null
  let root: Node | null = null
  // Walk the chain of postfix operations from the outside in: …{projection}[slice] | order() …
  for (let guard = 0; guard < 64; guard++) {
    if (n.t === 'project') { projected = true; projection ??= n.obj; n = n.base; continue }
    if (n.t === 'slice') { bounded = true; sliceSize = sizeOf(n); n = n.base; continue }
    if (n.t === 'element') { bounded = true; single = true; n = n.base; continue }
    if (n.t === 'order' || n.t === 'score') { n = n.base; continue }
    if (n.t === 'attr' && n.base) { projected = true; n = n.base; continue } // `.doc` after a projection
    if (n.t === 'filter' || n.t === 'flat') {
      if (n.base.t === 'everything') { root = n; break }
      n = n.base; continue
    }
    if (n.t === 'deref') { single = true; n = n.base; continue }
    break
  }
  const documents = !!root || n.t === 'everything'
  const cond = root?.t === 'filter' ? root.cond : null
  const typed = cond ? constrains(cond) : false
  return {
    list: documents && !single, documents, projected, bounded, sliceSize, typed, typeName: cond ? typeOf(cond) : null,
    derefInList: !!projection && !single && contains(projection, 'deref'),
    subqueryInList: !!projection && !single && containsSubquery(projection),
    literals: cond ? hasLiterals(cond) : false,
    ...examples(ast),
  }
}

function sizeOf(n: Node & { t: 'slice' }): number | null {
  const v = (x: Node) => (x.t === 'lit' && typeof x.v === 'number' ? x.v : null)
  const a = v(n.from), b = v(n.to)
  return a !== null && b !== null ? b - a + (n.inclusive ? 1 : 0) : null
}

/** `_type == "x"`, `_type in [...]`, `_id == …`, `_id in …`, joined with && anywhere at the top of the filter. */
function constrains(c: Node): boolean {
  if (c.t === 'bin' && c.op === '&&') return constrains(c.l) || constrains(c.r)
  if (c.t === 'bin' && (c.op === '==' || c.op === 'in')) return isAttr(c.l, '_type') || isAttr(c.l, '_id') || isAttr(c.r, '_type') || isAttr(c.r, '_id')
  if (c.t === 'call' && c.name === 'references') return true
  return false
}
function typeOf(c: Node): string | null {
  if (c.t === 'bin' && c.op === '&&') return typeOf(c.l) ?? typeOf(c.r)
  if (c.t === 'bin' && c.op === '==' && isAttr(c.l, '_type') && c.r.t === 'lit' && typeof c.r.v === 'string') return c.r.v
  return null
}
const isAttr = (n: Node, name: string) => n.t === 'attr' && n.base === null && n.name === name

/** Literal strings or numbers compared in the filter, other than document types. */
function hasLiterals(c: Node): boolean {
  if (c.t === 'bin' && (c.op === '&&' || c.op === '||')) return hasLiterals(c.l) || hasLiterals(c.r)
  if (c.t === 'not') return hasLiterals(c.e)
  if (c.t === 'bin' && ['==', '!=', '<', '<=', '>', '>=', 'match'].includes(c.op)) {
    if (isAttr(c.l, '_type') || isAttr(c.r, '_type')) return false
    return (c.r.t === 'lit' && (typeof c.r.v === 'string' || typeof c.r.v === 'number')) || (c.l.t === 'lit' && (typeof c.l.v === 'string' || typeof c.l.v === 'number'))
  }
  return false
}

function children(n: Node): Node[] {
  const out: Node[] = []
  for (const v of Object.values(n)) {
    if (Array.isArray(v)) {
      for (const x of v) {
        if (x && typeof x === 'object') {
          if ('t' in x) out.push(x as Node)
          else for (const y of Object.values(x)) if (y && typeof y === 'object' && 't' in (y as object)) out.push(y as Node)
        }
      }
    } else if (v && typeof v === 'object' && 't' in v) out.push(v as Node)
  }
  return out
}
function contains(n: Node, t: Node['t']): boolean { return n.t === t || children(n).some((c) => contains(c, t)) }
function containsSubquery(n: Node): boolean {
  if ((n.t === 'filter' || n.t === 'flat') && n.base.t === 'everything') return true
  // count(*[…]) is a subquery too; it still runs once per item.
  return children(n).some(containsSubquery)
}

// ------------------------------------------------------------------------------------------------ examples
/** The sample on one line, and with literal filter values turned into $params. */
function examples(ast: Node): { flat: string; flatParams: string; flatSliced: string } {
  const names = new Set<string>()
  const param = (base: string) => { let n = base || 'value', i = 2; while (names.has(n)) n = `${base}${i++}`; names.add(n); return n }
  const sliced = (n: Node): Node => (n.t === 'project' ? { ...n, base: sliced(n.base) } : { t: 'slice', base: n, from: { t: 'lit', v: 0 }, to: { t: 'lit', v: 20 }, inclusive: false })
  return { flat: print(ast, false, param), flatParams: print(ast, true, param), flatSliced: print(sliced(ast), false, param) }
}

/** A compact printer for examples (not the formatter: it prints the AST, so it can substitute literals). */
function print(n: Node, params: boolean, param: (base: string) => string, inFilter = false): string {
  const p = (x: Node, f = inFilter) => print(x, params, param, f)
  switch (n.t) {
    case 'everything': return '*'
    case 'this': return '@'
    case 'parent': return Array(n.n).fill('^').join('.')
    case 'attr': return n.base ? `${p(n.base)}${n.base.t === 'deref' ? '' : '.'}${n.name}` : n.name
    case 'param': return `$${n.name}`
    case 'lit': return JSON.stringify(n.v)
    case 'array': return `[${n.items.map((i) => (i.spread ? '...' : '') + p(i.e)).join(', ')}]`
    case 'object': return `{${n.entries.map((e) => ('key' in e ? (e.e.t === 'attr' && !e.e.base && e.e.name === e.key ? e.key : `${JSON.stringify(e.key)}: ${p(e.e)}`) : 'spread' in e ? `...${e.spread.t === 'this' ? '' : p(e.spread)}` : `${p(e.cond)} => ${p(e.then)}`)).join(', ')}}`
    case 'filter': return `${p(n.base)}[${p(n.cond, true)}]`
    case 'element': return `${p(n.base)}[${p(n.index, false)}]`
    case 'slice': return `${p(n.base)}[${p(n.from, false)}${n.inclusive ? '..' : '...'}${p(n.to, false)}]`
    case 'deref': return `${p(n.base)}->`
    case 'project': return `${p(n.base)}${p(n.obj)}`
    case 'flat': return `${p(n.base)}[]`
    case 'bin': {
      let r = p(n.r)
      if (params && inFilter && ['==', '!=', '<', '<=', '>', '>=', 'match'].includes(n.op) && n.r.t === 'lit' && (typeof n.r.v === 'string' || typeof n.r.v === 'number') && !isAttr(n.l, '_type')) {
        r = `$${param(n.l.t === 'attr' ? (n.l.base?.t === 'attr' && n.l.name === 'current' ? n.l.base.name : n.l.name).replace(/^_/, '') : 'value')}`
      }
      // Parentheses where the parser would otherwise group differently.
      const l = n.l.t === 'bin' && BP[n.l.op] < BP[n.op] ? `(${p(n.l)})` : p(n.l)
      if (n.r.t === 'bin' && BP[n.r.op] <= BP[n.op]) r = `(${r})`
      return `${l} ${n.op} ${r}`
    }
    case 'not': return `!${wrap(n.e, p(n.e))}`
    case 'neg': return `-${p(n.e)}`
    case 'pair': return `${p(n.l)} => ${p(n.r)}`
    case 'call': return `${n.name}(${n.args.map((a) => p(a)).join(', ')})`
    case 'order': return `${p(n.base)} | order(${n.terms.map((t) => p(t.e) + (t.desc ? ' desc' : '')).join(', ')})`
    case 'score': return `${p(n.base)} | score(${n.args.map((a) => p(a)).join(', ')})`
    case 'tuple': return `(${n.items.map((a) => p(a)).join(', ')})`
  }
}
const wrap = (n: Node, s: string) => (n.t === 'bin' ? `(${s})` : s)
/** Binding powers of the parser's infix operators (src/query/parser.ts). */
const BP: Record<string, number> = { '||': 3, '&&': 4, '==': 5, '!=': 5, '<': 5, '<=': 5, '>': 5, '>=': 5, in: 5, match: 5, '+': 7, '-': 7, '*': 8, '/': 8, '%': 8, '**': 9 }
