// Image helpers on the server's sharp: previews and inputs for providers.
import { fail, sharp } from './core.js'
import { ratioValue } from './presets.js'

const LIMIT = { limitInputPixels: 100e6 }

/** Width and height (EXIF orientation applied). */
export async function probe(input) {
  const m = await sharp(input, LIMIT).metadata()
  let { width = 0, height = 0 } = m
  if ((m.orientation ?? 1) >= 5) [width, height] = [height, width]
  if (!width || !height) throw fail(502, 'ai_assets_bad_response', 'Could not read the image dimensions')
  return { width, height }
}

/** A small WebP data URL for the Studio's candidate grid (the full image stays on the server until saved). */
export async function previewDataUrl(bytes, size = 512) {
  const buf = await sharp(bytes, LIMIT).rotate().resize({ width: size, height: size, fit: 'inside', withoutEnlargement: true }).webp({ quality: 72 }).toBuffer()
  return `data:image/webp;base64,${buf.toString('base64')}`
}

/** An input image for an edit endpoint: PNG, at most `maxSide` px on the long side. */
export async function editInput(input, maxSide = 2048) {
  const buf = await sharp(input, LIMIT).rotate().resize({ width: maxSide, height: maxSide, fit: 'inside', withoutEnlargement: true }).png().toBuffer()
  const { width, height } = await probe(buf)
  return { bytes: new Uint8Array(buf), mimeType: 'image/png', width, height }
}

/**
 * Pixels to add on each side so that `width`×`height` reaches the aspect ratio `ratio` (outpainting). Each side stays
 * within `maxSide` (Stability allows 2000); `scale` < 1 says the input must be shrunk first.
 */
export function outpaintPadding(width, height, ratio, maxSide = 2000) {
  const r = ratioValue(ratio)
  let left = 0, right = 0, up = 0, down = 0
  if (width / height < r) { const add = Math.round(height * r) - width; left = Math.floor(add / 2); right = add - left }
  else if (width / height > r) { const add = Math.round(width / r) - height; up = Math.floor(add / 2); down = add - up }
  const biggest = Math.max(left, right, up, down)
  const scale = biggest > maxSide ? maxSide / biggest : 1
  if (scale < 1) [left, right, up, down] = [left, right, up, down].map((v) => Math.floor(v * scale))
  return { left, right, up, down, scale, changed: left + right + up + down > 0 }
}

// ------------------------------------------------------------------------------------------------ mock rendering

/** A deterministic test image: a gradient with one bright subject disc, placed by the seed. */
export async function mockImage(seed, aspectRatio = '1:1', { transparent = false } = {}) {
  const r = ratioValue(aspectRatio)
  const width = r >= 1 ? 768 : Math.round(768 * r), height = r >= 1 ? Math.round(768 / r) : 768
  const h = hashInts(seed)
  const hue = h[0] % 360
  const cx = 0.2 + (h[1] % 60) / 100, cy = 0.2 + (h[2] % 60) / 100
  const rad = Math.round(Math.min(width, height) * 0.14)
  const bg = transparent ? '' : `<defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="hsl(${hue},55%,82%)"/><stop offset="1" stop-color="hsl(${(hue + 50) % 360},45%,62%)"/></linearGradient></defs><rect width="100%" height="100%" fill="url(#g)"/>`
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}">${bg}<circle cx="${Math.round(cx * width)}" cy="${Math.round(cy * height)}" r="${rad}" fill="hsl(${(hue + 180) % 360},90%,48%)"/><circle cx="${Math.round(cx * width - rad * 0.3)}" cy="${Math.round(cy * height - rad * 0.3)}" r="${Math.round(rad * 0.25)}" fill="#fff" fill-opacity="0.7"/></svg>`
  const buf = await sharp(Buffer.from(svg)).png().toBuffer()
  return { bytes: new Uint8Array(buf), mimeType: 'image/png', subject: { x: cx, y: cy } }
}

function hashInts(seed) {
  let a = 2166136261
  const out = []
  for (let i = 0; i < 3; i++) {
    for (const ch of `${seed}:${i}`) { a ^= ch.charCodeAt(0); a = Math.imul(a, 16777619) >>> 0 }
    out.push(a)
  }
  return out
}
