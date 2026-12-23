// The text on a card: a document's values as one line of plain text.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const MAX_TEXT = 300

/** A value read from a document as one line of text: localized values in `lang`, Portable Text as plain text. */
export function textOf(v, lang, fallbackLang) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return v.replace(/\s+/g, ' ').trim().slice(0, MAX_TEXT)
  if (typeof v === 'number' || typeof v === 'boolean') return String(v)
  if (Array.isArray(v)) {
    if (v.some((b) => isObj(b) && b._type === 'block')) return textOf(v.filter((b) => isObj(b) && b._type === 'block').map((b) => (b.children ?? []).map((c) => c?.text ?? '').join('')).join(' '), lang)
    return textOf(v.find((x) => textOf(x, lang)), lang, fallbackLang)
  }
  if (isObj(v)) {
    if (typeof v.current === 'string') return textOf(v.current) // a slug
    for (const k of [lang, fallbackLang]) if (k && v[k] !== undefined) return textOf(v[k], lang)
    const first = Object.entries(v).find(([k, x]) => !k.startsWith('_') && typeof x === 'string' && x.trim())
    return first ? textOf(first[1]) : ''
  }
  return ''
}

/** A date in the card's language, e.g. "23 Dec 2026", or ''. */
export const dateOf = (v, lang) => {
  if (typeof v !== 'string' || !v) return ''
  const d = new Date(v)
  if (Number.isNaN(d.getTime())) return ''
  try { return new Intl.DateTimeFormat(lang || 'en', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' }).format(d) } catch { return v.slice(0, 10) }
}
