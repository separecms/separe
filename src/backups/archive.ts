// TES-430: the server backup archive. One .tar (".tar.enc" when encrypted):
//   separe-backup.json            first entry: what this file is (format, id, version, time)
//   db/separe.db.zst              each entry compressed on its own (zstd, gzip or none), media that are compressed
//   media/blobs/…                 already (jpg, png, mp4, zip …) are stored as they are
//   config/env.json, secret/secret.key (encrypted archives only)
//   manifest.json                 last entry: every entry with its size, stored size, compression and SHA-256
// A plain archive opens with `tar xf` and `zstd -d` / `gunzip`. Encryption (src/backups/codec.ts) wraps the whole stream.
import { createReadStream, createWriteStream, mkdirSync, openSync, readSync, closeSync, rmSync, renameSync, statSync, existsSync } from 'node:fs'
import { createHash, type Hash } from 'node:crypto'
import { dirname, join } from 'node:path'
import { PassThrough, Transform, Writable, type Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { TarWriter, writableSink, readTar, assertSafeEntryName } from '../dataops/tar.ts'
import { SepareError } from '../lib/errors.ts'
import { compressor, decompressor, compressionExt, encryptStream, decryptStream, isEncryptedArchive, isPrecompressed, LEVELS, type Compression } from './codec.ts'

export const SERVER_BACKUP_FORMAT = 'separe-server-backup'
export const HEADER_ENTRY = 'separe-backup.json'
export const MANIFEST_ENTRY = 'manifest.json'

/** The file name of a server archive: separe-<time>-<last 6 of the run id>.tar(.enc). */
export const archiveFileName = (id: string, startedAt: string, encrypted: boolean) =>
  `separe-${startedAt.replace(/[-:]/g, '').replace(/\..*$/, '').replace('T', '-')}-${id.slice(-6)}.tar${encrypted ? '.enc' : ''}`

export interface ArchiveEntry {
  /** Logical path (db/separe.db). */
  name: string
  /** Path in the tar (db/separe.db.zst). */
  path: string
  compression: Compression
  size: number
  storedSize: number
  sha256: string
  storedSha256: string
}

export interface ServerManifest {
  format: typeof SERVER_BACKUP_FORMAT
  version: 1
  id: string
  createdAt: string
  finishedAt: string
  separeVersion: string
  database: 'sqlite' | 'postgres'
  /** TES-995: where the analytics were. `postgres`: they are not in the archive. Missing in older archives: `sqlite`. */
  analytics?: 'sqlite' | 'postgres'
  /** Whether media files are in the archive; for S3 media `s3` says how. */
  media: { included: boolean; storage: 'local' | 's3' | 'none'; s3: 'manifest' | 'copy' | null; files: number; bytes: number }
  compression: { method: Compression; level: number | null }
  encrypted: boolean
  secretKey: boolean
  entries: ArchiveEntry[]
  totals: { files: number; size: number; storedSize: number }
}

export type ArchiveSource = { name: string; file: string; compress?: boolean } | { name: string; data: Buffer | string; compress?: boolean }

/** Counts and hashes bytes on their way through. */
function tap(hash: Hash, count: { n: number }) {
  return new Transform({ transform(c: Buffer, _e, cb) { hash.update(c); count.n += c.length; cb(null, c) } })
}

export class ArchiveWriter {
  readonly dest: string
  readonly compression: Compression
  readonly encrypted: boolean
  entries: ArchiveEntry[] = []
  #tar: TarWriter
  #sink: ReturnType<typeof writableSink>
  #done: Promise<void>
  #tmp: string
  #bytes = { n: 0 }
  #hash = createHash('sha256')

  constructor(dest: string, opts: { compression: Compression; passphrase?: string; tmpDir: string; header: Record<string, unknown> }) {
    this.dest = dest
    this.compression = opts.compression
    this.encrypted = !!opts.passphrase
    this.#tmp = opts.tmpDir
    mkdirSync(dirname(dest), { recursive: true, mode: 0o700 })
    mkdirSync(this.#tmp, { recursive: true, mode: 0o700 })
    const input = new PassThrough({ highWaterMark: 1 << 20 })
    const out = createWriteStream(dest, { mode: 0o600 })
    this.#done = opts.passphrase ? pipeline(input, encryptStream(opts.passphrase), tap(this.#hash, this.#bytes), out) : pipeline(input, tap(this.#hash, this.#bytes), out)
    this.#done.catch(() => { /* reported by finish() */ })
    this.#sink = writableSink(input)
    this.#tar = new TarWriter(this.#sink)
    this.#headerData = { format: SERVER_BACKUP_FORMAT, version: 1, ...opts.header, compression: { method: opts.compression, level: LEVELS[opts.compression] }, encrypted: this.encrypted }
  }
  #headerData: Record<string, unknown>
  #started = false

  /** Bytes of the archive written so far (after compression and encryption). */
  get bytesWritten() { return this.#bytes.n }

  async #start() {
    if (this.#started) return
    this.#started = true
    await this.#tar.addBuffer(HEADER_ENTRY, JSON.stringify(this.#headerData, null, 1))
  }

  /** Add one entry. Compressed unless the archive is uncompressed, `compress` is false or it is a compressed media type. */
  async add(src: ArchiveSource): Promise<ArchiveEntry> {
    await this.#start()
    const name = assertSafeEntryName(src.name)
    if (name === HEADER_ENTRY || name === MANIFEST_ENTRY) throw new Error(`Reserved entry name ${name}`)
    const method: Compression = this.compression === 'none' || src.compress === false || isPrecompressed(name) ? 'none' : this.compression
    const path = name + compressionExt(method)
    const orig = createHash('sha256'), stored = createHash('sha256')
    const origCount = { n: 0 }
    let file: string, cleanup: string | null = null
    if ('file' in src) file = src.file
    else {
      file = join(this.#tmp, `buf-${this.entries.length}`)
      await pipeline(async function* () { yield Buffer.from(src.data) }, createWriteStream(file, { mode: 0o600 }))
      cleanup = file
    }
    try {
      if (method !== 'none') {
        const z = join(this.#tmp, `z-${this.entries.length}`)
        await pipeline(createReadStream(file, { highWaterMark: 1 << 20 }), tap(orig, origCount), compressor(method)!, createWriteStream(z, { mode: 0o600 }))
        try {
          const storedSize = statSync(z).size
          await this.#tar.addFile(path, z, (c) => stored.update(c))
          const sha = orig.digest('hex')
          const e: ArchiveEntry = { name, path, compression: method, size: origCount.n, storedSize, sha256: sha, storedSha256: stored.digest('hex') }
          this.entries.push(e)
          return e
        } finally { rmSync(z, { force: true }) }
      }
      const size = statSync(file).size
      await this.#tar.addFile(path, file, (c) => orig.update(c))
      const sha = orig.digest('hex')
      const e: ArchiveEntry = { name, path, compression: 'none', size, storedSize: size, sha256: sha, storedSha256: sha }
      this.entries.push(e)
      return e
    } finally { if (cleanup) rmSync(cleanup, { force: true }) }
  }

  /** Write the manifest, close the archive and wait until it is on disk. Returns the manifest and the file's size and SHA-256. */
  async finish(manifest: Omit<ServerManifest, 'entries' | 'totals' | 'format' | 'version' | 'compression' | 'encrypted'>): Promise<{ manifest: ServerManifest; bytes: number; sha256: string }> {
    await this.#start()
    const full: ServerManifest = {
      format: SERVER_BACKUP_FORMAT, version: 1, ...manifest, compression: { method: this.compression, level: LEVELS[this.compression] }, encrypted: this.encrypted,
      entries: this.entries,
      totals: { files: this.entries.length, size: this.entries.reduce((n, e) => n + e.size, 0), storedSize: this.entries.reduce((n, e) => n + e.storedSize, 0) },
    }
    await this.#tar.addBuffer(MANIFEST_ENTRY, JSON.stringify(full, null, 1))
    await this.#tar.finish()
    await this.#sink.end()
    await this.#done
    return { manifest: full, bytes: this.#bytes.n, sha256: this.#hash.digest('hex') }
  }

  /** Stop and delete the partial file. */
  async abort() {
    try { await this.#sink.end() } catch { /* already broken */ }
    try { await this.#done } catch { /* ignore */ }
    rmSync(this.dest, { force: true })
  }
}

// ------------------------------------------------------------------ reading

export function archiveIsEncrypted(file: string): boolean {
  const fd = openSync(file, 'r')
  try { const b = Buffer.alloc(8); const n = readSync(fd, b, 0, 8, 0); return isEncryptedArchive(b.subarray(0, n)) } finally { closeSync(fd) }
}

export interface ReadResult {
  manifest: ServerManifest
  header: Record<string, unknown>
  /** Every problem found (checksums, sizes, missing or extra entries). Empty = the archive is intact. */
  problems: string[]
  /** Logical name → extracted, decompressed file (entries chosen by `extract`). */
  files: Map<string, string>
}

/**
 * Read an archive end to end: decrypt, check the stored SHA-256 and size of every entry against the manifest, and
 * extract the entries `extract` chooses (decompressed, original SHA-256 checked) into `dir`.
 */
export async function readServerArchive(file: string, opts: { passphrase?: string; dir: string; extract?: (name: string) => boolean; onBytes?: (n: number) => void }): Promise<ReadResult> {
  if (!existsSync(file)) throw new SepareError(404, 'not_found', `${file} does not exist`)
  const encrypted = archiveIsEncrypted(file)
  if (encrypted && !opts.passphrase) throw new SepareError(400, 'passphrase_required', 'This archive is encrypted: the passphrase is needed to read it', { hint: 'Set SEPARE_BACKUP_PASSPHRASE or pass --passphrase-file <file>; on the server, the passphrase stored in Server admin › Backups is used' })
  mkdirSync(opts.dir, { recursive: true, mode: 0o700 })
  const storedDir = join(opts.dir, '.stored')
  const seen = new Map<string, { size: number; sha: string; file?: string }>()
  let manifest: ServerManifest | null = null
  let header: Record<string, unknown> = {}
  const problems: string[] = []
  let read = 0
  const raw = createReadStream(file, { highWaterMark: 1 << 20 })
  raw.on('data', (c) => { read += (c as Buffer).length; opts.onBytes?.(read) })
  const src: Readable = encrypted ? raw.pipe(decryptStream(opts.passphrase!)) : raw
  raw.on('error', (e) => src.destroy(e))
  try {
    for await (const e of readTar(src)) {
      if (e.type !== 'file') continue
      if (e.name === MANIFEST_ENTRY || e.name === HEADER_ENTRY) {
        const buf = await e.buffer()
        try {
          const j = JSON.parse(buf.toString('utf8'))
          if (e.name === MANIFEST_ENTRY) manifest = j
          else header = j
        } catch { problems.push(`${e.name} is not valid JSON`) }
        continue
      }
      const h = createHash('sha256')
      const logical = e.name.replace(/\.(zst|gz)$/, '')
      const want = opts.extract?.(logical) || opts.extract?.(e.name)
      let dest: string | undefined
      if (want) {
        dest = join(storedDir, ...e.name.split('/'))
        mkdirSync(dirname(dest), { recursive: true })
        await pipeline(e.body(), tap(h, { n: 0 }), createWriteStream(dest, { mode: 0o600 }))
      } else {
        for await (const c of e.body()) h.update(c)
      }
      seen.set(e.name, { size: e.size, sha: h.digest('hex'), file: dest })
    }
  } catch (err) {
    if (err instanceof SepareError) throw err
    throw new SepareError(422, 'invalid_backup', `The archive cannot be read: ${(err as Error).message}`, { hint: 'The file is damaged or truncated; use another copy (another target or an older archive)' })
  }
  const m = manifest as ServerManifest | null
  if (!m || m.format !== SERVER_BACKUP_FORMAT) throw new SepareError(422, 'invalid_backup', 'This is not a Separe server backup (no manifest.json)', { hint: 'Project snapshots are restored with `separe backup restore`; server archives with `separe-server backup server restore`' })
  if (m.version > 1) throw new SepareError(422, 'invalid_backup', `Server backup format ${m.version} is newer than this version of Separe reads`, { hint: 'Restore with the Separe version that made it, or newer' })
  for (const en of m.entries) {
    const s = seen.get(en.path)
    if (!s) { problems.push(`${en.path} is missing`); continue }
    if (s.size !== en.storedSize) problems.push(`${en.path}: ${s.size} bytes, the manifest says ${en.storedSize}`)
    else if (s.sha !== en.storedSha256) problems.push(`${en.path}: checksum mismatch`)
  }
  const known = new Set(m.entries.map((e) => e.path))
  for (const p of seen.keys()) if (!known.has(p)) problems.push(`${p} is not in the manifest`)

  // Decompress the extracted entries and check their original checksums.
  const files = new Map<string, string>()
  for (const en of m.entries) {
    const s = seen.get(en.path)
    if (!s?.file) continue
    const dest = join(opts.dir, ...en.name.split('/'))
    mkdirSync(dirname(dest), { recursive: true })
    const h = createHash('sha256'), n = { n: 0 }
    try {
      const z = decompressor(en.compression)
      if (z) await pipeline(createReadStream(s.file), z, tap(h, n), createWriteStream(dest, { mode: 0o600 }))
      else { renameSync(s.file, dest); await pipeline(createReadStream(dest), tap(h, n), new Writable({ write(_c, _e, cb) { cb() } })) }
    } catch (e) { problems.push(`${en.path}: cannot be decompressed (${(e as Error).message})`); continue }
    if (n.n !== en.size || h.digest('hex') !== en.sha256) { problems.push(`${en.name}: the decompressed content does not match its checksum`); continue }
    files.set(en.name, dest)
  }
  rmSync(storedDir, { recursive: true, force: true })
  return { manifest: m, header, problems, files }
}
