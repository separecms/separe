// WS-S (audit S-39): privacy-sensitive metadata is removed from uploaded images before they are stored, because the
// original file is publicly downloadable. EXIF (GPS position, camera and lens serial numbers, owner and artist names,
// editing software history), XMP and IPTC blocks, comments and trailing data (embedded secondary images carry their
// own EXIF) are dropped.
//
// JPEG, PNG and WebP are edited at the container level, so the pixels are never re-encoded: quality is untouched.
// The EXIF orientation is kept (as a minimal EXIF block with only that tag) and ICC colour profiles stay. Other
// formats with metadata (AVIF, HEIF) are re-encoded by sharp, which writes no metadata. GIF carries no EXIF.
// Projects can keep the credit tags (settings.media.metadata "keepCredit") or originals byte for byte ("keep"); docs/guides/images-and-media.md.
import { crc32 } from 'node:zlib'
import sharp from 'sharp'

interface StripResult { bytes: Uint8Array; removed: string[] }

/** QQ (settings.media.metadata "keepCredit"): the credit tags that stay in the file. */
interface KeptCredit { artist?: string; copyright?: string }

/** A big-endian TIFF block with Orientation and, with keepCredit, Artist and Copyright (UTF-8, NUL-terminated). */
function minimalTiff(orientation: number | undefined, credit?: KeptCredit): Buffer {
  const entries: { tag: number; type: number; count: number; value: Buffer }[] = []
  if (orientation && orientation !== 1) { const v = Buffer.alloc(4); v.writeUInt16BE(orientation, 0); entries.push({ tag: 0x0112, type: 3, count: 1, value: v }) }
  for (const [tag, text] of [[0x013b, credit?.artist], [0x8298, credit?.copyright]] as const) {
    if (!text) continue
    const v = Buffer.concat([Buffer.from(text.slice(0, 300), 'utf8'), Buffer.from([0])])
    entries.push({ tag, type: 2, count: v.length, value: v })
  }
  const ifdSize = 2 + entries.length * 12 + 4
  let dataAt = 8 + ifdSize
  const head = Buffer.alloc(8 + ifdSize)
  head.write('MM', 0, 'latin1'); head.writeUInt16BE(42, 2); head.writeUInt32BE(8, 4)
  head.writeUInt16BE(entries.length, 8)
  const data: Buffer[] = []
  entries.forEach((e, i) => {
    const o = 10 + i * 12
    head.writeUInt16BE(e.tag, o); head.writeUInt16BE(e.type, o + 2); head.writeUInt32BE(e.count, o + 4)
    if (e.value.length <= 4) e.value.copy(head, o + 8)
    else { head.writeUInt32BE(dataAt, o + 8); const padded = e.value.length & 1 ? Buffer.concat([e.value, Buffer.from([0])]) : e.value; data.push(padded); dataAt += padded.length }
  })
  head.writeUInt32BE(0, 8 + ifdSize - 4) // no next IFD
  return Buffer.concat([head, ...data])
}
const hasTiff = (orientation: number | undefined, credit?: KeptCredit) => (!!orientation && orientation !== 1) || !!credit?.artist || !!credit?.copyright

/** Orientation tag (1–8) from a TIFF/EXIF block, if any. */
function readOrientation(tiff: Buffer): number | undefined {
  try {
    let b = tiff
    if (b.toString('latin1', 0, 6) === 'Exif\0\0') b = b.subarray(6)
    const le = b.toString('latin1', 0, 2) === 'II'
    if (!le && b.toString('latin1', 0, 2) !== 'MM') return undefined
    const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
    const ifd = le ? b.readUInt32LE(4) : b.readUInt32BE(4)
    const n = Math.min(u16(ifd), 512)
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12
      if (e + 12 > b.length) break
      if (u16(e) === 0x0112) { const v = u16(e + 8); return v >= 1 && v <= 8 ? v : undefined }
    }
  } catch { /* malformed */ }
  return undefined
}

// ---------------------------------------------------------------- JPEG
function stripJpeg(src: Buffer, credit?: KeptCredit): StripResult | null {
  if (src[0] !== 0xff || src[1] !== 0xd8) return null
  const out: Buffer[] = [src.subarray(0, 2)]
  const removed = new Set<string>()
  let orientation: number | undefined
  let i = 2
  let wroteOrientation = false
  const insertOrientation = () => {
    if (wroteOrientation || !hasTiff(orientation, credit)) return
    const tiff = minimalTiff(orientation, credit)
    const seg = Buffer.alloc(4 + 6 + tiff.length)
    seg[0] = 0xff; seg[1] = 0xe1; seg.writeUInt16BE(2 + 6 + tiff.length, 2); seg.write('Exif\0\0', 4, 'latin1'); tiff.copy(seg, 10)
    out.push(seg)
    wroteOrientation = true
  }
  while (i < src.length) {
    if (src[i] !== 0xff) return null // not a marker: malformed, leave the file alone
    let marker = src[i + 1]
    while (marker === 0xff && i + 2 < src.length) { i++; marker = src[i + 1] } // fill bytes
    if (marker === 0xd9) { out.push(src.subarray(i, i + 2)); if (i + 2 < src.length) removed.add('trailing data'); break }
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7)) { out.push(src.subarray(i, i + 2)); i += 2; continue }
    if (i + 4 > src.length) return null
    const len = src.readUInt16BE(i + 2)
    const end = i + 2 + len
    if (len < 2 || end > src.length) return null
    const seg = src.subarray(i, end)
    const body = src.subarray(i + 4, end)
    const id = body.toString('latin1', 0, 14)
    if (marker === 0xe1) { // APP1: Exif or XMP
      if (id.startsWith('Exif\0')) { orientation ??= readOrientation(body.subarray(6)); removed.add('EXIF') } else removed.add('XMP')
      i = end; continue
    }
    if (marker === 0xe2 && !id.startsWith('ICC_PROFILE\0')) { removed.add(id.startsWith('MPF') ? 'MPF' : 'APP2'); i = end; continue }
    if (marker === 0xed) { removed.add('IPTC'); i = end; continue }
    if (marker === 0xfe) { removed.add('comment'); i = end; continue }
    if (marker >= 0xe3 && marker <= 0xef && marker !== 0xee) { removed.add(`APP${marker - 0xe0}`); i = end; continue } // keep APP14 (Adobe colour transform)
    if (marker !== 0xe0 && marker !== 0xe2 && marker !== 0xee) insertOrientation() // after APP0/ICC, before tables/frame
    out.push(seg)
    i = end
    if (marker === 0xda) { // start of scan: copy entropy-coded data up to the next real marker
      let j = i
      while (j + 1 < src.length && !(src[j] === 0xff && src[j + 1] !== 0x00 && !(src[j + 1] >= 0xd0 && src[j + 1] <= 0xd7))) j++
      out.push(src.subarray(i, j))
      i = j
    }
  }
  insertOrientation()
  return { bytes: new Uint8Array(Buffer.concat(out)), removed: [...removed] }
}

// ---------------------------------------------------------------- PNG
const PNG_DROP = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME'])
function stripPng(src: Buffer, credit?: KeptCredit): StripResult | null {
  if (src.toString('latin1', 0, 8) !== '\x89PNG\r\n\x1a\n') return null
  const out: Buffer[] = [src.subarray(0, 8)]
  const removed = new Set<string>()
  let i = 8
  while (i + 12 <= src.length) {
    const len = src.readUInt32BE(i)
    const type = src.toString('latin1', i + 4, i + 8)
    const end = i + 12 + len
    if (end > src.length) return null
    if (PNG_DROP.has(type)) {
      removed.add(type === 'eXIf' ? 'EXIF' : type === 'tIME' ? 'timestamp' : 'text')
      const o = type === 'eXIf' ? readOrientation(src.subarray(i + 8, i + 8 + len)) : undefined
      if (hasTiff(o, credit)) { // keep the orientation (and kept credit) as a minimal eXIf chunk
        const tiff = minimalTiff(o, credit)
        const chunk = Buffer.alloc(12 + tiff.length)
        chunk.writeUInt32BE(tiff.length, 0); chunk.write('eXIf', 4, 'latin1'); tiff.copy(chunk, 8)
        chunk.writeUInt32BE(crc32(chunk.subarray(4, 8 + tiff.length)) >>> 0, 8 + tiff.length)
        out.push(chunk)
      }
    } else out.push(src.subarray(i, end))
    i = end
    if (type === 'IEND') { if (i < src.length) removed.add('trailing data'); break }
  }
  return { bytes: new Uint8Array(Buffer.concat(out)), removed: [...removed] }
}

// ---------------------------------------------------------------- WebP
function stripWebp(src: Buffer, credit?: KeptCredit): StripResult | null {
  if (src.toString('latin1', 0, 4) !== 'RIFF' || src.toString('latin1', 8, 12) !== 'WEBP') return null
  const chunks: Buffer[] = []
  const removed = new Set<string>()
  let orientation: number | undefined
  let vp8x = -1
  let i = 12
  const riffEnd = Math.min(src.length, 8 + src.readUInt32LE(4))
  while (i + 8 <= riffEnd) {
    const fourcc = src.toString('latin1', i, i + 4)
    const size = src.readUInt32LE(i + 4)
    const end = i + 8 + size + (size & 1)
    if (i + 8 + size > src.length) return null
    if (fourcc === 'EXIF') { orientation ??= readOrientation(src.subarray(i + 8, i + 8 + size)); removed.add('EXIF') }
    else if (fourcc === 'XMP ') removed.add('XMP')
    else { if (fourcc === 'VP8X') vp8x = chunks.length; chunks.push(Buffer.from(src.subarray(i, Math.min(end, src.length)))) }
    i = end
  }
  if (!removed.size) return { bytes: new Uint8Array(src), removed: [] }
  const keepTiff = hasTiff(orientation, credit)
  if (keepTiff) {
    const tiff = minimalTiff(orientation, credit)
    const chunk = Buffer.alloc(8 + tiff.length)
    chunk.write('EXIF', 0, 'latin1'); chunk.writeUInt32LE(tiff.length, 4); tiff.copy(chunk, 8)
    chunks.push(chunk)
  }
  if (vp8x >= 0) {
    const c = chunks[vp8x]
    c[8] = (c[8] & ~0x0c) | (keepTiff ? 0x08 : 0) // flags: EXIF (0x08), XMP (0x04)
  }
  const body = Buffer.concat(chunks)
  const head = Buffer.alloc(12)
  head.write('RIFF', 0, 'latin1'); head.writeUInt32LE(4 + body.length, 4); head.write('WEBP', 8, 'latin1')
  return { bytes: new Uint8Array(Buffer.concat([head, body])), removed: [...removed] }
}

/**
 * Remove privacy-sensitive metadata from an image. Returns the input unchanged when there is nothing to remove or the
 * format is not handled; never throws for malformed files (they are rejected later by the image decoder).
 */
export async function stripImageMetadata(bytes: Uint8Array, mime: string, opts: { credit?: KeptCredit } = {}): Promise<StripResult> {
  const credit = opts.credit
  const src = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength)
  try {
    const r = mime === 'image/jpeg' ? stripJpeg(src, credit) : mime === 'image/png' ? stripPng(src, credit) : mime === 'image/webp' ? stripWebp(src, credit) : null
    if (r) return r.removed.length ? r : { bytes, removed: [] }
    if (mime === 'image/avif' || mime === 'image/heif') {
      const meta = await sharp(bytes, { limitInputPixels: 100e6 }).metadata()
      if (!meta.exif && !meta.xmp && !meta.iptc) return { bytes, removed: [] }
      let img = sharp(bytes, { limitInputPixels: 100e6 }).rotate().keepIccProfile()
      if (credit?.artist || credit?.copyright) img = img.withExif({ IFD0: { ...(credit.artist ? { Artist: credit.artist } : {}), ...(credit.copyright ? { Copyright: credit.copyright } : {}) } })
      const out = await img.avif({ quality: 80 }).toBuffer()
      return { bytes: new Uint8Array(out), removed: ['EXIF', 'XMP'].filter((_, k) => (k ? meta.xmp : meta.exif)) }
    }
  } catch { /* leave as is */ }
  return { bytes, removed: [] }
}
