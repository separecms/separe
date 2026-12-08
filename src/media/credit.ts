// QQ: who made a photo and who owns it, from the file's own tags (read before metadata is stripped on upload).
// EXIF Artist / Copyright, IPTC By-line (2:80), Credit (2:110), Copyright Notice (2:116), Caption (2:120), and XMP
// dc:creator, dc:rights, photoshop:Credit, dc:description. Used to pre-fill the asset's credit line, license and
// description (settings.media.creditFromMetadata) and to keep credit in the file (settings.media.metadata "keepCredit").
// Alt text is never taken from a file: a caption describes the story, not the image.
import { elements, replaceDelimited } from '../lib/scan.ts'

export interface CreditInfo { creator?: string; copyright?: string; credit?: string; caption?: string }

const clean = (s: string | undefined, max: number) => {
  const v = s?.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '').replace(/\s+/g, ' ').trim()
  return v ? v.slice(0, max) : undefined
}

/** IFD0 string tags of a TIFF/EXIF block (Artist 0x013B, Copyright 0x8298). */
function exifStrings(raw: Buffer): { artist?: string; copyright?: string } {
  try {
    let b = raw
    if (b.toString('latin1', 0, 6) === 'Exif\0\0') b = b.subarray(6)
    const le = b.toString('latin1', 0, 2) === 'II'
    if (!le && b.toString('latin1', 0, 2) !== 'MM') return {}
    const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
    const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))
    const ifd = u32(4)
    const n = Math.min(u16(ifd), 512)
    const out: { artist?: string; copyright?: string } = {}
    for (let i = 0; i < n; i++) {
      const e = ifd + 2 + i * 12
      if (e + 12 > b.length) break
      const tag = u16(e), type = u16(e + 2), count = u32(e + 4)
      if (type !== 2 || (tag !== 0x013b && tag !== 0x8298) || count > 4096) continue
      const at = count <= 4 ? e + 8 : u32(e + 8)
      if (at + count > b.length) continue
      // Copyright may hold "photographer\0editor"; both parts are kept.
      const text = b.toString('utf8', at, at + count).split('\0').map((x) => x.trim()).filter(Boolean).join('; ')
      if (tag === 0x013b) out.artist = text; else out.copyright = text
    }
    return out
  } catch { return {} }
}

/** IPTC IIM datasets of record 2, found anywhere in the block (raw IIM or inside Photoshop 8BIM resources). */
function iptcStrings(raw: Buffer): Map<number, string> {
  const out = new Map<number, string>()
  for (let i = 0; i + 5 <= raw.length; i++) {
    if (raw[i] !== 0x1c || raw[i + 1] !== 0x02) continue
    const ds = raw[i + 2], len = raw.readUInt16BE(i + 3)
    if (len & 0x8000 || i + 5 + len > raw.length) continue
    if (!out.has(ds)) out.set(ds, raw.toString('utf8', i + 5, i + 5 + len))
    i += 4 + len
  }
  return out
}

const decodeXml = (s: string) => replaceDelimited(s, ' ', '<', '>', true).replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&amp;/g, '&')
/**
 * The first rdf:li (or the text) of an XMP element, or its attribute form. 0.94.1 (TES-594): linear scans that find
 * what /<name\b[^>]*>([\s\S]*?)<\/name>/ and /\bname="([^"]*)"/ find (those regexes rescan to the end from every
 * unclosed tag).
 */
function xmpValue(xmp: string, name: string): string | undefined {
  const el = elements(xmp, name, xmp).next()
  if (!el.done) {
    const li = elements(el.value.inner, 'rdf:li', el.value.inner).next()
    return decodeXml(li.done ? el.value.inner : li.value.inner)
  }
  const needle = `${name}="`
  for (let at = xmp.indexOf(needle); at >= 0; at = xmp.indexOf(needle, at + 1)) {
    if (at > 0 && /\w/.test(xmp[at - 1])) continue // \b before the name
    const end = xmp.indexOf('"', at + needle.length)
    return end < 0 ? undefined : decodeXml(xmp.slice(at + needle.length, end))
  }
  return undefined
}

/** The XMP read for credit (JPEG keeps XMP in one 64 KB segment; PNG and WebP chunks can be larger, and compress). */
const XMP_MAX = 64 * 1024

/** Credit tags from sharp's metadata buffers. Every field is optional; none when the file has no such tags. */
export function readCredit(meta: { exif?: Buffer; iptc?: Buffer; xmp?: Buffer }): CreditInfo {
  const exif = meta.exif ? exifStrings(meta.exif) : {}
  const iptc = meta.iptc ? iptcStrings(meta.iptc) : new Map<number, string>()
  const xmp = meta.xmp ? meta.xmp.toString('utf8').slice(0, XMP_MAX) : ''
  const out: CreditInfo = {
    creator: clean(exif.artist ?? iptc.get(80) ?? (xmp ? xmpValue(xmp, 'dc:creator') : undefined), 300),
    copyright: clean(exif.copyright ?? iptc.get(116) ?? (xmp ? xmpValue(xmp, 'dc:rights') : undefined), 300),
    credit: clean(iptc.get(110) ?? (xmp ? xmpValue(xmp, 'photoshop:Credit') : undefined), 300),
    caption: clean(iptc.get(120) ?? (xmp ? xmpValue(xmp, 'dc:description') : undefined), 5000),
  }
  for (const k of Object.keys(out) as (keyof CreditInfo)[]) if (!out[k]) delete out[k]
  return out
}

/** The asset fields a file's credit fills when they are empty: creditLine, license, description. */
export function creditFields(c: CreditInfo): { creditLine?: string; license?: string; description?: string } {
  const line = c.credit && c.creator && c.credit !== c.creator ? `${c.creator} / ${c.credit}` : c.credit ?? c.creator
  return { ...(line ? { creditLine: line.slice(0, 500) } : {}), ...(c.copyright ? { license: c.copyright } : {}), ...(c.caption ? { description: c.caption } : {}) }
}
