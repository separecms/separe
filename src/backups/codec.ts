// TES-430: compression and encryption of server backup archives (and the compression of project snapshot datasets).
//
// Compression is per entry: zstd (level 3) when node:zlib has it, gzip (level 6), or none. Levels are fixed (owner
// decision 2026-11-15) and recorded in the manifest. Already-compressed media are stored as they are.
//
// Encryption is over the whole archive stream, after compression: AES-256-GCM in 64 KiB chunks. Layout:
//   "SEPAREBK" | version(1) | log2N(1) | r(1) | p(1) | salt(16) | nonce prefix(8)
//   then chunks: length(u32 BE, ciphertext bytes) | ciphertext | tag(16)
// The nonce of chunk i is prefix | u32 BE i; the authenticated data is i and a final flag, so a truncated, reordered
// or spliced archive fails to decrypt. The key comes from the passphrase with scrypt (src/lib/archive-key.ts).
import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { Transform, type TransformCallback } from 'node:stream'
import * as zlib from 'node:zlib'
import { extname } from 'node:path'
import { SepareError } from '../lib/errors.ts'
import { deriveArchiveKey, SCRYPT } from '../lib/archive-key.ts'

export type Compression = 'zstd' | 'gzip' | 'none'
/** What an admin chooses: `auto` = zstd when available, else gzip. */
export type CompressionChoice = 'auto' | Compression

export const zstdAvailable = () => typeof (zlib as { createZstdCompress?: unknown }).createZstdCompress === 'function'
export const LEVELS: Record<Compression, number | null> = { zstd: 3, gzip: 6, none: null }

export function resolveCompression(choice: CompressionChoice | undefined): Compression {
  if (choice === 'none' || choice === 'gzip') return choice
  if (choice === 'zstd') return zstdAvailable() ? 'zstd' : 'gzip'
  return zstdAvailable() ? 'zstd' : 'gzip'
}

export const compressionExt = (c: Compression) => (c === 'zstd' ? '.zst' : c === 'gzip' ? '.gz' : '')

export function compressor(c: Compression): Transform | null {
  if (c === 'none') return null
  if (c === 'gzip') return zlib.createGzip({ level: LEVELS.gzip! })
  const z = zlib as unknown as { createZstdCompress(o: object): Transform; constants: Record<string, number> }
  return z.createZstdCompress({ params: { [z.constants.ZSTD_c_compressionLevel]: LEVELS.zstd! } })
}

export function decompressor(c: Compression): Transform | null {
  if (c === 'none') return null
  if (c === 'gzip') return zlib.createGunzip()
  if (!zstdAvailable()) throw new SepareError(422, 'zstd_unavailable', 'This archive uses zstd, which this Node.js version cannot decompress', { hint: 'Use Node.js 24 or newer (the version Separe requires)' })
  return (zlib as unknown as { createZstdDecompress(): Transform }).createZstdDecompress()
}

/** One-shot compression for small buffers (project snapshot datasets). */
export function compressBuffer(c: Compression, b: Uint8Array): Promise<Buffer> {
  if (c === 'none') return Promise.resolve(Buffer.from(b))
  return new Promise((resolve, reject) => {
    const cb = (e: Error | null, out: Buffer) => (e ? reject(e) : resolve(out))
    if (c === 'gzip') zlib.gzip(b, { level: LEVELS.gzip! }, cb)
    else (zlib as unknown as { zstdCompress(b: Uint8Array, o: object, cb: (e: Error | null, r: Buffer) => void): void; constants: Record<string, number> })
      .zstdCompress(b, { params: { [zlib.constants.ZSTD_c_compressionLevel]: LEVELS.zstd! } }, cb)
  })
}

export function decompressBuffer(c: Compression, b: Uint8Array, maxOutputLength?: number): Promise<Buffer> {
  if (c === 'none') return Promise.resolve(Buffer.from(b))
  return new Promise((resolve, reject) => {
    const cb = (e: Error | null, out: Buffer) => (e ? reject(e) : resolve(out))
    const opts = maxOutputLength ? { maxOutputLength } : {}
    if (c === 'gzip') zlib.gunzip(b, opts, cb)
    else {
      try { decompressor('zstd') } catch (e) { reject(e); return }
      (zlib as unknown as { zstdDecompress(b: Uint8Array, o: object, cb: (e: Error | null, r: Buffer) => void): void }).zstdDecompress(b, opts, cb)
    }
  })
}

/** Files that are compressed already: stored, not compressed again (fast, and no gain). */
const PRECOMPRESSED = new Set(['jpg', 'jpeg', 'png', 'webp', 'avif', 'gif', 'heic', 'heif', 'jxl', 'mp4', 'm4v', 'mov', 'webm', 'mkv', 'mp3', 'm4a', 'aac', 'ogg', 'oga', 'opus', 'flac',
  'zip', 'gz', 'tgz', 'bz2', 'xz', 'zst', '7z', 'rar', 'br', 'woff', 'woff2', 'pdf', 'docx', 'xlsx', 'pptx', 'odt', 'ods', 'odp', 'epub', 'jar', 'apk'])
export const isPrecompressed = (path: string) => PRECOMPRESSED.has(extname(path).slice(1).toLowerCase())

// ------------------------------------------------------------------ encryption

const MAGIC = Buffer.from('SEPAREBK')
const VERSION = 1
const CHUNK = 64 * 1024
const HEADER = MAGIC.length + 4 + 16 + 8

export const isEncryptedArchive = (head: Uint8Array) => head.byteLength >= MAGIC.length && Buffer.from(head.subarray(0, MAGIC.length)).equals(MAGIC)

const nonce = (prefix: Buffer, i: number) => { const n = Buffer.alloc(12); prefix.copy(n, 0); n.writeUInt32BE(i, 8); return n }
const aad = (i: number, final: boolean) => { const a = Buffer.alloc(5); a.writeUInt32BE(i, 0); a[4] = final ? 1 : 0; return a }

export function checkPassphrase(p: unknown): string {
  if (typeof p !== 'string' || p.length < 12) throw new SepareError(400, 'weak_passphrase', 'The backup passphrase must have at least 12 characters', { hint: 'Generate one (POST …/settings { generatePassphrase: true }) or use a long sentence, and keep it somewhere safe: restores need it' })
  if (p.length > 1024) throw new SepareError(400, 'bad_request', 'The backup passphrase is too long (at most 1024 characters)')
  return p
}

/** A Transform that encrypts everything written to it. */
export function encryptStream(passphrase: string): Transform {
  const salt = randomBytes(16), prefix = randomBytes(8)
  const key = deriveArchiveKey(passphrase, salt, SCRYPT.log2N, SCRYPT.r, SCRYPT.p)
  let buf: Buffer = Buffer.alloc(0)
  let i = 0
  let headerSent = false
  const seal = (t: Transform, plain: Buffer, final: boolean) => {
    const c = createCipheriv('aes-256-gcm', key, nonce(prefix, i))
    c.setAAD(aad(i, final))
    const ct = Buffer.concat([c.update(plain), c.final()])
    const len = Buffer.alloc(4); len.writeUInt32BE(ct.length, 0)
    t.push(Buffer.concat([len, ct, c.getAuthTag()]))
    i++
  }
  const header = (t: Transform) => {
    if (headerSent) return
    headerSent = true
    t.push(Buffer.concat([MAGIC, Buffer.from([VERSION, SCRYPT.log2N, SCRYPT.r, SCRYPT.p]), salt, prefix]))
  }
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      header(this)
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      // Keep at least one byte back, so the last chunk is always the one flagged final.
      while (buf.length > CHUNK) { seal(this, buf.subarray(0, CHUNK), false); buf = buf.subarray(CHUNK) }
      cb()
    },
    flush(cb: TransformCallback) {
      header(this)
      seal(this, buf, true)
      cb()
    },
  })
}

/** A Transform that decrypts an encrypted archive stream (throws on a wrong passphrase, corruption or truncation). */
export function decryptStream(passphrase: string): Transform {
  let buf: Buffer = Buffer.alloc(0)
  let key: Buffer | null = null
  let prefix: Buffer
  let i = 0
  let finished = false
  const wrong = () => new SepareError(422, 'backup_decrypt_failed', 'The archive cannot be decrypted: the passphrase is wrong or the archive is damaged', { hint: 'Use the passphrase from the time the archive was made (SEPARE_BACKUP_PASSPHRASE or --passphrase-file)' })
  return new Transform({
    transform(chunk: Buffer, _enc, cb: TransformCallback) {
      buf = buf.length ? Buffer.concat([buf, chunk]) : chunk
      try {
        if (!key) {
          if (buf.length < HEADER) return cb()
          if (!isEncryptedArchive(buf)) throw new SepareError(422, 'invalid_backup', 'Not an encrypted Separe server backup')
          const o = MAGIC.length
          if (buf[o] !== VERSION) throw new SepareError(422, 'invalid_backup', `Encryption format ${buf[o]} is not supported by this version`)
          key = deriveArchiveKey(passphrase, buf.subarray(o + 4, o + 20), buf[o + 1], buf[o + 2], buf[o + 3])
          prefix = Buffer.from(buf.subarray(o + 20, o + 28))
          buf = buf.subarray(HEADER)
        }
        while (buf.length >= 4) {
          const len = buf.readUInt32BE(0)
          if (len > CHUNK + 16) throw wrong()
          if (buf.length < 4 + len + 16) break
          if (finished) throw wrong() // data after the final chunk
          const ct = buf.subarray(4, 4 + len), tag = buf.subarray(4 + len, 4 + len + 16)
          let out: Buffer | null = null
          for (const final of [len < CHUNK, len >= CHUNK]) { // a short chunk is final; a full one normally is not
            try {
              const d = createDecipheriv('aes-256-gcm', key, nonce(prefix!, i))
              d.setAAD(aad(i, final))
              d.setAuthTag(tag)
              out = Buffer.concat([d.update(ct), d.final()])
              finished = final
              break
            } catch { /* try the other flag */ }
          }
          if (!out) throw wrong()
          this.push(out)
          i++
          buf = buf.subarray(4 + len + 16)
        }
        cb()
      } catch (e) { cb(e as Error) }
    },
    flush(cb: TransformCallback) {
      if (!key || !finished || buf.length) cb(key ? wrong() : new SepareError(422, 'invalid_backup', 'The archive is empty or truncated'))
      else cb()
    },
  })
}
