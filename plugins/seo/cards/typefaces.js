// The fonts of a card: the bundled families (SIL Open Font License, 400 and 700, cut into scripts), fonts uploaded to the
// media library and Google Fonts installed into it (fonts.js). A card loads the scripts its text needs, so a Latin card
// costs what it always did. Arabic, Chinese, Japanese, Korean and Indic scripts are not bundled: install a Google font.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { hash } from './config.js'
import { covers } from './coverage.js'

const FONT_DIR = fileURLToPath(new URL('./fonts/', import.meta.url))

const GREEK = /[\u0370-\u03ff]/, GREEK_EXT = /[\u1f00-\u1fff]/, CYRILLIC = /[\u0400-\u045f\u0490\u0491\u04b0\u04b1\u2116]/
const CYRILLIC_EXT = /[\u0460-\u048f\u0492-\u04af\u04b2-\u052f\u1c80-\u1c8a\u20b4\u2de0-\u2dff\ua640-\ua69f]/
const VIETNAMESE = /[\u0102\u0103\u0110\u0111\u0128\u0129\u0168\u0169\u01a0\u01a1\u01af\u01b0\u0300\u0301\u0303\u0304\u0308\u0309\u0323\u0329\u1ea0-\u1ef9\u20ab]/

/** The parts of a family: the file name's middle, the name Satori knows it by, and the characters that ask for it (always without one). */
const LATIN = [{ file: 'latin', suffix: '' }, { file: 'latin-ext', suffix: ' Ext' }]
const EUROPEAN = [
  ...LATIN, { file: 'greek', suffix: ' Greek', needs: GREEK }, { file: 'cyrillic', suffix: ' Cyrillic', needs: CYRILLIC },
  { file: 'cyrillic-ext', suffix: ' Cyrillic Ext', needs: CYRILLIC_EXT }, { file: 'vietnamese', suffix: ' Vietnamese', needs: VIETNAMESE },
]
const FAMILIES = {
  'Inter': { prefix: 'inter', parts: [...EUROPEAN, { file: 'greek-ext', suffix: ' Greek Ext', needs: GREEK_EXT }] },
  'Funnel Display': { prefix: 'funnel-display', parts: LATIN },
  'Source Serif 4': { prefix: 'source-serif-4', parts: EUROPEAN },
}
/** Scripts one family draws for every card. */
const SCRIPTS = {
  'Noto Sans Hebrew': { prefix: 'noto-sans-hebrew', parts: [{ file: 'hebrew', suffix: '', needs: /[\u0590-\u05ff\ufb1d-\ufb4f\u20aa]/ }] },
  'Noto Sans Thai': { prefix: 'noto-sans-thai', parts: [{ file: 'thai', suffix: '', needs: /[\u0e00-\u0e7f]/ }] },
}
/** The families people choose: name → file prefix. */
export const BUNDLED_FONTS = Object.fromEntries(Object.entries(FAMILIES).map(([name, f]) => [name, f.prefix]))

const FILES = new Map()
/** A font entry for Satori. The same object every time: Satori keeps a parsed font for as long as it sees the same one. */
function bundledFile(name, prefix, part, weight) {
  const file = `${prefix}-${part.file}-${weight}-normal.woff`
  if (!FILES.has(file)) FILES.set(file, { name: `${name}${part.suffix}`, data: readFileSync(`${FONT_DIR}${file}`), weight, style: 'normal' })
  return FILES.get(file)
}
function filesOf(name, { prefix, parts }, text) {
  return parts.filter((p) => !p.needs || p.needs.test(text)).flatMap((p) => [400, 700].map((w) => bundledFile(name, prefix, p, w)))
}

const UPLOADED = new WeakMap()
/** An uploaded or installed file as font entries: its own weight, or both when it has none. */
function uploadedFiles({ name, data, weight }) {
  const known = UPLOADED.get(data) ?? {}
  UPLOADED.set(data, known)
  return known[`${name} ${weight ?? ''}`] ??= (weight ? [weight] : [400, 700]).map((w) => ({ name, data, weight: w, style: 'normal' }))
}

/**
 * The font files a card needs for `text`: the families it names (bundled ones, `uploaded` files), Inter for what they
 * lack, and the scripts of the text.
 */
export function fontsFor(families, uploaded = [], text = '') {
  const named = [...new Set([...families.filter((f) => FAMILIES[f]), 'Inter'])]
  const out = [...named.flatMap((f) => filesOf(f, FAMILIES[f], text)), ...Object.entries(SCRIPTS).flatMap(([name, f]) => filesOf(name, f, text))]
  const seen = new Set()
  for (const f of uploaded.flatMap(uploadedFiles)) {
    const k = `${f.name}\u0000${f.weight}`
    if (!seen.has(k)) { seen.add(k); out.push(f) }
  }
  return out
}

/**
 * A family as the value of a template's font token: its parts by name, so that a Greek word in a serif title is
 * drawn by the serif's own Greek and not by the first font of the list that has the letters.
 */
export const familyList = (family, fonts) => [...new Set([family, ...fonts.map((f) => f.name).filter((n) => FAMILIES[family] && n.startsWith(`${family} `))])].map((n) => `"${n}"`).join(', ')

/** Can one of the fonts draw this character? */
export const drawnBy = (fonts) => { const files = [...new Set(fonts.map((f) => f.data))]; return (char) => files.some((data) => covers(data, char.codePointAt(0))) }

/** The family name an uploaded font is registered under. */
export const uploadedFamily = (assetId) => `Upload ${hash(assetId, 8)}`

/** Is this a font file the renderer reads (TTF, OTF, WOFF; not WOFF2)? */
export function fontKind(bytes) {
  const sig = Buffer.from(bytes.slice(0, 4)).toString('latin1')
  if (sig === 'wOFF') return 'woff'
  if (sig === 'OTTO') return 'otf'
  if (sig === '\x00\x01\x00\x00' || sig === 'true') return 'ttf'
  if (sig === 'wOF2') return 'woff2'
  return null
}
