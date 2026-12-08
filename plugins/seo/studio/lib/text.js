// Text helpers shared by the server, the Studio and the tests (pure ES module, no dependencies, browser-safe).
// Pixel widths approximate Arial, the font of Google's result titles (20 px) and snippets (14 px).

/** Arial advance widths in em for the characters that differ from the default (0.556). */
const WIDTH = new Map(Object.entries({
  ' ': 0.278, '!': 0.278, '"': 0.355, "'": 0.191, '(': 0.333, ')': 0.333, ',': 0.278, '-': 0.333, '.': 0.278, '/': 0.278,
  ':': 0.278, ';': 0.278, '|': 0.26, '[': 0.278, ']': 0.278, '`': 0.333, '–': 0.556, '—': 1, '·': 0.278, '…': 1,
  f: 0.278, i: 0.222, j: 0.222, l: 0.222, r: 0.333, t: 0.278, m: 0.833, w: 0.722, c: 0.5, k: 0.5, s: 0.5, v: 0.5, x: 0.5, y: 0.5, z: 0.5,
  A: 0.667, B: 0.667, C: 0.722, D: 0.722, E: 0.667, F: 0.611, G: 0.778, H: 0.722, I: 0.278, J: 0.5, K: 0.667, L: 0.556, M: 0.833,
  N: 0.722, O: 0.778, P: 0.667, Q: 0.778, R: 0.722, S: 0.667, T: 0.611, U: 0.722, V: 0.667, W: 0.944, X: 0.667, Y: 0.667, Z: 0.611,
}))

/** Rendered width in pixels of `text` in Arial at `fontPx`. */
export function pixelWidth(text, fontPx = 20) {
  let em = 0
  for (const ch of String(text ?? '')) em += WIDTH.get(ch) ?? (/[A-Z]/.test(ch) ? 0.667 : /\p{L}|\p{N}/u.test(ch) ? 0.556 : 0.6)
  return Math.round(em * fontPx)
}

/** Cut `text` to at most `maxPx` (adds "…"), like a search result does. */
export function truncatePx(text, maxPx, fontPx = 20) {
  const s = String(text ?? '')
  if (pixelWidth(s, fontPx) <= maxPx) return s
  const ell = pixelWidth('…', fontPx)
  let out = ''
  for (const ch of s) {
    if (pixelWidth(out + ch, fontPx) + ell > maxPx) break
    out += ch
  }
  return out.replace(/\s+\S*$/, '').trimEnd() + '…'
}

/** Cut at a word boundary to at most `max` characters, without an ellipsis (for suggested meta descriptions). */
export function clampWords(text, max) {
  const s = normalizeSpace(text)
  if (s.length <= max) return s
  const cut = s.slice(0, max + 1).replace(/\s+\S*$/, '')
  return cut.replace(/[,;:\s–—-]+$/, '') + (/[.!?]$/.test(cut) ? '' : '.')
}

export const normalizeSpace = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

/** A value of a field-level localized field (`{ en: '…', sk: '…' }`) or a plain value. */
const LOCALE_KEY = /^[a-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/

/** A field-level localized value (`{ en: …, sk: … }`): a plain object whose keys are all locale ids. */
export function isLocaleMap(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || '_type' in value) return false
  const keys = Object.keys(value)
  return keys.length > 0 && keys.every((k) => LOCALE_KEY.test(k))
}

const filled = (v) => v !== undefined && v !== null && v !== '' && !(Array.isArray(v) && !v.length)

/**
 * 0.44 (TES-421): a per-language SEO text (`seo.metaTitle`, `seo.synonyms`, …) in one language. `langs` is the language
 * and its configured fallbacks; a language without a text gets `undefined`, so the cascade continues in that language
 * (the document title through the title template), never another language's meta text by default. A value stored
 * before the texts were per language (one value) counts as the default language's; in a one-language document (a
 * document-level translation, `_lang`) the one value is the document's.
 */
export function seoText(value, { langs = [], defaultLocale, oneLanguage = false } = {}) {
  if (isLocaleMap(value)) {
    for (const l of langs) {
      const v = value[l] ?? value[String(l).split(/[-_]/)[0]]
      if (filled(v)) return v
    }
    return undefined
  }
  if (oneLanguage || !defaultLocale || langs.includes(defaultLocale)) return value
  return undefined
}

export function localized(value, locale) {
  if (value && typeof value === 'object' && !Array.isArray(value) && !('_type' in value)) {
    const keys = Object.keys(value)
    if (keys.length && keys.every((k) => /^[a-z]{2,3}([_-][A-Za-z0-9]{2,8})*$/.test(k))) {
      return value[locale] ?? value[String(locale).split(/[-_]/)[0]] ?? undefined
    }
  }
  return value
}

export const isBlock = (b) => b && typeof b === 'object' && b._type === 'block' && Array.isArray(b.children)
export const isPortableText = (v) => Array.isArray(v) && v.some(isBlock)
export const blockText = (b) => b.children.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('')

/** Lower-case words (letters, digits, apostrophes), language-neutral. */
export function words(text) {
  return String(text ?? '').toLowerCase().match(/[\p{L}\p{N}][\p{L}\p{N}'’-]*/gu) ?? []
}

/** Sentences of a text (split on . ! ? followed by space or end). */
export function sentences(text) {
  return normalizeSpace(text).split(/(?<=[.!?…])\s+(?=[\p{Lu}\p{N}"“‘(])/u).map((s) => s.trim()).filter((s) => words(s).length > 0)
}

/** Syllables of an English word (heuristic, good enough for Flesch reading ease). */
export function syllables(word) {
  const w = String(word).toLowerCase().replace(/[^a-z]/g, '')
  if (!w) return 0
  if (w.length <= 3) return 1
  const trimmed = w.replace(/(?:[^laeiouy]es|ed|[^laeiouy]e)$/, '').replace(/^y/, '')
  const groups = trimmed.match(/[aeiouy]{1,2}/g)
  return Math.max(1, groups ? groups.length : 1)
}

/** Flesch reading ease (English): 206.835 − 1.015 · words/sentence − 84.6 · syllables/word. */
export function fleschReadingEase(text) {
  const s = sentences(text)
  const w = words(text)
  if (!s.length || !w.length) return null
  const syl = w.reduce((n, x) => n + syllables(x), 0)
  return Math.round((206.835 - 1.015 * (w.length / s.length) - 84.6 * (syl / w.length)) * 10) / 10
}

/** How often `phrase` (all its words, in order, as a phrase) occurs in `text`. Case- and accent-insensitive. */
export function countPhrase(text, phrase) {
  const p = fold(phrase).trim()
  if (!p) return 0
  const split = (t) => words(t).flatMap((w) => w.split('-')).filter(Boolean)
  const hay = ` ${split(fold(text)).join(' ')} `
  const needle = ` ${split(p).join(' ')} `
  let n = 0
  for (let i = hay.indexOf(needle); i !== -1; i = hay.indexOf(needle, i + needle.length - 1)) n++
  return n
}

/** Does `text` contain every word of `phrase` (any order)? Used for titles, slugs and headings, like Yoast. */
export function containsPhrase(text, phrase) {
  const have = new Set(words(fold(text)).flatMap((w) => [w, ...w.split('-')]))
  const want = words(fold(phrase))
  return want.length > 0 && want.every((w) => have.has(w))
}

/** Lower case without diacritics ("Žltý kôň" → "zlty kon"). */
export function fold(s) {
  return String(s ?? '').toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
}
