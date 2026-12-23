// Drawing a planned card: its fonts and images are read as the caller, the renderer draws it (render.js), and the bytes
// go to the disk cache (published cards) or stay in memory (previews, incomplete cards).
import { SeoError } from '../server/error.js'
import { OG_THEME_KEYS } from '../../../sdk/og.js'
import { cached, readCached } from './cache.js'
import { googleFiles } from './fonts.js'
import { ext } from './plan.js'
import { limiter } from './queue.js'
import { BUNDLED_FONTS, fontKind, fontsFor, imageDataUrl, renderCard, uploadedFamily } from './render.js'

const IMAGE_CACHE = new Map()

async function readAsset(ctx, id, { max }) {
  const k = `${ctx.project.id}\u0000${id}\u0000${max}`
  if (IMAGE_CACHE.has(k)) return IMAGE_CACHE.get(k)
  let url = ''
  try {
    const bytes = id.startsWith('brand:') ? await ctx.brand.read(id.split(':')[1]) : (await ctx.assets.read(id, { maxBytes: 40 * 1024 * 1024 })).bytes
    if (!bytes) throw new Error('the file is missing')
    url = await imageDataUrl(bytes, { max })
  } catch (e) {
    if (e?.status === 401 || e?.status === 403) throw e
    ctx.log.warn(`image ${id} could not be read for a share card: ${e.message}`)
    return '' // not remembered: a file that is missing for a moment must not blank the next cards too
  }
  IMAGE_CACHE.set(k, url)
  if (IMAGE_CACHE.size > 60) IMAGE_CACHE.delete(IMAGE_CACHE.keys().next().value)
  return url
}

async function fontFamily(ctx, value, uploads) {
  if (BUNDLED_FONTS[value]) return value
  const google = googleFiles(ctx, value)
  if (google) {
    try {
      const files = []
      for (const f of google) {
        const { bytes } = await ctx.assets.read(f.asset, { maxBytes: 12 * 1024 * 1024 })
        const kind = fontKind(bytes)
        if (!kind || kind === 'woff2') throw new Error(`${f.asset} is not a TTF, OTF or WOFF file`)
        files.push({ name: value, data: Buffer.from(bytes), weight: f.weight })
      }
      uploads.push(...files)
      return value
    } catch (e) { ctx.log.warn(`Google font ${value} could not be read: ${e.message}. Using Inter`) }
    return 'Inter'
  }
  if (typeof value === 'string' && /^file-/.test(value)) {
    try {
      const { bytes } = await ctx.assets.read(value, { maxBytes: 5 * 1024 * 1024 })
      const kind = fontKind(bytes)
      if (kind && kind !== 'woff2') { const name = uploadedFamily(value); uploads.push({ name, data: Buffer.from(bytes) }); return name }
      ctx.log.warn(`font ${value} is ${kind === 'woff2' ? 'WOFF2' : 'not a font'}; share cards need TTF, OTF or WOFF. Using Inter`)
    } catch (e) { ctx.log.warn(`font ${value} could not be read: ${e.message}. Using Inter`) }
  } else if (typeof value === 'string' && value) ctx.log.warn(`font ${value} is not installed; share cards use Inter. Install it with seo_card_font`)
  return 'Inter'
}

// Drawing a card is the expensive part (fonts and images are read, Satori lays out, sharp encodes): a few at a time,
// a short line behind them, and beyond that a request is told to come back instead of piling up in memory.
const MAX_RENDERS = 2
const MAX_WAITING = 40
const renderSlot = limiter(MAX_RENDERS, MAX_WAITING, () => new SeoError(503, 'seo_card_busy', 'Too many share cards are being rendered right now', 'Try again in a few seconds; a card that was rendered once is served from the cache'))

/** Render a plan to image bytes (images and fonts loaded as the caller). At most MAX_RENDERS run at once. */
export const renderPlan = (ctx, plan) => renderSlot(() => drawPlan(ctx, plan))

async function drawPlan(ctx, plan) {
  const uploads = []
  const heading = await fontFamily(ctx, plan.theme.headingFont, uploads)
  const body = await fontFamily(ctx, plan.theme.bodyFont, uploads)
  const [image, logo, fallbackImage] = await Promise.all([
    plan.images.image ? readAsset(ctx, plan.images.image, { max: Math.max(plan.size.width, plan.size.height) }) : '',
    plan.images.logo ? readAsset(ctx, plan.images.logo, { max: 400 }) : '',
    plan.images.fallbackImage ? readAsset(ctx, plan.images.fallbackImage, { max: Math.max(plan.size.width, plan.size.height) }) : '',
  ])
  const values = { ...plan.values, image, logo }
  for (const k of OG_THEME_KEYS) values[`theme.${k}`] = plan.theme[k]
  Object.assign(values, { 'theme.headingFont': heading, 'theme.bodyFont': body, 'theme.logo': logo, 'theme.fallbackImage': fallbackImage })
  const out = await renderCard({ template: plan.template, values, fonts: fontsFor([heading, body], uploads), size: plan.size, format: plan.format })
  // TES-471: an image the card names that could not be read (a file not stored yet, a storage hiccup) makes the card
  // incomplete: it is served, but not cached on disk, so the card is drawn again once the image is readable.
  const incomplete = (!!plan.images.image && !image) || (!!plan.images.logo && !logo) || (!!plan.images.fallbackImage && !fallbackImage)
  return { ...out, incomplete }
}

/** How long an incomplete card is served from memory before it is drawn again (its image may be readable by then). */
export const INCOMPLETE_RETRY_MS = 60_000
const INCOMPLETE = new Map()
/** For tests: forget the incomplete cards held in memory (as if INCOMPLETE_RETRY_MS had passed). */
export const resetIncompleteCards = () => INCOMPLETE.clear()

/**
 * A published card's bytes, from the disk cache or rendered once into it. A card drawn without one of its images is
 * not written to the disk cache: it is kept in memory for INCOMPLETE_RETRY_MS (so a burst of requests does not redraw
 * it each time) and drawn again after that. `{ bytes, cached, incomplete }`.
 */
export async function publishedCard(ctx, plan, { now = Date.now() } = {}) {
  const k = `${ctx.cacheDir}\u0000${plan.key}`
  const held = INCOMPLETE.get(k)
  if (held && now - held.at < INCOMPLETE_RETRY_MS && !readCached(ctx.cacheDir, plan.key, ext(plan))) return { bytes: held.bytes, cached: true, incomplete: true }
  const r = await cached(ctx.cacheDir, plan.key, ext(plan), () => renderPlan(ctx, plan))
  if (r.incomplete) {
    INCOMPLETE.set(k, { bytes: r.bytes, at: now })
    if (INCOMPLETE.size > 50) INCOMPLETE.delete(INCOMPLETE.keys().next().value)
  } else INCOMPLETE.delete(k)
  return r
}

const PREVIEWS = new Map()
/** A preview (drafts, unsaved settings): rendered in memory, never written to disk; a small LRU absorbs repeats. */
export async function previewCard(ctx, plan) {
  const disk = plan.perspective === 'published' ? readCached(ctx.cacheDir, plan.key, ext(plan)) : null
  if (disk) return disk
  const k = `${ctx.project.id}\u0000${plan.key}`
  if (PREVIEWS.has(k)) return PREVIEWS.get(k)
  const { bytes, incomplete } = await renderPlan(ctx, plan)
  if (incomplete) return bytes // TES-471: drawn again next time, when the image may be readable
  PREVIEWS.set(k, bytes)
  if (PREVIEWS.size > 24) PREVIEWS.delete(PREVIEWS.keys().next().value)
  return bytes
}
