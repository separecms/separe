// Which characters a font file has glyphs for: its cmap table, read from TTF, OTF and WOFF bytes. The card leaves out a
// character no font has (and says so) instead of drawing a box for it.
import { inflateSync } from 'node:zlib'

/** The cmap table of a font file, or null. */
function cmapTable(file) {
  const b = Buffer.isBuffer(file) ? file : Buffer.from(file)
  const woff = b.toString('latin1', 0, 4) === 'wOFF'
  const count = b.readUInt16BE(woff ? 12 : 4)
  for (let i = 0; i < count; i++) {
    const at = woff ? 44 + i * 20 : 12 + i * 16
    if (b.toString('latin1', at, at + 4) !== 'cmap') continue
    if (!woff) return b.subarray(b.readUInt32BE(at + 8), b.readUInt32BE(at + 8) + b.readUInt32BE(at + 12))
    const [offset, packed, size] = [4, 8, 12].map((o) => b.readUInt32BE(at + o))
    const data = b.subarray(offset, offset + packed)
    return packed < size ? inflateSync(data) : data
  }
  return null
}

/** Every code point of a subtable (format 4: the basic plane, format 12: all planes) added to `out`. */
function readSubtable(t, at, out) {
  const format = t.readUInt16BE(at)
  if (format === 12) {
    const groups = t.readUInt32BE(at + 12)
    for (let g = 0; g < groups; g++) {
      const p = at + 16 + g * 12
      out.push([t.readUInt32BE(p), t.readUInt32BE(p + 4)])
    }
  } else if (format === 4) {
    const segments = t.readUInt16BE(at + 6) / 2
    const ends = at + 14, starts = ends + segments * 2 + 2, deltas = starts + segments * 2, ranges = deltas + segments * 2
    for (let s = 0; s < segments; s++) {
      const start = t.readUInt16BE(starts + s * 2), end = t.readUInt16BE(ends + s * 2), range = t.readUInt16BE(ranges + s * 2), delta = t.readUInt16BE(deltas + s * 2)
      if (start === 0xffff) continue
      let from = -1
      for (let cp = start; cp <= end; cp++) {
        const p = ranges + s * 2 + range + (cp - start) * 2
        const glyph = range === 0 ? (cp + delta) & 0xffff : p + 1 < t.length ? t.readUInt16BE(p) : 0
        if (glyph !== 0 && from < 0) from = cp
        if (glyph === 0 && from >= 0) { out.push([from, cp - 1]); from = -1 }
      }
      if (from >= 0) out.push([from, end])
    }
  }
}

const CACHE = new WeakMap()

/** The code points of a font file as sorted `[first, last]` ranges, or null when the file cannot be read (then nothing is said about it). */
function rangesOf(data) {
  if (CACHE.has(data)) return CACHE.get(data)
  let ranges = null
  try {
    const t = cmapTable(data)
    if (t) {
      ranges = []
      const tables = Array.from({ length: t.readUInt16BE(2) }, (_, i) => ({ platform: t.readUInt16BE(4 + i * 8), at: t.readUInt32BE(8 + i * 8) }))
      for (const x of tables) if (x.platform === 0 || x.platform === 3) readSubtable(t, x.at, ranges)
      ranges.sort((a, b) => a[0] - b[0])
    }
  } catch { ranges = null }
  CACHE.set(data, ranges)
  return ranges
}

/** Has the font file a glyph for this code point? A file whose table cannot be read is trusted. */
export function covers(data, cp) {
  const ranges = rangesOf(data)
  if (!ranges) return true
  for (const [first, last] of ranges) { if (cp < first) return false; if (cp <= last) return true }
  return false
}
