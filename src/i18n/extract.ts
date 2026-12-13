// WS-I 0.15: find UI dictionary keys in source code, like i18next-parser or Lingui's extractor, without a parser
// dependency. Calls such as `t('nav.contact')`, `t('cart.items', { count }, '{count} items')`, `i18n.t('x', 'Default')`
// or `$t('x')` are found in JS, TS, JSX, TSX, Astro, Svelte and Vue files by a small scanner: comments are blanked
// first (JS comments in code, `<!-- -->` in templates), then each call's arguments are read with a bracket- and
// string-aware reader. Keys that are not string literals (`t(key)`, `t(`a.${b}`)`) are reported as dynamic.
// Used by POST …/i18n/dictionary/missing with files (src/server/routes/dictionary.ts; `separe deploy` with i18n.extract
// in separe.config.ts) and the MCP tool register_dictionary_keys.
import { DICTIONARY_KEY_RE } from '../../sdk/i18n.js'

export const DEFAULT_FUNCTIONS = ['t', 'i18n.t', '$t']
export const SOURCE_EXTENSIONS = ['.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.mts', '.cts', '.astro', '.svelte', '.vue']

interface FoundCall { key: string; defaultValue?: string; params: string[]; file: string; line: number }
export interface ExtractResult {
  /** One entry per key: the first default value found, every param name used, and where it is used. */
  keys: { key: string; defaultValue?: string; params: string[]; uses: { file: string; line: number }[] }[]
  /** Calls whose key is not a string literal; they cannot be registered. */
  dynamic: { file: string; line: number; code: string }[]
  /** String keys that are not valid dictionary keys. */
  invalid: { key: string; file: string; line: number }[]
  /** Keys used with different default values (the first one wins). */
  conflicts: { key: string; values: string[] }[]
}

const isTemplateFile = (file: string) => /\.(astro|svelte|vue)$/i.test(file)

/** Blank out JS comments (keeping line breaks and offsets). Strings end at a line break, so stray quotes in JSX text cannot hide a whole file. */
function blankJsComments(src: string): string {
  const out = src.split('')
  // mode stack: 'code' (with brace depth for template substitutions), "'", '"', '`'
  const stack: { mode: string; depth: number }[] = [{ mode: 'code', depth: 0 }]
  let prev = '' // last significant code character (regex detection)
  for (let i = 0; i < src.length; i++) {
    const top = stack[stack.length - 1]
    const c = src[i]
    if (top.mode === "'" || top.mode === '"') {
      if (c === '\\') { i++; continue }
      if (c === top.mode || c === '\n') stack.pop()
      continue
    }
    if (top.mode === '`') {
      if (c === '\\') { i++; continue }
      if (c === '`') { stack.pop(); prev = '`'; continue }
      if (c === '$' && src[i + 1] === '{') { stack.push({ mode: 'code', depth: 0 }); i++; prev = '{'; continue }
      continue
    }
    // code
    if (c === '/' && src[i + 1] === '/') {
      while (i < src.length && src[i] !== '\n') { out[i] = ' '; i++ }
      continue
    }
    if (c === '/' && src[i + 1] === '*') {
      const end = src.indexOf('*/', i + 2)
      const stop = end < 0 ? src.length : end + 2
      for (let j = i; j < stop; j++) if (src[j] !== '\n') out[j] = ' '
      i = stop - 1
      continue
    }
    if (c === '/' && (prev === '' || '(,=:[!&|?{};+-*%<>~^'.includes(prev))) {
      // a regex literal: skip to the closing slash outside a character class
      let j = i + 1
      let cls = false
      for (; j < src.length && src[j] !== '\n'; j++) {
        if (src[j] === '\\') { j++; continue }
        if (src[j] === '[') cls = true
        else if (src[j] === ']') cls = false
        else if (src[j] === '/' && !cls) break
      }
      i = j
      prev = '/'
      continue
    }
    if (c === "'" || c === '"' || c === '`') { stack.push({ mode: c, depth: 0 }); prev = c; continue }
    if (c === '{') top.depth++
    if (c === '}') {
      if (top.depth === 0 && stack.length > 1) { stack.pop(); continue }
      top.depth--
    }
    if (!/\s/.test(c)) prev = c
  }
  return out.join('')
}

/** Blank out comments of a component file: `<!-- -->` everywhere, JS comments inside <script> blocks and Astro frontmatter. */
function blankComments(src: string, file: string): string {
  if (!isTemplateFile(file)) return blankJsComments(src)
  let s = src.replace(/<!--[\s\S]*?-->/g, (m) => m.replace(/[^\n]/g, ' '))
  s = s.replace(/(<script\b[^>]*>)([\s\S]*?)(<\/script>)/gi, (_, a: string, body: string, b: string) => a + blankJsComments(body) + b)
  if (/\.astro$/i.test(file)) s = s.replace(/^(---\r?\n)([\s\S]*?)(\r?\n---)/, (_, a: string, body: string, b: string) => a + blankJsComments(body) + b)
  return s
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Read a string literal at `i` ('…', "…" or `…` without substitutions): its value and the index after it, or null. */
function readString(src: string, i: number): { value: string; end: number } | null {
  const q = src[i]
  if (q !== "'" && q !== '"' && q !== '`') return null
  let v = ''
  for (let j = i + 1; j < src.length; j++) {
    const c = src[j]
    if (c === '\\') {
      const n = src[j + 1]
      if (n === 'u' && /^[0-9a-fA-F]{4}$/.test(src.slice(j + 2, j + 6))) { v += String.fromCharCode(parseInt(src.slice(j + 2, j + 6), 16)); j += 5; continue }
      v += n === 'n' ? '\n' : n === 't' ? '\t' : n === 'r' ? '\r' : n ?? ''
      j++
      continue
    }
    if (c === q) return { value: v, end: j + 1 }
    if (q === '`' && c === '$' && src[j + 1] === '{') return null // a template with substitutions is dynamic
    if (q !== '`' && c === '\n') return null
    v += c
  }
  return null
}

/** Skip one expression from `i` up to (not including) a top-level `,` or `)`. */
function skipExpr(src: string, i: number): number {
  let depth = 0
  for (let j = i; j < src.length; j++) {
    const c = src[j]
    if (c === "'" || c === '"' || c === '`') {
      const s = readString(src, j)
      if (s) { j = s.end - 1; continue }
      // unterminated or with substitutions: skip to the closing quote on a best-effort basis
      const close = src.indexOf(c, j + 1)
      if (close < 0) return src.length
      j = close
      continue
    }
    if (c === '(' || c === '[' || c === '{') depth++
    else if (c === ')' || c === ']' || c === '}') { if (depth === 0) return j; depth-- }
    else if (c === ',' && depth === 0) return j
  }
  return src.length
}

const skipWs = (src: string, i: number) => { while (i < src.length && /\s/.test(src[i])) i++; return i }

/** Top-level property names of an object literal starting at `{` (and its `defaultValue` when it is a string). */
function readObject(src: string, i: number): { names: string[]; defaultValue?: string; end: number } {
  const names: string[] = []
  let defaultValue: string | undefined
  let j = i + 1
  while (j < src.length) {
    j = skipWs(src, j)
    if (src[j] === '}') return { names, defaultValue, end: j + 1 }
    if (src.startsWith('...', j)) { j = skipExpr(src, j + 3); if (src[j] === ',') j++; continue }
    let name: string | undefined
    const s = readString(src, j)
    if (s) { name = s.value; j = s.end }
    else {
      const m = /^[A-Za-z_$][\w$]*/.exec(src.slice(j, j + 200))
      if (m) { name = m[0]; j += m[0].length }
      else if (src[j] === '[') { j = skipExpr(src, j + 1) + 1 } // computed key
      else return { names, defaultValue, end: skipExpr(src, j) }
    }
    j = skipWs(src, j)
    if (src[j] === ':') {
      j = skipWs(src, j + 1)
      const v = name === 'defaultValue' ? readString(src, j) : null
      if (v && /^\s*[,}]/.test(src.slice(v.end, v.end + 50))) { defaultValue = v.value; j = v.end }
      else j = skipExpr(src, j)
    } else if (src[j] === '(') { j = skipExpr(src, j) } // method shorthand
    if (name && name !== 'defaultValue') names.push(name)
    j = skipWs(src, j)
    if (src[j] === ',') j++
    else if (src[j] === '}') return { names, defaultValue, end: j + 1 }
    else if (j >= src.length) break
  }
  return { names, defaultValue, end: src.length }
}

/** Find dictionary calls in one file. `functions` are names like `t`, `i18n.t`, `$t`. */
export function extractCalls(src: string, file: string, functions: string[] = DEFAULT_FUNCTIONS): { calls: FoundCall[]; dynamic: ExtractResult['dynamic'] } {
  const text = blankComments(src, file)
  const calls: FoundCall[] = []
  const dynamic: ExtractResult['dynamic'] = []
  if (!functions.length) return { calls, dynamic }
  const names = [...functions].sort((a, b) => b.length - a.length).map(escapeRe).join('|')
  const re = new RegExp(`(?<![\\w$.])(?:${names})\\s*\\(`, 'g')
  const breaks: number[] = []
  for (let k = 0; k < text.length; k++) if (text.charCodeAt(k) === 10) breaks.push(k)
  const lineAt = (idx: number) => { let lo = 0, hi = breaks.length; while (lo < hi) { const mid = (lo + hi) >> 1; if (breaks[mid] < idx) lo = mid + 1; else hi = mid } return lo + 1 }
  for (const m of text.matchAll(re)) {
    // A function *definition* (`function t(`, `const t = (`) is not a call; `.t(` is excluded by the lookbehind.
    const before = text.slice(Math.max(0, m.index - 12), m.index)
    if (/\bfunction\s*$/.test(before)) continue
    let i = skipWs(text, m.index + m[0].length)
    const key = readString(text, i)
    if (!key) {
      if (text[i] === ')') continue // t() — nothing to extract
      const end = skipExpr(text, i)
      dynamic.push({ file, line: lineAt(m.index), code: text.slice(m.index, Math.min(end + 1, m.index + 120)).replace(/\s+/g, ' ') })
      continue
    }
    i = skipWs(text, key.end)
    const call: FoundCall = { key: key.value, params: [], file, line: lineAt(m.index) }
    for (let arg = 2; arg <= 3 && text[i] === ','; arg++) {
      i = skipWs(text, i + 1)
      const s = readString(text, i)
      if (s && /^\s*[,)]/.test(text.slice(s.end, s.end + 50))) { call.defaultValue ??= s.value; i = skipWs(text, s.end); continue }
      if (text[i] === '{') {
        const o = readObject(text, i)
        call.params.push(...o.names)
        if (o.defaultValue !== undefined) call.defaultValue ??= o.defaultValue
        i = skipWs(text, o.end)
        if (text[i] !== ',' && text[i] !== ')') i = skipExpr(text, i)
        continue
      }
      i = skipWs(text, skipExpr(text, i))
    }
    calls.push(call)
  }
  return { calls, dynamic }
}

/** Extract every key from a set of files and merge the uses per key. */
export function extractKeys(files: { path: string; content: string }[], functions: string[] = DEFAULT_FUNCTIONS): ExtractResult {
  const byKey = new Map<string, ExtractResult['keys'][number] & { values: Set<string> }>()
  const dynamic: ExtractResult['dynamic'] = []
  const invalid: ExtractResult['invalid'] = []
  for (const f of files) {
    const r = extractCalls(f.content, f.path, functions)
    dynamic.push(...r.dynamic)
    for (const c of r.calls) {
      if (!DICTIONARY_KEY_RE.test(c.key) || c.key.length > 200) { invalid.push({ key: c.key, file: c.file, line: c.line }); continue }
      let k = byKey.get(c.key)
      if (!k) { k = { key: c.key, params: [], uses: [], values: new Set() }; byKey.set(c.key, k) }
      if (c.defaultValue !== undefined) { k.values.add(c.defaultValue); k.defaultValue ??= c.defaultValue }
      for (const p of c.params) if (!k.params.includes(p)) k.params.push(p)
      k.uses.push({ file: c.file, line: c.line })
    }
  }
  const keys = [...byKey.values()].sort((a, b) => a.key.localeCompare(b.key))
  return {
    keys: keys.map(({ values: _v, ...k }) => ({ ...k, params: k.params.filter((p) => /^[A-Za-z_][A-Za-z0-9_]{0,63}$/.test(p)).sort() })),
    dynamic, invalid,
    conflicts: keys.filter((k) => k.values.size > 1).map((k) => ({ key: k.key, values: [...k.values] })),
  }
}
