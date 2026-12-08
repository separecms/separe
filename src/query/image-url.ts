// TES-296: separe::imageUrl(image, { preset (TES-543), w, h, fit, fm, q, auto, dpr, blur, crop, "fp-x", "fp-y", … TES-319's parameters }) — an image URL with the field's crop and
// hotspot applied on the server, so clients in any language get the URL without porting the crop/hotspot math.
// It runs the SDK's own builder (sdk/image.js), so the URL is the one `createImageUrlBuilder(...).image(...)` makes
// for the same field with its asset dereferenced (the asset's default crop and hotspot apply when the field has none).
import { createImageUrlBuilder } from '../../sdk/image.js'
import type { DatasetView } from './evaluate.ts'
import { QueryError } from './lexer.ts'
import { isObj, type Obj } from '../lib/json.ts'

const FITS = ['clip', 'crop', 'fill', 'fillmax', 'max', 'min', 'scale']
const FORMATS = ['jpg', 'pjpg', 'png', 'webp', 'avif']
const NUMERIC = ['w', 'h', 'q', 'dpr', 'blur', 'min-w', 'max-w', 'min-h', 'max-h', 'sharp'] as const
const CROPS = ['top', 'bottom', 'left', 'right', 'center', 'focalpoint', 'entropy']
const KEYS = new Set([...NUMERIC, 'preset', 'fit', 'fm', 'auto', 'crop', 'fp-x', 'fp-y', 'bg', 'flip', 'or', 'sat', 'invert', 'pad'])
const HINT = 'separe::imageUrl(image, { "preset": "card" }) or separe::imageUrl(image, { "w": 800, "h": 600, "fit": "crop", "crop": "focalpoint", "fp-x": 0.7, "fp-y": 0.3, "fm": "webp", "q": 75, "auto": "format", "dpr": 2, "blur": 10, ' +
  '"min-w": 600, "max-h": 800, "bg": "ffffff", "flip": "h", "or": 90, "sharp": 20, "sat": -100, "invert": true, "pad": 10 }); every option is optional'

const BUILDER = createImageUrlBuilder({})

/** The asset document for an image field, a reference, an asset id or an asset document (null when unknown). */
function assetDoc(v: unknown, data: DatasetView): Obj | null {
  if (typeof v === 'string') return v.startsWith('image-') ? (data.byId(v) as Obj | undefined) ?? null : null
  if (!isObj(v)) return null
  if (typeof v._ref === 'string') return assetDoc(v._ref, data)
  if (typeof v._id === 'string' && typeof v.url === 'string') return v
  return null
}

function options(o: unknown): Obj {
  if (o == null) return {}
  if (!isObj(o)) throw new QueryError(`separe::imageUrl() options must be an object. ${HINT}`)
  for (const k of Object.keys(o)) if (!KEYS.has(k)) throw new QueryError(`separe::imageUrl() has no option "${k}". ${HINT}`)
  for (const k of NUMERIC) {
    const v = o[k]
    if (v != null && (typeof v !== 'number' || !Number.isFinite(v) || v <= 0 || v > 10_000)) throw new QueryError(`separe::imageUrl() option "${k}" must be a positive number. ${HINT}`)
  }
  if (o.fit != null && !FITS.includes(o.fit as string)) throw new QueryError(`separe::imageUrl() option "fit" must be one of ${FITS.join(', ')}`)
  if (o.fm != null && !FORMATS.includes(o.fm as string)) throw new QueryError(`separe::imageUrl() option "fm" must be one of ${FORMATS.join(', ')}`)
  // TES-020: crop modes and the focal point (Sanity's crop, fp-x, fp-y).
  if (o.crop != null && (typeof o.crop !== 'string' || !o.crop.split(',').every((m) => CROPS.includes(m)))) throw new QueryError(`separe::imageUrl() option "crop" must be one of ${CROPS.join(', ')} (edges combine as "top,left")`)
  for (const k of ['fp-x', 'fp-y']) {
    const v = o[k]
    if (v != null && (typeof v !== 'number' || !(v >= 0 && v <= 1))) throw new QueryError(`separe::imageUrl() option "${k}" must be a number from 0 to 1. ${HINT}`)
  }
  if ((o['fp-x'] == null) !== (o['fp-y'] == null)) throw new QueryError(`separe::imageUrl() options "fp-x" and "fp-y" go together. ${HINT}`)
  if (o.auto != null && o.auto !== 'format') throw new QueryError('separe::imageUrl() option "auto" can only be "format"')
  // TES-319.
  if (o.bg != null && (typeof o.bg !== 'string' || !/^#?([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/i.test(o.bg))) throw new QueryError('separe::imageUrl() option "bg" must be a hex colour: RGB, ARGB, RRGGBB or AARRGGBB')
  if (o.flip != null && !['h', 'v', 'hv'].includes(o.flip as string)) throw new QueryError('separe::imageUrl() option "flip" must be "h", "v" or "hv"')
  if (o.or != null && ![0, 90, 180, 270].includes(o.or as number)) throw new QueryError('separe::imageUrl() option "or" must be 0, 90, 180 or 270')
  if (o.sat != null && (typeof o.sat !== 'number' || !(o.sat >= -100 && o.sat <= 100))) throw new QueryError('separe::imageUrl() option "sat" must be a number from -100 to 100')
  if (o.pad != null && (typeof o.pad !== 'number' || !(o.pad >= 0 && o.pad <= 10_000))) throw new QueryError('separe::imageUrl() option "pad" must be a number of pixels from 0 to 10000')
  if (o.invert != null && typeof o.invert !== 'boolean') throw new QueryError('separe::imageUrl() option "invert" must be true or false')
  // TES-543: a named preset (settings.media.presets); the field's crop and hotspot are not added to a preset URL.
  if (o.preset != null && (typeof o.preset !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,39}$/.test(o.preset))) throw new QueryError('separe::imageUrl() option "preset" must be a preset name such as "card" (settings.media.presets)')
  return o
}

/**
 * The URL of `image` (an image field, a dereferenced field, an asset document, a reference or an asset id) with the
 * options applied, or null when it is not a Separe image. The base is the asset's `url`.
 */
export function imageUrl(image: unknown, opts: unknown, data: DatasetView): string | null {
  const o = options(opts)
  if (image == null) return null
  let source: Obj | null = null
  if (isObj(image) && 'asset' in image) {
    const asset = assetDoc(image.asset, data)
    if (!asset) return null
    source = { asset, crop: image.crop, hotspot: image.hotspot }
  } else {
    const asset = assetDoc(image, data)
    if (!asset) return null
    source = asset
  }
  let b = BUILDER.image(source as never)
  if (typeof o.preset === 'string') b = b.preset(o.preset)
  if (typeof o.w === 'number') b = b.width(o.w)
  if (typeof o.h === 'number') b = b.height(o.h)
  if (typeof o.fit === 'string') b = b.fit(o.fit as never)
  if (typeof o.fm === 'string') b = b.format(o.fm as never)
  if (typeof o.q === 'number') b = b.quality(o.q)
  if (o.auto === 'format') b = b.auto('format')
  if (typeof o.dpr === 'number') b = b.dpr(o.dpr)
  if (typeof o.blur === 'number') b = b.blur(o.blur)
  if (typeof o.crop === 'string') b = b.crop(o.crop as never)
  if (typeof o['fp-x'] === 'number' && typeof o['fp-y'] === 'number') b = b.focalPoint(o['fp-x'], o['fp-y'])
  if (typeof o['min-w'] === 'number') b = b.minWidth(o['min-w'])
  if (typeof o['max-w'] === 'number') b = b.maxWidth(o['max-w'])
  if (typeof o['min-h'] === 'number') b = b.minHeight(o['min-h'])
  if (typeof o['max-h'] === 'number') b = b.maxHeight(o['max-h'])
  if (typeof o.bg === 'string') b = b.bg(o.bg)
  if (typeof o.flip === 'string') { if (o.flip.includes('h')) b = b.flipHorizontal(); if (o.flip.includes('v')) b = b.flipVertical() }
  if (typeof o.or === 'number') b = b.orientation(o.or as never)
  if (typeof o.sharp === 'number') b = b.sharpen(o.sharp)
  if (typeof o.sat === 'number') b = b.saturation(o.sat)
  if (o.invert === true) b = b.invert(true)
  if (typeof o.pad === 'number') b = b.pad(o.pad)
  try {
    return b.url()
  } catch {
    return null // not a Separe image (no parseable asset id)
  }
}
