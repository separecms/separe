// GROQ-lite parser (Pratt). Produces a small AST evaluated by evaluate.ts.
import { tokenize, QueryError, type Token } from './lexer.ts'

export type Node =
  | { t: 'everything' }
  | { t: 'this' }
  | { t: 'parent'; n: number }
  | { t: 'attr'; base: Node | null; name: string }
  | { t: 'param'; name: string }
  | { t: 'lit'; v: unknown }
  | { t: 'array'; items: ArrayItem[] }
  | { t: 'object'; entries: ObjEntry[] }
  | { t: 'filter'; base: Node; cond: Node }
  | { t: 'element'; base: Node; index: Node }
  | { t: 'slice'; base: Node; from: Node; to: Node; inclusive: boolean }
  | { t: 'deref'; base: Node }
  | { t: 'project'; base: Node; obj: Node & { t: 'object' } }
  | { t: 'flat'; base: Node }
  | { t: 'bin'; op: string; l: Node; r: Node }
  | { t: 'not'; e: Node }
  | { t: 'neg'; e: Node }
  | { t: 'pair'; l: Node; r: Node }
  | { t: 'call'; name: string; args: Node[] }
  | { t: 'order'; base: Node; terms: { e: Node; desc: boolean }[] }
  /** TES-021: `| score(pred, boost(pred, n), ...)` adds `_score` to every element. */
  | { t: 'score'; base: Node; args: Node[] }
  /** TES-021: `(a, b)`: only valid as a delta:: selector. */
  | { t: 'tuple'; items: Node[] }

type ArrayItem = { spread: boolean; e: Node }
/** `cond => { ... }` (TES-021): a conditional projection, spread when `cond` is true. */
type ObjEntry = { key: string; e: Node } | { spread: Node } | { cond: Node; then: Node }

// Binding powers for infix operators.
const INFIX: Record<string, number> = {
  '|': 1,
  '=>': 2,
  '||': 3,
  '&&': 4,
  '==': 5, '!=': 5, '<': 5, '<=': 5, '>': 5, '>=': 5, in: 5, match: 5,
  '+': 7, '-': 7,
  '*': 8, '/': 8, '%': 8,
  '**': 9,
}
const POSTFIX_BP = 11
/**
 * WS-S (TES-216): the deepest tree a query may parse to. expr() bounds nesting (64), but a chain of postfix operators
 * (`a.b.c…`, `x[0][0]…`, `p{}{}…`) nests the tree a level per operator without nesting expr(); unbounded, evaluating
 * the tree (and every other walk of it) overflowed the stack at about 2,000 levels. Real queries are a few dozen levels
 * deep; the limit leaves room for long generated chains (`a || b || c …`), which nest the same way.
 */
const MAX_TREE_DEPTH = 1024

class Parser {
  toks: Token[]
  i = 0
  constructor(src: string) {
    this.toks = tokenize(src)
  }
  peek(o = 0): Token { return this.toks[this.i + o] }
  next(): Token { return this.toks[this.i++] }
  is(v: string, o = 0): boolean {
    const t = this.peek(o)
    return (t.kind === 'punct' || t.kind === 'ident') && t.value === v
  }
  expect(v: string): Token {
    const t = this.next()
    if (t.value !== v || (t.kind !== 'punct' && t.kind !== 'ident')) {
      throw new QueryError(`Expected "${v}" but found "${t.value || 'end of query'}"`, t.pos)
    }
    return t
  }

  parse(): Node {
    const e = this.expr(0)
    const t = this.peek()
    if (t.kind !== 'eof') throw new QueryError(`Unexpected "${t.value}"`, t.pos)
    return e
  }

  #depth = 0
  expr(minBp: number): Node {
    // WS-S (TES-216): bounded nesting, so a crafted query cannot exhaust the stack.
    if (++this.#depth > 64) throw new QueryError('Query is nested too deeply (max 64 levels)', this.peek().pos, 'query_too_deep')
    try { return this.#expr(minBp) } finally { this.#depth-- }
  }

  #expr(minBp: number): Node {
    let left = this.prefix()
    for (;;) {
      const t = this.peek()
      // postfix operators bind tightest
      if (t.kind === 'punct' && (t.value === '.' || t.value === '[' || t.value === '->' || t.value === '{')) {
        if (POSTFIX_BP < minBp) break
        left = this.postfix(left)
        continue
      }
      const op = t.kind === 'punct' || (t.kind === 'ident' && (t.value === 'in' || t.value === 'match')) ? t.value : null
      if (op === null || !(op in INFIX)) break
      const bp = INFIX[op]
      if (bp < minBp) break
      this.next()
      if (op === '|') {
        left = this.pipe(left)
        continue
      }
      // "**" is right associative, everything else left
      const r = this.expr(op === '**' || op === '=>' ? bp : bp + 1)
      if (op === '=>') left = { t: 'pair', l: left, r }
      else left = { t: 'bin', op, l: left, r }
    }
    return left
  }

  pipe(base: Node): Node {
    const name = this.next()
    if (name.kind !== 'ident') throw new QueryError('Expected function after "|"', name.pos)
    if (name.value === 'score') return this.score(base)
    if (name.value !== 'order') throw new QueryError(`Unsupported pipe function "${name.value}" (supported: order(), score())`, name.pos)
    this.expect('(')
    const terms: { e: Node; desc: boolean }[] = []
    while (!this.is(')')) {
      const e = this.expr(3)
      let desc = false
      if (this.is('desc')) { this.next(); desc = true }
      else if (this.is('asc')) this.next()
      terms.push({ e, desc })
      if (!this.is(',')) break
      this.next()
    }
    this.expect(')')
    return { t: 'order', base, terms }
  }

  /** TES-021: `| score(...)`: scoring expressions, separated by commas (pipes inside need parentheses). */
  score(base: Node): Node {
    this.expect('(')
    const args: Node[] = []
    while (!this.is(')')) {
      args.push(this.expr(2))
      if (!this.is(',')) break
      this.next()
    }
    this.expect(')')
    if (!args.length) throw new QueryError('score() needs at least one scoring expression, e.g. score(title match $q)', this.peek().pos)
    return { t: 'score', base, args }
  }

  postfix(left: Node): Node {
    const t = this.next()
    if (t.value === '.') {
      const id = this.next()
      if (id.kind !== 'ident') throw new QueryError('Expected attribute name after "."', id.pos)
      return { t: 'attr', base: left, name: id.value }
    }
    if (t.value === '->') {
      const d: Node = { t: 'deref', base: left }
      // allow "ref->name" (attribute directly after arrow)
      if (this.peek().kind === 'ident' && !INFIX[this.peek().value]) {
        return { t: 'attr', base: d, name: this.next().value }
      }
      return d
    }
    if (t.value === '{') {
      this.i--
      const obj = this.object()
      return { t: 'project', base: left, obj }
    }
    // "["
    if (this.is(']')) { this.next(); return { t: 'flat', base: left } }
    const e = this.expr(0)
    if (this.is('..') || this.is('...')) {
      const inclusive = this.next().value === '..'
      const to = this.expr(0)
      this.expect(']')
      return { t: 'slice', base: left, from: e, to, inclusive }
    }
    this.expect(']')
    if (isNumeric(e)) return { t: 'element', base: left, index: e }
    return { t: 'filter', base: left, cond: e }
  }

  object(): Node & { t: 'object' } {
    this.expect('{')
    const entries: ObjEntry[] = []
    while (!this.is('}')) {
      if (this.is('...')) {
        this.next()
        // "..." alone means spread "@"; "...expr" spreads expr
        const spread = this.is(',') || this.is('}') ? ({ t: 'this' } as Node) : this.expr(3)
        entries.push({ spread })
      } else if (this.peek().kind === 'str' && this.peek(1).value === ':') {
        const key = this.next().value
        this.next()
        entries.push({ key, e: this.expr(1) }) // bp 1 admits `| order()` inside projections
      } else {
        const e = this.expr(1)
        // TES-021: `cond => { ... }` merges the object into the projection when cond is true.
        if (e.t === 'pair') { entries.push({ cond: e.l, then: e.r }); if (!this.is(',')) break; this.next(); continue }
        const key = inferKey(e)
        if (!key) throw new QueryError('Projection entry needs an explicit "key": expression', this.peek().pos)
        entries.push({ key, e })
      }
      if (!this.is(',')) break
      this.next()
    }
    this.expect('}')
    return { t: 'object', entries }
  }

  prefix(): Node {
    const t = this.next()
    switch (t.kind) {
      case 'num': return { t: 'lit', v: t.num }
      case 'str': return { t: 'lit', v: t.value }
      case 'param': return { t: 'param', name: t.value }
      case 'ident': {
        if (t.value === 'true') return { t: 'lit', v: true }
        if (t.value === 'false') return { t: 'lit', v: false }
        if (t.value === 'null') return { t: 'lit', v: null }
        if (this.is('(')) {
          this.next()
          const args: Node[] = []
          while (!this.is(')')) {
            args.push(this.expr(1))
            if (!this.is(',')) break
            this.next()
          }
          this.expect(')')
          return { t: 'call', name: t.value.replace(/^global::/, ''), args }
        }
        return { t: 'attr', base: null, name: t.value }
      }
      case 'punct': {
        switch (t.value) {
          case '*': return { t: 'everything' }
          case '@': return { t: 'this' }
          case '^': {
            let n = 1
            while (this.is('.') && this.is('^', 1)) { this.next(); this.next(); n++ }
            return { t: 'parent', n }
          }
          case '(': {
            const e = this.expr(0)
            if (this.is(',')) { // TES-021: tuple, the selector form of delta::changedAny((a, b))
              const items = [e]
              while (this.is(',')) { this.next(); items.push(this.expr(0)) }
              this.expect(')')
              return { t: 'tuple', items }
            }
            this.expect(')')
            return e
          }
          case '!': return { t: 'not', e: this.expr(10) }
          case '-': return { t: 'neg', e: this.expr(10) }
          case '+': return this.expr(10)
          case '[': {
            const items: ArrayItem[] = []
            while (!this.is(']')) {
              if (this.is('...')) { this.next(); items.push({ spread: true, e: this.expr(3) }) }
              else items.push({ spread: false, e: this.expr(1) })
              if (!this.is(',')) break
              this.next()
            }
            this.expect(']')
            return { t: 'array', items }
          }
          case '{': {
            this.i--
            return this.object()
          }
        }
      }
    }
    throw new QueryError(`Unexpected "${t.value || 'end of query'}"`, t.pos)
  }
}

function isNumeric(e: Node): boolean {
  return (e.t === 'lit' && typeof e.v === 'number') || (e.t === 'neg' && e.e.t === 'lit' && typeof e.e.v === 'number')
}

// GROQ infers projection keys from the leftmost attribute ("author->{name}" -> "author").
function inferKey(e: Node): string | null {
  switch (e.t) {
    case 'attr': return e.name
    case 'deref': case 'project': case 'flat': case 'element': case 'filter': case 'slice': case 'order': case 'score':
      return inferKey(e.base)
    default: return null
  }
}

/** Fail with `query_too_deep` when the tree is deeper than MAX_TREE_DEPTH. Iterative: the tree may be too deep to recurse into. */
function assertDepth(root: Node): void {
  const stack: [unknown, number][] = [[root, 0]]
  while (stack.length) {
    const [v, depth] = stack.pop()!
    if (!v || typeof v !== 'object') continue
    // Nodes count; the arrays and entry objects that hold them do not.
    const d = typeof (v as { t?: unknown }).t === 'string' ? depth + 1 : depth
    if (d > MAX_TREE_DEPTH) throw new QueryError(`Query is nested too deeply (max ${MAX_TREE_DEPTH} levels, counting each . [] -> and {} of a chain)`, -1, 'query_too_deep')
    for (const child of Array.isArray(v) ? v : Object.values(v)) if (child && typeof child === 'object') stack.push([child, d])
  }
}

// TES-195: parsed queries are cached (LRU of 500 by query text, as specified in ARCHITECTURE §6.2). The one parse
// cache: prepareQuery (./index.ts) keys what it derives by the cached tree. Callers never change a tree they get.
const cache = new Map<string, Node>()

export function parse(src: string): Node {
  const hit = cache.get(src)
  if (hit) { cache.delete(src); cache.set(src, hit); return hit }
  const ast = new Parser(src).parse()
  assertDepth(ast)
  cache.set(src, ast)
  if (cache.size > 500) cache.delete(cache.keys().next().value as string)
  return ast
}
