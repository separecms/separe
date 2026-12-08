// Image helpers on the server's sharp: previews, inputs for providers, hotspot detection and validation.
import { fail, sharp, normalizeHotspot } from './core.js'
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

/** A JPEG for vision models: at most 1024 px, EXIF orientation applied, metadata dropped. */
export async function visionInput(input) {
  const buf = await sharp(input, LIMIT).rotate().flatten({ background: '#ffffff' }).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer()
  return { mimeType: 'image/jpeg', data: buf.toString('base64'), bytes: new Uint8Array(buf) }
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

/**
 * A local, free and deterministic hotspot: colour-contrast saliency. The image is shrunk to 64×64, the colour of its
 * border is taken as the background, and the pixels that differ most from it form the subject (weighted centre, and
 * the box around 90 % of them). Good for a subject on a calm background; the `ai` method is better for busy
 * photos. Used as the `saliency` method and as the fallback when no vision model is available.
 */
export async function saliencyHotspot(input) {
  const N = 64
  const { data } = await sharp(input, LIMIT).rotate().flatten({ background: '#ffffff' }).resize(N, N, { fit: 'fill' }).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  const px = (x, y) => { const i = (y * N + x) * 3; return [data[i], data[i + 1], data[i + 2]] }
  const bg = [0, 0, 0]
  let n = 0
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    if (x > 3 && x < N - 4 && y > 3 && y < N - 4) continue
    const c = px(x, y); bg[0] += c[0]; bg[1] += c[1]; bg[2] += c[2]; n++
  }
  for (let i = 0; i < 3; i++) bg[i] /= n
  const pts = []
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const c = px(x, y)
    pts.push({ x, y, d: Math.hypot(c[0] - bg[0], c[1] - bg[1], c[2] - bg[2]) })
  }
  // The subject: pixels well above the typical difference (gradients and texture stay below the cut).
  const mean = pts.reduce((a, p) => a + p.d, 0) / pts.length
  const sd = Math.sqrt(pts.reduce((a, p) => a + (p.d - mean) ** 2, 0) / pts.length)
  const t = Math.max(30, mean + sd)
  const hot = pts.filter((p) => p.d >= t)
  if (hot.length < 4) return validateHotspot({ x: 0.5, y: 0.5, width: 1, height: 1 })
  const w = hot.reduce((a, p) => a + p.d * p.d, 0)
  const cx = hot.reduce((a, p) => a + p.x * p.d * p.d, 0) / w, cy = hot.reduce((a, p) => a + p.y * p.d * p.d, 0) / w
  const q = (arr, f) => arr[Math.min(arr.length - 1, Math.max(0, Math.floor(arr.length * f)))]
  const xs = hot.map((p) => p.x).sort((a, b) => a - b), ys = hot.map((p) => p.y).sort((a, b) => a - b)
  const bw = (q(xs, 0.95) - q(xs, 0.05) + 1) / N, bh = (q(ys, 0.95) - q(ys, 0.05) + 1) / N
  return validateHotspot({ x: (cx + 0.5) / N, y: (cy + 0.5) / N, width: Math.min(1, bw * 1.3), height: Math.min(1, bh * 1.3) })
}

/**
 * Clean a hotspot from a model: numbers 0–1, the box kept inside the image (shrunk, never moved), at least 5 % on each
 * side. Returns the core's normalized shape `{ x, y, width, height }` (centre and size, fractions of the image).
 */
export function validateHotspot(raw) {
  if (!raw || typeof raw !== 'object') throw fail(502, 'ai_assets_invalid_hotspot', 'The model did not return a hotspot')
  const num = (v, name) => {
    const n = typeof v === 'string' ? Number(v) : v
    if (typeof n !== 'number' || !Number.isFinite(n)) throw fail(502, 'ai_assets_invalid_hotspot', `The hotspot ${name} is not a number`)
    return n
  }
  const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v))
  const x = clamp(num(raw.x, 'x'), 0, 1), y = clamp(num(raw.y, 'y'), 0, 1)
  let w = clamp(num(raw.width ?? 0.5, 'width'), 0.05, 1), h = clamp(num(raw.height ?? 0.5, 'height'), 0.05, 1)
  w = Math.max(0.05, Math.min(w, 2 * Math.min(x, 1 - x) || 0.05))
  h = Math.max(0.05, Math.min(h, 2 * Math.min(y, 1 - y) || 0.05))
  return normalizeHotspot({ x, y, width: w, height: h })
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
