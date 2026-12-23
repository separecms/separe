// Google Fonts for share cards. The server downloads a family's regular (400) and bold (700) files from Google Fonts
// once, stores them as font file assets in the dataset (the media library, like an uploaded font) and records them in
// the plugin's store. A theme then names the family like a bundled one ("Playfair Display"), and cards render offline.
//
// Only two fixed hosts are contacted: fonts.googleapis.com (the CSS API, asked for TTF files) and fonts.gstatic.com
// (the files). A request carries the family name and nothing else: no cookies, no referrer, a generic user agent.
// Google Fonts are licensed under the SIL Open Font License or the Apache License 2.0, both fine for share images.
import { SeoError } from '../server/error.js'
import { BUNDLED_FONTS, fontKind } from './typefaces.js'

export const CSS_HOST = 'fonts.googleapis.com'
export const FILE_HOST = 'fonts.gstatic.com'
/** A generic user agent: the CSS API answers TTF files to clients it does not know (browsers get WOFF2, which Satori cannot read). */
const USER_AGENT = 'Separe share images (font download)'
/** The weights the built-in templates use: regular text and bold titles. */
export const WEIGHTS = [400, 700]
const ALL_WEIGHTS = [100, 200, 300, 400, 500, 600, 700, 800, 900]
const STORE_KEY = 'googleFonts'
const MAX_FILE = 10 * 1024 * 1024
export const FAMILY = /^[A-Za-z0-9][A-Za-z0-9 -]{0,47}$/

/**
 * Families the Studio suggests (any other Google family works too). The bundled three come first in the picker and
 * are not downloaded.
 */
export const SUGGESTED_FONTS = [
  ...['Roboto', 'Open Sans', 'Lato', 'Montserrat', 'Poppins', 'Raleway', 'Nunito', 'Work Sans', 'DM Sans', 'Manrope', 'Plus Jakarta Sans', 'Outfit',
    'Figtree', 'Rubik', 'Karla', 'Space Grotesk', 'IBM Plex Sans', 'Source Sans 3', 'Noto Sans', 'Mulish', 'Barlow', 'Archivo', 'Lexend', 'Sora',
    'Urbanist', 'Public Sans', 'Red Hat Display', 'Geist'].map((family) => ({ family, category: 'sans' })),
  ...['Playfair Display', 'Merriweather', 'Lora', 'Libre Baskerville', 'EB Garamond', 'Cormorant Garamond', 'Crimson Pro', 'Fraunces',
    'DM Serif Display', 'Noto Serif', 'Roboto Slab', 'Bitter', 'Spectral', 'Newsreader', 'Instrument Serif', 'Literata'].map((family) => ({ family, category: 'serif' })),
  ...['Bebas Neue', 'Oswald', 'Anton', 'Archivo Black', 'Abril Fatface', 'Syne', 'Unbounded', 'Bricolage Grotesque', 'Righteous', 'Caveat',
    'Dancing Script', 'Permanent Marker'].map((family) => ({ family, category: 'display' })),
  ...['JetBrains Mono', 'Fira Code', 'IBM Plex Mono', 'Space Mono', 'Roboto Mono', 'Source Code Pro', 'DM Mono', 'Inconsolata'].map((family) => ({ family, category: 'mono' })),
]

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)

let stub = null
/** Tests only: answer the Google Fonts requests with `fn(url, init)` instead of ctx.fetch (no network in tests). */
export function stubFontFetch(fn) { stub = typeof fn === 'function' ? fn : null }
const fetchOf = (ctx) => stub ?? ctx.fetch

/** A family name as Google writes it: trimmed, single spaces. */
export const cleanFamily = (v) => (typeof v === 'string' ? v.trim().replace(/\s+/g, ' ') : '')

/** Every installed family: { [family]: { family, datasets: { [dataset]: [{ weight, asset, from }] }, installedAt } }. */
export function installedFonts(ctx) {
  try { const v = ctx.store?.get(STORE_KEY); return isObj(v) ? v : {} } catch { return {} }
}

/** The files of an installed family in the caller's dataset ([{ weight, asset }]), or null. */
export function googleFiles(ctx, family) {
  if (typeof family !== 'string' || !family || BUNDLED_FONTS[family] || /^file-/.test(family)) return null
  const files = installedFonts(ctx)[family]?.datasets?.[ctx.dataset?.name ?? 'production']
  return Array.isArray(files) && files.length ? files.filter((f) => isObj(f) && typeof f.asset === 'string' && Number.isInteger(f.weight)) : null
}

/** The installed families for seo_card_templates and the Studio: weights, and whether this dataset has the files. */
export function fontList(ctx) {
  const ds = ctx.dataset?.name ?? 'production'
  return Object.values(installedFonts(ctx)).filter((f) => isObj(f) && typeof f.family === 'string').map((f) => {
    const files = Array.isArray(f.datasets?.[ds]) ? f.datasets[ds] : []
    return {
      family: f.family, source: 'google', installedAt: f.installedAt ?? null, inDataset: files.length > 0,
      weights: Object.fromEntries(files.map((x) => [x.weight, x.from ?? x.weight])), assets: [...new Set(files.map((x) => x.asset))],
      datasets: Object.keys(f.datasets ?? {}),
    }
  }).sort((a, b) => a.family.localeCompare(b.family))
}

const cssUrl = (family, axis) => `https://${CSS_HOST}/css2?family=${encodeURIComponent(family).replace(/%20/g, '+')}${axis}`

/** The @font-face rules of a CSS answer: normal style, a weight, a TTF/OTF/WOFF file on fonts.gstatic.com. */
export function parseFaces(css) {
  const out = []
  for (const block of String(css).match(/@font-face\s*\{[^}]*\}/g) ?? []) {
    const style = /font-style:\s*([a-z]+)/i.exec(block)?.[1] ?? 'normal'
    const weight = Number(/font-weight:\s*(\d{3})/.exec(block)?.[1])
    const src = /src:\s*url\(([^)]+)\)\s*format\(['"]?([a-z]+)['"]?\)/i.exec(block)
    if (style !== 'normal' || !Number.isInteger(weight) || !src) continue
    const url = src[1].replace(/^['"]|['"]$/g, '')
    let u
    try { u = new URL(url) } catch { continue }
    if (u.protocol !== 'https:' || u.hostname !== FILE_HOST) continue
    if (!['truetype', 'opentype', 'woff'].includes(src[2].toLowerCase())) continue
    if (!out.some((f) => f.weight === weight)) out.push({ weight, url: u.toString(), format: src[2].toLowerCase() })
  }
  return out
}

function unreachable(e, host) {
  if (e?.code === 'too_large') return new SeoError(422, 'seo_font_unusable', `A font file from ${host} is larger than ${MAX_FILE / 1024 / 1024} MB`, 'Pick another family, or upload a smaller TTF, OTF or WOFF file (a subset) on the Share images page')
  return new SeoError(502, 'seo_font_unreachable', `Google Fonts is unreachable: ${e?.message ?? e}`,
    `This server needs outbound HTTPS to ${CSS_HOST} and ${FILE_HOST}. Try again in a moment; without network access, download the TTF files from https://fonts.google.com and upload them on the Share images page`)
}

async function getCss(ctx, url) {
  let res
  try {
    res = await fetchOf(ctx)(url, { headers: { 'user-agent': USER_AGENT, accept: 'text/css' }, timeoutMs: 15_000, maxBytes: 256 * 1024, allowedHosts: [CSS_HOST] })
  } catch (e) { throw unreachable(e, CSS_HOST) }
  if (res.status === 400 || res.status === 404) return null // an unknown family, or a weight it does not have
  if (!res.ok) throw unreachable({ message: `${CSS_HOST} answered ${res.status}` }, CSS_HOST)
  return res.text()
}

/** The family's faces: 400 and 700 in one request; else every weight one by one (families without one of them). */
export async function findFaces(ctx, family) {
  const both = await getCss(ctx, cssUrl(family, `:wght@${WEIGHTS.join(';')}`))
  if (both !== null) {
    const faces = parseFaces(both)
    if (faces.length) return faces
  }
  const answers = await Promise.all(ALL_WEIGHTS.map((w) => getCss(ctx, cssUrl(family, `:wght@${w}`))))
  const faces = answers.filter((css) => css !== null).flatMap(parseFaces)
  if (!faces.length) {
    if (both === null && answers.every((css) => css === null)) {
      throw new SeoError(404, 'seo_font_unknown', `Google Fonts has no family "${family}"`, 'Check the spelling and capitals on https://fonts.google.com (e.g. "Playfair Display"); or upload a TTF, OTF or WOFF file')
    }
    throw new SeoError(422, 'seo_font_weight_unavailable', `Google Fonts has no regular-style file of "${family}" that share cards can use`, 'Pick another family, or upload a TTF, OTF or WOFF file')
  }
  return faces
}

/** Which file serves each weight the templates use: the exact weight, else the nearest (bold: the heaviest near 700). */
export function pickWeights(faces) {
  const near = (target) => [...faces].sort((a, b) => Math.abs(a.weight - target) - Math.abs(b.weight - target) || b.weight - a.weight)[0]
  return Object.fromEntries(WEIGHTS.map((w) => [w, near(w)]))
}

async function download(ctx, url) {
  let res
  try {
    res = await fetchOf(ctx)(url, { headers: { 'user-agent': USER_AGENT }, timeoutMs: 30_000, maxBytes: MAX_FILE, allowedHosts: [FILE_HOST] })
  } catch (e) { throw unreachable(e, FILE_HOST) }
  if (!res.ok) throw unreachable({ message: `${FILE_HOST} answered ${res.status}` }, FILE_HOST)
  const bytes = new Uint8Array(await res.arrayBuffer())
  const kind = fontKind(bytes)
  if (!kind || kind === 'woff2') throw new SeoError(502, 'seo_font_unusable', `${FILE_HOST} sent ${kind === 'woff2' ? 'a WOFF2 file' : 'something that is not a font'}`, 'Try again later, or download the TTF files from https://fonts.google.com and upload them')
  return { bytes, kind }
}

const slugOf = (family) => family.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')

/**
 * Install a Google font in the caller's dataset (admin): find its 400 and 700 files, download them, store them as
 * font file assets and record them. Installing again is a no-op for the same files (assets are deduplicated by content).
 * `dryRun` only asks the CSS API which files it would download.
 */
export async function installGoogleFont(ctx, { family: raw, dryRun = false } = {}) {
  const family = cleanFamily(raw)
  if (!family) throw new SeoError(400, 'bad_request', 'Pass family: the name of a Google font', 'e.g. { "family": "Playfair Display" }; browse https://fonts.google.com')
  if (!FAMILY.test(family)) throw new SeoError(400, 'bad_request', `"${family.slice(0, 60)}" is not a font family name`, 'Family names are letters, digits, spaces and hyphens, at most 48 characters, as on https://fonts.google.com')
  if (BUNDLED_FONTS[family]) return { family, bundled: true, installed: false, dryRun: !!dryRun, files: [], note: `${family} ships with Separe; there is nothing to download` }
  if (typeof fetchOf(ctx) !== 'function') throw new SeoError(501, 'seo_font_unreachable', 'This server cannot make outbound requests for plugins', 'Update Separe (plugin API 2 provides ctx.fetch), or upload the font file instead')
  const faces = await findFaces(ctx, family)
  const picked = pickWeights(faces)
  const substituted = WEIGHTS.filter((w) => picked[w].weight !== w).map((w) => ({ weight: w, uses: picked[w].weight }))
  const note = substituted.length ? `${family} has no ${substituted.map((s) => s.weight).join(' or ')} weight; ${substituted.map((s) => `${s.weight} uses ${s.uses}`).join(', ')}` : undefined
  const dataset = ctx.dataset?.name ?? 'production'
  if (dryRun) return { dryRun: true, family, dataset, files: WEIGHTS.map((w) => ({ weight: w, from: picked[w].weight, url: picked[w].url })), substituted, ...(note ? { note } : {}) }
  const byUrl = new Map()
  for (const w of WEIGHTS) {
    const face = picked[w]
    if (byUrl.has(face.url)) continue
    const { bytes, kind } = await download(ctx, face.url)
    const ext = kind === 'otf' ? 'otf' : kind === 'woff' ? 'woff' : 'ttf'
    const r = await ctx.assets.upload(bytes, { kind: 'file', filename: `${slugOf(family)}-${face.weight}.${ext}`, title: `${family} ${face.weight} (Google Fonts)` })
    byUrl.set(face.url, r.document._id)
  }
  const files = WEIGHTS.map((w) => ({ weight: w, asset: byUrl.get(picked[w].url), from: picked[w].weight }))
  const all = installedFonts(ctx)
  const prev = isObj(all[family]) ? all[family] : {}
  ctx.store.set(STORE_KEY, { ...all, [family]: { family, datasets: { ...(isObj(prev.datasets) ? prev.datasets : {}), [dataset]: files }, installedAt: new Date().toISOString() } })
  ctx.audit('font_install', { family, dataset, assets: [...byUrl.values()] })
  return { dryRun: false, family, installed: true, dataset, files, substituted, ...(note ? { note } : {}) }
}
