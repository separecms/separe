// TES-432: text analysis shared by both search engines: diacritics folding, words, the English stemmer (SQLite has
// no stemmer for other languages; Postgres stems with its own text search configurations), the typo distance and the
// highlighted snippets. Pure functions only.

/** Letters, combining marks and digits: one word. */
const WORD = /[\p{L}\p{M}\p{N}]+/gu

/** Letters that have no Unicode decomposition but read as a plain letter. */
const PLAIN: Record<string, string> = { 'ł': 'l', 'ø': 'o', 'đ': 'd', 'ħ': 'h', 'ı': 'i', 'ŀ': 'l', 'ŧ': 't', 'ð': 'd', 'þ': 'th', 'ß': 'ss', 'æ': 'ae', 'œ': 'oe' }
const PLAIN_RE = /[łøđħıŀŧðþßæœ]/g
/**
 * Combining marks that are accents: Latin, Greek and Cyrillic diacritics, Hebrew points and Arabic vowel marks. The
 * vowel signs and viramas of Indic and other scripts are not here: they are part of the letters, and stay.
 */
const ACCENTS = /[\u0300-\u036f\u1ab0-\u1aff\u1dc0-\u1dff\u20d0-\u20ff\ufe20-\ufe2f\u0591-\u05c7\u0610-\u061a\u064b-\u065f\u0670\u06d6-\u06ed]/g

/**
 * Lower case without accents: "Čučoriedka Łódź" → "cucoriedka lodz", "ﬁnance" → "finance". Compatibility forms are
 * decomposed (NFKD), so a folded text can hold punctuation ("⑴" → "(1)"): words() reads words from the folded text.
 * The index stores folded text and queries are folded the same way, so both sides always agree (SQLite's tokenizer
 * and Postgres's parser only split what this gives them).
 */
export function fold(s: string): string {
  return s.normalize('NFKD').replace(ACCENTS, '').toLowerCase().replace(PLAIN_RE, (c) => PLAIN[c] ?? c)
}

/** The words of a text, folded: letters, marks and digits only. */
export function words(s: string): string[] {
  return fold(s).match(WORD) ?? []
}

/** The words of a text with their positions in the original text (for highlighting), each folded to one word. */
export function wordSpans(s: string): { start: number; end: number; folded: string }[] {
  const out: { start: number; end: number; folded: string }[] = []
  for (const m of s.matchAll(WORD)) out.push({ start: m.index, end: m.index + m[0].length, folded: (fold(m[0]).match(WORD) ?? []).join('') })
  return out
}

/** Primary language subtag: "en-GB" → "en". */
export const baseLanguage = (lang: string): string => lang.toLowerCase().split(/[-_]/)[0]

/** English stemming applies to this language (the Porter stemmer below). */
export const stemsEnglish = (lang: string): boolean => baseLanguage(lang) === 'en'

// ------------------------------------------------------------------------------------------------ Porter stemmer
// The Porter (1980) algorithm for English, written from the published description. Words with characters outside
// a–z are returned unchanged.

const isConsonant = (w: string, i: number): boolean => {
  const c = w[i]
  if (c === 'a' || c === 'e' || c === 'i' || c === 'o' || c === 'u') return false
  if (c === 'y') return i === 0 ? true : !isConsonant(w, i - 1)
  return true
}

/** The measure m of w[0, end): the number of vowel-consonant sequences. */
function measure(w: string, end: number): number {
  let n = 0, i = 0
  while (i < end && isConsonant(w, i)) i++
  while (i < end) {
    while (i < end && !isConsonant(w, i)) i++
    if (i >= end) break
    n++
    while (i < end && isConsonant(w, i)) i++
  }
  return n
}

const hasVowel = (w: string, end: number): boolean => { for (let i = 0; i < end; i++) if (!isConsonant(w, i)) return true; return false }
const doubleConsonant = (w: string, end: number): boolean => end >= 2 && w[end - 1] === w[end - 2] && isConsonant(w, end - 1)
/** w[0, end) ends consonant-vowel-consonant, and the last consonant is not w, x or y. */
const cvc = (w: string, end: number): boolean =>
  end >= 3 && isConsonant(w, end - 1) && !isConsonant(w, end - 2) && isConsonant(w, end - 3) && !'wxy'.includes(w[end - 1])

/** Replace suffix `s` with `r` when the stem before it has a measure above `min`; null when the suffix does not match. */
function rule(w: string, s: string, r: string, min: number): string | null {
  if (!w.endsWith(s)) return null
  const stem = w.length - s.length
  return measure(w, stem) > min ? w.slice(0, stem) + r : w
}

const STEP2: [string, string][] = [['ational', 'ate'], ['tional', 'tion'], ['enci', 'ence'], ['anci', 'ance'], ['izer', 'ize'], ['bli', 'ble'], ['alli', 'al'],
  ['entli', 'ent'], ['eli', 'e'], ['ousli', 'ous'], ['ization', 'ize'], ['ation', 'ate'], ['ator', 'ate'], ['alism', 'al'], ['iveness', 'ive'], ['fulness', 'ful'],
  ['ousness', 'ous'], ['aliti', 'al'], ['iviti', 'ive'], ['biliti', 'ble'], ['logi', 'log']]
const STEP3: [string, string][] = [['icate', 'ic'], ['ative', ''], ['alize', 'al'], ['iciti', 'ic'], ['ical', 'ic'], ['ful', ''], ['ness', '']]
const STEP4 = ['al', 'ance', 'ence', 'er', 'ic', 'able', 'ible', 'ant', 'ement', 'ment', 'ent', 'ion', 'ou', 'ism', 'ate', 'iti', 'ous', 'ive', 'ize']

/** The Porter stem of a folded English word ("running" → "run", "connections" → "connect"). */
export function stem(word: string): string {
  if (word.length <= 2 || !/^[a-z]+$/.test(word)) return word
  let w = word
  // Step 1a
  if (w.endsWith('sses')) w = w.slice(0, -2)
  else if (w.endsWith('ies')) w = w.slice(0, -2)
  else if (!w.endsWith('ss') && w.endsWith('s')) w = w.slice(0, -1)
  // Step 1b
  let again = false
  if (w.endsWith('eed')) { if (measure(w, w.length - 3) > 0) w = w.slice(0, -1) }
  else if (w.endsWith('ed') && hasVowel(w, w.length - 2)) { w = w.slice(0, -2); again = true }
  else if (w.endsWith('ing') && hasVowel(w, w.length - 3)) { w = w.slice(0, -3); again = true }
  if (again) {
    if (w.endsWith('at') || w.endsWith('bl') || w.endsWith('iz')) w += 'e'
    else if (doubleConsonant(w, w.length) && !'lsz'.includes(w[w.length - 1])) w = w.slice(0, -1)
    else if (measure(w, w.length) === 1 && cvc(w, w.length)) w += 'e'
  }
  // Step 1c
  if (w.endsWith('y') && hasVowel(w, w.length - 1)) w = w.slice(0, -1) + 'i'
  // Steps 2 and 3: the longest matching suffix only.
  for (const step of [STEP2, STEP3]) {
    for (const [s, r] of step) { if (w.endsWith(s)) { w = rule(w, s, r, 0) ?? w; break } }
  }
  // Step 4
  for (const s of STEP4) {
    if (!w.endsWith(s)) continue
    const at = w.length - s.length
    if (measure(w, at) > 1 && (s !== 'ion' || (at > 0 && (w[at - 1] === 's' || w[at - 1] === 't')))) w = w.slice(0, at)
    break
  }
  // Step 5a
  if (w.endsWith('e')) {
    const m = measure(w, w.length - 1)
    if (m > 1 || (m === 1 && !cvc(w, w.length - 1))) w = w.slice(0, -1)
  }
  // Step 5b
  if (measure(w, w.length) > 1 && doubleConsonant(w, w.length) && w.endsWith('l')) w = w.slice(0, -1)
  return w
}

// ------------------------------------------------------------------------------------------------ typos

/** Edit distance with swaps of neighbours (Damerau–Levenshtein, optimal string alignment); stops early above `max`. */
export function distance(a: string, b: string, max = Infinity): number {
  if (Math.abs(a.length - b.length) > max) return max + 1
  const d: number[][] = Array.from({ length: a.length + 1 }, (_, i) => [i, ...new Array<number>(b.length).fill(0)])
  for (let j = 1; j <= b.length; j++) d[0][j] = j
  for (let i = 1; i <= a.length; i++) {
    let row = Infinity
    for (let j = 1; j <= b.length; j++) {
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1))
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1)
      row = Math.min(row, d[i][j])
    }
    if (row > max) return max + 1
  }
  return d[a.length][b.length]
}

/** How many typos a word of this length may have: none below 4 letters, one up to 7, two from 8. */
export const typoBudget = (len: number): number => (len < 4 ? 0 : len < 8 ? 1 : 2)

// ------------------------------------------------------------------------------------------------ snippets

const ESC: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }
export const escapeHtml = (s: string): string => s.replace(/[&<>"']/g, (c) => ESC[c])

/** A word of the text that the query matched. */
export type WordMatcher = (folded: string) => boolean

/**
 * A snippet of `text` around its first matched word: HTML-escaped, matched words in `<mark>…</mark>`, cut at word
 * boundaries with "…". Null when no word matches. `size` is the snippet length in characters (about).
 */
export function snippet(text: string, matches: WordMatcher, size = 160): string | null {
  const spans = wordSpans(text)
  const hit = spans.findIndex((s) => matches(s.folded))
  if (hit < 0) return null
  // Start a few words before the first match; the whole text when it is short.
  let start = 0, end = text.length
  if (text.length > size) {
    const lead = Math.floor(size / 4)
    let from = hit
    while (from > 0 && spans[hit].start - spans[from - 1].start <= lead) from--
    start = from === 0 ? 0 : spans[from].start
    let to = hit
    while (to + 1 < spans.length && spans[to + 1].end - start <= size) to++
    end = to + 1 >= spans.length ? text.length : spans[to].end
  }
  let out = start > 0 ? '…' : ''
  let at = start
  for (const s of spans) {
    if (s.end <= start || s.start >= end) continue
    if (!matches(s.folded)) continue
    out += escapeHtml(text.slice(at, s.start)) + '<mark>' + escapeHtml(text.slice(s.start, s.end)) + '</mark>'
    at = s.end
  }
  out += escapeHtml(text.slice(at, end)).replace(/\s+$/, '')
  if (end < text.length) out += '…'
  return out.replace(/\s+/g, ' ').trim()
}
