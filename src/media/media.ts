// Media pipeline (internal/ARCHITECTURE.md §11): sniff → hash → metadata (sharp) → content-addressed blob → asset document.
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync, readFileSync, existsSync, statSync, rmSync, renameSync, createReadStream, readdirSync, utimesSync } from 'node:fs'
import { join, dirname } from 'node:path'
import { outboundRequest } from '../lib/outbound.ts'
import { availableParallelism } from 'node:os'
import sharp from 'sharp'
import { SepareError } from '../lib/errors.ts'
import { startTags } from '../lib/scan.ts'
import type { Obj } from '../lib/json.ts'
import { sniff, extensionFor, SERVE_TYPE } from './detect.ts'
import { sanitizeSvg } from './svg.ts'
import { pdfInfo } from './pdf.ts'
import { probeMedia } from './probe.ts'
import { stripImageMetadata } from './strip.ts' // WS-S (S-39)
import { parseExif, type ExifSummary } from './exif.ts'
import { readCredit, creditFields, type CreditInfo } from './credit.ts' // QQ
import { shrinkOriginal, type ImageSize } from './optimize.ts' // QQ
import type { MetadataMode } from './settings.ts' // QQ

// ---------------------------------------------------------------- storage
export interface BlobStorage {
  put(key: string, body: Uint8Array): void
  path(key: string): string
  exists(key: string): boolean
  delete(key: string): void
  // P (TES-013): remote storage (S3) also offers non-blocking variants; hot paths use them through blobPut / blobLocalPath.
  existsAsync?(key: string): Promise<boolean>
  putAsync?(key: string, body: Uint8Array): Promise<void>
  /** Local file of the blob (downloaded into a cache when remote), or null when it does not exist. */
  localPath?(key: string): Promise<string | null>
  deleteAsync?(key: string): Promise<void>
  /** TES-587: the blobs under a key prefix (the orphans scan): key, size and the time it was last written when known. */
  list?(prefix: string): Promise<{ key: string; size: number; modifiedAt?: string }[]>
  /** TES-587 (review D2): mark an existing blob as written now (an upload that found it already stored). */
  touch?(key: string, body: Uint8Array): void | Promise<void>
}

/** P: store a content-addressed blob unless it exists (non-blocking on remote storage). */
export async function blobPut(s: BlobStorage, key: string, body: Uint8Array): Promise<void> {
  // TES-587 (security review D2): an upload that finds a private file already stored (the same bytes, content-addressed)
  // marks it as written now, so the orphans cleanup's age guard covers it while the upload's row or document is written.
  const refresh = key.startsWith('private/')
  if (s.putAsync && s.existsAsync) {
    if (!(await s.existsAsync(key))) await s.putAsync(key, body)
    else if (refresh) await s.touch?.(key, body)
    return
  }
  if (!s.exists(key)) s.put(key, body)
  else if (refresh) await s.touch?.(key, body)
}
/** P: local file of a blob, or null when it does not exist (non-blocking on remote storage). */
export async function blobLocalPath(s: BlobStorage, key: string): Promise<string | null> {
  if (s.localPath) return s.localPath(key)
  return s.exists(key) ? s.path(key) : null
}

/** TES-509: is the blob there (non-blocking on remote storage). */
export async function blobExists(s: BlobStorage, key: string): Promise<boolean> {
  return s.existsAsync ? s.existsAsync(key) : s.exists(key)
}
/** TES-509: delete a blob (non-blocking on remote storage, so a caller can give up on a storage that does not answer). */
export async function blobDelete(s: BlobStorage, key: string): Promise<void> {
  if (s.deleteAsync) await s.deleteAsync(key)
  else s.delete(key)
}

/** Local filesystem storage: data/blobs/<key>. */
export class LocalBlobStorage implements BlobStorage {
  root: string
  constructor(root: string) { this.root = root; mkdirSync(root, { recursive: true }) }
  path(key: string) {
    if (key.includes('..')) throw new SepareError(400, 'bad_request', 'Invalid asset key')
    return join(this.root, key)
  }
  put(key: string, body: Uint8Array) {
    const p = this.path(key)
    mkdirSync(dirname(p), { recursive: true })
    writeFileSync(p + '.tmp', body)
    renameSync(p + '.tmp', p)
  }
  exists(key: string) { return existsSync(this.path(key)) }
  delete(key: string) { rmSync(this.path(key), { force: true }) }
  /** TES-587 (review D2): the file's modification time becomes now. */
  touch(key: string) { const now = new Date(); try { utimesSync(this.path(key), now, now) } catch { /* gone meanwhile: the next put writes it */ } }
  /** TES-587: the files under a prefix (a directory, e.g. `private/<pid>/`), recursively; partial writes (`.tmp`) are skipped. */
  async list(prefix: string): Promise<{ key: string; size: number; modifiedAt?: string }[]> {
    const dir = this.path(prefix.replace(/\/+$/, ''))
    const out: { key: string; size: number; modifiedAt?: string }[] = []
    // A prefix that is one file (a key): that file.
    try { const st = statSync(dir); if (st.isFile()) return dir.endsWith('.tmp') ? [] : [{ key: prefix, size: st.size, modifiedAt: st.mtime.toISOString() }] } catch { return [] }
    const walk = (d: string, rel: string) => {
      let names: string[]
      try { names = readdirSync(d) } catch { return }
      for (const n of names) {
        const p = join(d, n)
        let st
        try { st = statSync(p) } catch { continue }
        const key = rel ? `${rel}/${n}` : n
        if (st.isDirectory()) walk(p, key)
        else if (st.isFile() && !n.endsWith('.tmp')) out.push({ key: `${prefix.replace(/\/+$/, '')}/${key}`, size: st.size, modifiedAt: st.mtime.toISOString() })
      }
    }
    walk(dir, '')
    return out
  }
}

// ---------------------------------------------------------------- sniffing (WS-P: src/media/detect.ts)
export const IMAGE_EXT: Record<string, string> = { 'image/jpeg': 'jpg', 'image/png': 'png', 'image/gif': 'gif', 'image/webp': 'webp', 'image/avif': 'avif', 'image/svg+xml': 'svg' }
/** Content-Type served per stored extension (kept under its 0.2 name). */
export const MIME_BY_EXT: Record<string, string> = SERVE_TYPE
export { sniff }

// WS-S (TES-210): assets are served from the CMS origin, where the Studio session lives. Raster images, audio, video
// and PDF render passively; anything else (SVG, text, JSON, unknown types) could run script or be sniffed into a page
// if opened directly, so it is served with a sandboxing CSP and never sniffed.
const PASSIVE_TYPE = /^(image\/(jpeg|png|gif|webp|avif)|video\/[\w.+-]+|audio\/[\w.+-]+|application\/pdf)$/
export const ACTIVE_CONTENT_CSP = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; sandbox"
/** Security headers for an asset response of this content type. */
export function assetSecurityHeaders(contentType: string): Record<string, string> {
  const h: Record<string, string> = { 'x-content-type-options': 'nosniff' }
  if (!PASSIVE_TYPE.test(contentType.split(';')[0].trim().toLowerCase())) h['content-security-policy'] = ACTIVE_CONTENT_CSP
  return h
}
/** A download file name safe for a quoted Content-Disposition parameter. */
export function safeDownloadName(name: string): string {
  return name.replace(/[^\w.\- ]+/g, '_').slice(0, 200) || 'download'
}


// ---------------------------------------------------------------- ingest
interface IngestResult { doc: Obj; key: string; bytes: Uint8Array }

interface IngestOptions {
  kind: 'image' | 'file'; filename?: string; title?: string; altText?: string; maxBytes: number
  /** 413 too_large hint: the setting that decides the limit (src/media/settings.ts uploadLimit). */
  limitHint?: string
  /** WS-S (S-39), QQ: what stays in raster originals (settings.media.metadata). Default "strip". */
  metadata?: MetadataMode
  /** QQ: fill empty creditLine, license and description from the file's tags (settings.media.creditFromMetadata). */
  creditFromMetadata?: boolean
  /** QQ: store raster images with a longer edge downscaled to this (settings.media.upload). */
  resize?: { maxDimension: number } | false
}

export async function ingest(bytes: Uint8Array, opts: IngestOptions): Promise<IngestResult> {
  if (bytes.byteLength === 0) throw new SepareError(400, 'empty_upload', 'Upload body is empty')
  if (bytes.byteLength > opts.maxBytes) throw new SepareError(413, 'too_large', `File exceeds ${Math.round(opts.maxBytes / 1048576)} MB`, opts.limitHint ? { hint: opts.limitHint } : {})
  const uploadedSize = bytes.byteLength
  const mimeType = sniff(bytes, opts.filename)
  const isImage = mimeType in IMAGE_EXT
  if (opts.kind === 'image' && !isImage) {
    throw new SepareError(415, 'unsupported_media_type', `Not an image (detected ${mimeType})`, { hint: 'Images: jpeg, png, webp, avif, gif, svg. Upload any other file as a file (upload_asset with kind: "file" or without kind; the files upload route)' })
  }
  // WS-P (TES-222): SVGs are stored sanitized; the hash (and so the id and URL) is that of the safe bytes.
  let svg: ReturnType<typeof sanitizeSvg> | undefined
  if (mimeType === 'image/svg+xml') { svg = sanitizeSvg(bytes); bytes = svg.bytes }
  // WS-S (S-39): originals are publicly downloadable, so GPS, serial numbers, owner names and editing history are
  // removed before hashing (the id and URL are those of the stored bytes). A GPS-free summary stays in the document.
  // QQ: "keepCredit" keeps the creator and copyright tags; "keep" keeps the file byte for byte. Credit tags are read
  // first, to pre-fill the asset's credit line, license and description.
  const mode = opts.metadata ?? 'strip'
  let exifSummary: ExifSummary | undefined
  let metadataRemoved: string[] = []
  let credit: CreditInfo = {}
  if (RASTER_WITH_METADATA.has(mimeType)) {
    try {
      const m = await sharp(bytes, { limitInputPixels: 100e6 }).metadata()
      if (mode !== 'keep') exifSummary = safeExif(parseExif(m.exif))
      if (opts.creditFromMetadata || mode === 'keepCredit') credit = readCredit(m)
    } catch { /* unreadable: decoded (and refused) below */ }
  }
  if (RASTER_WITH_METADATA.has(mimeType) && mode !== 'keep') {
    const stripped = await stripImageMetadata(bytes, mimeType, mode === 'keepCredit' ? { credit: { artist: credit.creator ?? credit.credit, copyright: credit.copyright } } : {})
    bytes = stripped.bytes
    metadataRemoved = stripped.removed
  }
  // QQ: a raster image above the upload limit is stored downscaled. Deterministic (same source, same settings, same
  // bytes), so uploading the same file twice still gives the same asset.
  let optimized: { from: ImageSize; to: ImageSize } | undefined
  if (opts.kind === 'image' && opts.resize && !svg) {
    const keptCredit = mode === 'keepCredit' ? { artist: credit.creator ?? credit.credit, copyright: credit.copyright } : undefined
    const shrunk = await shrinkOriginal(bytes, mimeType, { maxDimension: opts.resize.maxDimension, keepMetadata: mode === 'keep', credit: keptCredit, uploadedSize })
    if (shrunk) { bytes = shrunk.bytes; optimized = { from: shrunk.from, to: shrunk.to } }
  }
  const sha1 = createHash('sha1').update(bytes).digest('hex')
  const base: Obj = {
    assetId: sha1, sha1hash: sha1, mimeType, size: bytes.byteLength, originalFilename: opts.filename ?? null,
    title: opts.title ?? '', description: '', tags: [],
    ...(opts.creditFromMetadata ? creditFields(credit) : {}),
  }
  if (opts.kind === 'image') {
    const ext = IMAGE_EXT[mimeType]
    let width: number, height: number
    const metadata: Obj = {}
    if (svg) {
      ({ width, height } = svg)
      metadata.hasAlpha = true; metadata.isOpaque = false
      if (svg.report.changed) metadata.sanitized = sanitizedSummary(svg.report)
    } else {
      const meta = await decoded(sharp(bytes, { limitInputPixels: 100e6 }).metadata())
      width = meta.width ?? 0; height = meta.height ?? 0
      if ((meta.orientation ?? 1) >= 5) [width, height] = [height, width]
      metadata.hasAlpha = !!meta.hasAlpha; metadata.isOpaque = !meta.hasAlpha
      if (meta.pages && meta.pages > 1) {
        metadata.frames = meta.pages
        // One run of the animation in seconds (browsers show delays of 10 ms or less as 100 ms).
        if (meta.delay?.length) metadata.animationDuration = Math.round(meta.delay.reduce((sum, d) => sum + (d <= 10 ? 100 : d), 0) / 10) / 100
      }
      if (exifSummary) metadata.exif = exifSummary
      if (metadataRemoved.length) metadata.metadataRemoved = metadataRemoved
      if (optimized) metadata.optimized = optimized
    }
    if (!width || !height) throw new SepareError(415, 'unsupported_media_type', 'Could not read image dimensions')
    const dims = { width, height, aspectRatio: Math.round((width / height) * 10000) / 10000 }
    if (!svg) {
      const img = sharp(bytes, { limitInputPixels: 100e6 }).rotate()
      const { dominant } = await decoded(img.clone().stats())
      const hex = '#' + [dominant.r, dominant.g, dominant.b].map((n) => n.toString(16).padStart(2, '0')).join('')
      const lum = (0.299 * dominant.r + 0.587 * dominant.g + 0.114 * dominant.b) / 255
      metadata.palette = { dominant: { background: hex, foreground: lum > 0.6 ? '#000000' : '#ffffff' } }
      const lqip = await decoded(img.clone().resize(20).webp({ quality: 40 }).toBuffer())
      metadata.lqip = `data:image/webp;base64,${lqip.toString('base64')}`
    }
    const file = `${sha1}-${width}x${height}.${ext}`
    return { doc: { ...base, _id: `image-${sha1}-${width}x${height}-${ext}`, _type: 'separe.imageAsset', extension: ext, altText: opts.altText ?? '', metadata: { dimensions: dims, ...metadata }, file }, key: `images/${file}`, bytes }
  }
  const ext = extensionFor(mimeType, opts.filename)
  const file = `${sha1}.${ext}`
  return { doc: { ...base, _id: `file-${sha1}-${ext}`, _type: 'separe.fileAsset', extension: ext, metadata: await fileMetadata(bytes, mimeType, svg), file }, key: `files/${file}`, bytes }
}

/**
 * TES-812: 422 invalid_image, a file that sniffs as an image but does not decode (cut short, damaged). Every upload
 * path (the HTTP routes, upload_asset, the CLI, import, replace) goes through ingest(), so it answers this, not a 500.
 */
export function invalidImage(reason?: string): SepareError {
  return new SepareError(422, 'invalid_image', 'The file is not a readable image', {
    ...(reason ? { details: { reason } } : {}),
    hint: 'The file may be damaged or cut short: export it again, or upload another file',
  })
}
/** Await a sharp decode; its failure is invalid_image. */
export async function decoded<T>(p: Promise<T>): Promise<T> {
  try { return await p } catch (e) { throw invalidImage(e instanceof Error ? e.message.trim() : undefined) }
}

/** WS-S (S-39): raster formats whose metadata is stripped on upload. */
const RASTER_WITH_METADATA = new Set(['image/jpeg', 'image/png', 'image/webp', 'image/avif'])
/** The EXIF summary that may be public (asset documents are readable by anyone who can read the dataset): no location. */
function safeExif(e: ExifSummary | undefined): ExifSummary | undefined {
  if (!e) return undefined
  const { gps: _gps, orientation: _o, ...rest } = e
  return Object.keys(rest).length ? rest : undefined
}

const sanitizedSummary = (r: ReturnType<typeof sanitizeSvg>['report']) => ({
  removedElements: r.removedElements.slice(0, 20), removedAttributes: [...new Set(r.removedAttributes)].slice(0, 20), externalReferences: r.externalReferences,
})

/** WS-P (TES-223): metadata for file assets: pages for PDFs, duration (and frame size) for audio/video, size for images. */
async function fileMetadata(bytes: Uint8Array, mime: string, svg?: ReturnType<typeof sanitizeSvg>): Promise<Obj> {
  const dims = (width: number, height: number) => ({ dimensions: { width, height, aspectRatio: Math.round((width / height) * 10000) / 10000 } })
  if (svg) return { ...(svg.width && svg.height ? dims(svg.width, svg.height) : {}), ...(svg.report.changed ? { sanitized: sanitizedSummary(svg.report) } : {}) }
  if (mime === 'application/pdf') {
    const { pages, ...pdf } = pdfInfo(bytes)
    return { ...(pages ? { pages } : {}), pdf }
  }
  if (mime.startsWith('video/') || mime.startsWith('audio/')) {
    const p = probeMedia(bytes, mime)
    return { ...(p.duration !== undefined ? { duration: p.duration } : {}), ...(p.width && p.height ? dims(p.width, p.height) : {}), ...(p.codec ? { codec: p.codec } : {}) }
  }
  if (mime in IMAGE_EXT) {
    try {
      const m = await sharp(bytes, { limitInputPixels: 100e6 }).metadata()
      if (m.width && m.height) return dims(m.width, m.height)
    } catch { /* unreadable: no dimensions */ }
  }
  return {}
}

/** Width/height of an SVG from its root element (`width`/`height` in px or unitless, else the viewBox). */
export function svgMetadata(bytes: Uint8Array): { width?: number; height?: number; orientation?: number; hasAlpha: boolean } {
  const text = Buffer.from(bytes.buffer, bytes.byteOffset, Math.min(bytes.byteLength, 64 * 1024)).toString('utf8')
  const tag = startTags(text, 'svg').next().value?.attrs ?? '' // linear (TES-595)
  const attr = (name: string) => new RegExp(`(?:^|\\s)${name}\\s*=\\s*["']([^"']*)["']`, 'i').exec(tag)?.[1]
  const len = (v: string | undefined) => {
    const m = v && /^\s*([0-9]*\.?[0-9]+)\s*(px)?\s*$/i.exec(v)
    return m ? Math.round(Number(m[1])) : undefined
  }
  const vb = attr('viewBox')?.trim().split(/[\s,]+/).map(Number)
  const [vw, vh] = vb && vb.length === 4 && vb.every(Number.isFinite) ? [Math.round(vb[2]), Math.round(vb[3])] : [undefined, undefined]
  const width = len(attr('width')) ?? vw, height = len(attr('height')) ?? vh
  const ok = (n: number | undefined) => n && n > 0 && n <= 100_000 ? n : undefined
  return { width: ok(width), height: ok(height), hasAlpha: true }
}

// ---------------------------------------------------------------- URL import with SSRF protection
/** Kept for callers that classify addresses themselves; the guard lives in src/lib/outbound.ts (TES-212). */
export { isPrivateAddress } from '../lib/outbound.ts'

/**
 * Download a URL for import. Private, loopback and link-local addresses are refused at connect time on every hop
 * (DNS rebinding safe) unless `allowPrivate`; at most 3 redirects, 30 s, `maxBytes`.
 */
export async function fetchUrl(url: string, maxBytes: number, allowPrivate = false): Promise<{ bytes: Uint8Array; filename: string }> {
  const res = await outboundRequest(url, { maxBytes, allowPrivate, timeoutMs: 30_000, maxRedirects: 3, headers: { 'user-agent': 'Separe-Importer/1' } })
    .catch((e) => {
      if (e instanceof SepareError) throw e
      throw new SepareError(502, 'fetch_failed', `Fetching ${url} failed: ${(e as Error).message}`, { hint: 'Check that the URL is public and reachable from this server, or upload the file instead (base64)' })
    })
  if (res.status < 200 || res.status >= 300) throw new SepareError(502, 'fetch_failed', `Fetching ${url} failed with HTTP ${res.status}`, { hint: 'Check that the URL is public and reachable from this server, or upload the file instead (base64)' })
  const u = new URL(res.url)
  let filename = 'download'
  try { filename = decodeURIComponent(u.pathname.split('/').pop() || 'download') || 'download' } catch { /* malformed escape */ }
  return { bytes: new Uint8Array(res.body), filename }
}

// ---------------------------------------------------------------- transforms
/**
 * `crop`: how `fit=crop` cuts the overflow (TES-020, Sanity's image API names): `center` (default), `focalpoint`
 * (around `fp`), `entropy`, or edges (`top`, `bottom`, `left`, `right`, one per axis, e.g. `top,left`). Canonical form
 * (edges sorted vertical first); undefined means centre. `fp` is the focal point as fractions of the image after `rect`.
 * TES-319: the rest of Sanity's image API. Optional fields are set only when they change the result, so they never
 * split the cache for nothing: `minW`…`maxH` (fit=crop with w and h), `bg` (canonical `aarrggbb`), `flip`, `or`,
 * `sharp`, `sat`, `invert`, `pad`.
 */
export interface TransformParams {
  w?: number; h?: number; fit: string; fm?: string; q: number; rect?: [number, number, number, number]; blur?: number; dpr: number; crop?: string; fp?: [number, number]
  minW?: number; maxW?: number; minH?: number; maxH?: number; bg?: string; flip?: 'h' | 'v' | 'hv'; or?: 90 | 180 | 270; sharp?: number; sat?: number; invert?: boolean; pad?: number
}

/** Sanity's `fit` values (TES-319: all of them). */
const FIT_MODES = ['clip', 'crop', 'fill', 'fillmax', 'max', 'min', 'scale'] as const
/** Output formats for `fm` (Sanity's jpg, pjpg, png, webp; avif is a Separe addition). */
export const IMAGE_FORMATS = ['jpg', 'pjpg', 'png', 'webp', 'avif'] as const
/** TES-319: every query parameter the image route understands (anything else, e.g. exp and sig, is not a transform). */
export const IMAGE_PARAMS = ['w', 'h', 'width', 'height', 'fit', 'fm', 'q', 'rect', 'blur', 'dpr', 'auto', 'crop', 'fp-x', 'fp-y',
  'min-w', 'max-w', 'min-h', 'max-h', 'bg', 'flip', 'or', 'sharp', 'sat', 'invert', 'pad'] as const
const PARAM_HINT = 'Sanity image parameters: w, h (1-5000), fit (clip, crop, fill, fillmax, max, min, scale), crop, fp-x, fp-y, rect=left,top,width,height, ' +
  'min-w/max-w/min-h/max-h (with fit=crop), bg (hex RGB, ARGB, RRGGBB or AARRGGBB), flip (h, v, hv), or (0, 90, 180, 270), q (0-100), ' +
  'fm (jpg, pjpg, png, webp, avif), auto=format, dpr (0.1-5), blur (1-2000), sharp (1-100), sat (-100-100), invert, pad (0-10000). See docs/guides/images-and-media.md'

/** 400 invalid_image_param for one parameter. */
export function badParam(param: string, value: string, message: string, allowed?: readonly (string | number)[]): SepareError {
  return new SepareError(400, 'invalid_image_param', message, { details: { param, value, ...(allowed ? { allowed } : {}) }, hint: PARAM_HINT })
}

/** A number parameter: absent → undefined; not a number → 400; outside min…max → clamped (Sanity caps, it does not refuse). */
function num(q: URLSearchParams, key: string, min: number, max: number, opts: { int?: boolean; alias?: string } = {}): number | undefined {
  const raw = q.get(key) ?? (opts.alias ? q.get(opts.alias) : null)
  if (raw == null) return undefined
  const n = raw.trim() === '' ? NaN : Number(raw)
  if (!Number.isFinite(n)) throw badParam(key, raw, `${key} must be a number, got "${raw}"`)
  const v = opts.int ? Math.round(n) : Math.round(n * 100) / 100
  return Math.min(max, Math.max(min, v))
}

/** One of `allowed` (case-insensitive) or 400. */
function oneOf<T extends string | number>(q: URLSearchParams, key: string, allowed: readonly T[], normalize: (s: string) => string = (s) => s.trim().toLowerCase()): T | undefined {
  const raw = q.get(key)
  if (raw == null) return undefined
  const v = normalize(raw)
  const hit = allowed.find((a) => String(a) === v)
  if (hit === undefined) throw badParam(key, raw, `${key} must be one of ${allowed.join(', ')}, got "${raw}"`, allowed)
  return hit
}

/** Sanity's `bg`: RGB, ARGB, RRGGBB or AARRGGBB (alpha first), with or without `#`. Canonical `aarrggbb`. */
export function parseBackground(raw: string | null): string | undefined {
  if (raw == null) return undefined
  const s = raw.trim().replace(/^#/, '').toLowerCase()
  if (!/^([0-9a-f]{3,4}|[0-9a-f]{6}|[0-9a-f]{8})$/.test(s)) throw badParam('bg', raw, `bg must be a hex colour (RGB, ARGB, RRGGBB or AARRGGBB), got "${raw}"`)
  const full = s.length <= 4 ? [...s].map((c) => c + c).join('') : s
  return full.length === 6 ? `ff${full}` : full
}
/** `aarrggbb` → sharp's colour object. */
function backgroundColour(bg: string): { r: number; g: number; b: number; alpha: number } {
  const n = (i: number) => parseInt(bg.slice(i, i + 2), 16)
  return { alpha: Math.round((n(0) / 255) * 1000) / 1000, r: n(2), g: n(4), b: n(6) }
}

const BOOL: Record<string, boolean> = { '': true, '1': true, true: true, '0': false, false: false }

/** Sanity's `crop` values (all implemented). */
const CROP_MODES = ['top', 'bottom', 'left', 'right', 'center', 'focalpoint', 'entropy'] as const
const CROP_HINT = 'crop (with fit=crop and both w and h) is center (default), focalpoint (with fp-x and fp-y), entropy, or one or two edges such as top or top,left'
const FP_HINT = 'fp-x and fp-y are the focal point as fractions of the image width and height, from 0 to 1 (0.5 is the centre), e.g. ?w=800&h=450&fit=crop&crop=focalpoint&fp-x=0.7&fp-y=0.3'

/** Validates `crop` and returns its canonical form (undefined for the default, centre). Throws 400 invalid_crop_mode. */
function parseCropMode(raw: string | null): string | undefined {
  if (raw == null) return undefined
  const parts = [...new Set(raw.split(',').map((x) => x.trim().toLowerCase()).filter(Boolean))]
  const bad = (message: string) => new SepareError(400, 'invalid_crop_mode', message, { details: { crop: raw, allowed: CROP_MODES }, hint: CROP_HINT })
  if (!parts.length) throw bad('crop is empty')
  const unknown = parts.filter((x) => !(CROP_MODES as readonly string[]).includes(x))
  if (unknown.length) throw bad(`Unknown crop mode "${unknown.join(',')}"`)
  if (parts.length === 1) return parts[0] === 'center' ? undefined : parts[0]
  const v = parts.filter((x) => x === 'top' || x === 'bottom'), hz = parts.filter((x) => x === 'left' || x === 'right')
  if (v.length + hz.length !== parts.length) throw bad(`crop=${raw}: center, focalpoint and entropy cannot be combined with other modes`)
  if (v.length > 1 || hz.length > 1) throw bad(`crop=${raw}: use at most one vertical edge (top or bottom) and one horizontal edge (left or right)`)
  return [...v, ...hz].join(',')
}

/** One focal point coordinate (0–1) or undefined when absent. Throws 400 invalid_focal_point. */
function parseFocal(q: URLSearchParams, key: 'fp-x' | 'fp-y'): number | undefined {
  const raw = q.get(key)
  if (raw == null) return undefined
  const n = raw.trim() === '' ? NaN : Number(raw)
  if (!Number.isFinite(n) || n < 0 || n > 1) {
    throw new SepareError(400, 'invalid_focal_point', `${key} must be a number from 0 to 1, got "${raw}"`, { details: { [key]: raw }, hint: FP_HINT })
  }
  return Math.round(n * 10_000) / 10_000
}

/**
 * The transform a query string asks for, or null when it has no image parameter (the original is served). Malformed
 * values are 400 invalid_image_param (invalid_crop_mode, invalid_focal_point for crop and fp); numbers outside their
 * range are clamped, as Sanity's pipeline does.
 */
export function parseTransform(q: URLSearchParams, accept: string): TransformParams | null {
  if (!IMAGE_PARAMS.some((k) => q.has(k))) return null
  // fm wins over auto=format (Sanity: "fm takes precedence over auto").
  let fm: string | undefined = oneOf(q, 'fm', [...IMAGE_FORMATS, 'jpeg'])
  if (fm === 'jpeg') fm = 'jpg'
  const auto = oneOf(q, 'auto', ['format'])
  if (!fm && auto === 'format') fm = accept.includes('image/avif') ? 'avif' : accept.includes('image/webp') ? 'webp' : undefined
  let rect: TransformParams['rect']
  const rawRect = q.get('rect')
  if (rawRect != null) {
    const r = rawRect.split(',').map((x) => (x.trim() === '' ? NaN : Number(x)))
    if (r.length !== 4 || !r.every((n) => Number.isFinite(n) && n >= 0) || r[2] < 1 || r[3] < 1) throw badParam('rect', rawRect, `rect must be left,top,width,height in pixels (width and height at least 1), got "${rawRect}"`)
    rect = r.map(Math.round) as [number, number, number, number]
  }
  // Without `fit`, the image fits like `clip`, Sanity's default: a width or height above the image's enlarges it
  // (`?w=3000` of a 1248 px image is 3000 px wide, within the output limits). `fit=max` refuses to enlarge.
  const fit = oneOf(q, 'fit', FIT_MODES) ?? 'clip'
  const out: TransformParams = {
    w: num(q, 'w', 1, 5000, { int: true, alias: 'width' }), h: num(q, 'h', 1, 5000, { int: true, alias: 'height' }),
    fit, fm, q: Math.max(1, num(q, 'q', 0, 100, { int: true }) ?? 75), rect,
    blur: num(q, 'blur', 1, 2000, { int: true }), dpr: num(q, 'dpr', 0.1, 5) ?? 1,
  }
  // TES-319: size limits that let fit=crop keep more of the image (Sanity: only with fit=crop).
  const minW = num(q, 'min-w', 1, 5000, { int: true }), maxW = num(q, 'max-w', 1, 5000, { int: true })
  const minH = num(q, 'min-h', 1, 5000, { int: true }), maxH = num(q, 'max-h', 1, 5000, { int: true })
  if (fit === 'crop' && out.w && out.h) {
    if (minW !== undefined && minW < out.w) out.minW = minW
    if (maxW !== undefined && maxW > out.w) out.maxW = maxW
    if (minH !== undefined && minH < out.h) out.minH = minH
    if (maxH !== undefined && maxH > out.h) out.maxH = maxH
  }
  const bg = parseBackground(q.get('bg'))
  if (bg) out.bg = bg
  const flip = oneOf(q, 'flip', ['h', 'v', 'hv', 'vh'])
  if (flip) out.flip = flip === 'vh' ? 'hv' : flip as 'h' | 'v' | 'hv'
  const or = oneOf(q, 'or', [0, 90, 180, 270], (s) => String(Number(s.trim() || 'NaN')))
  if (or) out.or = or as 90 | 180 | 270
  const sharpen = num(q, 'sharp', 0, 100, { int: true })
  if (sharpen) out.sharp = sharpen
  const sat = num(q, 'sat', -100, 100, { int: true })
  if (sat) out.sat = sat
  const rawInvert = q.get('invert')
  if (rawInvert != null) {
    const v = BOOL[rawInvert.trim().toLowerCase()]
    if (v === undefined) throw badParam('invert', rawInvert, `invert must be true or false, got "${rawInvert}"`, ['true', 'false'])
    if (v) out.invert = true
  }
  const pad = num(q, 'pad', 0, 10_000, { int: true })
  if (pad) out.pad = pad
  // TES-020: crop and fp-x/fp-y are always validated, but only shape the result with fit=crop and both w and h
  // (otherwise nothing is cut). They are left out of the variant otherwise, so ignored values never split the cache.
  let crop = parseCropMode(q.get('crop'))
  const fx = parseFocal(q, 'fp-x'), fy = parseFocal(q, 'fp-y')
  // A focal point without crop= means crop around it (@sanity/image-url's focalPoint() emits no crop on its own).
  if (crop === undefined && (fx !== undefined || fy !== undefined) && q.get('crop') == null) crop = 'focalpoint'
  if (out.fit === 'crop' && out.w && out.h && crop) {
    out.crop = crop
    if (crop === 'focalpoint') {
      out.fp = [fx ?? 0.5, fy ?? 0.5] // Sanity: a missing coordinate is the centre
      if (out.fp[0] === 0.5 && out.fp[1] === 0.5) { out.crop = undefined; out.fp = undefined } // the same pixels as center
    }
  }
  return out
}

/** TES-707: the width and height in a stored image's file name (`<sha1>-<w>x<h>.<ext>`), or null. */
export function storedImageSize(file: string): { width: number; height: number } | null {
  const m = /^[a-f0-9]{40}-(\d+)x(\d+)\./.exec(file)
  return m ? { width: Number(m[1]), height: Number(m[2]) } : null
}

/**
 * TES-707: one cache entry for every request that gets the image at its own size. With fit=max (never enlarged) and
 * no padding, a box at least as large as the source (after `rect`) gives the source's pixels whatever `w`, `h` and
 * `dpr` say: `?w=3840` of a 2000 px image is the same file as `?w=2000`, so both use the `w=<source width>` variant.
 * `fit=clip` (also the default) that does not enlarge is the same transform as fit=max, so it shares max's entry
 * (`?w=800` with and without `fit=max` is one file, and the sizes made ahead serve both). The output never changes;
 * only the cache key does. Other requests are returned as they are.
 */
export function canonicalTransform(p: TransformParams, srcW: number, srcH: number): TransformParams {
  if ((p.fit !== 'max' && p.fit !== 'clip') || p.pad || !(p.w || p.h) || !(srcW > 0 && srcH > 0)) return p
  let effW = srcW, effH = srcH
  if (p.rect) {
    const left = Math.min(p.rect[0], srcW - 1), top = Math.min(p.rect[1], srcH - 1)
    effW = Math.max(1, Math.min(p.rect[2], srcW - left)); effH = Math.max(1, Math.min(p.rect[3], srcH - top))
  }
  const dpr = p.dpr || 1
  const wantW = p.w ? Math.round(p.w * dpr) : Infinity, wantH = p.h ? Math.round(p.h * dpr) : Infinity
  if (p.fit === 'clip') {
    // clip fits inside w×h like max and enlarges when the box is larger: with a scale of at most 1 they are the same.
    if (Math.min(wantW / effW, wantH / effH) > 1) return p
    p = { ...p, fit: 'max' }
  }
  if (wantW < effW || wantH < effH) return p
  return { ...p, w: effW, h: undefined, dpr: 1 }
}

/**
 * TES-319: `min-w`/`max-w`/`min-h`/`max-h` with fit=crop give the output size some freedom: within the limits, the
 * box moves toward the source's aspect ratio, so less of the image is cut away. Without limits it is `w`×`h`.
 */
export function flexCropBox(srcW: number, srcH: number, w: number, h: number, lim: { minW?: number; maxW?: number; minH?: number; maxH?: number }): { w: number; h: number } {
  const a = srcW / srcH
  const loW = lim.minW ?? w, hiW = lim.maxW ?? w, loH = lim.minH ?? h, hiH = lim.maxH ?? h
  let ow = w, oh = h
  if (w / h < a) {
    // The box is narrower than the image: widen it, then shorten it.
    ow = Math.min(hiW, oh * a)
    if (ow / oh < a) oh = Math.max(loH, ow / a)
  } else if (w / h > a) {
    // The box is wider than the image: make it taller, then narrower.
    oh = Math.min(hiH, ow / a)
    if (ow / oh > a) ow = Math.max(loW, oh * a)
  }
  return { w: Math.max(1, Math.round(ow)), h: Math.max(1, Math.round(oh)) }
}

/**
 * TES-020: the source region (in pixels of `region`'s image) that `fit=crop` keeps for a `w`×`h` output when it is cut
 * around the focal point `fp` (fractions of the region): the largest window with the output's aspect ratio, centred on
 * the focal point and shifted to stay inside the region.
 */
export function focalRegion(srcW: number, srcH: number, w: number, h: number, fp: [number, number]): { left: number; top: number; width: number; height: number } {
  const scale = Math.max(w / srcW, h / srcH)
  const width = Math.max(1, Math.min(srcW, Math.round(w / scale)))
  const height = Math.max(1, Math.min(srcH, Math.round(h / scale)))
  const clamp = (v: number, max: number) => Math.min(Math.max(0, v), max)
  const left = clamp(Math.round(fp[0] * srcW - width / 2), srcW - width)
  const top = clamp(Math.round(fp[1] * srcH - height / 2), srcH - height)
  return { left, top, width, height }
}

/** sharp's resize position for an edge/centre/entropy crop mode. */
function cropPosition(crop: string | undefined): string | number {
  if (!crop || crop === 'center') return 'centre'
  if (crop === 'entropy') return sharp.strategy.entropy
  const parts = crop.split(',')
  const v = parts.find((x) => x === 'top' || x === 'bottom'), hz = parts.find((x) => x === 'left' || x === 'right')
  return [hz, v].filter(Boolean).join(' ') // 'left top', 'right', 'bottom'…
}

/**
 * AVIF encoder effort (0-9; sharp's default is 4). On a 2000 px screenshot, effort 4 takes about 2 s of one core and
 * effort 2 about 0.25 s, for files 10-25 % larger: variants are made on request, so speed wins.
 */
const AVIF_EFFORT = 2
/** TES-216: upper bounds for transform output (the explicit fits clip, crop, fill and scale may enlarge, as on Sanity). */
const MAX_OUTPUT_SIDE = 8192
const MAX_OUTPUT_PIXELS = 25e6
/** Sanity's fit values on sharp's (TES-319): fillmax resizes like max and is padded afterwards; min is a crop that never enlarges. */
const FIT: Record<string, 'inside' | 'cover' | 'contain' | 'outside' | 'fill'> = { clip: 'inside', crop: 'cover', fill: 'contain', fillmax: 'inside', max: 'inside', min: 'cover', scale: 'fill' }
/**
 * TES-146: transforms run in a bounded pool of slots (at least 2: one large transform must not hold up every other
 * image on a 2-core server). A cache miss queues its transform and waits up to `waitMs` for it; a transform that is
 * not ready by then keeps its place in the queue (the next request finds it in the cache), and the waiting request
 * gets 503 `overloaded`, which the image route turns into a fallback image (src/server/routes/delivery.ts). The queue
 * holds at most `maxQueue` transforms: past that, a miss is not queued at all, so endless distinct sizes cannot pile
 * up work or memory. Identical concurrent requests share one transform.
 *
 * TES-707: during a burst (more visitor transforms than `concurrency`) the pool grows to `burst` slots (cores - 1) for
 * at most `burstMs`; then it is back to `concurrency` until the queue has drained, so sustained load (or abuse) never
 * holds more than half the cores for long. libvips runs each transform on `threads` threads (sharp.concurrency), chosen
 * so that burst × threads never oversubscribes the cores.
 *
 * TES-707: background work (sizes made ahead of the first visitor, and the AVIF made after a WebP answer) waits in its
 * own queue. It only starts when no visitor transform waits and a base slot stays free after it takes one, so a
 * visitor never waits behind it. At most `maxBackground` sizes wait (more are dropped), and it pauses while the cache is
 * above `backgroundCacheShare` of SEPARE_IMAGE_CACHE_MB (it never evicts what visitors use). It lives in memory: a
 * restart drops what is still waiting.
 */
const cores = availableParallelism()
const BASE_SLOTS = Math.max(2, Math.floor(cores / 2))
const BURST_SLOTS = Math.max(BASE_SLOTS, cores - 1)
const limits = {
  concurrency: BASE_SLOTS, burst: BURST_SLOTS, burstMs: 30_000, threads: Math.max(1, Math.floor(cores / BURST_SLOTS)),
  waitMs: 20_000, retryAfterS: 5, maxQueue: 64, maxBackground: 5000, backgroundCacheShare: 0.8,
}
sharp.concurrency(limits.threads)
let active = 0
const waiting: (() => void)[] = []
let fallbacks = 0
let interim = 0
/** When the current burst began (0: no burst). */
let burstSince = 0
/** Test hook: change the pool size, the wait for a transform and the queue bounds. Returns the previous values. */
export function setTransformLimits(next: Partial<typeof limits>): typeof limits {
  const prev = { ...limits }
  Object.assign(limits, next)
  if (next.threads !== undefined) sharp.concurrency(limits.threads)
  queueMicrotask(pumpBackground) // a larger pool may start waiting background work
  return prev
}
/**
 * WS-M metrics: transform pool usage. `fallbacks` counts requests answered without their variant since the start,
 * `interim` the AVIF requests answered with WebP while their AVIF is made (TES-707), `background` the sizes made ahead.
 */
export function transformPoolStats() {
  return {
    active, waiting: waiting.length, concurrency: limits.concurrency, burst: limits.burst, threads: limits.threads, maxQueue: limits.maxQueue, fallbacks, interim,
    background: { pending: background.length, active: backgroundActive, made: bgStats.made, dropped: bgStats.dropped, skipped: bgStats.skipped, failed: bgStats.failed, maxPending: limits.maxBackground },
  }
}

/** 503 overloaded: no transform ready in time (`queued`: it is still being made for the next request). */
function busy(queued: boolean, why = queued ? `waited ${Math.round(limits.waitMs / 1000)} s; the image is still being made` : 'the queue is full'): SepareError {
  return new SepareError(503, 'overloaded', `Image transforms are busy (${why})`, {
    details: { queued },
    hint: 'Retry after the Retry-After delay; cached sizes are served without waiting. Public image URLs answer with the original file instead of this error.',
    headers: { 'retry-after': String(limits.retryAfterS) },
  })
}
/** A transform that was not ready in time (the image route serves a fallback for it). */
export function isTransformBusy(e: unknown): e is SepareError { return e instanceof SepareError && e.code === 'overloaded' }
/** Count a request answered with a fallback instead of its variant (metrics). */
export function noteTransformFallback() { fallbacks++ }
/** TES-707: count an AVIF request answered with WebP while its AVIF is made (metrics). */
export function noteInterimAnswer() { interim++ }

/** The burst is open: it began less than `burstMs` ago (or begins now). */
function burstOpen(): boolean {
  if (!burstSince) burstSince = Date.now()
  return Date.now() - burstSince < limits.burstMs
}
/** A visitor transform may start now: a base slot is free, or a burst slot while the burst lasts. */
function slotFree(): boolean {
  return active < limits.concurrency || (active < limits.burst && burstOpen())
}
/** Take a slot: at once when one is free, else in line (FIFO). With `timeoutMs`, give up after it (503). */
function acquire(timeoutMs?: number): Promise<void> {
  if (!waiting.length && slotFree()) { active++; return Promise.resolve() }
  return new Promise<void>((resolve, reject) => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const wake = () => { if (timer) clearTimeout(timer); resolve() } // the slot is handed over: `active` stays
    if (timeoutMs !== undefined) {
      timer = setTimeout(() => {
        const i = waiting.indexOf(wake)
        if (i >= 0) waiting.splice(i, 1)
        reject(busy(false, `waited ${Math.round(timeoutMs / 1000)} s for a slot`))
      }, timeoutMs)
      timer.unref?.()
    }
    waiting.push(wake)
  })
}
/** Give the slot to the next in line (unless it is a burst slot whose time is up), or free it. */
function release() {
  const shrink = active > limits.concurrency && !burstOpen()
  const next = shrink ? undefined : waiting.shift()
  if (next) { next(); return }
  active--
  if (!waiting.length && active <= limits.concurrency) burstSince = 0
  pumpBackground()
}
/** Run `fn` in a transform slot, waiting at most `waitMs` for one (exported for tests: holding a slot simulates overload). */
export async function withTransformSlot<T>(fn: () => Promise<T>): Promise<T> {
  await acquire(limits.waitMs)
  try { return await fn() } finally { release() }
}

// Transforms being made, by output path: concurrent requests for one variant wait for the same transform.
const inflight = new Map<string, Promise<void>>()
/**
 * Make `out` with `make` unless it is being made already, and wait up to `waitMs` for it. Throws 503 overloaded when
 * it is not ready in time (the transform carries on and lands in the cache) or when the queue is full (not queued).
 */
async function ensureVariant(out: string, make: () => Promise<void>): Promise<void> {
  let job = inflight.get(out)
  if (!job) {
    if (!slotFree() && waiting.length >= limits.maxQueue) throw busy(false)
    job = (async () => {
      await acquire()
      try { if (!existsSync(out)) await make() } finally { release() }
    })()
    inflight.set(out, job)
    const done = () => { if (inflight.get(out) === job) inflight.delete(out) }
    job.then(done, done) // also marks a failure handled when every waiter has given up
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<'late'>((resolve) => { timer = setTimeout(() => resolve('late'), limits.waitMs); timer.unref?.() })
  try {
    if (await Promise.race([job, late]) === 'late') throw busy(true)
  } finally { clearTimeout(timer) }
}

// ---------------------------------------------------------------- background transforms (TES-707)
interface BackgroundJob { out: string; make: () => Promise<void>; cache: TransformCache; settle: (made: boolean) => void; done: Promise<boolean> }
const background: BackgroundJob[] = []
const queuedBackground = new Map<string, BackgroundJob>()
let backgroundActive = 0
const bgStats = { made: 0, dropped: 0, skipped: 0, failed: 0 }
/** What happened to a size asked for in the background. */
export type BackgroundResult = 'cached' | 'queued' | 'pending' | 'dropped' | 'full'
const cacheFull = (cache: TransformCache) => cache.stats().bytes >= cache.maxBytes * limits.backgroundCacheShare

/** Start background jobs while no visitor waits and a base slot stays free after taking one. */
function pumpBackground() {
  while (background.length && !waiting.length && active + 1 < limits.concurrency) {
    const job = background.shift()!
    queuedBackground.delete(job.out)
    if (existsSync(job.out)) { job.settle(false); continue }
    if (cacheFull(job.cache)) { bgStats.skipped++; job.settle(false); continue }
    active++; backgroundActive++
    const run = (async () => {
      let made = false
      try {
        await job.make()
        made = true
        bgStats.made++
      } catch (e) {
        bgStats.failed++
        console.warn(`[separe] background image transform failed: ${(e as Error).message}`)
      } finally {
        backgroundActive--
        release()
      }
      job.settle(made)
    })()
    // A visitor asking for this size meanwhile waits for this transform instead of starting a second one.
    const shared = run.then(() => undefined)
    inflight.set(job.out, shared)
    const clear = () => { if (inflight.get(job.out) === shared) inflight.delete(job.out) }
    shared.then(clear, clear)
  }
}

/**
 * TES-707: make a variant in the background, behind every visitor transform (see the pool above). `front` puts it
 * ahead of other background work (the AVIF of a WebP answer). Returns at once with `cached` (nothing to do),
 * `pending` (already queued or being made), `queued`, `dropped` (the background queue is full) or `full` (the cache
 * is above its share for background work). `done` resolves when the job ran or was skipped (true when it made the variant).
 */
export function transformInBackground(source: string, sourceExt: string, p: TransformParams, cacheDir: string, opts: { maxCacheBytes?: number; front?: boolean } = {}): { result: BackgroundResult; done: Promise<boolean> } {
  const cache = transformCache(cacheDir, opts.maxCacheBytes)
  const { out, fm } = variantFile(source, sourceExt, p, cacheDir)
  if (existsSync(out)) return { result: 'cached', done: Promise.resolve(false) }
  const running = inflight.get(out)
  if (running) return { result: 'pending', done: running.then(() => false, () => false) }
  const queued = queuedBackground.get(out)
  if (queued) {
    if (opts.front) { background.splice(background.indexOf(queued), 1); background.unshift(queued) }
    return { result: 'pending', done: queued.done }
  }
  if (cacheFull(cache)) { bgStats.skipped++; return { result: 'full', done: Promise.resolve(false) } }
  if (background.length >= limits.maxBackground) { bgStats.dropped++; return { result: 'dropped', done: Promise.resolve(false) } }
  let settle!: (made: boolean) => void
  const done = new Promise<boolean>((resolve) => { settle = resolve })
  const job: BackgroundJob = { out, cache, settle, done, make: async () => writeVariant(cache, out, await renderTransform(source, p, fm)) }
  if (opts.front) background.unshift(job); else background.push(job)
  queuedBackground.set(out, job)
  queueMicrotask(pumpBackground)
  return { result: 'queued', done }
}
/** Would this variant need a transform (not cached, not being made or queued)? For dry runs. */
export function variantMissing(source: string, sourceExt: string, p: TransformParams, cacheDir: string): boolean {
  const { out } = variantFile(source, sourceExt, p, cacheDir)
  return !existsSync(out) && !inflight.has(out) && !queuedBackground.has(out)
}
/** Test hook: forget the background queue (waiting jobs settle as not made). */
export function clearBackgroundQueue() {
  for (const j of background.splice(0)) j.settle(false)
  queuedBackground.clear()
}

/** Store a rendered variant in the cache (atomic rename) and index it. */
function writeVariant(cache: TransformCache, out: string, buf: Buffer) {
  mkdirSync(dirname(out), { recursive: true })
  writeFileSync(out + '.tmp', buf)
  renameSync(out + '.tmp', out)
  cache.add(out, buf.length)
}

// TES-146: the transform cache is an LRU bounded by SEPARE_IMAGE_CACHE_MB. The index is built lazily from the
// directory (last use = file mtime, which hits refresh), so the order survives restarts; eviction trims to 90 %.
interface CacheEntry { size: number; used: number }
class TransformCache {
  dir: string
  maxBytes: number
  entries = new Map<string, CacheEntry>() // insertion order = least recently used first
  total = 0
  #scanned = false
  constructor(dir: string, maxBytes: number) { this.dir = dir; this.maxBytes = maxBytes }
  #scan() {
    if (this.#scanned) return
    this.#scanned = true
    const found: [string, CacheEntry][] = []
    let shards: string[] = []
    try { shards = readdirSync(this.dir) } catch { return }
    for (const shard of shards) {
      let files: string[] = []
      try { files = readdirSync(join(this.dir, shard)) } catch { continue }
      for (const f of files) {
        if (f.endsWith('.tmp')) continue
        try { const st = statSync(join(this.dir, shard, f)); if (st.isFile()) found.push([join(this.dir, shard, f), { size: st.size, used: st.mtimeMs }]) } catch { /* raced */ }
      }
    }
    found.sort((a, b) => a[1].used - b[1].used)
    for (const [p, e] of found) { this.entries.set(p, e); this.total += e.size }
  }
  /** A cache hit: move to the most recently used end and refresh the mtime (at most once a minute per file). */
  touch(path: string) {
    this.#scan()
    const e = this.entries.get(path)
    if (!e) { try { this.add(path, statSync(path).size) } catch { /* evicted meanwhile */ } return }
    this.entries.delete(path)
    this.entries.set(path, e)
    const now = Date.now()
    if (now - e.used > 60_000) { e.used = now; try { utimesSync(path, new Date(now), new Date(now)) } catch { /* best effort */ } }
  }
  add(path: string, size: number) {
    this.#scan()
    const prev = this.entries.get(path)
    if (prev) { this.total -= prev.size; this.entries.delete(path) }
    this.entries.set(path, { size, used: Date.now() })
    this.total += size
    if (this.total > this.maxBytes) this.evict(Math.floor(this.maxBytes * 0.9), path)
  }
  /** RR: size of the cache (the Storage overview, for instance admins). */
  stats() {
    this.#scan()
    return { bytes: this.total, files: this.entries.size, maxBytes: this.maxBytes }
  }
  evict(target: number, keep?: string) {
    for (const [p, e] of this.entries) {
      if (this.total <= target) break
      if (p === keep) continue
      try { rmSync(p, { force: true }) } catch { continue }
      this.entries.delete(p)
      this.total -= e.size
    }
  }
}
const caches = new Map<string, TransformCache>()
/** The LRU index of a transform cache directory (exported for tests and stats). */
export function transformCache(dir: string, maxBytes = 2048 * 1024 * 1024): TransformCache {
  let c = caches.get(dir)
  if (!c) caches.set(dir, (c = new TransformCache(dir, maxBytes)))
  c.maxBytes = maxBytes
  return c
}

/** Where a variant lives in the transform cache, its output format and its ETag (the cache key). */
function variantFile(source: string, sourceExt: string, p: TransformParams, cacheDir: string): { out: string; fm: string; contentType: string; etag: string } {
  const fm = p.fm ?? (sourceExt === 'jpg' || sourceExt === 'png' || sourceExt === 'webp' || sourceExt === 'avif' ? sourceExt : 'png')
  // TES-020: crop mode and focal point are part of the variant. TES-319: so is every new parameter (only the ones set),
  // and the pipeline version: 0.22 changed what clip, crop, fill, scale (they enlarge, like Sanity) and min do.
  const extra: Record<string, unknown> = {}
  for (const k of ['minW', 'maxW', 'minH', 'maxH', 'bg', 'flip', 'or', 'sharp', 'sat', 'invert', 'pad'] as const) if (p[k] !== undefined) extra[k] = p[k]
  const canon = JSON.stringify(['v2', source, p.w, p.h, p.fit, fm, p.q, p.rect, p.blur, p.dpr, p.crop ?? null, p.fp ?? null, extra])
  const key = createHash('sha256').update(canon).digest('hex')
  const ext = fm === 'pjpg' ? 'jpg' : fm
  return { out: join(cacheDir, key.slice(0, 2), `${key}.${ext}`), fm, contentType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, etag: key }
}

/** A variant that is already in the cache (no transform is started), or null. */
export function cachedTransform(source: string, sourceExt: string, p: TransformParams, cacheDir: string): { path: string; contentType: string; etag: string } | null {
  const v = variantFile(source, sourceExt, p, cacheDir)
  return existsSync(v.out) ? { path: v.out, contentType: v.contentType, etag: v.etag } : null
}

/**
 * Returns a path to the transformed file in the disk cache (creating it on miss). Throws 503 overloaded when the
 * variant is not ready within the wait (it is still made for the next request) or the queue is full.
 */
export async function transformImage(source: string, sourceExt: string, p: TransformParams, cacheDir: string, opts: { maxCacheBytes?: number } = {}): Promise<{ path: string; contentType: string; etag: string }> {
  const cache = transformCache(cacheDir, opts.maxCacheBytes)
  const { out, fm, contentType, etag } = variantFile(source, sourceExt, p, cacheDir)
  if (existsSync(out)) { cache.touch(out); return { path: out, contentType, etag } }
  await ensureVariant(out, async () => writeVariant(cache, out, await renderTransform(source, p, fm)))
  return { path: out, contentType, etag }
}

// Private transforms being made, by source and parameters: identical concurrent requests share one (in memory only).
const privateInflight = new Map<string, Promise<Buffer>>()
/**
 * TES-452: a private file's variant (form uploads, comment attachments, files of private documents) is made in memory
 * only: it never lands in the shared disk cache, so erasing a private file leaves no thumbnail of it behind.
 * TES-707: under load it behaves like a public image's. Identical concurrent requests share one transform; a miss waits in the visitor queue (FIFO, at most `waitMs`, bounded by `maxQueue`) like
 * a public image's. `autoFormat` (the format came from `auto=format`): while the pool is busy, AVIF is answered with
 * WebP, about half the work (nothing is cached, so making the AVIF afterwards would help nobody). Returns null when
 * the variant is not ready in time or the queue is full: the caller serves the stored file instead of a 503. A
 * fallback is never cached by anyone (`private, no-store`).
 */
export async function transformPrivateImage(source: string, sourceExt: string, p: TransformParams, opts: { autoFormat?: boolean } = {}): Promise<{ body: Buffer; contentType: string; fallback?: 'webp' } | null> {
  let fallback: 'webp' | undefined
  if (opts.autoFormat && p.fm === 'avif' && (waiting.length > 0 || !slotFree())) { p = { ...p, fm: 'webp' }; fallback = 'webp' }
  const fm = p.fm ?? (sourceExt === 'jpg' || sourceExt === 'png' || sourceExt === 'webp' || sourceExt === 'avif' ? sourceExt : 'png')
  const ext = fm === 'pjpg' ? 'jpg' : fm
  const key = JSON.stringify([source, fm, p])
  let job = privateInflight.get(key)
  if (!job) {
    if (!slotFree() && waiting.length >= limits.maxQueue) { fallbacks++; return null }
    job = (async () => {
      await acquire()
      try { return await renderTransform(source, p, fm) } finally { release() }
    })()
    privateInflight.set(key, job)
    const done = () => { if (privateInflight.get(key) === job) privateInflight.delete(key) }
    job.then(done, done)
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), limits.waitMs); timer.unref?.() })
  try {
    const body = await Promise.race([job, late])
    if (!body) { fallbacks++; return null }
    if (fallback) interim++
    return { body, contentType: ext === 'jpg' ? 'image/jpeg' : `image/${ext}`, ...(fallback ? { fallback } : {}) }
  } finally { clearTimeout(timer) }
}

type Sharp = ReturnType<typeof sharp>
/** Materialize a pipeline as raw pixels and continue in a new one (sharp runs some operations in a fixed order). */
async function stage(img: Sharp, next: (img: Sharp, info: { width: number; height: number }) => Sharp): Promise<Sharp> {
  const { data, info } = await img.ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  return next(sharp(data, { raw: { width: info.width, height: info.height, channels: info.channels } }), info)
}

/**
 * The transform (Sanity's image API on sharp). Order: EXIF orientation → `rect` and the crop window (source pixels) →
 * resize by `fit` → `blur`, `sharp`, `sat`, `invert` → fillmax padding → `flip` → `or` (clockwise) → `pad` → `bg` → encode.
 * `w`, `h` and `pad` are multiplied by `dpr`; the output never exceeds 8192 px a side or 25 megapixels.
 */
async function renderTransform(source: string, p: TransformParams, fm: string): Promise<Buffer> {
  let img = sharp(source, { limitInputPixels: 100e6, animated: false }).rotate()
  const meta = await sharp(source).metadata()
  let srcW = meta.width ?? 0, srcH = meta.height ?? 0
  if ((meta.orientation ?? 1) >= 5) [srcW, srcH] = [srcH, srcW]
  // sharp runs a single pre-resize extract, so `rect` and the focal point window are combined into one region.
  let region: { left: number; top: number; width: number; height: number } | undefined
  if (p.rect) {
    const [left, top] = [Math.min(p.rect[0], srcW - 1), Math.min(p.rect[1], srcH - 1)]
    const width = Math.max(1, Math.min(p.rect[2], srcW - left)), height = Math.max(1, Math.min(p.rect[3], srcH - top))
    region = { left, top, width, height }
    srcW = width; srcH = height
  }
  const dpr = p.dpr || 1
  let w = p.w ? Math.max(1, Math.round(p.w * dpr)) : undefined
  let h = p.h ? Math.max(1, Math.round(p.h * dpr)) : undefined
  let pad = p.pad ? Math.round(p.pad * dpr) : 0
  // TES-319: fit=crop with min-/max- limits picks a box closer to the source's aspect ratio.
  if (p.fit === 'crop' && w && h && srcW && srcH && (p.minW || p.maxW || p.minH || p.maxH)) {
    const k = (v: number | undefined) => (v ? Math.round(v * dpr) : undefined)
    ;({ w, h } = flexCropBox(srcW, srcH, w, h, { minW: k(p.minW), maxW: k(p.maxW), minH: k(p.minH), maxH: k(p.maxH) }))
  }
  // fit=min (Sanity): the requested aspect ratio, cropped, never larger than the source.
  if (p.fit === 'min' && w && h && srcW && srcH) {
    const s = Math.max(w / srcW, h / srcH)
    if (s > 1) { w = Math.max(1, Math.round(w / s)); h = Math.max(1, Math.round(h / s)) }
  }
  // WS-S (TES-216): every fit may enlarge now (as on Sanity); cap the output, padding included (callers choose w, h, dpr, pad).
  if (srcW && srcH && (w || h || pad)) {
    const boxW = w ?? (h ? (srcW * h) / srcH : srcW), boxH = h ?? (w ? (srcH * w) / srcW : srcH)
    const outW = boxW + 2 * pad, outH = boxH + 2 * pad
    // 0.999: the side sharp derives from the aspect ratio is rounded, which must not tip the result over the limit.
    const f = Math.min(1, MAX_OUTPUT_SIDE / outW, MAX_OUTPUT_SIDE / outH, Math.sqrt(MAX_OUTPUT_PIXELS / (outW * outH))) * 0.999
    if (f < 0.999 && (w || h)) { w = w && Math.max(1, Math.floor(w * f)); h = h && Math.max(1, Math.floor(h * f)); pad = Math.floor(pad * f) }
    else if (f < 0.999) {
      // Only padding around the unscaled image: the largest pad that fits (2p + srcW)(2p + srcH) ≤ 25 MP and 8192 a side.
      const sum = srcW + srcH, byPixels = (-sum + Math.sqrt(sum * sum - 4 * (srcW * srcH - MAX_OUTPUT_PIXELS))) / 4
      pad = Math.max(0, Math.floor(Math.min(pad, byPixels, (MAX_OUTPUT_SIDE - srcW) / 2, (MAX_OUTPUT_SIDE - srcH) / 2)))
    }
  }
  // Sanity's pad keeps a requested w×h: the image shrinks to fit inside the padding.
  if (pad && w) w = Math.max(1, w - 2 * pad)
  if (pad && h) h = Math.max(1, h - 2 * pad)
  // TES-020: fit=crop around a focal point cuts the window first; the resize then only scales it.
  if (p.fit === 'crop' && p.crop === 'focalpoint' && p.fp && w && h && srcW && srcH) {
    const f = focalRegion(srcW, srcH, w, h, p.fp)
    region = { left: (region?.left ?? 0) + f.left, top: (region?.top ?? 0) + f.top, width: f.width, height: f.height }
  }
  if (region) img = img.extract(region)
  const alphaOut = fm === 'png' || fm === 'webp' || fm === 'avif'
  const bg = p.bg ? backgroundColour(p.bg) : undefined
  // Padding colour: bg, else transparent where the format has alpha, else white.
  const padColour = bg ?? (alphaOut ? { r: 0, g: 0, b: 0, alpha: 0 } : { r: 255, g: 255, b: 255, alpha: 1 })
  if (w || h) {
    const fit = p.fit === 'fillmax' ? 'inside' : FIT[p.fit] ?? 'inside'
    const position = p.fit === 'crop' && p.crop !== 'focalpoint' ? cropPosition(p.crop) : 'centre'
    img = img.resize({ width: w, height: h, fit, position, withoutEnlargement: p.fit === 'max' || p.fit === 'fillmax' || p.fit === 'min', background: padColour })
  }
  if (p.blur) img = img.blur(Math.max(0.3, Math.min(p.blur, 100) / 2)) // sigma ≤ 50: blur above 100 looks like 100 (cost bound)
  if (p.sharp) img = img.sharpen({ sigma: 0.5 + (p.sharp / 100) * 2.5 })
  if (p.sat === -100) img = img.modulate({ saturation: 0 }) // Sanity's one value: grey; other values scale saturation
  else if (p.sat) img = img.modulate({ saturation: 1 + p.sat / 100 })
  if (p.invert) img = img.negate({ alpha: false })
  // fillmax: never enlarged, then padded to the full w×h.
  if (p.fit === 'fillmax' && w && h) {
    const W = w, H = h
    img = await stage(img, (next, info) => {
      const dx = Math.max(0, W - info.width), dy = Math.max(0, H - info.height)
      return dx || dy ? next.extend({ left: Math.floor(dx / 2), right: Math.ceil(dx / 2), top: Math.floor(dy / 2), bottom: Math.ceil(dy / 2), background: padColour }) : next
    })
  }
  if (p.flip) img = await stage(img, (next) => (p.flip === 'h' ? next.flop() : p.flip === 'v' ? next.flip() : next.flip().flop()))
  if (p.or) img = await stage(img, (next) => next.rotate(p.or))
  if (pad) img = await stage(img, (next) => next.extend({ top: pad, bottom: pad, left: pad, right: pad, background: padColour }))
  // bg fills transparent pixels (an opaque bg; a translucent one only colours padding); JPEG has no alpha: white.
  if (bg && bg.alpha >= 1) img = img.flatten({ background: { r: bg.r, g: bg.g, b: bg.b } })
  if (fm === 'jpg' || fm === 'pjpg') img = img.flatten({ background: bg ? { r: bg.r, g: bg.g, b: bg.b } : '#ffffff' }).jpeg({ quality: p.q, mozjpeg: true, progressive: fm === 'pjpg' })
  else if (fm === 'png') img = img.png()
  else if (fm === 'webp') img = img.webp({ quality: p.q })
  else img = img.avif({ quality: Math.max(1, p.q - 20), effort: AVIF_EFFORT })
  return img.toBuffer()
}

export { createReadStream, statSync, readFileSync }

/** TES-532: a forced asset delete that would break documents of types the caller may not write. */
export function forcedDeleteRefused(types: string[]): SepareError {
  return new SepareError(403, 'forbidden', `A forced delete changes documents of types you may not write: ${types.join(', ')}`, {
    details: { required: 'content:write', types },
    hint: 'Remove the asset from those documents first (or replace the file instead), or ask someone who may edit them, such as a project admin, to delete it',
  })
}
