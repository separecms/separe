// TES-547: the basic image editor. Rotate by 90°, flip, crop (free or at an aspect ratio) and scale down (never up),
// done with sharp and saved through the library's replace path (src/media/library.ts), so the edit becomes the file
// in use and the old file stays as an earlier version. The asset's default focal point (hotspot) and crop are carried
// through the same geometry; when they fall outside the crop they are reset and the result says so.
//
// Coordinates: the operations apply in a fixed order, rotate → flip → crop → scale. `crop` is in pixels of the image
// as it looks after rotate and flip (what the Studio's editor shows), so a caller never has to undo a rotation.
import { readFileSync } from 'node:fs'
import sharp, { type Metadata, type Sharp } from 'sharp'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { SepareError } from '../lib/errors.ts'
import type { Obj } from '../lib/json.ts'
import { blobLocalPath, withTransformSlot } from './media.ts'
import { uploadSettings } from './settings.ts'
import { mediaLibrary } from './library.ts'

/** The aspect ratios the Studio offers (any "W:H" works for agents). */
export const EDIT_RATIOS = ['1:1', '4:3', '3:2', '16:9', '4:5', '9:16'] as const
/** Raster formats the editor writes back in their own format. Animated images and SVG are refused. */
const EDITABLE = new Set(['jpg', 'png', 'webp', 'avif', 'gif'])
const MAX_PIXELS = 100e6 // the upload pipeline's limit
/** The largest maxWidth or maxHeight (an image is at most 100 megapixels, so no side needs more). */
export const MAX_SIDE = 20000

export type Rotation = 0 | 90 | 180 | 270
export interface Rect { left: number; top: number; width: number; height: number }
export interface ImageEdit {
  rotate: Rotation
  flipHorizontal: boolean
  flipVertical: boolean
  /** Pixels of the rotated and flipped image; null keeps the whole image. */
  crop: Rect | null
  maxWidth: number | null
  maxHeight: number | null
}
export interface Size { width: number; height: number }
export interface Hotspot { x: number; y: number; width: number; height: number }
export interface CropT { top: number; bottom: number; left: number; right: number }
export interface EditNote { field: 'hotspot' | 'crop'; action: 'moved' | 'reset'; message: string }

const invalid = (field: string, message: string, hint?: string) =>
  new SepareError(400, 'invalid_edit', `${field}: ${message}`, { details: { field }, hint: hint ?? 'rotate is 0, 90, 180 or 270 (clockwise); flipHorizontal and flipVertical are booleans; crop is { left, top, width, height } in pixels of the rotated and flipped image, or { aspectRatio: "16:9" }; maxWidth and maxHeight scale down only' })
const int = (v: unknown) => typeof v === 'number' && Number.isInteger(v)
const r4 = (n: number) => Math.round(n * 10000) / 10000
const clamp = (n: number, a = 0, b = 1) => Math.min(b, Math.max(a, n))

/** The image's size after rotation. */
export function orientedSize(s: Size, rotate: Rotation): Size {
  return rotate === 90 || rotate === 270 ? { width: s.height, height: s.width } : { width: s.width, height: s.height }
}

/** Parse "16:9" (or 1.777) to width / height. */
export function parseRatio(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v) && v > 0) return v
  const m = typeof v === 'string' ? /^\s*(\d+(?:\.\d+)?)\s*[:/x]\s*(\d+(?:\.\d+)?)\s*$/.exec(v) : null
  if (!m) return null
  const w = Number(m[1]), h = Number(m[2])
  return w > 0 && h > 0 ? w / h : null
}

/** A point of the source image (fractions) after the rotation and flips. */
function turnPoint(x: number, y: number, e: Pick<ImageEdit, 'rotate' | 'flipHorizontal' | 'flipVertical'>): [number, number] {
  let p: [number, number] = e.rotate === 90 ? [1 - y, x] : e.rotate === 180 ? [1 - x, 1 - y] : e.rotate === 270 ? [y, 1 - x] : [x, y]
  if (e.flipHorizontal) p = [1 - p[0], p[1]]
  if (e.flipVertical) p = [p[0], 1 - p[1]]
  return p
}
/** A box [x0, y0, x1, y1] of the source image (fractions) after the rotation and flips. */
function turnBox(b: [number, number, number, number], e: ImageEdit): [number, number, number, number] {
  const [ax, ay] = turnPoint(b[0], b[1], e), [bx, by] = turnPoint(b[2], b[3], e)
  return [Math.min(ax, bx), Math.min(ay, by), Math.max(ax, bx), Math.max(ay, by)]
}
/** The crop window as fractions of the rotated image. */
function window(e: ImageEdit, o: Size): [number, number, number, number] {
  if (!e.crop) return [0, 0, 1, 1]
  return [e.crop.left / o.width, e.crop.top / o.height, (e.crop.left + e.crop.width) / o.width, (e.crop.top + e.crop.height) / o.height]
}

/**
 * Validate an edit against the image's size. `hotspot` centres a crop given as { aspectRatio } on the focal point.
 * Throws invalid_edit for a malformed operation and nothing_to_edit when the edit would not change the image.
 */
export function parseEdit(input: Obj, size: Size, hotspot?: Hotspot | null): ImageEdit {
  const known = ['rotate', 'flipHorizontal', 'flipVertical', 'crop', 'maxWidth', 'maxHeight']
  let rotate = input.rotate ?? 0
  if (!int(rotate) || ((rotate as number) % 90) !== 0 || Math.abs(rotate as number) > 360) throw invalid('rotate', 'must be 0, 90, 180 or 270 (degrees clockwise; -90 is 270)')
  rotate = (((rotate as number) % 360) + 360) % 360
  for (const k of ['flipHorizontal', 'flipVertical']) if (input[k] !== undefined && typeof input[k] !== 'boolean') throw invalid(k, 'must be true or false')
  const e: ImageEdit = { rotate: rotate as Rotation, flipHorizontal: input.flipHorizontal === true, flipVertical: input.flipVertical === true, crop: null, maxWidth: null, maxHeight: null }
  const o = orientedSize(size, e.rotate)
  const c = input.crop
  if (c !== undefined && c !== null) {
    if (typeof c !== 'object' || Array.isArray(c)) throw invalid('crop', 'must be an object { left, top, width, height } or { aspectRatio }')
    const cr = c as Obj
    const bad = Object.keys(cr).filter((k) => !['left', 'top', 'width', 'height', 'aspectRatio'].includes(k))
    if (bad.length) throw invalid('crop', `unknown keys ${bad.join(', ')}`)
    if (cr.aspectRatio !== undefined) {
      if (['left', 'top', 'width', 'height'].some((k) => cr[k] !== undefined)) throw invalid('crop', 'pass either aspectRatio or left, top, width and height')
      const ratio = parseRatio(cr.aspectRatio)
      if (!ratio) throw invalid('crop.aspectRatio', 'must look like "16:9"', `For example ${EDIT_RATIOS.join(', ')}`)
      // The largest rectangle of that shape, centred on the focal point (after rotate and flip) as far as it fits.
      let w = o.width, h = Math.round(w / ratio)
      if (h > o.height) { h = o.height; w = Math.round(h * ratio) }
      w = Math.max(1, Math.min(o.width, w)); h = Math.max(1, Math.min(o.height, h))
      const [fx, fy] = hotspot ? turnPoint(hotspot.x, hotspot.y, e) : [0.5, 0.5]
      const left = Math.round(clamp(fx * o.width - w / 2, 0, o.width - w)), top = Math.round(clamp(fy * o.height - h / 2, 0, o.height - h))
      e.crop = { left, top, width: w, height: h }
    } else {
      for (const k of ['left', 'top', 'width', 'height']) if (!int(cr[k]) || (cr[k] as number) < (k === 'width' || k === 'height' ? 1 : 0)) throw invalid(`crop.${k}`, k === 'width' || k === 'height' ? 'must be a whole number of pixels, at least 1' : 'must be a whole number of pixels, 0 or more')
      const r = { left: cr.left as number, top: cr.top as number, width: cr.width as number, height: cr.height as number }
      if (r.left + r.width > o.width || r.top + r.height > o.height) {
        throw new SepareError(400, 'invalid_edit', `crop: the rectangle goes outside the image (${o.width} × ${o.height} after rotation)`, { details: { field: 'crop', size: o }, hint: 'left + width must be at most the width and top + height at most the height of the image after rotate and flip' })
      }
      e.crop = r
    }
    if (e.crop.left === 0 && e.crop.top === 0 && e.crop.width === o.width && e.crop.height === o.height) e.crop = null // the whole image
  }
  for (const k of ['maxWidth', 'maxHeight'] as const) {
    const v = input[k]
    if (v === undefined || v === null) continue
    if (!int(v) || (v as number) < 1 || (v as number) > MAX_SIDE) throw invalid(k, `must be a whole number of pixels from 1 to ${MAX_SIDE}`, 'maxWidth and maxHeight scale the image down to fit; they never enlarge it')
    e[k] = v as number
  }
  const unknown = Object.keys(input).filter((k) => !known.includes(k))
  if (unknown.length) throw new SepareError(400, 'invalid_edit', `Unknown edit operations: ${unknown.join(', ')}`, { details: { fields: unknown }, hint: `Operations: ${known.join(', ')}` })
  const cropped = e.crop ? { width: e.crop.width, height: e.crop.height } : o
  const scaled = resultSize(e, size)
  if (!e.rotate && !e.flipHorizontal && !e.flipVertical && !e.crop && scaled.width === cropped.width && scaled.height === cropped.height) {
    throw new SepareError(400, 'nothing_to_edit', 'The edit would not change the image', { details: { size },
      hint: e.maxWidth || e.maxHeight ? `The image is already within ${e.maxWidth ?? '∞'} × ${e.maxHeight ?? '∞'} px; scaling never enlarges it` : 'Pass rotate, flipHorizontal, flipVertical, crop, maxWidth or maxHeight' })
  }
  return e
}

/** The size of the result: rotated, cropped, then scaled down to fit maxWidth × maxHeight (never up). */
export function resultSize(e: ImageEdit, size: Size): Size {
  const o = orientedSize(size, e.rotate)
  const w = e.crop?.width ?? o.width, h = e.crop?.height ?? o.height
  const s = Math.min(1, e.maxWidth ? e.maxWidth / w : 1, e.maxHeight ? e.maxHeight / h : 1)
  return s >= 1 ? { width: w, height: h } : { width: Math.max(1, Math.round(w * s)), height: Math.max(1, Math.round(h * s)) }
}

/**
 * The asset's default focal point after the edit: turned with the image and re-expressed in the crop. Reset (null)
 * when its centre falls outside the crop.
 */
export function transformHotspot(hs: Hotspot | null | undefined, e: ImageEdit, size: Size): { value: Hotspot | null; note?: EditNote } {
  if (!hs) return { value: null }
  const o = orientedSize(size, e.rotate)
  const [cx, cy] = turnPoint(hs.x, hs.y, e)
  const turned = e.rotate === 90 || e.rotate === 270 ? { w: hs.height, h: hs.width } : { w: hs.width, h: hs.height }
  const [l, t, r, b] = window(e, o)
  const x = (cx - l) / (r - l), y = (cy - t) / (b - t)
  if (x < 0 || x > 1 || y < 0 || y > 1) return { value: null, note: { field: 'hotspot', action: 'reset', message: 'The focal point was outside the crop, so it was removed. Set it again on the new version.' } }
  const value = { x: r4(x), y: r4(y), width: r4(clamp(turned.w / (r - l), 0.0001)), height: r4(clamp(turned.h / (b - t), 0.0001)) }
  const same = value.x === r4(hs.x) && value.y === r4(hs.y) && value.width === r4(hs.width) && value.height === r4(hs.height)
  return { value, ...(same ? {} : { note: { field: 'hotspot', action: 'moved', message: 'The focal point was moved with the image.' } }) }
}

/**
 * The asset's default crop after the edit: turned with the image and intersected with the crop. Reset (null) when it
 * lies outside the crop, and dropped when the crop already removes everything it did.
 */
export function transformCrop(c: CropT | null | undefined, e: ImageEdit, size: Size): { value: CropT | null; note?: EditNote } {
  if (!c || c.top + c.bottom + c.left + c.right <= 0) return { value: null }
  const o = orientedSize(size, e.rotate)
  const [x0, y0, x1, y1] = turnBox([c.left, c.top, 1 - c.right, 1 - c.bottom], e)
  const [l, t, r, b] = window(e, o)
  const nx0 = clamp((x0 - l) / (r - l)), ny0 = clamp((y0 - t) / (b - t)), nx1 = clamp((x1 - l) / (r - l)), ny1 = clamp((y1 - t) / (b - t))
  if (nx1 - nx0 < 0.01 || ny1 - ny0 < 0.01) return { value: null, note: { field: 'crop', action: 'reset', message: 'The default crop was outside the crop, so it was removed.' } }
  const value = { top: r4(ny0), bottom: r4(1 - ny1), left: r4(nx0), right: r4(1 - nx1) }
  if (value.top + value.bottom + value.left + value.right < 0.0001) return { value: null, note: { field: 'crop', action: 'reset', message: 'The crop already removes what the default crop did, so the default crop was removed.' } }
  const same = value.top === r4(c.top) && value.bottom === r4(c.bottom) && value.left === r4(c.left) && value.right === r4(c.right)
  return { value, ...(same ? {} : { note: { field: 'crop', action: 'moved', message: 'The default crop was moved with the image.' } }) }
}

/**
 * The same transform with fewer flips: two flips are a half turn, and a half turn with one flip is the other flip.
 * What is left is a rotation alone, a flip alone, or a quarter turn with one flip (a transpose).
 */
export function normalizeTurn(e: Pick<ImageEdit, 'rotate' | 'flipHorizontal' | 'flipVertical'>): { rotate: Rotation; flipHorizontal: boolean; flipVertical: boolean } {
  let rotate = e.rotate, fh = e.flipHorizontal, fv = e.flipVertical
  if (fh && fv) { rotate = ((rotate + 180) % 360) as Rotation; fh = fv = false }
  if (rotate === 180 && (fh || fv)) { rotate = 0; [fh, fv] = [fv, fh] }
  return { rotate, flipHorizontal: fh, flipVertical: fv }
}

/** PNG output that keeps what the input had: 16 bits per channel, or a palette. */
function pngOutput(s: Sharp, meta: Metadata): Sharp {
  if (meta.depth === 'ushort' || meta.depth === 'short') return s.toColourspace((meta.channels ?? 3) <= 2 ? 'grey16' : 'rgb16').png({ compressionLevel: 9 })
  if (meta.isPalette) return s.png({ compressionLevel: 9, palette: true, quality: 100, dither: 0, colours: 2 ** Math.min(8, Math.max(1, meta.bitsPerSample ?? 8)) })
  return s.png({ compressionLevel: 9 })
}

/**
 * Apply the edit with sharp: EXIF orientation first, then rotate, flip, crop and scale, written in the file's own
 * format (JPEG and WebP at quality 90, AVIF 70, PNG lossless keeping 16-bit depth and palettes, GIF). Not in the
 * transform pool: the caller holds a slot for the whole edit (editImage).
 *
 * One sharp pipeline, whose own order is not the editor's: with a rotation, sharp flips first, then rotates, then
 * extracts (rotate() is called before extract()), so a flip after a quarter turn is given as the other flip; without a
 * rotation it extracts before it flips, so the crop is mirrored. `test/media-editor.test.ts` checks every EXIF
 * orientation, rotation, flip, crop and scale against step-by-step pixels.
 */
export async function applyEdit(bytes: Uint8Array, ext: string, edit: ImageEdit, known?: Metadata): Promise<{ bytes: Uint8Array; width: number; height: number }> {
  const meta = known ?? await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata()
  const t = normalizeTurn(edit)
  const flipped = t.flipHorizontal || t.flipVertical
  const oriented = (meta.orientation ?? 1) >= 5 ? { width: meta.height!, height: meta.width! } : { width: meta.width!, height: meta.height! }
  const o = orientedSize(oriented, edit.rotate)
  let s = sharp(bytes, { limitInputPixels: MAX_PIXELS }).autoOrient()
  if (t.rotate) {
    // With a rotation, sharp flips before it rotates: a flip after a quarter turn is the other flip before it.
    s = s.rotate(t.rotate)
    const turned = t.rotate === 90 || t.rotate === 270
    if (turned ? t.flipVertical : t.flipHorizontal) s = s.flop()
    if (turned ? t.flipHorizontal : t.flipVertical) s = s.flip()
    // The extract comes after the rotation (rotate() is called first), in the rotated and flipped image.
    if (edit.crop) s = s.extract(edit.crop)
  } else {
    // Without a rotation, sharp extracts before it flips: the crop is mirrored.
    const c = edit.crop
    if (c) s = s.extract(flipped ? { ...c, left: t.flipHorizontal ? o.width - c.left - c.width : c.left, top: t.flipVertical ? o.height - c.top - c.height : c.top } : c)
    if (t.flipHorizontal) s = s.flop()
    if (t.flipVertical) s = s.flip()
  }
  if (edit.maxWidth || edit.maxHeight) s = s.resize({ width: edit.maxWidth ?? undefined, height: edit.maxHeight ?? undefined, fit: 'inside', withoutEnlargement: true })
  s = ext === 'jpg' ? s.jpeg({ quality: 90, mozjpeg: true }) : ext === 'png' ? pngOutput(s, meta) : ext === 'webp' ? s.webp({ quality: 90 }) : ext === 'avif' ? s.avif({ quality: 70 }) : s.gif()
  const { data, info } = await s.toBuffer({ resolveWithObject: true })
  return { bytes: new Uint8Array(data.buffer, data.byteOffset, data.byteLength), width: info.width, height: info.height }
}

/** A small WebP of the result for the Studio's review step (a data URL, at most 1024 px). */
async function previewOf(bytes: Uint8Array): Promise<string> {
  const b = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).webp({ quality: 80 }).toBuffer()
  return `data:image/webp;base64,${b.toString('base64')}`
}

export interface EditOptions { scope?: 'all' | 'drafts'; dryRun?: boolean; preview?: boolean }

/**
 * Edit an image asset and save the result as its new version (library.replace): alt text, credit, tags, the folder
 * and the other metadata are kept; the default focal point and crop are transformed (or reset, see `notes`). scope
 * "all" updates drafts and published documents, "drafts" only drafts. dryRun returns the resulting dimensions, the
 * documents the save would touch (with `allowed` and `needs`) and (preview) a small image of the result, and writes
 * nothing.
 *
 * The upload resize rule (settings.media.upload) is part of the edit, so the file is encoded once: the upload pipeline
 * finds it within the limit and stores it as it is, and the reported size is the saved size. One transform slot is
 * held for the whole edit (decode, encode, preview and the replace's ingest), so concurrent edits cannot stack their
 * memory beyond the pool's limit.
 */
export async function editImage(app: App, ctx: Ctx, id: string, input: Obj, opts: EditOptions = {}) {
  const lib = mediaLibrary(app)
  lib.needWrite(ctx)
  const d = lib.get(ctx, id)
  const ext = String(d.extension ?? '')
  if (d._type !== 'separe.imageAsset') throw new SepareError(400, 'not_an_image', `${id} is not an image`, { hint: 'The image editor works on raster images (JPEG, PNG, WebP, AVIF, GIF)' })
  if (!EDITABLE.has(ext)) throw notEditable(id, ext === 'svg' ? 'svg' : 'format', ext)
  const meta = (d.metadata ?? {}) as Obj
  if (Number(meta.frames ?? 1) > 1) throw notEditable(id, 'animated', ext)
  const path = await blobLocalPath(app.blobs, app.blobKey(ctx.project.id, String(d.path)))
  if (!path) throw new SepareError(404, 'not_found', `The file of ${id} is missing`, { hint: 'Upload it again or replace the file' })
  const bytes = new Uint8Array(readFileSync(path))
  let info: Metadata
  try { info = await sharp(bytes, { limitInputPixels: MAX_PIXELS }).metadata() } catch (e) {
    throw new SepareError(422, 'image_not_editable', `${id} cannot be decoded: ${(e as Error).message}`, { details: { id, reason: 'unreadable' }, hint: 'Replace the file with a readable image' })
  }
  if ((info.pages ?? 1) > 1) throw notEditable(id, 'animated', ext)
  // The size the editor works in: the stored file with its EXIF orientation applied (what every URL shows).
  const size = (info.orientation ?? 1) >= 5 ? { width: info.height!, height: info.width! } : { width: info.width!, height: info.height! }
  const hs = d.hotspot as Hotspot | undefined, cr = d.crop as CropT | undefined
  const edit = parseEdit(input ?? {}, size, hs)
  // The upload resize rule, applied here so the upload pipeline does not encode the file a second time.
  const up = uploadSettings(ctx.project.settings.media)
  if (up.resize && ext !== 'gif') {
    const m = Math.max(1, Math.round(up.maxDimension))
    edit.maxWidth = Math.min(edit.maxWidth ?? m, m)
    edit.maxHeight = Math.min(edit.maxHeight ?? m, m)
  }
  const hotspot = transformHotspot(hs, edit, size)
  const crop = transformCrop(cr, edit, size)
  const notes = [hotspot.note, crop.note].filter((n): n is EditNote => !!n)
  return withTransformSlot(async () => {
    const out = await applyEdit(bytes, ext, edit, info)
    const r = await lib.replace(ctx, id, out.bytes, {
      filename: d.originalFilename ? String(d.originalFilename) : undefined, scope: opts.scope ?? 'all', dryRun: opts.dryRun,
      metadata: { hotspot: hotspot.value, crop: crop.value },
    }).catch((e) => {
      // A symmetric image can come out byte for byte the same (a flip of a plain colour).
      if (e instanceof SepareError && e.code === 'replace_same_file') throw new SepareError(400, 'nothing_to_edit', 'The edited image is identical to the current file', { details: { id }, hint: 'Choose another operation; this one does not change the pixels of this image' })
      throw e
    })
    const result = { ...r, edit, width: out.width, height: out.height, hotspot: hotspot.value, crop: crop.value, notes }
    if (opts.dryRun && opts.preview) return { ...result, preview: await previewOf(out.bytes) }
    return result
  })
}

function notEditable(id: string, reason: 'svg' | 'animated' | 'format', ext: string) {
  const why = reason === 'svg' ? 'SVG files are drawings, not pixels' : reason === 'animated' ? 'Animated images cannot be edited (an edit would keep one frame)' : `.${ext} files cannot be edited`
  return new SepareError(422, 'image_not_editable', `${why}: ${id}`, { details: { id, reason }, hint: 'The editor works on still JPEG, PNG, WebP, AVIF and GIF images. Edit the file elsewhere and use replace_asset (POST /assets/<dataset>/<id>/replace)' })
}
