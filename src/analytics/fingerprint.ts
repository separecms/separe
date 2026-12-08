// WS-N (TES-252): GROQ-lite query fingerprints. Queries that differ only in literal values share one fingerprint, so
// `*[slug.current == "a"]` and `*[slug.current == "b"]` count as one query. Structural strings stay: projection keys
// (`"slug": slug.current`) and document types (`_type == "post"`, `_type in ["a", "b"]`), because they change what the
// query does. Parameters keep their names ($slug). Lists of literals collapse to one placeholder.
import { createHash } from 'node:crypto'
import { tokenize, type Token } from '../query/lexer.ts'

export interface Fingerprint { id: string; text: string }

const cache = new Map<string, Fingerprint>()

export function fingerprint(query: string): Fingerprint {
  let f = cache.get(query)
  if (f) return f
  const text = normalize(query)
  f = { id: createHash('sha1').update(text).digest('hex').slice(0, 16), text }
  cache.set(query, f)
  if (cache.size > 2000) cache.delete(cache.keys().next().value as string)
  return f
}

/** The normalized query text (literals replaced by `?`). Unparsable queries keep their text with whitespace collapsed. */
export function normalize(query: string): string {
  let tokens: Token[]
  try { tokens = tokenize(query) } catch { return query.replace(/\s+/g, ' ').trim().slice(0, 4000) }
  const out: string[] = []
  let typeList = false // inside `_type in [ … ]`
  for (let i = 0; i < tokens.length; i++) {
    const t = tokens[i]
    if (t.kind === 'eof') break
    if (t.kind === 'str') {
      const prev = tokens[i - 1], prev2 = tokens[i - 2], next = tokens[i + 1]
      const isKey = next?.kind === 'punct' && next.value === ':'
      const isType = typeList || (prev?.kind === 'punct' && (prev.value === '==' || prev.value === '!=') && prev2?.kind === 'ident' && prev2.value === '_type')
      out.push(isKey || isType ? JSON.stringify(t.value) : '?')
      continue
    }
    if (t.kind === 'num') { out.push('?'); continue }
    if (t.kind === 'param') { out.push('$' + t.value); continue }
    if (t.kind === 'ident' && t.value === 'in' && tokens[i - 1]?.value === '_type' && tokens[i + 1]?.value === '[') typeList = true
    else if (typeList && t.kind === 'punct' && t.value === ']') typeList = false
    out.push(t.value)
  }
  return join(out).replace(/\?(?:\s*,\s*\?)+/g, '?').slice(0, 4000)
}

const NO_SPACE_BEFORE = new Set([',', ':', ')', ']', '}', '.', '->', '...', '..'])
const NO_SPACE_AFTER = new Set(['(', '[', '{', '.', '->', '...', '..', '@', '^'])
const OPERAND_END = /^(?:[A-Za-z_][\w:]*|\*|\]|\)|@|\^|\?|"[^"]*"|\$\w+)$/
function join(parts: string[]): string {
  let s = parts[0] ?? ''
  for (let i = 1; i < parts.length; i++) {
    const p = parts[i], prev = parts[i - 1]
    // `posts[0]`, `*[…]`, `count(…)`, `[0]{…}` stay together; `in […]`, `== (…)` keep their space.
    const attached = (p === '[' || p === '(' || p === '{') && prev !== 'in' && OPERAND_END.test(prev)
    const space = prev === ',' || prev === ':' ? true : !(NO_SPACE_BEFORE.has(p) || NO_SPACE_AFTER.has(prev) || attached || (prev === '!' && p !== '='))
    s += (space ? ' ' : '') + p
  }
  return s
}
