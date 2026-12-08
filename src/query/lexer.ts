// GROQ-lite tokenizer.

type TokenKind = 'num' | 'str' | 'ident' | 'param' | 'punct' | 'eof'

export interface Token {
  kind: TokenKind
  value: string
  num?: number
  pos: number
}

export class QueryError extends Error {
  pos: number
  /** WS-S (TES-216): machine-readable reason ("query_too_expensive", "query_too_deep"); parse errors have none. */
  code?: string
  /** TES-747: a query that parsed but cannot run, with its own hint: a parameter it was not given, an unknown function. */
  reason?: { kind: 'missing_param' | 'unknown_function'; name: string }
  constructor(message: string, pos = -1, code?: string) {
    super(pos >= 0 ? `${message} (at ${pos})` : message)
    this.name = 'QueryError'
    this.pos = pos
    if (code) this.code = code
  }
}

// Longest first so that "..." wins over ".." and ".".
const PUNCT = ['...', '..', '->', '=>', '==', '!=', '<=', '>=', '&&', '||', '**',
  '*', '@', '^', '[', ']', '{', '}', '(', ')', ',', ':', '.', '|', '<', '>', '!', '+', '-', '/', '%', '=']

export function tokenize(src: string): Token[] {
  const out: Token[] = []
  let i = 0
  const n = src.length
  while (i < n) {
    const c = src[i]
    // whitespace
    if (c === ' ' || c === '\n' || c === '\t' || c === '\r') { i++; continue }
    // comments: // to end of line
    if (c === '/' && src[i + 1] === '/') {
      while (i < n && src[i] !== '\n') i++
      continue
    }
    const start = i
    // numbers
    if (c >= '0' && c <= '9') {
      while (i < n && /[0-9]/.test(src[i])) i++
      // fraction: a single "." followed by digit (not "..")
      if (src[i] === '.' && /[0-9]/.test(src[i + 1] ?? '')) {
        i++
        while (i < n && /[0-9]/.test(src[i])) i++
      }
      if (src[i] === 'e' || src[i] === 'E') {
        i++
        if (src[i] === '+' || src[i] === '-') i++
        while (i < n && /[0-9]/.test(src[i])) i++
      }
      const text = src.slice(start, i)
      const num = Number(text)
      // "1e" or "1e+" (an exponent without digits) is not a number; it used to become NaN, which the result showed as null.
      if (!Number.isFinite(num)) throw new QueryError(`Invalid number "${text}"`, start)
      out.push({ kind: 'num', value: text, num, pos: start })
      continue
    }
    // strings
    if (c === '"' || c === "'") {
      const quote = c
      i++
      let s = ''
      while (i < n && src[i] !== quote) {
        if (src[i] === '\\') {
          const e = src[i + 1]
          i += 2
          if (e === 'n') s += '\n'
          else if (e === 't') s += '\t'
          else if (e === 'r') s += '\r'
          else if (e === 'u') {
            const hex = src.slice(i, i + 4)
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) throw new QueryError('Invalid \\u escape in a string: four hex digits follow \\u', i - 2)
            s += String.fromCharCode(parseInt(hex, 16))
            i += 4
          } else s += e
        } else {
          s += src[i++]
        }
      }
      if (i >= n) throw new QueryError('Unterminated string', start)
      i++
      out.push({ kind: 'str', value: s, pos: start })
      continue
    }
    // params
    if (c === '$') {
      i++
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++
      if (i === start + 1) throw new QueryError('Expected parameter name after $', start)
      out.push({ kind: 'param', value: src.slice(start + 1, i), pos: start })
      continue
    }
    // identifiers (with optional namespace "pt::text")
    if (/[A-Za-z_]/.test(c)) {
      while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++
      if (src[i] === ':' && src[i + 1] === ':') {
        i += 2
        while (i < n && /[A-Za-z0-9_]/.test(src[i])) i++
      }
      out.push({ kind: 'ident', value: src.slice(start, i), pos: start })
      continue
    }
    const p = PUNCT.find((p) => src.startsWith(p, i))
    if (!p) throw new QueryError(`Unexpected character "${c}"`, i)
    out.push({ kind: 'punct', value: p, pos: i })
    i += p.length
  }
  out.push({ kind: 'eof', value: '', pos: n })
  return out
}
