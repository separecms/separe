// SPDX-License-Identifier: MIT

// TES-780: a small, safe reader of gzip-compressed tar archives (node:zlib only), for `separe example`, which takes one
// folder out of a GitHub source archive. It streams: the archive is never held in memory or written to disk, and only
// the regular files that `pick` maps to a path are written. Every written path stays inside the target folder (no
// absolute paths, no `..`, no symlinked parent), links and devices are refused, and the sizes have caps, so a hostile
// or broken archive stops with a CliError (archive_invalid, archive_unsafe, archive_too_large) before it does harm.
import { lstatSync, mkdirSync, writeFileSync } from 'node:fs'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { Readable, pipeline } from 'node:stream'
import { createGunzip } from 'node:zlib'
import { CliError } from './tty.ts'

export interface ArchiveLimits {
  /** Compressed bytes read from the source. */
  maxArchiveBytes: number
  /** Uncompressed tar bytes (stops a decompression bomb even when little of it is extracted). */
  maxTarBytes: number
  /** Files written. */
  maxFiles: number
  /** Bytes of one written file. */
  maxFileBytes: number
  /** Bytes of all written files. */
  maxTotalBytes: number
}

/** Room for the whole Separe repository (about 20 MB compressed, 60 MB as tar); the example itself is under 1 MB. */
export const DEFAULT_ARCHIVE_LIMITS: ArchiveLimits = { maxArchiveBytes: 200 << 20, maxTarBytes: 1024 << 20, maxFiles: 2000, maxFileBytes: 16 << 20, maxTotalBytes: 64 << 20 }

const unsafe = (message: string, details?: unknown) => new CliError(message, { code: 'archive_unsafe', details, hint: 'The archive tries to write outside its folder or contains links; nothing more is extracted. Use --from <folder> with a checkout you trust' })
const tooLarge = (what: string, limit: number) => new CliError(`The archive is too large: ${what} over ${limit.toLocaleString('en')}`, { code: 'archive_too_large', details: { limit }, hint: 'This is not the example\'s archive, or the download is broken; check --ref, or use --from <folder>' })
const invalid = (message: string) => new CliError(`Not a valid tar.gz archive: ${message}`, { code: 'archive_invalid', hint: 'The download is broken or is not a source archive; try again, check --ref, or use --from <folder>' })

/**
 * The absolute path of `rel` under `root`, or an archive_unsafe error: a relative path of plain segments (no empty,
 * `.` or `..` segment, no backslash, no NUL, not absolute) that resolves inside `root`.
 */
export function safeJoin(root: string, rel: string): string {
  const segments = rel.split('/')
  if (!rel || isAbsolute(rel) || /^[a-zA-Z]:/.test(rel) || rel.includes('\\') || rel.includes('\0') || segments.some((s) => s === '' || s === '.' || s === '..')) throw unsafe(`Unsafe path in the archive: ${JSON.stringify(rel)}`, { path: rel })
  const base = resolve(root)
  const target = resolve(base, ...segments)
  const back = relative(base, target)
  if (!back || back.startsWith('..') || isAbsolute(back)) throw unsafe(`Unsafe path in the archive: ${JSON.stringify(rel)}`, { path: rel })
  return target
}

/**
 * Writes `data` to `rel` under `root` (mode 644), creating its folders. Refuses (archive_unsafe) a path through or onto
 * a symlink that is already there, so a prepared folder cannot redirect the write.
 */
export function writeSafeFile(root: string, rel: string, data: Uint8Array | string): string {
  const target = safeJoin(root, rel)
  const base = resolve(root)
  mkdirSync(base, { recursive: true }) // the target folder itself
  let dir = base
  for (const segment of relative(base, target).split(sep).slice(0, -1)) {
    dir = join(dir, segment)
    const st = lstatSync(dir, { throwIfNoEntry: false })
    if (st?.isSymbolicLink()) throw unsafe(`${relative(base, dir)} in the target folder is a symlink`, { path: rel })
    if (!st) mkdirSync(dir)
  }
  if (lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) throw unsafe(`${rel} in the target folder is a symlink`, { path: rel })
  writeFileSync(target, data, { mode: 0o644 })
  return target
}

/** A NUL-terminated string field of a header. */
const text = (b: Uint8Array, start: number, length: number) => {
  const end = b.indexOf(0, start)
  return new TextDecoder().decode(b.subarray(start, end >= 0 && end < start + length ? end : start + length))
}

/** An octal number field (or base-256, GNU, when its first byte has the high bit). */
function num(b: Uint8Array, start: number, length: number): number {
  if (b[start] & 0x80) {
    let n = b[start] & 0x7f
    for (let i = start + 1; i < start + length; i++) n = n * 256 + b[i]
    return n
  }
  const s = text(b, start, length).trim()
  if (s && !/^[0-7]+$/.test(s)) throw invalid('a header number is not octal')
  return s ? parseInt(s, 8) : 0
}

/** The pax records of an extended header ("<length> <key>=<value>\n"). */
function paxRecords(data: Uint8Array): Record<string, string> {
  const out: Record<string, string> = {}
  const s = new TextDecoder().decode(data)
  let i = 0
  while (i < s.length) {
    const space = s.indexOf(' ', i)
    if (space < 0) break
    const len = Number(s.slice(i, space))
    if (!Number.isInteger(len) || len <= 0) throw invalid('a pax record has no length')
    const record = s.slice(space + 1, i + len - 1)
    const eq = record.indexOf('=')
    if (eq > 0) out[record.slice(0, eq)] = record.slice(eq + 1)
    i += len
  }
  return out
}

export interface ExtractResult {
  /** The written files, relative to the target folder, in archive order. */
  files: string[]
  bytes: number
}

/**
 * Reads a tar.gz from `source` and writes each regular file whose archive path `pick` maps to a relative path (null:
 * skip) under `root`. Links, devices and FIFOs that `pick` selects stop the extraction (archive_unsafe); outside the
 * selection they are skipped. Long names (pax `path`, GNU `L`) are followed.
 */
export async function extractTarGz(source: ReadableStream<Uint8Array> | AsyncIterable<Uint8Array> | Uint8Array, root: string, pick: (path: string) => string | null, limits: Partial<ArchiveLimits> = {}): Promise<ExtractResult> {
  const lim = { ...DEFAULT_ARCHIVE_LIMITS, ...limits }
  let compressed = 0
  async function* counted(): AsyncGenerator<Uint8Array> {
    const it: AsyncIterable<Uint8Array> = source instanceof Uint8Array ? [source] as unknown as AsyncIterable<Uint8Array>
      : Symbol.asyncIterator in (source as object) ? source as AsyncIterable<Uint8Array> : Readable.fromWeb(source as never) as AsyncIterable<Uint8Array>
    for await (const chunk of it) {
      compressed += chunk.byteLength
      if (compressed > lim.maxArchiveBytes) throw tooLarge('compressed bytes', lim.maxArchiveBytes)
      yield chunk
    }
  }
  const gunzip = createGunzip()
  pipeline(Readable.from(counted()), gunzip, () => {}) // an error on either side destroys both, so the loop below throws it
  const out: ExtractResult = { files: [], bytes: 0 }
  let buf: Uint8Array = new Uint8Array(0)
  let tarBytes = 0
  // The entry being read: its data is collected (pax and long names, or a picked file), or skipped.
  let entry: { remaining: number; padding: number; keep: Uint8Array[] | null; done: (data: Uint8Array) => void } | null = null
  let pax: Record<string, string> = {}
  let longName: string | null = null
  let ended = false

  const startEntry = (h: Uint8Array) => {
    let sum = 0
    for (let i = 0; i < 512; i++) sum += i >= 148 && i < 156 ? 32 : h[i]
    if (num(h, 148, 8) !== sum) throw invalid('a header checksum does not match')
    const type = String.fromCharCode(h[156] || 48) // NUL: a regular file (old tar)
    const size = pax.size !== undefined ? Number(pax.size) : num(h, 124, 12)
    if (!Number.isSafeInteger(size) || size < 0) throw invalid('an entry has no valid size')
    const ustar = text(h, 257, 6) === 'ustar'
    const prefix = ustar ? text(h, 345, 155) : ''
    const path = pax.path ?? longName ?? (prefix ? `${prefix}/${text(h, 0, 100)}` : text(h, 0, 100))
    const padding = (512 - (size % 512)) % 512
    const collect = (done: (data: Uint8Array) => void, max: number) => {
      if (size > max) throw tooLarge(`${path}: bytes`, max)
      entry = { remaining: size, padding, keep: [], done }
    }
    const skip = () => { entry = { remaining: size, padding, keep: null, done: () => {} } }
    // Metadata entries describe the next entry.
    if (type === 'x') { collect((d) => { pax = paxRecords(d) }, 1 << 20); return }
    if (type === 'g') { skip(); return } // global pax header (GitHub: the commit id)
    if (type === 'L') { collect((d) => { longName = text(d, 0, d.length) }, 1 << 16); return }
    if (type === 'K') { skip(); return } // GNU long link name
    pax = {}
    longName = null
    const name = path.replace(/^\.\//, '')
    if (type === '5') { skip(); return } // folders are created for their files
    const rel = pick(name)
    if (rel === null) { skip(); return }
    if (type !== '0' && type !== '7') throw unsafe(`${name} is ${type === '1' ? 'a hard link' : type === '2' ? 'a symlink' : 'not a regular file'}; links are never extracted`, { path: name, type })
    safeJoin(root, rel) // before the data is read
    if (out.files.length + 1 > lim.maxFiles) throw tooLarge('files', lim.maxFiles)
    if (out.bytes + size > lim.maxTotalBytes) throw tooLarge('extracted bytes', lim.maxTotalBytes)
    collect((d) => { writeSafeFile(root, rel, d); out.files.push(rel); out.bytes += d.byteLength }, lim.maxFileBytes)
  }

  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      tarBytes += chunk.byteLength
      if (tarBytes > lim.maxTarBytes) throw tooLarge('uncompressed bytes', lim.maxTarBytes)
      buf = buf.length ? concat(buf, chunk) : new Uint8Array(chunk)
      let at = 0
      while (!ended) {
        if (entry) {
          const e: { remaining: number; padding: number; keep: Uint8Array[] | null; done: (data: Uint8Array) => void } = entry
          if (e.remaining > 0) {
            const n = Math.min(e.remaining, buf.length - at)
            if (!n) break
            e.keep?.push(buf.slice(at, at + n))
            e.remaining -= n
            at += n
            if (e.remaining > 0) break
          }
          if (buf.length - at < e.padding) break
          at += e.padding
          entry = null
          if (e.keep) e.done(concat(...e.keep))
          continue
        }
        if (buf.length - at < 512) break
        const header = buf.subarray(at, at + 512)
        at += 512
        if (header.every((b) => b === 0)) { ended = true; break } // the end-of-archive blocks
        startEntry(header)
      }
      buf = buf.slice(at)
      if (ended) break
    }
  } catch (e) {
    if (String((e as { code?: unknown }).code ?? '').startsWith('Z_')) throw invalid((e as Error).message) // zlib: not gzip, or a broken stream
    throw e
  } finally {
    gunzip.destroy()
  }
  if (!ended && (entry || buf.length)) throw invalid('the archive ends in the middle of an entry')
  return out
}

function concat(...parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.byteLength, 0))
  let at = 0
  for (const p of parts) { out.set(p, at); at += p.byteLength }
  return out
}
