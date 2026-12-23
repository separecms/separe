// Rendering: Satori lays the card out and draws it as SVG (text as paths, pictures embedded), sharp rasterizes it and
// encodes JPEG quality 82 (or PNG). Satori is imported on the first render only: an instance that never turns the part
// on never loads it. The fonts are typefaces.js, the pictures pictures.js, what a font cannot draw text.js.
import { SeoError } from '../server/error.js'
import { bindOgTemplate } from '../../../sdk/og.js'
import { fitPictures, sharp } from './pictures.js'
import { drawable, isJoined, isRightToLeft } from './text.js'
import { drawnBy, familyList, fontsFor } from './typefaces.js'

/**
 * The version of Satori this part is written for, exactly: its layout defaults changed between minor versions, and
 * LEGACY gives templates the ones they were written with (every element a flex container). Raise it here, in
 * package.json and in the Dockerfile together, look at the picture tests, and bump RENDER_VERSION (config.js).
 */
export const SATORI_VERSION = '0.67.1'
const LEGACY = {
  display: 'flex', boxSizing: 'border-box', position: 'relative', borderStyle: 'solid', flexShrink: 0, minSize: 0,
  alignContent: 'flex-start', svgSize: 'viewBox', svgAspectRatio: 'stretch',
}

let satoriPromise = null

/** Satori, or a 503 with the install command. Resolved from the plugin's folder, then the app's node_modules. */
export async function loadSatori() {
  satoriPromise ??= import('satori').then((m) => m.default ?? m.satori).catch((e) => { satoriPromise = null; throw e })
  try { return await satoriPromise } catch (e) {
    throw new SeoError(503, 'seo_renderer_missing', `The share card renderer (satori) is not installed: ${e.message.split('\n')[0]}`,
      `Install it next to the server: npm install satori@${SATORI_VERSION} (the Docker image includes it; in a Separe checkout run npm --prefix plugins/seo install)`)
  }
}

/** Is the renderer installed? (`seo_card_templates`, the Studio's error state.) */
export async function rendererStatus() {
  try { await loadSatori(); return { available: true } } catch (e) { return { available: false, code: e.code, message: e.message, hint: e.hint } }
}

// ------------------------------------------------------------------ the words

/** The card values that are words (the others are pictures, colours and fonts). */
const WORDS = ['title', 'subtitle', 'eyebrow', 'alt', 'date', 'author', 'site.name', 'site.host', 'type.title']
const wordsIn = (values) => [...WORDS, ...Object.keys(values).filter((k) => k.startsWith('field.'))]

function literals(node, out = []) {
  if (typeof node === 'string') out.push(node)
  else if (Array.isArray(node)) for (const n of node) literals(n, out)
  else if (node?.props) literals(node.props.children, out)
  return out
}

/**
 * The values as the card draws them, with the fonts that draw them: emoji and characters no font has are left out. A title
 * of which nothing is left is the site's name, else the type's title. `left`: per value what was left out.
 */
export function wordsOf(values, { root = null, uploads = [] } = {}) {
  const heading = values['theme.headingFont'], body = values['theme.bodyFont']
  const fonts = fontsFor([heading, body], uploads, [...wordsIn(values).map((k) => values[k] ?? ''), ...literals(root)].join(' ').normalize('NFC'))
  const drawn = drawnBy(fonts)
  const out = { ...values }, left = {}
  for (const k of wordsIn(values)) {
    if (values[k] === undefined || k === 'alt') continue // the alt text is read, not drawn
    const { text, emoji, missing } = drawable(values[k], drawn)
    out[k] = text
    if (emoji.length || missing.length) left[k] = { emoji, missing, text }
  }
  if (!out.title) out.title = out['site.name'] || out['type.title'] || ''
  return { values: out, fonts, drawn, left }
}

/**
 * What the words need from the layout, on every element that holds only text: a word longer than its line breaks, and
 * text that reads from right to left starts at the right. What the template says itself stays.
 */
function layWords(node, drawn) {
  if (typeof node === 'string') return drawable(node, drawn).text
  if (!node?.props) return node
  const kids = node.props.children === undefined ? [] : [node.props.children].flat()
  const text = kids.length && kids.every((k) => typeof k === 'string') ? kids.join('') : null
  const style = { ...node.props.style }
  if (text !== null) {
    if (style.overflowWrap === undefined && style.wordBreak === undefined) style.overflowWrap = 'anywhere'
    if (style.direction === undefined && style.textAlign !== 'left' && isRightToLeft(text)) style.direction = 'rtl'
    if (style.letterSpacing !== undefined && isJoined(text)) delete style.letterSpacing
  }
  const done = kids.map((k) => layWords(k, drawn))
  return { ...node, props: { ...node.props, style, ...(done.length ? { children: done.length === 1 ? done[0] : done } : {}) } }
}

// ------------------------------------------------------------------ the card

/**
 * Render a template with its values to image bytes. `values` are the bindings (theme fonts as family names, a logo as a
 * data URL, the pictures as PICTURE and FALLBACK_PICTURE), `uploads` the font files that do not ship with the plugin and
 * `picture(which, box)` loads a picture cut to its box (`frames`: their crop and hotspot). null when a picture could not be loaded. A style value the
 * renderer does not know is left out, and `onStyle(message)` hears of it.
 */
export async function renderCard({ template, values, uploads = [], size, format, picture = null, frames = {}, onStyle = () => {} }) {
  const satori = await loadSatori()
  const words = wordsOf(values, { root: template.def.root, uploads })
  const bound = { ...words.values }
  for (const k of ['theme.headingFont', 'theme.bodyFont']) if (bound[k]) bound[k] = familyList(bound[k], words.fonts)
  let tree = bindOgTemplate(template.def.root, bound)
  if (!tree) throw new SeoError(422, 'seo_card_empty', `Template "${template.name}" renders nothing for this document`, 'Its root element has an $if whose value is empty')
  if (picture && !(tree = await fitPictures(tree, picture, frames))) return null
  let svg
  try {
    svg = await satori(layWords(tree, words.drawn), { width: size.width, height: size.height, fonts: words.fonts, legacyCompatibility: LEGACY, onStyleError: (e) => onStyle(e.message) })
  } catch (e) {
    throw new SeoError(422, 'seo_card_render_failed', `Template "${template.name}" could not be rendered: ${e.message}`, 'Check the template\'s styles (Satori supports flexbox and a subset of CSS: https://github.com/vercel/satori#css)')
  }
  const s = sharp()(Buffer.from(svg), { density: 72 })
  const bytes = format === 'png' ? await s.png({ compressionLevel: 9 }).toBuffer() : await s.flatten({ background: '#ffffff' }).jpeg({ quality: 82 }).toBuffer()
  return { bytes, mimeType: format === 'png' ? 'image/png' : 'image/jpeg' }
}
