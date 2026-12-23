// The text on a card: a document's values as one line of plain text, without what no font can draw.
const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const MAX_TEXT = 300
/** One line, at most MAX_TEXT characters (whole ones: an emoji is never cut in half). */
const oneLine = (s) => { const x = s.replace(/\s+/g, ' ').trim(); return x.length > MAX_TEXT ? [...x].slice(0, MAX_TEXT).join('') : x }

/** A value read from a document as one line of text: localized values in `lang`, Portable Text as plain text. */
export function textOf(v, lang, fallbackLang) {
  if (v === null || v === undefined) return ''
  if (typeof v === 'string') return oneLine(v)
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

// ------------------------------------------------------------------ what a card cannot draw

/**
 * An emoji as people see it, as one match: flags, keycaps, skin tones and pictures joined by a zero-width joiner, also a
 * combination no standard lists. A character that is text by default (©, ™, a digit) is one only with its emoji selector.
 */
const EMOJI_PART = '(?:\\p{RGI_Emoji}|\\p{Emoji_Presentation}|\\p{Extended_Pictographic}\\uFE0F)\\p{Emoji_Modifier}?\\uFE0F?'
const EMOJI = new RegExp(`${EMOJI_PART}(?:\\u200D(?:${EMOJI_PART}|\\p{Extended_Pictographic}\\uFE0F?))*|\\p{Regional_Indicator}+|\\p{Emoji_Modifier}`, 'gv')
/** Characters without a picture of their own. The joiners stay: they shape Arabic, Persian and Indic words. */
const INVISIBLE = /[[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Cs}]--[\u200C\u200D]]/gv
const JOINERS_OUTSIDE_WORDS = /(?<![\p{L}\p{M}])[\u200C\u200D]+|[\u200C\u200D]+(?![\p{L}\p{M}])/gu

/** Stands for something taken out until its gap is closed (the object replacement character; INVISIBLE took any other). */
const GAP = '\uFFFC'

/**
 * `text` as the card draws it: emoji and characters no font has (`drawn(char)` is false) are taken out, and the gap they
 * leave is closed. `{ text, emoji, missing }`: the two lists name each thing left out once. A text of which no letter
 * and no digit is left is empty, and so is one that lost its letters and kept only a number: "2026" is not the title.
 */
export function drawable(text, drawn) {
  const emoji = new Set(), missing = new Set()
  const plain = String(text ?? '').normalize('NFC').replace(/[\t\n\r\u2028\u2029]/g, ' ').replaceAll(GAP, '').replace(EMOJI, (m) => {
    // "©️" is the sign with an emoji selector: the sign itself stays when a font has it.
    const sign = /^([\u00A9\u00AE\u2122])\uFE0F$/.exec(m)?.[1]
    if (sign && drawn(sign)) return sign
    emoji.add(m)
    return GAP
  }).replace(INVISIBLE, '')
  let out = ''
  for (const c of plain) {
    if (/\s|[\u200C\u200D\uFFFC]/.test(c) || drawn(c)) out += c
    else { missing.add(c); out += GAP }
  }
  const lists = { emoji: [...emoji], missing: [...missing] }
  if (!emoji.size && !missing.size) return { text: out, ...lists }
  const closed = out.replace(JOINERS_OUTSIDE_WORDS, '').replace(/\s*(?:\uFFFC\s*)+/g, (gap, at, all) => {
    const next = all[at + gap.length]
    return !at || !next || /[,.;:!?)\]]/.test(next) || !/\s/.test(gap) ? '' : ' '
  })
  const rest = lists.missing.some((c) => /\p{L}/u.test(c)) ? /\p{L}/u : /[\p{L}\p{N}]/u
  return { text: rest.test(closed) ? closed : '', ...lists }
}

/** Does the text read from right to left? Its first letter decides, as in a browser's dir="auto". */
export const isRightToLeft = (text) => /[\p{Script=Hebrew}\p{Script=Arabic}\p{Script=Syriac}\p{Script=Thaana}\p{Script=Nko}\p{Script=Adlam}]/u.test(/\p{L}/u.exec(String(text))?.[0] ?? '')
/** Letters that join: space between them would break the word apart. */
export const isJoined = (text) => /[\p{Script=Arabic}\p{Script=Syriac}]/u.test(text)

/** The Google font to install for a script the bundled fonts lack, or null. */
const SCRIPT_FONTS = [
  [/[\p{Script=Hiragana}\p{Script=Katakana}]/u, 'Noto Sans JP', 'Japanese'], [/\p{Script=Hangul}/u, 'Noto Sans KR', 'Korean'], [/\p{Script=Han}/u, 'Noto Sans SC', 'Chinese'],
  [/\p{Script=Arabic}/u, 'Noto Sans Arabic', 'Arabic'], [/\p{Script=Devanagari}/u, 'Noto Sans Devanagari', 'Devanagari'], [/\p{Script=Bengali}/u, 'Noto Sans Bengali', 'Bengali'],
  [/\p{Script=Tamil}/u, 'Noto Sans Tamil', 'Tamil'], [/\p{Script=Armenian}/u, 'Noto Sans Armenian', 'Armenian'], [/\p{Script=Georgian}/u, 'Noto Sans Georgian', 'Georgian'],
]
export const fontForScript = (chars) => { const hit = SCRIPT_FONTS.find(([re]) => re.test(chars)); return hit ? { font: hit[1], script: hit[2] } : null }
