// Drawing a planned card: its fonts and images are read as the caller, the renderer draws it (render.js), and the bytes
// go to the disk cache (published cards) or stay in memory (previews, incomplete cards).
import { SeoError } from '../server/error.js'
import { OG_THEME_KEYS } from '../../../sdk/og.js'
import { cached, readCached } from './cache.js'
import { onAccent } from './config.js'
import { googleFiles } from './fonts.js'
import { byteCache } from './memory.js'
import { FALLBACK_PICTURE, PICTURE, imageDataUrl } from './pictures.js'
import { ext } from './plan.js'
import { BACKGROUND, PREVIEW, WEBSITE, renderQueue } from './queue.js'
import { renderCard } from './render.js'
import { BUNDLED_FONTS, fontKind, uploadedFamily } from './typefaces.js'

/** Pictures cut for a card, and the files of uploaded and installed fonts, kept between cards. */
const PICTURES = byteCache(32 * 1024 * 1024)
const FONT_FILES = byteCache(24 * 1024 * 1024)

/** A picture the plan names as a data URL, cut to `box` around the hotspot in `frame`; '' when its file cannot be read. */
async function readPicture(ctx, id, { max, box = null, frame = null }) {
  const k = JSON.stringify([ctx.project.id, id, max, box, frame])
  const known = PICTURES.get(k)
  if (known) return known
  try {
    const bytes = id.startsWith('brand:') ? await ctx.brand.read(id.split(':')[1]) : (await ctx.assets.read(id, { maxBytes: 40 * 1024 * 1024 })).bytes
    if (!bytes) throw new Error('the file is missing')
    const url = await imageDataUrl(bytes, { max, box, frame })
    PICTURES.set(k, url)
    return url
  } catch (e) {
    if (e?.status === 401 || e?.status === 403) throw e
    ctx.log.warn(`image ${id} could not be read for a share card: ${e.message}`)
    return '' // not remembered: a file that is missing for a moment must not blank the next cards too
  }
}

/** The bytes of a font file. The same buffer each time while it is remembered: the renderer keeps what it parsed by it. */
async function readFont(ctx, id, maxBytes) {
  const k = `${ctx.project.id}\u0000${ctx.dataset?.name ?? ''}\u0000${id}`
  const asset = ctx.assets.get(id)
  const known = asset && asset.visibility !== 'private' ? FONT_FILES.get(k) : undefined
  if (known) return known
  const bytes = Buffer.from((await ctx.assets.read(id, { maxBytes })).bytes)
  FONT_FILES.set(k, bytes)
  return bytes
}

async function fontFamily(ctx, value, uploads) {
  if (BUNDLED_FONTS[value]) return value
  const google = googleFiles(ctx, value)
  if (google) {
    try {
      const files = []
      for (const f of google) {
        const data = await readFont(ctx, f.asset, 12 * 1024 * 1024)
        const kind = fontKind(data)
        if (!kind || kind === 'woff2') throw new Error(`${f.asset} is not a TTF, OTF or WOFF file`)
        files.push({ name: value, data, weight: f.weight })
      }
      uploads.push(...files)
      return value
    } catch (e) { ctx.log.warn(`Google font ${value} could not be read: ${e.message}. Using Inter`) }
    return 'Inter'
  }
  if (typeof value === 'string' && /^file-/.test(value)) {
    try {
      const data = await readFont(ctx, value, 5 * 1024 * 1024)
      const kind = fontKind(data)
      if (kind && kind !== 'woff2') { const name = uploadedFamily(value); uploads.push({ name, data }); return name }
      ctx.log.warn(`font ${value} is ${kind === 'woff2' ? 'WOFF2' : 'not a font'}; share cards need TTF, OTF or WOFF. Using Inter`)
    } catch (e) { ctx.log.warn(`font ${value} could not be read: ${e.message}. Using Inter`) }
  } else if (typeof value === 'string' && value) ctx.log.warn(`font ${value} is not installed; share cards use Inter. Install it with seo_card_font`)
  return 'Inter'
}

/** The fonts of a plan: the family names a template uses, and the files that do not ship with the plugin. */
export async function cardFonts(ctx, plan) {
  const uploads = []
  const heading = await fontFamily(ctx, plan.theme.headingFont, uploads)
  const body = await fontFamily(ctx, plan.theme.bodyFont, uploads)
  return { heading, body, uploads }
}

// Drawing a card is the expensive part (fonts and images are read, Satori lays out, sharp encodes): two at a time,
// a line behind them, and beyond that a request is told to come back instead of piling up in memory. Two, also with many
// cores: every encoder takes one of the four threads Node reads files with. While two draw, a small file is read in 1 to
// 3 ms, with three in 5 to 6 ms, with four in 20 ms and more.
export const RENDER_LIMITS = { atOnce: 2, waiting: 64, waitMs: 8000, retryAfter: 2 }
const queue = renderQueue({
  max: RENDER_LIMITS.atOnce, maxWaiting: RENDER_LIMITS.waiting, maxWaitMs: RENDER_LIMITS.waitMs,
  busy: () => new SeoError(503, 'seo_card_busy', 'Too many share cards are being rendered right now', `Try again in ${RENDER_LIMITS.retryAfter} seconds; a card that was rendered once is served from the cache`, { retryAfter: RENDER_LIMITS.retryAfter }),
})
/** Run a piece of rendering in its turn: `lane` is PREVIEW, WEBSITE or BACKGROUND (queue.js). */
export const inTurn = (ctx, lane, fn, key = null) => queue(fn, { lane, group: ctx.project.id, key })

async function drawPlan(ctx, plan) {
  const { heading, body, uploads } = await cardFonts(ctx, plan)
  const { images, frames, size } = plan
  const logo = images.logo ? await readPicture(ctx, images.logo, { max: 400 }) : ''
  const values = { ...plan.values, logo, image: images.image ? PICTURE : '' }
  for (const k of OG_THEME_KEYS) values[`theme.${k}`] = plan.theme[k]
  Object.assign(values, { 'theme.headingFont': heading, 'theme.bodyFont': body, 'theme.logo': logo, 'theme.fallbackImage': images.fallbackImage ? FALLBACK_PICTURE : '', 'theme.onAccent': onAccent(plan.theme) })
  // The template decides which pictures it shows and how large, so they are read while it is drawn. One that cannot be
  // read counts as no picture: the card is laid out again as a document without one.
  const unreadable = new Set()
  const framed = { [PICTURE]: frames.image, [FALLBACK_PICTURE]: frames.fallbackImage }
  const picture = async (which, box) => {
    const url = await readPicture(ctx, which === PICTURE ? images.image : images.fallbackImage, { max: Math.max(size.width, size.height), box, frame: framed[which] })
    if (!url) unreadable.add(which === PICTURE ? 'image' : 'theme.fallbackImage')
    return url
  }
  const draw = () => renderCard({ template: plan.template, values, uploads, size, format: plan.format, picture, frames: framed })
  let out = await draw()
  if (!out) { for (const k of unreadable) values[k] = ''; out = await draw() }
  // TES-471: an image the card names that could not be read (a file not stored yet, a storage hiccup) makes the card
  // incomplete: it is served, but not cached on disk, so the card is drawn again once the image is readable.
  return { ...out, incomplete: unreadable.size > 0 || (!!images.logo && !logo) }
}

/** How long an incomplete card is served from memory before it is drawn again (its image may be readable by then). */
export const INCOMPLETE_RETRY_MS = 60_000
const INCOMPLETE = new Map()
/** For tests: forget the incomplete cards held in memory (as if INCOMPLETE_RETRY_MS had passed). */
export const resetIncompleteCards = () => INCOMPLETE.clear()

/**
 * A published card's bytes, from the disk cache or rendered once into it. A card drawn without one of its images is
 * not written to the disk cache: it is kept in memory for INCOMPLETE_RETRY_MS (so a burst of requests does not redraw
 * it each time) and drawn again after that. `ahead`: nobody waits for it, so it is drawn after everything else.
 * `{ bytes, cached, incomplete }`.
 */
export async function publishedCard(ctx, plan, { now = Date.now(), ahead = false } = {}) {
  const k = `${ctx.cacheDir}\u0000${plan.key}`
  const held = INCOMPLETE.get(k)
  if (held && now - held.at < INCOMPLETE_RETRY_MS && !readCached(ctx.cacheDir, plan.key, ext(plan))) return { bytes: held.bytes, cached: true, incomplete: true }
  const r = await cached(ctx.cacheDir, plan.key, ext(plan), (id) => inTurn(ctx, ahead ? BACKGROUND : WEBSITE, () => drawPlan(ctx, plan), id), (id) => { if (!ahead) queue.hurry(id, WEBSITE) })
  if (r.incomplete) {
    INCOMPLETE.set(k, { bytes: r.bytes, at: now })
    if (INCOMPLETE.size > 50) INCOMPLETE.delete(INCOMPLETE.keys().next().value)
  } else INCOMPLETE.delete(k)
  return r
}

const PREVIEWS = byteCache(8 * 1024 * 1024)
/** A preview (drafts, unsaved settings): rendered in memory, never written to disk; the last ones absorb repeats. */
export async function previewCard(ctx, plan) {
  const disk = plan.perspective === 'published' ? readCached(ctx.cacheDir, plan.key, ext(plan)) : null
  if (disk) return disk
  const k = `${ctx.project.id}\u0000${plan.key}`
  const known = PREVIEWS.get(k)
  if (known) return known
  const { bytes, incomplete } = await inTurn(ctx, PREVIEW, () => drawPlan(ctx, plan))
  if (!incomplete) PREVIEWS.set(k, bytes) // TES-471: else drawn again next time, when the image may be readable
  return bytes
}
