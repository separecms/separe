// SPDX-License-Identifier: MIT

// TES-019: find defineQuery(...) calls in JavaScript/TypeScript sources without a compiler. The argument must be a
// string: '…', "…" or a template literal whose ${…} parts name string constants of the same file (themselves string
// literals or defineQuery calls), which is how queries share fragments. Anything else is reported, not guessed.
import { globSync, readFileSync } from 'node:fs'
import { relative, resolve } from 'node:path'

interface FoundQuery { name?: string; query: string; file: string; line: number }
interface ScanIssue { file: string; line: number; message: string }

type Piece = { text: string } | { ref: string; at: number }
interface Literal { pieces: Piece[]; start: number; end: number }

const ID_START = /[A-Za-z_$]/
const ID = /[\w$]/

class Scanner {
  i = 0
  src: string
  constructor(src: string) { this.src = src }

  /** Skip a comment at i (returns true when one was skipped). */
  comment(): boolean {
    const s = this.src
    if (s[this.i] !== '/') return false
    if (s[this.i + 1] === '/') { const e = s.indexOf('\n', this.i); this.i = e < 0 ? s.length : e; return true }
    if (s[this.i + 1] === '*') { const e = s.indexOf('*/', this.i + 2); this.i = e < 0 ? s.length : e + 2; return true }
    return false
  }

  /** A quoted string at i ('…' or "…"), cooked. */
  quoted(): string {
    const s = this.src, q = s[this.i++]
    let out = ''
    while (this.i < s.length && s[this.i] !== q) {
      if (s[this.i] === '\n') throw new Error('unterminated string')
      if (s[this.i] === '\\') out += this.escape()
      else out += s[this.i++]
    }
    if (s[this.i] !== q) throw new Error('unterminated string')
    this.i++
    return out
  }

  escape(): string {
    const s = this.src
    const c = s[this.i + 1]
    this.i += 2
    switch (c) {
      case 'n': return '\n'
      case 't': return '\t'
      case 'r': return '\r'
      case 'b': return '\b'
      case 'f': return '\f'
      case 'v': return '\v'
      case '0': return '\0'
      case '\n': return ''
      case '\r': if (s[this.i] === '\n') this.i++; return ''
      case 'x': { const h = s.slice(this.i, this.i + 2); this.i += 2; return String.fromCharCode(parseInt(h, 16)) }
      case 'u': {
        if (s[this.i] === '{') { const e = s.indexOf('}', this.i); const cp = parseInt(s.slice(this.i + 1, e), 16); this.i = e + 1; return String.fromCodePoint(cp) }
        const h = s.slice(this.i, this.i + 4); this.i += 4; return String.fromCharCode(parseInt(h, 16))
      }
      default: return c ?? ''
    }
  }

  /** A template literal at i. `${ident}` parts become refs; other expressions are kept as `{ ref: '' }` (unsupported). */
  template(): Literal {
    const s = this.src, start = this.i
    this.i++
    const pieces: Piece[] = []
    let text = ''
    while (this.i < s.length && s[this.i] !== '`') {
      if (s[this.i] === '\\') { text += this.escape(); continue }
      if (s[this.i] === '\r') { text += '\n'; this.i += s[this.i + 1] === '\n' ? 2 : 1; continue } // as JS cooks templates
      if (s[this.i] === '$' && s[this.i + 1] === '{') {
        if (text) pieces.push({ text }); text = ''
        const at = this.i
        this.i += 2
        const exprStart = this.i
        this.skipExpression('}')
        const expr = s.slice(exprStart, this.i).trim()
        this.i++ // }
        pieces.push({ ref: /^[A-Za-z_$][\w$]*$/.test(expr) ? expr : '', at })
        continue
      }
      text += s[this.i++]
    }
    if (s[this.i] !== '`') throw new Error('unterminated template literal')
    this.i++
    if (text) pieces.push({ text })
    return { pieces, start, end: this.i }
  }

  /** Skip to the matching `close` (strings, templates, comments and nesting respected). */
  skipExpression(close: string) {
    const s = this.src
    const stack: string[] = [close]
    while (this.i < s.length) {
      const c = s[this.i]
      if (this.comment()) continue
      if (c === '"' || c === "'") { this.quoted(); continue }
      if (c === '`') { this.template(); continue }
      if (c === '(' ) stack.push(')')
      else if (c === '[') stack.push(']')
      else if (c === '{') stack.push('}')
      else if (c === stack[stack.length - 1]) {
        stack.pop()
        if (!stack.length) return
      }
      this.i++
    }
    throw new Error(`missing "${close}"`)
  }

  ws() { while (this.i < this.src.length && (/\s/.test(this.src[this.i]) || this.comment())) if (/\s/.test(this.src[this.i])) this.i++ }

  /** A string literal at i (after whitespace), or null. */
  literal(): Literal | null {
    this.ws()
    const c = this.src[this.i]
    const start = this.i
    if (c === '"' || c === "'") { const text = this.quoted(); return { pieces: [{ text }], start, end: this.i } }
    if (c === '`') return this.template()
    return null
  }
}

/** The server accepts queries of at most 10 KB for typegen (POST …/schema/typescript/queries); fragments stop at 100 KB. */
const MAX_QUERY_CHARS = 100_000

const lineOf = (src: string, at: number) => src.slice(0, at).split('\n').length

/** Queries in one source text. */
export function scanSource(src: string, file = '<source>'): { queries: FoundQuery[]; issues: ScanIssue[] } {
  const sc = new Scanner(src)
  const consts = new Map<string, Literal>()
  const calls: { name?: string; lit: Literal | null; at: number; error?: string }[] = []
  const issues: ScanIssue[] = []
  let lastWord = '', declName: string | undefined
  while (sc.i < src.length) {
    const c = src[sc.i]
    if (sc.comment()) continue
    if (c === '"' || c === "'" || c === '`') {
      // An apostrophe in JSX text or a quote in a regular expression is not a string: skip the character and go on.
      const at = sc.i
      try { if (c === '`') sc.template(); else sc.quoted() } catch { sc.i = at + 1 }
      lastWord = ''
      continue
    }
    if (ID_START.test(c) && !ID.test(src[sc.i - 1] ?? '')) {
      const start = sc.i
      while (sc.i < src.length && ID.test(src[sc.i])) sc.i++
      const word = src.slice(start, sc.i)
      if (word === 'defineQuery' && src[start - 1] !== '.') {
        const save = sc.i
        sc.ws()
        if (src[sc.i] === '(') {
          sc.i++
          let lit: Literal | null = null, error: string | undefined
          try {
            lit = sc.literal()
            sc.ws()
            if (!lit || (src[sc.i] !== ')' && src[sc.i] !== ',')) { error = 'the argument of defineQuery() must be a string literal or a template literal'; lit = null }
          } catch (e) { error = (e as Error).message }
          calls.push({ name: declName, lit, at: start, error })
          if (declName && lit) consts.set(declName, lit)
          declName = undefined
          lastWord = ''
          continue
        }
        sc.i = save
      }
      declName = undefined
      // `const NAME =` (optionally with a type annotation): a string literal there is a fragment for templates;
      // anything else may be `defineQuery(...)`, which then takes NAME as its name.
      if (lastWord === 'const' || lastWord === 'let' || lastWord === 'var') {
        const save = sc.i
        sc.ws()
        if (src[sc.i] === ':') { while (sc.i < src.length && src[sc.i] !== '=' && src[sc.i] !== '\n') sc.i++ }
        if (src[sc.i] === '=' && src[sc.i + 1] !== '=' && src[sc.i + 1] !== '>') {
          sc.i++
          const after = sc.i
          let lit: Literal | null = null
          try { lit = sc.literal() } catch { lit = null }
          if (lit && /^[ \t]*(?:[;,)}\n]|\/[/*]|$)/.test(src.slice(lit.end, lit.end + 64))) consts.set(word, lit)
          else { sc.i = after; declName = word }
          lastWord = ''
          continue
        }
        sc.i = save
      }
      lastWord = word
      continue
    }
    if (c === ';' || c === '}') declName = undefined
    sc.i++
  }

  // Resolve template references to same-file constants (depth-limited; cycles are reported).
  const resolveLit = (lit: Literal, stack: string[]): string => lit.pieces.map((p) => {
    if ('text' in p) return p.text
    if (!p.ref) throw new Error(`line ${lineOf(src, p.at)}: only \${NAME} of a string constant can be interpolated into a query`)
    if (stack.includes(p.ref)) throw new Error(`\${${p.ref}} refers to itself`)
    const target = consts.get(p.ref)
    if (!target) throw new Error(`line ${lineOf(src, p.at)}: \${${p.ref}} is not a string constant of this file`)
    if (stack.length > 20) throw new Error('fragments are nested too deeply')
    const out = resolveLit(target, [...stack, p.ref])
    // WS-Y (Y-14): fragments used twice per level double in size; stop before a hostile file exhausts memory.
    if (out.length > MAX_QUERY_CHARS) throw new Error(`the query is longer than ${MAX_QUERY_CHARS} characters after inserting fragments`)
    return out
  }).join('')

  const queries: FoundQuery[] = []
  for (const call of calls) {
    const line = lineOf(src, call.at)
    if (!call.lit) { issues.push({ file, line, message: call.error ?? 'unsupported defineQuery() argument' }); continue }
    try { queries.push({ name: call.name, query: resolveLit(call.lit, call.name ? [call.name] : []), file, line }) }
    catch (e) { issues.push({ file, line, message: (e as Error).message }) }
  }
  return { queries, issues }
}

const IGNORED_DIRS = ['node_modules', '.next', '.git', 'dist', 'build', 'out', '.turbo', '.vercel', 'coverage']

/** Queries in every file matching `patterns` under `cwd` (node_modules, build output and `exclude` skipped). */
export function scanFiles(patterns: string[], opts: { cwd?: string; exclude?: string[] } = {}): { queries: FoundQuery[]; issues: ScanIssue[]; files: number } {
  const cwd = resolve(opts.cwd ?? '.')
  const excluded = new Set((opts.exclude ?? []).map((f) => resolve(cwd, f)))
  const files = new Set<string>()
  for (const p of patterns) {
    for (const f of globSync(p, { cwd, exclude: (name: string) => IGNORED_DIRS.includes(name.split(/[\\/]/).pop() ?? '') })) {
      const abs = resolve(cwd, f)
      if (!excluded.has(abs)) files.add(abs)
    }
  }
  const queries: FoundQuery[] = []
  const issues: ScanIssue[] = []
  for (const abs of [...files].sort()) {
    const text = readFileSync(abs, 'utf8')
    if (!text.includes('defineQuery')) continue
    const r = scanSource(text, relative(cwd, abs))
    queries.push(...r.queries)
    issues.push(...r.issues)
  }
  return { queries, issues, files: files.size }
}

/** Default source pattern of `separe typegen --queries` when none is given. */
export const DEFAULT_QUERY_GLOB = '**/*.{ts,tsx,js,jsx,mjs,mts}'
