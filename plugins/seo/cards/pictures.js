// The pictures of a card, read as the caller and cut to the box they fill: the crop and the hotspot an editor set decide
// what stays, with the same maths as the website's image helper (sdk/image.js). Cutting here also means the renderer
// gets as few pixels as the card shows.
import { createRequire } from 'node:module'
import { computeRect } from '../../../sdk/image.js'

/** Stands for the document's picture (and the fallback picture) in a bound template until fitPictures() puts one in. */
export const PICTURE = 'data:separe/picture'
export const FALLBACK_PICTURE = 'data:separe/fallback'

let sharpModule = null
/** sharp is a dependency of the server; resolve it from the server, not from the plugin's folder. */
export function sharp() {
  sharpModule ??= createRequire(import.meta.url)('sharp')
  return sharpModule
}

const isObj = (v) => !!v && typeof v === 'object' && !Array.isArray(v)
const NO_CROP = { left: 0, top: 0, right: 0, bottom: 0 }, CENTRE = { x: 0.5, y: 0.5, width: 1, height: 1 }
const numbers = (v, defaults) => Object.fromEntries(Object.entries(defaults).map(([k, d]) => [k, typeof v?.[k] === 'number' && Number.isFinite(v[k]) ? Math.min(1, Math.max(0, v[k])) : d]))

/**
 * The part of a picture an editor chose: `{ crop, hotspot }`, or null for the whole picture around its centre. As on the
 * website, a field that sets neither uses the file's own (its settings in the media library).
 */
export function frameOf(value, asset) {
  const own = isObj(value) && (isObj(value.crop) || isObj(value.hotspot)) ? value : asset
  const crop = numbers(own?.crop, NO_CROP), hotspot = numbers(own?.hotspot, CENTRE)
  const none = Object.values(crop).every((x) => x === 0) && hotspot.x === 0.5 && hotspot.y === 0.5
  return none || crop.left + crop.right >= 1 || crop.top + crop.bottom >= 1 ? null : { crop, hotspot }
}

/** A picture as a data URL: at most `max` px on its longest side; PNG when it has transparency (logos). */
export async function imageDataUrl(bytes, { max = 1200, box = null, frame = null } = {}) {
  const s = sharp()
  const input = Buffer.from(bytes), opts = { failOn: 'none', limitInputPixels: 100_000_000 }
  const meta = await s(input, opts).metadata()
  const { width, height } = meta.autoOrient ?? meta
  let img = s(input, opts).rotate()
  if (box || frame) {
    const rect = computeRect({ asset: { width, height }, crop: frame?.crop ?? NO_CROP, hotspot: frame?.hotspot ?? CENTRE }, box?.width, box?.height)
    // The whole picture is made small first and then cut (never larger than it is): JPEG files decode at a fraction then.
    const k = Math.min(1, box ? Math.max(box.width / rect.width, box.height / rect.height) : max / Math.max(rect.width, rect.height))
    const w = Math.max(1, Math.round(width * k)), h = Math.max(1, Math.round(height * k))
    const left = Math.min(w - 1, Math.max(0, Math.round(rect.left * k))), top = Math.min(h - 1, Math.max(0, Math.round(rect.top * k)))
    const cut = { left, top, width: Math.min(w - left, Math.max(1, Math.round(rect.width * k))), height: Math.min(h - top, Math.max(1, Math.round(rect.height * k))) }
    if (k < 1) img = img.resize(w, h, { fit: 'fill' })
    if (cut.width < w || cut.height < h) img = img.extract(cut)
  } else img = img.resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true })
  const png = meta.hasAlpha || meta.format === 'svg'
  const out = png ? await img.png().toBuffer() : await img.jpeg({ quality: 88 }).toBuffer()
  return `data:image/${png ? 'png' : 'jpeg'};base64,${out.toString('base64')}`
}

const PICTURES = new Set([PICTURE, FALLBACK_PICTURE])

/** The hotspot inside the crop as a CSS object-position: for a picture that is cut by the renderer (a size in percent). */
function positionOf({ crop, hotspot }) {
  const at = (centre, from, to) => `${Math.round(100 * Math.min(1, Math.max(0, (centre - from) / (1 - from - to))))}%`
  return `${at(hotspot.x, crop.left, crop.right)} ${at(hotspot.y, crop.top, crop.bottom)}`
}

/** The box a picture covers in whole pixels, or null (a template that shows the whole picture, or sizes it in percent). */
function boxOf({ style = {}, width, height }) {
  const w = typeof style.width === 'number' ? style.width : width, h = typeof style.height === 'number' ? style.height : height
  return style.objectFit === 'cover' && w > 0 && h > 0 ? { width: Math.round(w), height: Math.round(h) } : null
}

/**
 * Put the pictures into a bound tree: `load(PICTURE | FALLBACK_PICTURE, box)` answers a data URL, or '' when the file
 * cannot be read; the answer is null then (the card has to be laid out without it). `frames` has the crop and hotspot of each.
 */
export async function fitPictures(root, load, frames = {}) {
  let complete = true
  const visit = async (node) => {
    if (!isObj(node)) return node
    const { src, children } = node.props
    if (node.type === 'img') {
      if (!PICTURES.has(src)) return node
      const box = boxOf(node.props), frame = frames[src]
      const url = await load(src, box)
      if (!url) complete = false
      const style = !box && frame && node.props.style?.objectFit === 'cover' ? { ...node.props.style, objectPosition: positionOf(frame) } : node.props.style
      return { ...node, props: { ...node.props, style, src: url } }
    }
    if (children === undefined) return node
    return { ...node, props: { ...node.props, children: Array.isArray(children) ? await Promise.all(children.map(visit)) : await visit(children) } }
  }
  const tree = await visit(root)
  return complete ? tree : null
}
