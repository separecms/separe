// Rendering: Satori lays the card out and draws it as SVG (text as paths, images embedded), sharp rasterizes it and
// encodes JPEG quality 86 (or PNG). Satori is imported on the first render only: an instance that never turns the
// plugin on never loads it. Fonts are files: the bundled OFL families (Latin and Latin Extended, 400 and 700), fonts
// uploaded to the media library and Google Fonts installed into it (server/fonts.js).
import { SeoError } from '../server/error.js'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { fileURLToPath } from 'node:url'
import { bindOgTemplate } from '../../../sdk/og.js'
import { hash } from './config.js'

const FONT_DIR = fileURLToPath(new URL('./fonts/', import.meta.url))
/** The bundled families: name → file prefix. */
export const BUNDLED_FONTS = { 'Inter': 'inter', 'Funnel Display': 'funnel-display', 'Source Serif 4': 'source-serif-4' }

let satoriPromise = null
let sharpModule = null

/** Satori, or a 503 with the install command. Resolved from the plugin's folder, then the app's node_modules. */
export async function loadSatori() {
  satoriPromise ??= import('satori').then((m) => m.default ?? m.satori).catch((e) => { satoriPromise = null; throw e })
  try { return await satoriPromise } catch (e) {
    throw new SeoError(503, 'seo_renderer_missing', `The share card renderer (satori) is not installed: ${e.message.split('\n')[0]}`,
      'Install it next to the server: npm install satori@0.33.5 (the Docker image includes it; in a Separe checkout run npm --prefix plugins/seo install)')
  }
}

/** Is the renderer installed? (`seo_card_templates`, the Studio's error state.) */
export async function rendererStatus() {
  try { await loadSatori(); return { available: true } } catch (e) { return { available: false, code: e.code, message: e.message, hint: e.hint } }
}

function sharp() {
  // sharp is a dependency of the server; resolve it from the server, not from the plugin's folder.
  sharpModule ??= createRequire(import.meta.url)('sharp')
  return sharpModule
}

const fontCache = new Map()
function bundledFont(family) {
  const prefix = BUNDLED_FONTS[family]
  if (!prefix) return []
  if (!fontCache.has(family)) {
    const out = []
    for (const weight of [400, 700]) {
      out.push({ name: family, data: readFileSync(`${FONT_DIR}${prefix}-latin-${weight}-normal.woff`), weight, style: 'normal' })
      // Latin Extended under its own name: Satori falls back to it for the glyphs the Latin file lacks (ž, ň, ő, ł…).
      out.push({ name: `${family} Ext`, data: readFileSync(`${FONT_DIR}${prefix}-latin-ext-${weight}-normal.woff`), weight, style: 'normal' })
    }
    fontCache.set(family, out)
  }
  return fontCache.get(family)
}

/**
 * Font files a card needs: the bundled families it names, Inter for missing glyphs, and uploaded or installed files.
 * An entry with a `weight` (an installed Google font) registers that weight; one without (an upload) serves both.
 */
export function fontsFor(families, uploaded = []) {
  const names = new Set([...families.filter((f) => BUNDLED_FONTS[f]), 'Inter'])
  const out = [...names].flatMap(bundledFont)
  const seen = new Set()
  for (const u of uploaded) {
    for (const weight of u.weight ? [u.weight] : [400, 700]) {
      const k = `${u.name}\u0000${weight}`
      if (seen.has(k)) continue
      seen.add(k)
      out.push({ name: u.name, data: u.data, weight, style: 'normal' })
    }
  }
  return out
}

/** The family name an uploaded font is registered under. */
export const uploadedFamily = (assetId) => `Upload ${hash(assetId, 8)}`

/** Is this a font file Satori reads (TTF, OTF, WOFF; not WOFF2)? */
export function fontKind(bytes) {
  const sig = Buffer.from(bytes.slice(0, 4)).toString('latin1')
  if (sig === 'wOFF') return 'woff'
  if (sig === 'OTTO') return 'otf'
  if (sig === '\x00\x01\x00\x00' || sig === 'true') return 'ttf'
  if (sig === 'wOF2') return 'woff2'
  return null
}

/** An image for the card as a data URL: at most `max` px on its longest side; PNG when it has transparency (logos). */
export async function imageDataUrl(bytes, { max = 1200 } = {}) {
  const s = sharp()
  const img = s(Buffer.from(bytes), { failOn: 'none', limitInputPixels: 100_000_000 }).rotate()
  const meta = await img.metadata()
  const resized = img.resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
  const out = meta.hasAlpha || meta.format === 'svg' ? await resized.png().toBuffer() : await resized.jpeg({ quality: 88 }).toBuffer()
  return `data:image/${meta.hasAlpha || meta.format === 'svg' ? 'png' : 'jpeg'};base64,${out.toString('base64')}`
}

/**
 * Render a template with its values to image bytes. `values` are the bindings (images as data URLs, theme fonts as
 * registered family names); `fonts` the Satori font list.
 */
export async function renderCard({ template, values, fonts, size, format }) {
  const satori = await loadSatori()
  const tree = bindOgTemplate(template.def.root, values)
  if (!tree) throw new SeoError(422, 'seo_card_empty', `Template "${template.name}" renders nothing for this document`, 'Its root element has an $if whose value is empty')
  let svg
  try {
    svg = await satori(tree, { width: size.width, height: size.height, fonts })
  } catch (e) {
    throw new SeoError(422, 'seo_card_render_failed', `Template "${template.name}" could not be rendered: ${e.message}`, 'Check the template\'s styles (Satori supports flexbox and a subset of CSS: https://github.com/vercel/satori#css)')
  }
  const s = sharp()(Buffer.from(svg), { density: 72 })
  const bytes = format === 'png' ? await s.png({ compressionLevel: 9 }).toBuffer() : await s.flatten({ background: '#ffffff' }).jpeg({ quality: 86, mozjpeg: true }).toBuffer()
  return { bytes, mimeType: format === 'png' ? 'image/png' : 'image/jpeg' }
}
