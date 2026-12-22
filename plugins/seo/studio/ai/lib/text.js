// Small pure helpers for reading documents: localized values, field paths, Portable Text detection, plain text.

const isObj = (v) => typeof v === 'object' && v !== null && !Array.isArray(v)
export { isObj }

/** True for a Portable Text array (at least one `_type: 'block'` item). */
export const isPortableText = (v) => Array.isArray(v) && v.some((b) => isObj(b) && b._type === 'block' && Array.isArray(b.children))

/**
 * A field-level localized value (`{ en: 'Hello', sk: 'Ahoj' }`) in `lang`, falling back to `fallback` and then to the
 * first non-empty value. Anything else is returned as is. `locales` lists the project's locale ids (an object counts
 * as localized only when every key is one of them).
 */
export function localized(value, lang, { locales = [], fallback } = {}) {
  if (!isObj(value) || value._type !== undefined || !locales.length) return value
  const keys = Object.keys(value)
  if (!keys.length || !keys.every((k) => locales.includes(k))) return value
  for (const k of [lang, fallback]) if (k && value[k] !== undefined && value[k] !== null && value[k] !== '') return value[k]
  for (const k of keys) if (value[k] !== undefined && value[k] !== null && value[k] !== '') return value[k]
  return undefined
}

/** Value at a dotted path (`seo.robots.noindex`), localizing every step. */
export function pick(doc, path, lang, opts) {
  let v = doc
  for (const part of String(path).split('.')) {
    v = localized(v, lang, opts)
    if (!isObj(v)) return undefined
    v = v[part]
  }
  return localized(v, lang, opts)
}

/** Plain text of a string, text or Portable Text value. */
export function plainText(v) {
  if (typeof v === 'string') return v
  if (!Array.isArray(v)) return ''
  return v.filter((b) => isObj(b) && b._type === 'block' && Array.isArray(b.children))
    .map((b) => b.children.map((c) => (typeof c?.text === 'string' ? c.text : '')).join('')).join('\n\n')
}

/** First `n` words of a text, with an ellipsis when cut. */
export function words(text, n) {
  const w = String(text ?? '').trim().split(/\s+/).filter(Boolean)
  return w.length <= n ? w.join(' ') : `${w.slice(0, n).join(' ')}…`
}

export const wordCount = (text) => String(text ?? '').trim().split(/\s+/).filter(Boolean).length

/** One line of text: collapse whitespace (llms.txt list notes, front matter). */
export const oneLine = (s) => String(s ?? '').replace(/\s+/g, ' ').trim()

/** Title-case a type name: `blogPost` → `Blog posts`. */
export function typeLabel(type) {
  const s = String(type).replace(/([a-z0-9])([A-Z])/g, '$1 $2').replace(/[-_]/g, ' ').toLowerCase()
  const plural = /(s|x|z|ch|sh)$/.test(s) ? `${s}es` : /[^aeiou]y$/.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`
  return plural.charAt(0).toUpperCase() + plural.slice(1)
}
