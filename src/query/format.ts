// TES-358: GROQ-lite formatting for people: a pretty printer (indented projections and filters), a tolerant
// highlighter (never throws, keeps every character) and a one-line preview that keeps what identifies a query (the
// type filter and the start of the projection). Pure and dependency-free: the Studio imports it through the
// `@separecms/groq-format` alias (admin/vite.config.ts), the server for analytics reports and MCP.
//
// Formatting only changes whitespace between tokens and drops comments, so a formatted query means the same as the
// original (test/query-format.test.ts parses both and compares the trees). It also accepts fingerprint texts, where
// literals are `?` placeholders that the parser would reject.

export type GroqTokenKind =
  | 'keyword' | 'function' | 'string' | 'type' | 'number' | 'param' | 'operator' | 'punct' | 'field' | 'everything'
  | 'placeholder' | 'comment' | 'space' | 'ellipsis' | 'invalid'

export interface GroqSpan { kind: GroqTokenKind; text: string }

type Kind = 'num' | 'str' | 'ident' | 'param' | 'punct' | 'placeholder' | 'comment' | 'ws' | 'ellipsis' | 'invalid'
interface Tok { kind: Kind; text: string; start: number }

// The lexer's punctuation (src/query/lexer.ts), longest first.
const PUNCT = ['...', '..', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '**',
  '*', '@', '^', '[', ']', '{', '}', '(', ')', ',', ':', '.', '|', '<', '>', '!', '+', '-', '/', '%', '=']
const WORD_OPS = new Set(['in', 'match'])
const KEYWORDS = new Set(['in', 'match', 'asc', 'desc', 'true', 'false', 'null'])
const OPEN: Record<string, string> = { '[': ']', '{': '}', '(': ')' }
const isDigit = (c: string | undefined) => !!c && c >= '0' && c <= '9'
const isWord = (c: string | undefined) => !!c && /[A-Za-z0-9_]/.test(c)

/** Tokens with their raw text; whitespace and comments are tokens too, so the texts concatenate to the input. Never throws. */
function scan(src: string): Tok[] {
  const out: Tok[] = []
  const n = src.length
  let i = 0
  while (i < n) {
    const c = src[i]
    const start = i
    const push = (kind: Kind) => out.push({ kind, text: src.slice(start, i), start })
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r') { while (i < n && /[ \n\t\r]/.test(src[i])) i++; push('ws'); continue }
    if (c === '/' && src[i + 1] === '/') { while (i < n && src[i] !== '\n') i++; push('comment'); continue }
    if (isDigit(c)) {
      while (isDigit(src[i])) i++
      if (src[i] === '.' && isDigit(src[i + 1])) { i++; while (isDigit(src[i])) i++ }
      if (src[i] === 'e' || src[i] === 'E') { i++; if (src[i] === '+' || src[i] === '-') i++; while (isDigit(src[i])) i++ }
      push('num'); continue
    }
    if (c === '"' || c === "'") {
      i++
      while (i < n && src[i] !== c) i += src[i] === '\\' ? 2 : 1
      if (i >= n) { i = n; push('invalid'); continue } // unterminated: the rest of the text
      i++
      push('str'); continue
    }
    if (c === '$') {
      i++
      while (isWord(src[i])) i++
      push(i === start + 1 ? 'invalid' : 'param'); continue
    }
    if (/[A-Za-z_]/.test(c)) {
      while (isWord(src[i])) i++
      if (src[i] === ':' && src[i + 1] === ':') { i += 2; while (isWord(src[i])) i++ }
      push('ident'); continue
    }
    if (c === '?') { i++; push('placeholder'); continue }
    if (c === '…') { i++; push('ellipsis'); continue }
    const p = PUNCT.find((x) => src.startsWith(x, i))
    if (p) { i += p.length; push('punct'); continue }
    i++
    push('invalid')
  }
  return out
}

const code = (src: string) => scan(src).filter((t) => t.kind !== 'ws' && t.kind !== 'comment')

// ------------------------------------------------------------------------------------------------ highlighting
/** Spans for syntax highlighting; their texts concatenate to `src` exactly. */
export function highlightGroq(src: string): GroqSpan[] {
  const toks = scan(src)
  const out: GroqSpan[] = []
  const sig = toks.map((t, i) => (t.kind === 'ws' || t.kind === 'comment' ? -1 : i)).filter((i) => i >= 0)
  const pos = new Map(sig.map((ti, k) => [ti, k]))
  const at = (k: number) => (k >= 0 && k < sig.length ? toks[sig[k]] : undefined)
  let typeList = false
  for (let i = 0; i < toks.length; i++) {
    const t = toks[i]
    const k = pos.get(i) ?? -1
    const prev = at(k - 1), prev2 = at(k - 2), next = at(k + 1)
    let kind: GroqTokenKind
    switch (t.kind) {
      case 'ws': kind = 'space'; break
      case 'comment': kind = 'comment'; break
      case 'num': kind = 'number'; break
      case 'param': kind = 'param'; break
      case 'placeholder': kind = 'placeholder'; break
      case 'ellipsis': kind = 'ellipsis'; break
      case 'invalid': kind = 'invalid'; break
      case 'str': {
        const isType = typeList || (prev?.text === '==' || prev?.text === '!=') && prev2?.text === '_type'
        kind = isType ? 'type' : 'string'
        break
      }
      case 'ident':
        if (t.text === 'in' && prev?.text === '_type' && next?.text === '[') typeList = true
        kind = KEYWORDS.has(t.text) ? 'keyword' : t.text.includes('::') || next?.text === '(' ? 'function' : 'field'
        break
      default: // punct
        if (typeList && t.text === ']') typeList = false
        kind = t.text === '*' && operandStart(prev) ? 'everything' : /^[[\]{}(),:.]$/.test(t.text) ? 'punct' : 'operator'
    }
    out.push({ kind, text: t.text })
  }
  return out
}

/** True when a token after `prev` starts an operand (so `*` means "every document", not multiplication). */
function operandStart(prev: Tok | undefined): boolean {
  if (!prev) return true
  if (prev.kind === 'punct') return !/^[\])}*@^]$/.test(prev.text)
  return prev.kind === 'ident' && WORD_OPS.has(prev.text)
}

// ------------------------------------------------------------------------------------------------ tree
type Item = Tok | Group
interface Group { open: Tok; items: Item[]; close: Tok | null }
const isGroup = (x: Item): x is Group => (x as Group).open !== undefined

function tree(toks: Tok[]): Item[] {
  const root: Item[] = []
  const stack: { g: Group | null; items: Item[] }[] = [{ g: null, items: root }]
  for (const t of toks) {
    const top = stack[stack.length - 1]
    if (t.kind === 'punct' && OPEN[t.text]) {
      const g: Group = { open: t, items: [], close: null }
      top.items.push(g)
      stack.push({ g, items: g.items })
    } else if (t.kind === 'punct' && (t.text === ']' || t.text === '}' || t.text === ')') && top.g && OPEN[top.g.open.text] === t.text) {
      top.g.close = t
      stack.pop()
    } else top.items.push(t)
  }
  return root
}

const first = (x: Item): Tok => (isGroup(x) ? x.open : x)

// ------------------------------------------------------------------------------------------------ spacing
/** Tokens after which `(`, `[` and `{` attach: `count(`, `*[`, `posts[0]`, `]{`. */
const operandEnd = (t: Tok) => t.kind === 'str' || t.kind === 'num' || t.kind === 'param' || t.kind === 'placeholder'
  || (t.kind === 'ident' && !WORD_OPS.has(t.text) && t.text !== 'asc' && t.text !== 'desc') || (t.kind === 'punct' && /^[\])}*@^]$/.test(t.text))
const NO_SPACE_BEFORE = new Set([',', ':', ')', ']', '}', '.', '->', '..', '...'])
const NO_SPACE_AFTER = new Set(['(', '[', '{', '.', '->', '..', '...'])

/** Whether two adjacent tokens get a space between them in the formatted text (`before` is the token before `a`). */
function spaced(a: Tok, b: Tok, before: Tok | undefined): boolean {
  if (a.text === ',' || a.text === ':' || a.text === '|' || b.text === '|') return true
  if (NO_SPACE_BEFORE.has(b.text) || NO_SPACE_AFTER.has(a.text)) return false
  if ((b.text === '[' || b.text === '(' || b.text === '{') && operandEnd(a) && (a.text !== '*' || operandStart(before))) return false
  if (a.text === '!') return false
  if (a.text === '-' && a.kind === 'punct' && unary(before)) return false
  return true
}

/** A `-` is unary after an operator, an opening bracket, a comma or at the start. */
function unary(before: Tok | undefined): boolean {
  if (!before) return true
  if (before.kind === 'punct') return !/^[\])}*@^]$/.test(before.text)
  return before.kind === 'ident' && WORD_OPS.has(before.text)
}

/** Two tokens written without a space must scan back to the same two tokens (`-` `>` must not become `->`). */
function safeJoin(a: Tok, b: Tok): boolean {
  const t = code(a.text + b.text)
  return t.length === 2 && t[0].text === a.text && t[1].text === b.text
}

// ------------------------------------------------------------------------------------------------ printing
interface Printer { width: number; unit: string }

/** Tokens of an item list, flat, in order. */
function flatToks(items: Item[], out: Tok[] = []): Tok[] {
  for (const x of items) {
    if (isGroup(x)) { out.push(x.open); flatToks(x.items, out); if (x.close) out.push(x.close) } else out.push(x)
  }
  return out
}

function joinFlat(toks: Tok[]): string {
  let s = ''
  for (let i = 0; i < toks.length; i++) {
    if (i > 0) s += sep(toks[i - 1], toks[i], toks[i - 2])
    s += toks[i].text
  }
  return s
}
const sep = (a: Tok, b: Tok, before: Tok | undefined) => (spaced(a, b, before) || !safeJoin(a, b) ? ' ' : '')

/** Split a group's items at top-level separators: commas, or (for filters without commas) `&&` and `||`. */
function parts(g: Group): { items: Item[]; joiner: 'comma' | 'logic' }[] | null {
  const commas = g.items.some((x) => !isGroup(x) && x.text === ',')
  if (commas) {
    const out: { items: Item[]; joiner: 'comma' }[] = [{ items: [], joiner: 'comma' }]
    for (const x of g.items) {
      if (!isGroup(x) && x.text === ',') out.push({ items: [], joiner: 'comma' })
      else out[out.length - 1].items.push(x)
    }
    if (!out[out.length - 1].items.length) out.pop() // trailing comma
    return out
  }
  if (g.open.text === '[' && g.items.some((x) => !isGroup(x) && (x.text === '&&' || x.text === '||'))) {
    const out: { items: Item[]; joiner: 'logic' }[] = [{ items: [], joiner: 'logic' }]
    for (const x of g.items) {
      if (!isGroup(x) && (x.text === '&&' || x.text === '||') && out[out.length - 1].items.length) out.push({ items: [x], joiner: 'logic' })
      else out[out.length - 1].items.push(x)
    }
    return out
  }
  return g.open.text === '[' ? null : [{ items: g.items, joiner: 'comma' }]
}

/** Print a sequence of items starting at column `col` on a line indented by `indent`. */
function printSeq(items: Item[], indent: string, col: number, p: Printer, topLevel = false): string {
  let s = ''
  let c = col
  let prevTok: Tok | undefined
  let prev2: Tok | undefined
  for (let i = 0; i < items.length; i++) {
    const x = items[i]
    const f = first(x)
    let gap = prevTok ? sep(prevTok, f, prev2) : ''
    // A long pipeline breaks before `|` (one stage per line), unless the line holds only the bracket closing a broken group.
    if (topLevel && !isGroup(x) && x.text === '|' && i > 0 && c > indent.length + 1) {
      const rest = joinFlat(flatToks(items.slice(i)))
      if (c + 1 + rest.length > p.width) { s += '\n' + indent; c = indent.length; gap = '' }
    }
    s += gap; c += gap.length
    if (isGroup(x)) {
      const flat = joinFlat(flatToks([x]))
      const text = c + flat.length <= p.width ? flat : printGroup(x, indent, c, p)
      s += text
      const nl = text.lastIndexOf('\n')
      c = nl < 0 ? c + text.length : text.length - nl - 1
    } else { s += x.text; c += x.text.length }
    const ft = isGroup(x) ? flatToks([x]) : [x]
    prev2 = ft.length > 1 ? ft[ft.length - 2] : prevTok
    prevTok = ft[ft.length - 1]
  }
  return s
}

function printGroup(g: Group, indent: string, col: number, p: Printer): string {
  const ps = parts(g)
  if (!ps || !g.items.length) return joinFlat(flatToks([g]))
  const inner = indent + p.unit
  let s = g.open.text
  ps.forEach((part, i) => {
    s += '\n' + inner + printSeq(part.items, inner, inner.length, p) + (part.joiner === 'comma' && i < ps.length - 1 ? ',' : '')
  })
  return s + (g.close ? '\n' + indent + g.close.text : '')
}

/**
 * The query pretty-printed: projections, function arguments and long filters one entry or condition per line,
 * nested with `indent` (default two spaces); short groups stay on one line. Comments are dropped.
 */
export function formatGroq(src: string, opts: { width?: number; indent?: string } = {}): string {
  const items = tree(code(src))
  return printSeq(items, '', 0, { width: opts.width ?? 72, unit: opts.indent ?? '  ' }, true)
}

/** The query on one line with normalized spacing (comments dropped). */
export function flatGroq(src: string): string {
  return joinFlat(code(src))
}

// ------------------------------------------------------------------------------------------------ preview
/**
 * A one-line preview of at most `max` characters that keeps what identifies a query: the document filter (its
 * `_type` / `_id` conditions when the whole filter is too long), then the start of the projection. Cut parts become `…`.
 */
export function previewGroq(src: string, max = 96): { text: string; truncated: boolean } {
  const flat = flatGroq(src)
  if (flat.length <= max) return { text: flat, truncated: false }
  const items = tree(code(src))
  // The document filter: the first top-level `[…]` right after `*`.
  const fi = items.findIndex((x, i) => isGroup(x) && x.open.text === '[' && i > 0 && !isGroup(items[i - 1]) && (items[i - 1] as Tok).text === '*')
  if (fi < 0) return { text: cut(flat, max), truncated: true }
  const head = joinFlat(flatToks(items.slice(0, fi)))
  const filter = items[fi] as Group
  let filterText = joinFlat(flatToks([filter]))
  const budget = Math.max(30, Math.floor(max * 0.6))
  if (filterText.length > budget) {
    const ps = parts(filter)
    const conds = ps && ps[0].joiner === 'logic' ? ps.map((x) => x.items) : [filter.items]
    // The `_type` conditions identify the query; `_id` ones when there is no type.
    const has = (c: Item[], name: string) => flatToks(c).some((t) => t.text === name)
    const keep = conds.filter((c) => has(c, '_type')).length ? conds.filter((c) => has(c, '_type')) : conds.filter((c) => has(c, '_id'))
    const strip = (c: Item[]) => (!isGroup(c[0]) && (c[0].text === '&&' || c[0].text === '||') ? c.slice(1) : c)
    let body = keep.map((c, i) => (i === 0 ? joinFlat(flatToks(strip(c))) : joinFlat(flatToks(c)))).join(' ')
    if (keep.length < conds.length) body = body ? `${body} && …` : '…'
    if (body.length > budget - 2) body = cut(body, budget - 2)
    filterText = `[${body}]`
  }
  let s = head + filterText
  const rest = items.slice(fi + 1)
  const pi = rest.findIndex((x) => isGroup(x) && x.open.text === '{')
  const middle = pi < 0 ? rest : rest.slice(0, pi)
  const midText = middle.length ? joinFlat(flatToks(middle)) : ''
  const projection = pi < 0 ? null : (rest[pi] as Group)
  const reserve = projection ? Math.min(16, max - s.length) : 0
  if (midText) {
    const gap = middle.length && !isGroup(middle[0]) && middle[0].text === '|' ? ' ' : ''
    if (s.length + gap.length + midText.length <= max - reserve) s += gap + midText
    else {
      // Keep a short element or slice right after the filter (`[0]`, `[0...10]`): it tells one document from a list.
      let i = 0
      while (i < middle.length && isGroup(middle[i]) && (middle[i] as Group).open.text === '[' && joinFlat(flatToks([middle[i]])).length <= 10) i++
      const kept = joinFlat(flatToks(middle.slice(0, i)))
      s += kept + (i < middle.length ? (i ? '' : gap) + '…' : '')
    }
  }
  if (projection) {
    const ps = parts(projection) ?? []
    const room = max - s.length - 2
    let body = ''
    let dropped = false
    for (const [i, part] of ps.entries()) {
      const t = joinFlat(flatToks(part.items))
      const next = body ? `${body}, ${t}` : t
      if (next.length + (i < ps.length - 1 ? 3 : 0) > room) {
        // The entry that does not fit is cut at a token boundary when there is room for a useful part of it.
        const left = room - (body ? body.length + 2 : 0)
        if (left >= 12 || !body) body = body ? `${body}, ${cut(t, left)}` : cut(t, Math.max(4, room - 1))
        dropped = !body.endsWith('…') || i < ps.length - 1
        break
      }
      body = next
    }
    s += `{${body}${dropped && !body.endsWith('…') ? ', …' : ''}}`
    if (pi < rest.length - 1) s += ' …' // stages after the projection (`| order(…)`, `.field`)
  }
  return { text: s.length > max + 8 ? cut(s, max) : s, truncated: true }
}

/** `s` cut to at most `n` characters at a token boundary, ending in `…`; a string literal that alone is too long keeps its quotes. */
function cut(s: string, n: number): string {
  if (s.length <= n) return s
  let out = ''
  for (const t of scan(s)) {
    if (out.length + t.text.length > n - 1) {
      if (!out.trim() && t.kind === 'str') return `${t.text.slice(0, Math.max(2, n - 2))}…${t.text[0]}`
      break
    }
    out += t.text
  }
  return (out.trimEnd() || s.slice(0, Math.max(1, n - 1))) + '…'
}

// ------------------------------------------------------------------------------------------------ parameters
/** Parameter names (`$slug`) a query uses, in order of first appearance. */
export function groqParamNames(src: string): string[] {
  const out: string[] = []
  for (const t of code(src)) if (t.kind === 'param' && !out.includes(t.text.slice(1))) out.push(t.text.slice(1))
  return out
}
