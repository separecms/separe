// TES-482 (N4): a small, defensive ZIP reader for the Notion importer (Notion exports Markdown & CSV as .zip). Only what
// a Notion export needs: stored and deflated entries, read from the central directory. Everything else is refused:
//   - zip slip: absolute paths, drive letters, "..", NUL and backslash tricks (names are normalized first);
//   - symlinks (Unix mode 0120000 in the external attributes), encrypted entries, ZIP64, other compression methods;
//   - zip bombs: a cap on entries, on each entry's size, on the total size, and on the compression ratio; inflating
//     stops at the declared size (zlib maxOutputLength), and the CRC-32 must match.
//   - review (N4): the declared sizes are never trusted for the budget. Every entry's ratio is checked on the bytes it
//     really inflates to against the compressed bytes zlib really read (padding after a deflate stream does not count),
//     the inflated total of one import is capped (256 MB by default) before each entry is inflated, and entries whose
//     data overlap (many directory entries pointing at one compressed stream) are refused.
// Nested archives: Notion splits large exports into Part-N.zip files inside one .zip. Entries ending in .zip are read
// once more (one level), under the same budget. Nothing is written to disk.
import { inflateRawSync, deflateRawSync, crc32 } from 'node:zlib'
import { SepareError } from '../../lib/errors.ts'

export interface ZipLimits {
  /** Entries in all (nested archives included). */
  entries: number
  /** Entries below this many inflated bytes skip the ratio check (tiny files compress far beyond any ratio). */
  ratioFloor: number
  /** Uncompressed bytes of one entry. */
  entryBytes: number
  /** Uncompressed bytes of all entries together. */
  totalBytes: number
  /** Uncompressed / compressed, for entries over 1 MB. */
  ratio: number
}

export const ZIP_LIMITS: ZipLimits = { entries: 20_000, ratioFloor: 64 * 1024, entryBytes: 100 * 1048576, totalBytes: 256 * 1048576, ratio: 200 }

/** `size` is the declared size (for planning only); `data()` inflates and checks against the real bytes. */
export interface ZipEntry { path: string; size: number; data: () => Uint8Array }

const bad = (message: string, hint = 'Export again from Notion: Settings › Export all workspace content (or ••• › Export on a page), format Markdown & CSV, and upload the .zip as it is') =>
  new SepareError(422, 'invalid_archive', message, { hint })
/** A size for messages: MB, or KB below one MB. */
const size = (n: number) => (n >= 1048576 ? `${Math.round(n / 1048576)} MB` : `${Math.round(n / 1024)} KB`)
const tooLarge = (message: string) => new SepareError(413, 'too_large', message, { hint: 'Export a smaller part of the workspace (one top-level page at a time), or raise the limits with an admin' })

/** A safe relative path (forward slashes, no empty, "." or ".." segments), or null. */
export function safePath(raw: string): string | null {
  if (!raw || raw.includes('\0')) return null
  const p = raw.replace(/\\/g, '/')
  if (p.startsWith('/') || /^[A-Za-z]:/.test(p)) return null
  const parts = p.split('/').filter((s, i, a) => !(s === '' && i === a.length - 1)) // a trailing slash (a folder)
  if (!parts.length || parts.some((s) => s === '' || s === '.' || s === '..')) return null
  return parts.join('/')
}

/** entries, the declared bytes (an early refusal), and the bytes really inflated so far (the cap). */
interface Budget { entries: number; bytes: number; inflated: number }

function readArchive(buf: Uint8Array, limits: ZipLimits, budget: Budget, prefix: string, depth: number, out: ZipEntry[]) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength)
  // End of central directory: within the last 64 KB + 22 bytes.
  let eocd = -1
  for (let i = buf.byteLength - 22; i >= Math.max(0, buf.byteLength - 22 - 65_535); i--) {
    if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break }
  }
  if (eocd < 0) throw bad('Not a ZIP archive (no central directory)')
  const count = dv.getUint16(eocd + 10, true)
  const cdSize = dv.getUint32(eocd + 12, true)
  const cdOffset = dv.getUint32(eocd + 16, true)
  if (count === 0xffff || cdOffset === 0xffffffff || cdSize === 0xffffffff) throw bad('ZIP64 archives are not supported', 'Export a smaller part of the workspace: archives over 4 GB or 65,535 files use ZIP64')
  if (cdOffset + cdSize > buf.byteLength) throw bad('The ZIP archive is cut off')
  let p = cdOffset
  const spans: [number, number, string][] = [] // the compressed data of each entry: [start, end, name]
  for (let n = 0; n < count; n++) {
    if (p + 46 > buf.byteLength || dv.getUint32(p, true) !== 0x02014b50) throw bad('The ZIP central directory is damaged')
    const flags = dv.getUint16(p + 8, true)
    const method = dv.getUint16(p + 10, true)
    const crc = dv.getUint32(p + 16, true)
    const csize = dv.getUint32(p + 20, true)
    const usize = dv.getUint32(p + 24, true)
    const nameLen = dv.getUint16(p + 28, true)
    const extraLen = dv.getUint16(p + 30, true)
    const commentLen = dv.getUint16(p + 32, true)
    const madeBy = dv.getUint16(p + 4, true) >> 8
    const external = dv.getUint32(p + 38, true)
    const local = dv.getUint32(p + 42, true)
    const rawName = Buffer.from(buf.subarray(p + 46, p + 46 + nameLen)).toString(flags & 0x800 ? 'utf8' : 'latin1')
    p += 46 + nameLen + extraLen + commentLen
    if (rawName.endsWith('/') || rawName.endsWith('\\')) continue // a folder
    if (rawName.startsWith('__MACOSX/') || /(^|\/)\.DS_Store$/.test(rawName)) continue
    const name = safePath(rawName)
    if (!name) throw bad(`Unsafe path in the archive: ${JSON.stringify(rawName.slice(0, 200))}`, 'The archive names a file outside its own folder; it is not a Notion export')
    // Unix file type in the high 16 bits of the external attributes (made by Unix = 3).
    if (madeBy === 3 && ((external >>> 16) & 0o170000) === 0o120000) throw bad(`The archive holds a symbolic link (${name})`, 'Notion exports have no links: export again and upload the original .zip')
    if (flags & 0x1) throw bad(`Encrypted entry: ${name}`, 'Upload the export without a password')
    if (method !== 0 && method !== 8) throw bad(`Unsupported compression in ${name}`)
    if (usize === 0xffffffff || csize === 0xffffffff) throw bad('ZIP64 archives are not supported')
    if (++budget.entries > limits.entries) throw tooLarge(`The archive has more than ${limits.entries} files`)
    if (usize > limits.entryBytes) throw tooLarge(`${name} is larger than ${size(limits.entryBytes)}`)
    if ((budget.bytes += usize) > limits.totalBytes) throw tooLarge(`The archive unpacks to more than ${size(limits.totalBytes)}`)
    if (usize > limits.ratioFloor && usize / Math.max(csize, 1) > limits.ratio) throw tooLarge(`${name} is compressed more than ${limits.ratio}:1 (a ZIP bomb?)`)
    if (local + 30 > buf.byteLength || dv.getUint32(local, true) !== 0x04034b50) throw bad(`The ZIP entry ${name} is damaged`)
    const start = local + 30 + dv.getUint16(local + 26, true) + dv.getUint16(local + 28, true)
    if (start + csize > buf.byteLength) throw bad(`The ZIP entry ${name} is cut off`)
    spans.push([local, start + csize, name])
    let counted = false // an entry read twice (hashed, then uploaded) counts once
    const data = () => {
      // The cap first, on what may still be inflated: an entry never inflates past it, whatever its header says.
      if (!counted && budget.inflated + usize > limits.totalBytes) throw tooLarge(`The archive unpacks to more than ${size(limits.totalBytes)}`)
      const raw = buf.subarray(start, start + csize)
      let bytes: Uint8Array, read = csize
      try {
        if (method === 0) bytes = raw
        else {
          const r = inflateRawSync(raw, { maxOutputLength: Math.max(usize, 1), info: true }) as unknown as { buffer: Buffer; engine: { bytesWritten: number } }
          bytes = new Uint8Array(r.buffer.buffer, r.buffer.byteOffset, r.buffer.byteLength)
          read = r.engine.bytesWritten
        }
      } catch { throw bad(`The ZIP entry ${name} cannot be unpacked (or is larger than it says)`) }
      if (bytes.byteLength !== usize || (crc32(bytes) >>> 0) !== crc) throw bad(`The ZIP entry ${name} is damaged (size or checksum)`)
      // The real ratio: what came out against the compressed bytes zlib really read (padding after the stream is not data).
      if (bytes.byteLength > limits.ratioFloor && bytes.byteLength / Math.max(read, 1) > limits.ratio) throw tooLarge(`${name} is compressed more than ${limits.ratio}:1 (a ZIP bomb?)`)
      if (!counted) { budget.inflated += bytes.byteLength; counted = true }
      return bytes
    }
    if (/\.zip$/i.test(name) && depth === 0) { readArchive(data(), limits, budget, `${prefix}${name.replace(/\.zip$/i, '')}/`, 1, out); continue }
    out.push({ path: prefix + name, size: usize, data })
  }
  // Two entries sharing compressed bytes (a directory pointing many names at one stream) amplify one upload many times.
  spans.sort((a, b) => a[0] - b[0])
  for (let i = 1; i < spans.length; i++) if (spans[i][0] < spans[i - 1][1]) throw bad(`ZIP entries overlap (${spans[i - 1][2]}, ${spans[i][2]})`, 'The archive was not made by Notion: export again and upload the original .zip')
}

/** The files of a ZIP archive (and of the .zip files inside it, one level), checked against the limits. */
export function readZip(bytes: Uint8Array, limits: ZipLimits = ZIP_LIMITS): ZipEntry[] {
  if (bytes.byteLength < 22 || bytes[0] !== 0x50 || bytes[1] !== 0x4b) throw bad('Not a ZIP archive')
  const out: ZipEntry[] = []
  readArchive(bytes, limits, { entries: 0, bytes: 0, inflated: 0 }, '', 0, out)
  return out
}

// ------------------------------------------------------------------------------------------------ writing (tests, fixtures)

/** A stored or deflated ZIP of these files (for tests and fixtures; `symlink` marks entries as symbolic links). */
export function writeZip(files: { path: string; data: Uint8Array | string; symlink?: boolean; store?: boolean }[]): Uint8Array {
  const locals: Buffer[] = [], central: Buffer[] = []
  let offset = 0
  for (const f of files) {
    const data = typeof f.data === 'string' ? Buffer.from(f.data) : Buffer.from(f.data)
    const comp = f.store ? data : deflateRawSync(data)
    const name = Buffer.from(f.path)
    const crc = crc32(data) >>> 0
    const method = f.store ? 0 : 8
    const lh = Buffer.alloc(30)
    lh.writeUInt32LE(0x04034b50, 0); lh.writeUInt16LE(20, 4); lh.writeUInt16LE(0x800, 6); lh.writeUInt16LE(method, 8)
    lh.writeUInt32LE(crc, 14); lh.writeUInt32LE(comp.length, 18); lh.writeUInt32LE(data.length, 22); lh.writeUInt16LE(name.length, 26)
    const ch = Buffer.alloc(46)
    ch.writeUInt32LE(0x02014b50, 0); ch.writeUInt16LE((3 << 8) | 20, 4); ch.writeUInt16LE(20, 6); ch.writeUInt16LE(0x800, 8); ch.writeUInt16LE(method, 10)
    ch.writeUInt32LE(crc, 16); ch.writeUInt32LE(comp.length, 20); ch.writeUInt32LE(data.length, 24); ch.writeUInt16LE(name.length, 28)
    ch.writeUInt32LE(((f.symlink ? 0o120777 : 0o100644) << 16) >>> 0, 38); ch.writeUInt32LE(offset, 42)
    locals.push(lh, name, comp)
    central.push(ch, name)
    offset += lh.length + name.length + comp.length
  }
  const cd = Buffer.concat(central)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16)
  return new Uint8Array(Buffer.concat([...locals, cd, end]))
}

