// Minimal streaming tar (POSIX ustar + PAX long names), no dependencies. Used for .tar.gz exports and snapshots.
//
// Writer: TarWriter appends entries to any sink with backpressure (await write) and emits ustar headers; names longer
// than ustar allows get a PAX extended header. Reader: readTar() parses a byte stream lazily, yielding one entry at a
// time whose body must be consumed (or is skipped automatically) before the next entry. It understands ustar, PAX
// ('x'/'g') and GNU long names ('L'), verifies header checksums and refuses unsafe paths (absolute or "..").
import { createReadStream, statSync } from 'node:fs'
import { env } from '../config.ts'
import { createGunzip, createGzip } from 'node:zlib'
import { SepareError } from '../lib/errors.ts'
import { Readable, PassThrough, type Writable } from 'node:stream'

const BLOCK = 512
const ZERO = Buffer.alloc(BLOCK)

export interface TarSink { write(chunk: Uint8Array): Promise<void> | void }

/** Wraps a Node Writable so writes respect backpressure. */
export function writableSink(w: Writable): TarSink & { end(): Promise<void> } {
  return {
    write: (chunk) => new Promise<void>((resolve, reject) => {
      const ok = w.write(chunk, (err) => { if (err) reject(err) })
      if (ok) resolve()
      else {
        const onDrain = () => { w.off('error', onErr); resolve() }
        const onErr = (e: Error) => { w.off('drain', onDrain); reject(e) }
        w.once('drain', onDrain)
        w.once('error', onErr)
      }
    }),
    end: () => new Promise<void>((resolve, reject) => {
      w.once('error', reject)
      w.end(() => resolve())
    }),
  }
}

function octal(n: number, width: number): string {
  return n.toString(8).padStart(width - 1, '0') + '\0'
}

function header(name: string, size: number, type: string, mtime: number, mode: number, prefix = ''): Buffer {
  const h = Buffer.alloc(BLOCK)
  h.write(name, 0, 100, 'utf8')
  h.write(octal(mode, 8), 100, 8, 'ascii')
  h.write(octal(0, 8), 108, 8, 'ascii')
  h.write(octal(0, 8), 116, 8, 'ascii')
  h.write(octal(size, 12), 124, 12, 'ascii')
  h.write(octal(Math.floor(mtime / 1000), 12), 136, 12, 'ascii')
  h.write('        ', 148, 8, 'ascii')
  h.write(type, 156, 1, 'ascii')
  h.write('ustar\0', 257, 6, 'ascii')
  h.write('00', 263, 2, 'ascii')
  h.write('separe', 265, 32, 'ascii')
  h.write('separe', 297, 32, 'ascii')
  h.write(prefix, 345, 155, 'utf8')
  let sum = 0
  for (let i = 0; i < BLOCK; i++) sum += h[i]
  h.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 8, 'ascii')
  return h
}

/** Splits a path into ustar prefix/name, or returns null when a PAX header is needed. */
function splitUstar(path: string): { name: string; prefix: string } | null {
  const bytes = Buffer.byteLength(path)
  if (bytes <= 100 && /^[\x20-\x7e]*$/.test(path)) return { name: path, prefix: '' }
  if (!/^[\x20-\x7e]*$/.test(path)) return null
  for (let i = path.length - 1; i > 0; i--) {
    if (path[i] !== '/') continue
    const prefix = path.slice(0, i), name = path.slice(i + 1)
    if (prefix.length <= 155 && name.length <= 100 && name.length > 0) return { name, prefix }
  }
  return null
}

function paxRecord(key: string, value: string): Buffer {
  const body = ` ${key}=${value}\n`
  let len = Buffer.byteLength(body) + 1
  while (String(len).length + Buffer.byteLength(body) !== len) len = String(len).length + Buffer.byteLength(body)
  return Buffer.from(`${len}${body}`, 'utf8')
}

export function assertSafeEntryName(name: string): string {
  const n = name.replace(/^(\.\/)+/, '')
  if (!n || n.startsWith('/') || /^[A-Za-z]:/.test(n) || n.split('/').some((s) => s === '..') || n.includes('\0') || n.includes('\\')) {
    throw new Error(`Unsafe path in archive: ${JSON.stringify(name)}`)
  }
  return n
}

export class TarWriter {
  #sink: TarSink
  #mtime: number
  constructor(sink: TarSink, opts: { mtime?: number } = {}) {
    this.#sink = sink
    this.#mtime = opts.mtime ?? Date.now()
  }

  async #header(path: string, size: number, type: string, mode: number) {
    path = assertSafeEntryName(path)
    const split = splitUstar(path)
    if (split && size < 0o77777777777) {
      await this.#sink.write(header(split.name, size, type, this.#mtime, mode, split.prefix))
      return
    }
    const pax = Buffer.concat([paxRecord('path', path), ...(size >= 0o77777777777 ? [paxRecord('size', String(size))] : [])])
    await this.#sink.write(header('PaxHeader', pax.length, 'x', this.#mtime, 0o644))
    await this.#sink.write(pax)
    await this.#pad(pax.length)
    const fallback = path.replace(/[^\x20-\x7e]/g, '_').slice(-100)
    await this.#sink.write(header(fallback, size >= 0o77777777777 ? 0 : size, type, this.#mtime, mode))
  }

  async #pad(size: number) {
    const rem = size % BLOCK
    if (rem) await this.#sink.write(ZERO.subarray(0, BLOCK - rem))
  }

  async addBuffer(path: string, data: Uint8Array | string): Promise<void> {
    const buf = typeof data === 'string' ? Buffer.from(data, 'utf8') : data
    await this.#header(path, buf.byteLength, '0', 0o644)
    if (buf.byteLength) await this.#sink.write(buf)
    await this.#pad(buf.byteLength)
  }

  /** Streams a file from disk into the archive. `onChunk` sees every byte written (TES-430: checksums on the way). */
  async addFile(path: string, file: string, onChunk?: (c: Buffer) => void): Promise<void> {
    const size = statSync(file).size
    await this.#header(path, size, '0', 0o644)
    let written = 0
    for await (const chunk of createReadStream(file, { highWaterMark: 256 * 1024 })) {
      const c = chunk as Buffer
      const take = Math.min(c.length, size - written)
      if (take > 0) { const part = c.subarray(0, take); onChunk?.(part); await this.#sink.write(part) }
      written += take
    }
    if (written !== size) throw new Error(`${file} changed size while archiving`)
    await this.#pad(size)
  }

  /**
   * TES-570: an entry of `size` bytes written chunk by chunk (NDJSON of a dataset, never held whole). The chunks must
   * add up to `size` exactly: a tar header states the size before the body.
   */
  async addChunks(path: string, size: number, chunks: Iterable<Uint8Array> | AsyncIterable<Uint8Array>): Promise<void> {
    await this.#header(path, size, '0', 0o644)
    let written = 0
    for await (const c of chunks) {
      written += c.byteLength
      if (written > size) break
      if (c.byteLength) await this.#sink.write(c)
    }
    if (written !== size) throw new Error(`${path} changed size while archiving (${written} bytes instead of ${size})`)
    await this.#pad(size)
  }

  async addDir(path: string): Promise<void> {
    await this.#header(path.endsWith('/') ? path : `${path}/`, 0, '5', 0o755)
  }

  async finish(): Promise<void> {
    await this.#sink.write(Buffer.alloc(BLOCK * 2))
  }
}

/** A gzip-compressed tar writer. `stream` is the .tar.gz byte stream (pipe it to a file or HTTP response). */
export function createTarGz(opts: { mtime?: number; level?: number } = {}): { tar: TarWriter; stream: Readable; close(): Promise<void> } {
  const input = new PassThrough({ highWaterMark: 1 << 20 })
  const gzip = createGzip({ level: opts.level ?? 6 })
  input.pipe(gzip)
  const sink = writableSink(input)
  const tar = new TarWriter(sink, opts)
  return {
    tar, stream: gzip,
    close: async () => { await tar.finish(); await sink.end() },
  }
}

// ------------------------------------------------------------------ reading

class ByteReader {
  #it: AsyncIterator<Uint8Array>
  #buf: Buffer = Buffer.alloc(0)
  #done = false
  constructor(src: AsyncIterable<Uint8Array>) { this.#it = src[Symbol.asyncIterator]() }

  async #fill(n: number): Promise<boolean> {
    while (this.#buf.length < n && !this.#done) {
      const r = await this.#it.next()
      if (r.done) { this.#done = true; break }
      const chunk = Buffer.isBuffer(r.value) ? r.value : Buffer.from(r.value)
      this.#buf = this.#buf.length ? Buffer.concat([this.#buf, chunk]) : chunk
    }
    return this.#buf.length >= n
  }

  /** Exactly n bytes, or null at a clean end of stream (throws on truncation mid-read). */
  async read(n: number): Promise<Buffer | null> {
    if (!(await this.#fill(n))) {
      if (this.#buf.length === 0) return null
      throw new Error('Unexpected end of tar archive (truncated)')
    }
    const out = this.#buf.subarray(0, n)
    this.#buf = this.#buf.subarray(n)
    return out
  }

  /** Up to max bytes (at least 1), or null at end. */
  async readSome(max: number): Promise<Buffer | null> {
    if (!this.#buf.length && !(await this.#fill(1))) return null
    const n = Math.min(max, this.#buf.length)
    const out = this.#buf.subarray(0, n)
    this.#buf = this.#buf.subarray(n)
    return out
  }

  async skip(n: number) {
    while (n > 0) {
      const c = await this.readSome(Math.min(n, 1 << 20))
      if (!c) throw new Error('Unexpected end of tar archive (truncated)')
      n -= c.length
    }
  }

  async return() { await this.#it.return?.() }
}

export interface TarEntry {
  name: string
  size: number
  type: 'file' | 'directory' | 'other'
  mtime: number
  /** Body chunks; must be consumed before asking for the next entry (otherwise it is skipped). */
  body(): AsyncIterable<Buffer>
  /** Whole body in memory. */
  buffer(): Promise<Buffer>
}

const cstr = (b: Buffer, start: number, len: number) => {
  const s = b.subarray(start, start + len)
  const z = s.indexOf(0)
  return (z === -1 ? s : s.subarray(0, z)).toString('utf8')
}
function num(b: Buffer, start: number, len: number): number {
  if (b[start] & 0x80) { // base-256 (GNU) for large values
    let v = 0
    for (let i = start + 1; i < start + len; i++) v = v * 256 + b[i]
    return v
  }
  const s = cstr(b, start, len).trim()
  return s ? parseInt(s, 8) : 0
}
function parsePax(buf: Buffer): Record<string, string> {
  const out: Record<string, string> = {}
  let i = 0
  while (i < buf.length) {
    const sp = buf.indexOf(0x20, i)
    if (sp === -1) break
    const len = parseInt(buf.subarray(i, sp).toString('ascii'), 10)
    if (!len) break
    const rec = buf.subarray(sp + 1, i + len - 1).toString('utf8')
    const eq = rec.indexOf('=')
    if (eq > 0) out[rec.slice(0, eq)] = rec.slice(eq + 1)
    i += len
  }
  return out
}

/** Parses a tar stream. Entries with unsafe names throw. */
export async function* readTar(src: AsyncIterable<Uint8Array>): AsyncGenerator<TarEntry> {
  const r = new ByteReader(src)
  let pax: Record<string, string> = {}
  let global: Record<string, string> = {}
  let longName: string | undefined
  try {
    while (true) {
      const h = await r.read(BLOCK)
      if (!h) return
      if (h.every((x) => x === 0)) return // end-of-archive marker
      let sum = 0
      for (let i = 0; i < BLOCK; i++) sum += i >= 148 && i < 156 ? 32 : h[i]
      if (sum !== num(h, 148, 8)) throw new Error('Invalid tar header checksum (corrupt archive or not a tar file)')
      const typeflag = String.fromCharCode(h[156] || 48)
      let size = num(h, 124, 12)
      const isUstar = cstr(h, 257, 6).startsWith('ustar')
      let name = cstr(h, 0, 100)
      if (isUstar) { const prefix = cstr(h, 345, 155); if (prefix) name = `${prefix}/${name}` }
      const mtime = num(h, 136, 12) * 1000
      const padded = Math.ceil(size / BLOCK) * BLOCK

      if (typeflag === 'x' || typeflag === 'g' || typeflag === 'L' || typeflag === 'K') {
        // WS-S (TES-216): extended headers are small; a huge one is an attempt to exhaust memory.
        if (size > 1024 * 1024) throw new SepareError(413, 'too_large', 'Tar extended header is too large')
        const data = size ? await r.read(size) : Buffer.alloc(0)
        if (!data) throw new Error('Unexpected end of tar archive (truncated)')
        await r.skip(padded - size)
        if (typeflag === 'x') pax = { ...pax, ...parsePax(data) }
        else if (typeflag === 'g') global = { ...global, ...parsePax(data) }
        else if (typeflag === 'L') longName = cstr(data, 0, data.length)
        continue
      }
      const meta = { ...global, ...pax }
      if (meta.path) name = meta.path
      else if (longName) name = longName
      if (meta.size) size = Number(meta.size)
      pax = {}
      longName = undefined
      const realPadded = Math.ceil(size / BLOCK) * BLOCK
      const type: TarEntry['type'] = typeflag === '0' || typeflag === '7' ? 'file' : typeflag === '5' ? 'directory' : 'other'
      const isRoot = /^(\.\/?)+$/.test(name) || name === ''
      const safe = type === 'other' || (type === 'directory' && isRoot) ? name : assertSafeEntryName(name)
      if (type === 'directory' && isRoot) { await r.skip(realPadded); continue } // "./" entry of `tar -C dir .`
      let consumed = 0
      const body = async function* () {
        while (consumed < size) {
          const c = await r.readSome(Math.min(size - consumed, 1 << 20))
          if (!c) throw new Error('Unexpected end of tar archive (truncated)')
          consumed += c.length
          yield c
        }
      }
      let started = false
      const entry: TarEntry = {
        name: safe.replace(/\/$/, ''), size, type, mtime,
        body: () => { if (started) throw new Error('Entry body already read'); started = true; return body() },
        buffer: async () => {
          const parts: Buffer[] = []
          for await (const c of entry.body()) parts.push(c)
          return Buffer.concat(parts)
        },
      }
      yield entry
      await r.skip(size - consumed)
      await r.skip(realPadded - size)
    }
  } finally {
    await r.return()
  }
}

export const maxExpandedBytes = () => env.positive('SEPARE_MAX_EXPANDED_MB') * 1024 * 1024

/** Accepts a plain or gzip-compressed byte stream and yields its decompressed bytes. */
export async function* maybeGunzip(src: AsyncIterable<Uint8Array>): AsyncGenerator<Buffer> {
  const it = src[Symbol.asyncIterator]()
  let first = await it.next()
  while (!first.done && first.value.byteLength === 0) first = await it.next()
  if (first.done) return
  const head = Buffer.from(first.value)
  const rest = async function* () { yield head; while (true) { const n = await it.next(); if (n.done) return; yield Buffer.from(n.value) } }
  if (head[0] === 0x1f && head[1] === 0x8b) {
    const gunzip = createGunzip()
    const input = Readable.from(rest())
    input.on('error', (e) => gunzip.destroy(e))
    input.pipe(gunzip)
    // WS-S (TES-216): bounded decompression (gzip bombs), SEPARE_MAX_EXPANDED_MB (default 16384).
    const max = maxExpandedBytes()
    let total = 0
    for await (const c of gunzip) {
      total += (c as Buffer).length
      if (total > max) { input.destroy(); gunzip.destroy(); throw new SepareError(413, 'too_large', `Archive expands to more than ${Math.round(max / 1048576)} MB (SEPARE_MAX_EXPANDED_MB)`) }
      yield c as Buffer
    }
  } else {
    yield* rest()
  }
}

/** Reads every entry of a (gzipped) tar into memory (small archives / tests). */
export async function readTarToMap(src: AsyncIterable<Uint8Array>): Promise<Map<string, Buffer>> {
  const out = new Map<string, Buffer>()
  for await (const e of readTar(maybeGunzip(src))) if (e.type === 'file') out.set(e.name, await e.buffer())
  return out
}
