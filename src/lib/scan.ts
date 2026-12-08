// 0.94.1 (TES-593, TES-594, TES-599, TES-600): linear scanning of untrusted text (uploaded files, fetched pages,
// pasted HTML). A regex such as /<[^>]*>/g or /<a\b[^>]*>([\s\S]*?)<\/a>/ scans to the end of the input from every
// start that has no closing token, which is quadratic (or worse) on crafted input and blocks the event loop. These
// helpers find exactly the matches of those regexes with indexOf, and stop as soon as no later start can match, so
// each character is looked at a bounded number of times. No imports, so any module can use them.

/** Lower-cases A-Z only. Unlike String#toLowerCase the result always has the same length (indices stay valid). */
export const asciiLower = (s: string): string => s.replace(/[A-Z]+/g, (m) => m.toLowerCase())

/** A regex word character (`\w`), as one code unit. */
export const isWord = (c: number): boolean => (c >= 48 && c <= 57) || (c >= 65 && c <= 90) || (c >= 97 && c <= 122) || c === 95

/**
 * `s.replace(/<[^>]*>/g, repl)` (or `/<[^>]+>/g` with `nonEmpty`), for any pair of single-character delimiters
 * (`replaceDelimited(s, ' ', '{', '}')` is `s.replace(/\{[^}]*\}/g, ' ')`).
 */
export function replaceDelimited(s: string, repl: string, open = '<', close = '>', nonEmpty = false): string {
  let out = '', i = 0
  for (;;) {
    const lt = s.indexOf(open, i)
    if (lt < 0) break
    const gt = s.indexOf(close, lt + 1)
    if (gt < 0) break // no closing delimiter after this opening one, so none after any later one either
    if (nonEmpty && gt === lt + 1) { out += s.slice(i, lt + 1); i = lt + 1; continue }
    out += s.slice(i, lt) + repl
    i = gt + 1
  }
  return i ? out + s.slice(i) : s
}

/** One element found by {@link elements}: its source range, the text between the name and `>`, and its content. */
export interface ScannedElement { start: number; end: number; attrs: string; inner: string }

/**
 * The elements `<name …>…</name>` of `text`, as `/<name\b[^>]*>([\s\S]*?)<\/name>/g` finds them. Matching is
 * case-insensitive by default (`name` in lower case); pass `search = text` for a case-sensitive scan.
 */
export function* elements(text: string, name: string, search: string = asciiLower(text)): Generator<ScannedElement> {
  const open = `<${name}`, close = `</${name}>`
  let i = 0
  for (;;) {
    let at = search.indexOf(open, i)
    while (at >= 0 && isWord(search.charCodeAt(at + open.length))) at = search.indexOf(open, at + 1)
    if (at < 0) return
    // The first start is the only candidate: a later one has the same or a later `>` and closing tag.
    const gt = search.indexOf('>', at + open.length)
    if (gt < 0) return
    const c = search.indexOf(close, gt + 1)
    if (c < 0) return
    yield { start: at, end: c + close.length, attrs: text.slice(at + open.length, gt), inner: text.slice(gt + 1, c) }
    i = c + close.length
  }
}

/** The start tags `<name …>` of `text` with what stands between the name and `>`, as `/<name\b([^>]*)>/gi` finds them. */
export function* startTags(text: string, name: string, search: string = asciiLower(text)): Generator<{ start: number; end: number; attrs: string }> {
  const open = `<${name}`
  let i = 0
  for (;;) {
    let at = search.indexOf(open, i)
    while (at >= 0 && isWord(search.charCodeAt(at + open.length))) at = search.indexOf(open, at + 1)
    if (at < 0) return
    const gt = search.indexOf('>', at + open.length)
    if (gt < 0) return
    yield { start: at, end: gt + 1, attrs: text.slice(at + open.length, gt) }
    i = gt + 1
  }
}

/** JavaScript's `\s` (WhiteSpace and LineTerminator), as one code unit. */
export function isJsSpace(c: number): boolean {
  return c === 32 || (c >= 9 && c <= 13) || c === 0xa0 || c === 0x1680 || (c >= 0x2000 && c <= 0x200a) ||
    c === 0x2028 || c === 0x2029 || c === 0x202f || c === 0x205f || c === 0x3000 || c === 0xfeff
}
