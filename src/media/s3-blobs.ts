// P (TES-013): BlobStorage on S3-compatible object storage (AWS S3, Cloudflare R2, Hetzner Object Storage, MinIO, …)
// with plain fetch + SigV4 (src/dataops/targets/s3.ts, no SDK).
//
// Media keeps working with local files (sharp, Range requests, archives), so S3 is the source of truth and a local
// read-through cache holds recently used originals (LRU, ?cacheMb= of SEPARE_S3_URL). The async methods (localPath, putAsync,
// existsAsync, list) never block; the synchronous BlobStorage methods run their S3 request in a worker thread and block
// like a SQLite call (src/lib/sync-worker.ts). The image transform cache stays on local disk (SEPARE_IMAGE_CACHE_MB).
import { existsSync, statSync, rmSync, mkdirSync, writeFileSync, renameSync } from 'node:fs'
import { extname, join, dirname } from 'node:path'
import { createHash, randomBytes } from 'node:crypto'
import { SyncWorker, workerUrl } from '../lib/sync-worker.ts'
import { SepareError } from '../lib/errors.ts'
import { S3Target } from '../dataops/targets/s3.ts'
import { transformCache, MIME_BY_EXT, type BlobStorage } from './media.ts'
import type { S3BlobConfig } from '../store/backend-config.ts'

export const contentTypeOf = (key: string) => MIME_BY_EXT[extname(key).slice(1).toLowerCase()] ?? 'application/octet-stream'

export class S3BlobStorage implements BlobStorage {
  readonly kind = 's3' as const
  readonly cfg: Omit<S3BlobConfig, 'accessKeyId' | 'secretAccessKey' | 'sessionToken'>
  /** Async client (main thread). */
  s3: S3Target
  #cacheDir: string
  #lru: ReturnType<typeof transformCache>
  #worker: SyncWorker | null = null
  #workerData: Record<string, unknown>
  /**
   * Keys known to exist in the bucket (positive answers only; deletes remove them). TES-469: bounded, least recently
   * used out first (a large media library or a crawl of every image grew it without limit); a forgotten key costs one
   * HEAD request the next time.
   */
  #known = new Set<string>()
  readonly knownLimit: number

  constructor(cfg: S3BlobConfig, cacheDir: string, opts: { knownLimit?: number } = {}) {
    this.knownLimit = Math.max(1, opts.knownLimit ?? 50_000)
    const { accessKeyId, secretAccessKey, sessionToken, ...pub } = cfg
    this.cfg = pub
    // Path style also for single-label hosts (`minio`, `s3` in a Compose network): bucket.<host> cannot resolve there.
    let host = ''
    try { host = cfg.endpoint ? new URL(cfg.endpoint).hostname : '' } catch { /* S3Target reports it */ }
    const forcePathStyle = cfg.forcePathStyle ?? (host && !host.includes('.') ? true : undefined)
    const target = { endpoint: cfg.endpoint, region: cfg.region, bucket: cfg.bucket, prefix: cfg.prefix, forcePathStyle }
    const creds = { accessKeyId, secretAccessKey, sessionToken }
    try { this.s3 = new S3Target(target, creds) } catch (e) {
      throw new SepareError(500, 's3_misconfigured', (e as Error).message, { hint: 'Check the bucket, the endpoint host and the credentials in SEPARE_S3_URL' })
    }
    this.#workerData = { cfg: target, creds }
    this.#cacheDir = cacheDir
    mkdirSync(cacheDir, { recursive: true })
    this.#lru = transformCache(cacheDir, (cfg.cacheMb ?? 1024) * 1024 * 1024)
  }

  get #sync(): SyncWorker {
    return (this.#worker ??= new SyncWorker(workerUrl('./s3-worker.ts', import.meta.url), this.#workerData, { timeoutMs: 15 * 60_000, name: 'separe-s3' }))
  }

  /** The cache file of a key (whether or not it is cached): <cache>/<h[0..2]>/<sha256(key)>.<ext>, the layout of the LRU index. */
  cachePath(key: string) {
    if (key.includes('..')) throw new SepareError(400, 'bad_request', 'Invalid asset key')
    const h = createHash('sha256').update(key).digest('hex')
    return join(this.#cacheDir, h.slice(0, 2), h + extname(key).toLowerCase())
  }
  #write(key: string, body: Uint8Array) {
    const p = this.cachePath(key)
    mkdirSync(dirname(p), { recursive: true })
    const tmp = `${p}.${randomBytes(4).toString('hex')}.tmp`
    writeFileSync(tmp, body)
    renameSync(tmp, p)
    return p
  }

  #cached(key: string): string | null {
    const p = this.cachePath(key)
    if (!existsSync(p)) return null
    this.#lru.touch(p)
    return p
  }
  #know(key: string) {
    this.#known.delete(key) // re-inserted at the end: the most recently used
    this.#known.add(key)
    if (this.#known.size > this.knownLimit) this.#known.delete(this.#known.values().next().value as string)
  }
  #isKnown(key: string): boolean {
    if (!this.#known.has(key)) return false
    this.#know(key)
    return true
  }
  #remember(key: string, p: string) {
    this.#know(key)
    try { this.#lru.add(p, statSync(p).size) } catch { /* evicted */ }
  }

  // ------------------------------------------------------------ BlobStorage (synchronous)
  /** Local path of the blob: downloaded into the cache on a miss. A missing blob gives a path that does not exist. */
  path(key: string): string {
    const hit = this.#cached(key)
    if (hit) return hit
    const p = this.cachePath(key)
    if (this.#sync.call<boolean>('download', [key, p])) this.#remember(key, p)
    return p
  }
  put(key: string, body: Uint8Array) {
    this.#sync.call('put', [key, body, contentTypeOf(key)])
    this.#remember(key, this.#write(key, body))
  }
  exists(key: string): boolean {
    if (this.#isKnown(key) || this.#cached(key)) return true
    const ok = this.#sync.call<boolean>('exists', [key])
    if (ok) this.#know(key)
    return ok
  }
  delete(key: string) {
    this.#sync.call('delete', [key])
    this.#forget(key)
  }

  // ------------------------------------------------------------ async variants
  async existsAsync(key: string): Promise<boolean> {
    if (this.#isKnown(key) || this.#cached(key)) return true
    const ok = await this.s3.exists(key)
    if (ok) this.#know(key)
    return ok
  }
  /** TES-587 (review D2): S3 has no "touch": the object is written again, so its LastModified is now. Private keys only (blobPut). */
  async touch(key: string, body: Uint8Array) { await this.putAsync(key, body) }

  async putAsync(key: string, body: Uint8Array) {
    await this.s3.put(key, body, { contentType: contentTypeOf(key) })
    this.#remember(key, this.#write(key, body))
  }
  async localPath(key: string): Promise<string | null> {
    const hit = this.#cached(key)
    if (hit) return hit
    const p = this.cachePath(key)
    if (!(await this.s3.getFile(key, p))) return null
    this.#remember(key, p)
    return p
  }
  async deleteAsync(key: string) {
    await this.s3.delete(key)
    this.#forget(key)
  }
  /** Every object under a key prefix (backups, migration checks). */
  async list(prefix = ''): Promise<{ key: string; size: number; modifiedAt?: string }[]> { return (await this.s3.list(prefix)).map((o) => ({ key: o.key, size: o.size ?? 0, ...(o.modifiedAt ? { modifiedAt: o.modifiedAt } : {}) })) }

  #forget(key: string) {
    this.#known.delete(key)
    rmSync(this.cachePath(key), { force: true })
  }

  /** Create the bucket when it does not exist (?createBucket=1 in SEPARE_S3_URL). Returns true when it was created. */
  async ensureBucket(): Promise<boolean> {
    try { return await this.#ensureBucket() } catch (e) {
      throw new SepareError(500, 's3_unavailable', `Cannot reach the S3 bucket ${this.cfg.bucket}: ${(e as Error).message}`, { hint: 'Check the endpoint host, ?pathStyle=1 and the credentials in SEPARE_S3_URL' })
    }
  }
  async #ensureBucket(): Promise<boolean> {
    const head = await this.s3.request('HEAD', '', { okStatuses: [404, 403] })
    await head.body?.cancel()
    if (head.ok) return false
    const res = await this.s3.request('PUT', '', { okStatuses: [409] })
    await res.body?.cancel()
    return res.ok
  }

  close() { this.#worker?.close(); this.#worker = null }
}
