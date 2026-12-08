// WS-P (TES-223): a small EXIF summary (camera, lens, exposure, date taken, GPS) from the TIFF block sharp returns.
// Computed on demand for the asset detail and never stored in the asset document, so it does not reach the public
// delivery API. GPS is only returned to principals that can edit assets (see src/media/library.ts).

export interface ExifSummary {
  make?: string; model?: string; lens?: string; software?: string
  takenAt?: string; exposureTime?: string; fNumber?: number; iso?: number; focalLength?: number; orientation?: number
  gps?: { lat: number; lng: number; altitude?: number }
}

const SIZES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8]

export function parseExif(raw: Uint8Array | undefined): ExifSummary | undefined {
  if (!raw || raw.byteLength < 14) return undefined
  try {
    let b = Buffer.from(raw.buffer, raw.byteOffset, raw.byteLength)
    if (b.toString('latin1', 0, 6) === 'Exif\x00\x00') b = b.subarray(6)
    const le = b.toString('latin1', 0, 2) === 'II'
    if (!le && b.toString('latin1', 0, 2) !== 'MM') return undefined
    const u16 = (o: number) => (le ? b.readUInt16LE(o) : b.readUInt16BE(o))
    const u32 = (o: number) => (le ? b.readUInt32LE(o) : b.readUInt32BE(o))
    const i32 = (o: number) => (le ? b.readInt32LE(o) : b.readInt32BE(o))
    const ifd = (off: number): Map<number, unknown> => {
      const tags = new Map<number, unknown>()
      if (off + 2 > b.byteLength) return tags
      const n = Math.min(u16(off), 512)
      for (let i = 0; i < n; i++) {
        const e = off + 2 + i * 12
        if (e + 12 > b.byteLength) break
        const tag = u16(e), type = u16(e + 2), count = u32(e + 4)
        const size = (SIZES[type] ?? 0) * count
        if (!size || size > 65536) continue
        const at = size <= 4 ? e + 8 : u32(e + 8)
        if (at + size > b.byteLength) continue
        const read = (k: number): number => {
          const o = at + k * SIZES[type]
          switch (type) {
            case 1: case 7: return b[o]
            case 3: return u16(o)
            case 4: return u32(o)
            case 9: return i32(o)
            case 5: { const d = u32(o + 4); return d ? u32(o) / d : 0 }
            case 10: { const d = i32(o + 4); return d ? i32(o) / d : 0 }
            default: return 0
          }
        }
        if (type === 2) tags.set(tag, b.toString('latin1', at, at + count).replace(/\0[\s\S]*$/, '').trim())
        else if (count === 1) tags.set(tag, read(0))
        else tags.set(tag, Array.from({ length: Math.min(count, 16) }, (_, k) => read(k)))
      }
      return tags
    }
    const ifd0 = ifd(u32(4))
    const exif = typeof ifd0.get(0x8769) === 'number' ? ifd(ifd0.get(0x8769) as number) : new Map()
    const gpsIfd = typeof ifd0.get(0x8825) === 'number' ? ifd(ifd0.get(0x8825) as number) : new Map()
    const str = (m: Map<number, unknown>, t: number) => { const v = m.get(t); return typeof v === 'string' && v ? v.slice(0, 200) : undefined }
    const num = (m: Map<number, unknown>, t: number) => { const v = m.get(t); return typeof v === 'number' && Number.isFinite(v) ? v : undefined }
    const out: ExifSummary = {
      make: str(ifd0, 0x010f), model: str(ifd0, 0x0110), software: str(ifd0, 0x0131), orientation: num(ifd0, 0x0112),
      lens: str(exif, 0xa434), takenAt: exifDate(str(exif, 0x9003) ?? str(ifd0, 0x0132)),
      fNumber: round(num(exif, 0x829d), 1), iso: num(exif, 0x8827), focalLength: round(num(exif, 0x920a), 1),
    }
    const exp = num(exif, 0x829a)
    if (exp) out.exposureTime = exp >= 1 ? `${round(exp, 1)} s` : `1/${Math.round(1 / exp)} s`
    const dms = (v: unknown) => (Array.isArray(v) && v.length >= 3 ? v[0] + v[1] / 60 + v[2] / 3600 : undefined)
    const lat = dms(gpsIfd.get(2)), lng = dms(gpsIfd.get(4))
    if (lat !== undefined && lng !== undefined && (lat || lng)) {
      out.gps = { lat: round(gpsIfd.get(1) === 'S' ? -lat : lat, 6)!, lng: round(gpsIfd.get(3) === 'W' ? -lng : lng, 6)! }
      const alt = num(gpsIfd, 6)
      if (alt !== undefined) out.gps.altitude = round(gpsIfd.get(5) === 1 ? -alt : alt, 1)
    }
    for (const k of Object.keys(out) as (keyof ExifSummary)[]) if (out[k] === undefined) delete out[k]
    return Object.keys(out).length ? out : undefined
  } catch { return undefined }
}

const round = (n: number | undefined, d: number) => (n === undefined ? undefined : Math.round(n * 10 ** d) / 10 ** d)

/** "2024:05:01 13:45:10" → "2024-05-01T13:45:10" (EXIF dates carry no zone; kept as local time). */
function exifDate(s?: string): string | undefined {
  const m = /^(\d{4}):(\d{2}):(\d{2})[ T](\d{2}):(\d{2}):(\d{2})/.exec(s ?? '')
  return m && m[1] !== '0000' ? `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}` : undefined
}
