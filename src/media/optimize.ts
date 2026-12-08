// QQ: image optimization without a CDN. Two project settings under settings.media (docs/guides/images-and-media.md
// § Image optimization):
//
// - delivery: a plain image URL (no transform parameters) serves an optimized rendition: AVIF or WebP by the
//   browser's Accept header, the long edge capped (never enlarged), quality 80. `?original=1` (or `dl`) serves the
//   stored file. Animated images and SVG are always served as stored.
// - Animated images (GIF, animated WebP) are served as uploaded at every image URL, whatever the transform parameters:
//   only an explicit fm=jpg, pjpg or png makes a still of the first frame, for a poster (servesStored).
// - upload: a raster upload whose long edge is above the limit is stored downscaled (same format, JPEG/WebP/AVIF at
//   high quality, PNG lossless, EXIF orientation applied). Smaller images are stored byte for byte.
import sharp from 'sharp'
import type { TransformParams } from './media.ts'

import type { DeliverySettings } from './settings.ts'

// ---------------------------------------------------------------- delivery

/** The transform behind a plain image URL: fit=max inside maxDimension² (never enlarged), auto=format, the quality. */
export function deliveryTransform(d: DeliverySettings, accept: string): TransformParams {
  const fm = accept.includes('image/avif') ? 'avif' : accept.includes('image/webp') ? 'webp' : undefined
  return { w: d.maxDimension, h: d.maxDimension, fit: 'max', fm, q: d.quality, dpr: 1 }
}

/** `?original=1` (or true, or an empty value): serve the stored file. `original=0` is the optimized rendition. */
export function wantsOriginal(q: URLSearchParams): boolean {
  const v = q.get('original')
  return v !== null && !['0', 'false'].includes(v.trim().toLowerCase())
}

// Stored files are content-addressed and never change, so "is it animated?" is asked once per file.
const animatedCache = new Map<string, boolean>()
/**
 * An image URL of an animated source with these parameters serves the stored file: always, except an explicit
 * `fm=jpg`, `pjpg` or `png`, which gives a still of the first frame (a poster). Transforms keep one frame, so the
 * animation is kept by not transforming (docs/guides/images-and-media.md § Animated images).
 */
export function servesStored(q: URLSearchParams): boolean {
  const fm = q.get('fm')?.trim().toLowerCase()
  return fm !== 'jpg' && fm !== 'jpeg' && fm !== 'pjpg' && fm !== 'png'
}

/** True for multi-frame images (animated GIF, WebP, AVIF): they are delivered as stored (a rendition keeps one frame). */
export async function isAnimated(path: string, ext: string): Promise<boolean> {
  if (ext !== 'gif' && ext !== 'webp' && ext !== 'avif') return false
  const hit = animatedCache.get(path)
  if (hit !== undefined) return hit
  let animated = false
  try { animated = ((await sharp(path, { limitInputPixels: 100e6 }).metadata()).pages ?? 1) > 1 } catch { /* unreadable: the original is served */ animated = true }
  if (animatedCache.size >= 10_000) animatedCache.clear()
  animatedCache.set(path, animated)
  return animated
}

// ---------------------------------------------------------------- upload

export interface ImageSize { width: number; height: number; size: number }
interface ShrinkResult { bytes: Uint8Array; from: ImageSize; to: ImageSize }

/** Raster formats whose stored original may be downscaled (GIF and SVG never are). */
const RESIZABLE = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif'])

/**
 * Downscales an uploaded raster image whose long edge is above `maxDimension`, in its own format: JPEG and WebP at
 * quality 90, AVIF at 70 (about the same visual quality), PNG lossless. The EXIF orientation is applied. Metadata
 * follows settings.media.metadata (kept with "keep", else only the ICC colour profile). Returns null when nothing is done: small images,
 * animations, other formats, unreadable files, or when the result would not be smaller than the upload.
 * `from.size` is the size of the file as uploaded (`uploadedSize`).
 */
export async function shrinkOriginal(bytes: Uint8Array, mime: string, opts: { maxDimension: number; keepMetadata?: boolean; credit?: { artist?: string; copyright?: string }; uploadedSize?: number }): Promise<ShrinkResult | null> {
  if (!RESIZABLE.has(mime)) return null
  let meta: Awaited<ReturnType<ReturnType<typeof sharp>['metadata']>>
  try { meta = await sharp(bytes, { limitInputPixels: 100e6 }).metadata() } catch { return null }
  if ((meta.pages ?? 1) > 1 || !meta.width || !meta.height) return null
  let width = meta.width, height = meta.height
  if ((meta.orientation ?? 1) >= 5) [width, height] = [height, width]
  const max = Math.max(1, Math.round(opts.maxDimension))
  if (Math.max(width, height) <= max) return null
  let img = sharp(bytes, { limitInputPixels: 100e6 }).autoOrient().resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
  img = opts.keepMetadata ? img.keepMetadata() : img.keepIccProfile()
  const c = opts.credit
  if (!opts.keepMetadata && (c?.artist || c?.copyright)) img = img.withExif({ IFD0: { ...(c.artist ? { Artist: c.artist } : {}), ...(c.copyright ? { Copyright: c.copyright } : {}) } })
  if (mime === 'image/jpeg') img = img.jpeg({ quality: 90, mozjpeg: true })
  else if (mime === 'image/png') img = img.png({ compressionLevel: 9 })
  else if (mime === 'image/webp') img = img.webp({ quality: 90 })
  else img = img.avif({ quality: 70 })
  const { data, info } = await img.toBuffer({ resolveWithObject: true })
  if (data.byteLength >= bytes.byteLength) return null // re-encoding made it larger (e.g. an 8-bit palette PNG): keep the upload
  return {
    bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength),
    from: { width, height, size: opts.uploadedSize ?? bytes.byteLength },
    to: { width: info.width, height: info.height, size: data.byteLength },
  }
}
