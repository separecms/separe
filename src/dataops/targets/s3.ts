// S3-compatible object storage (AWS S3, Cloudflare R2, Backblaze B2, MinIO, DigitalOcean Spaces, Wasabi,
// Google Cloud Storage XML interop) with SigV4 signing and no SDK. Files over 64 MB use multipart upload.
import { openSync, readSync, closeSync } from 'node:fs'
import { isIP } from 'node:net'
import { signV4, sha256hex, encodePath, uriEncode, type Credentials } from './sigv4.ts'
import { fetchRetry, responseToFile, xmlAll, xmlDecode, xmlFirst, type FetchFn } from './http-util.ts'
import { checkKey, joinKey, roundTripTest, sourceBytes, sourceSize, MULTIPART_THRESHOLD, TargetError, type BackupTarget, type ListItem, type PutSource } from './types.ts'

export interface S3Config {
  /** e.g. https://s3.eu-central-1.amazonaws.com, https://<account>.r2.cloudflarestorage.com, http://localhost:9000 */
  endpoint?: string
  region?: string
  bucket: string
  prefix?: string
  /** Default: virtual-hosted style for AWS-like hosts; path style for IPs, localhost and buckets with dots. */
  forcePathStyle?: boolean
  /** Multipart part size in MB (min 5). */
  partSizeMb?: number
  /** Multipart threshold in bytes (default 64 MB; lowered in tests). */
  multipartThreshold?: number
}

export class S3Target implements BackupTarget {
  readonly kind = 's3'
  readonly listable = true
  cfg: S3Config
  creds: Credentials
  region: string
  endpoint: URL
  pathStyle: boolean
  #fetch: FetchFn

  constructor(cfg: S3Config, creds: Credentials, opts: { fetch?: FetchFn } = {}) {
    if (!cfg.bucket || !/^[a-z0-9][a-z0-9.-]{1,62}$/.test(cfg.bucket)) throw new TargetError('s3', `Invalid bucket name ${JSON.stringify(cfg.bucket)}`)
    if (!creds.accessKeyId || !creds.secretAccessKey) throw new TargetError('s3', 'accessKeyId and secretAccessKey are required')
    this.cfg = cfg
    this.creds = creds
    this.region = cfg.region || 'us-east-1'
    this.endpoint = new URL(cfg.endpoint || (this.region === 'us-east-1' ? 'https://s3.amazonaws.com' : `https://s3.${this.region}.amazonaws.com`))
    const host = this.endpoint.hostname.replace(/^\[|\]$/g, '')
    this.pathStyle = cfg.forcePathStyle ?? (isIP(host) !== 0 || host === 'localhost' || cfg.bucket.includes('.'))
    this.#fetch = opts.fetch ?? ((u, i) => fetch(u, i))
  }

  /** Request target for an object key ('' = bucket). Returns the decoded path used for signing. */
  location(key: string): { host: string; path: string; origin: string } {
    const base = this.endpoint.pathname.replace(/\/+$/, '')
    const host = this.pathStyle ? this.endpoint.host : `${this.cfg.bucket}.${this.endpoint.host}`
    const path = this.pathStyle ? `${base}/${this.cfg.bucket}${key ? `/${key}` : ''}` : `${base}/${key}`
    return { host, path: path || '/', origin: `${this.endpoint.protocol}//${host}` }
  }

  async request(method: string, key: string, opts: { query?: [string, string][]; headers?: Record<string, string>; body?: Uint8Array; okStatuses?: number[] } = {}): Promise<Response> {
    const { host, path, origin } = this.location(key)
    const body = opts.body
    const payloadHash = body ? sha256hex(body) : sha256hex('')
    const signed = signV4({ method, host, path, query: opts.query, headers: { 'x-amz-content-sha256': payloadHash, ...opts.headers }, payloadHash, region: this.region, service: 's3', credentials: this.creds })
    const qs = (opts.query ?? []).map(([k, v]) => (v === '' ? uriEncode(k) : `${uriEncode(k)}=${uriEncode(v)}`)).join('&')
    const url = `${origin}${encodePath(path)}${qs ? `?${qs}` : ''}`
    const { host: _h, ...headers } = signed.headers
    const res = await fetchRetry(this.#fetch, url, { method, headers, body: body as BodyInit | undefined })
    if (!res.ok && !(opts.okStatuses ?? []).includes(res.status)) {
      const text = await res.text().catch(() => '')
      const code = xmlFirst(text, 'Code') ?? `HTTP ${res.status}`
      const msg = xmlFirst(text, 'Message') ?? res.statusText
      throw new TargetError('s3', `${method} ${key || '/'} failed: ${code}${msg ? ` (${msg})` : ''}`, { status: res.status, code })
    }
    return res
  }

  #k(key: string) { return joinKey(this.cfg.prefix, checkKey(key)) }

  async put(key: string, src: PutSource, meta: { contentType?: string } = {}) {
    const size = sourceSize(src)
    const threshold = this.cfg.multipartThreshold ?? MULTIPART_THRESHOLD
    const contentType = meta.contentType ?? 'application/octet-stream'
    if (size <= threshold) {
      const res = await this.request('PUT', this.#k(key), { body: sourceBytes(src), headers: { 'content-type': contentType } })
      await res.body?.cancel()
      return
    }
    await this.#multipart(this.#k(key), src, size, contentType)
  }

  async #multipart(key: string, src: PutSource, size: number, contentType: string) {
    const partSize = Math.max(5, this.cfg.partSizeMb ?? 16) * 1024 * 1024
    const init = await (await this.request('POST', key, { query: [['uploads', '']], headers: { 'content-type': contentType } })).text()
    const uploadId = xmlFirst(init, 'UploadId')
    if (!uploadId) throw new TargetError('s3', 'CreateMultipartUpload returned no UploadId')
    const parts: { n: number; etag: string }[] = []
    const fd = src instanceof Uint8Array ? -1 : openSync(src.file, 'r')
    const readPart = (n: number): Uint8Array => {
      const start = (n - 1) * partSize
      const len = Math.min(partSize, size - start)
      if (src instanceof Uint8Array) return src.subarray(start, start + len)
      const buf = Buffer.alloc(len)
      let off = 0
      while (off < len) { const r = readSync(fd, buf, off, len - off, start + off); if (!r) throw new Error('File shrank during upload'); off += r }
      return buf
    }
    try {
      const count = Math.ceil(size / partSize)
      let next = 1
      const worker = async () => {
        while (next <= count) {
          const n = next++
          const res = await this.request('PUT', key, { query: [['partNumber', String(n)], ['uploadId', uploadId]], body: readPart(n) })
          await res.body?.cancel()
          const etag = res.headers.get('etag')
          if (!etag) throw new TargetError('s3', `UploadPart ${n} returned no ETag`)
          parts.push({ n, etag })
        }
      }
      await Promise.all([worker(), worker(), worker()])
      parts.sort((a, b) => a.n - b.n)
      const xml = `<CompleteMultipartUpload>${parts.map((p) => `<Part><PartNumber>${p.n}</PartNumber><ETag>${p.etag}</ETag></Part>`).join('')}</CompleteMultipartUpload>`
      const done = await (await this.request('POST', key, { query: [['uploadId', uploadId]], body: Buffer.from(xml), headers: { 'content-type': 'application/xml' } })).text()
      // S3 may answer 200 with an <Error> body for CompleteMultipartUpload.
      if (/<Error>/.test(done)) throw new TargetError('s3', `CompleteMultipartUpload failed: ${xmlFirst(done, 'Code')} ${xmlFirst(done, 'Message') ?? ''}`)
    } catch (e) {
      await this.request('DELETE', key, { query: [['uploadId', uploadId]], okStatuses: [404] }).then((r) => r.body?.cancel()).catch(() => {})
      throw e
    } finally {
      if (fd !== -1) closeSync(fd)
    }
  }

  async get(key: string) {
    const res = await this.request('GET', this.#k(key), { okStatuses: [404] })
    if (res.status === 404) { await res.body?.cancel(); return null }
    return new Uint8Array(await res.arrayBuffer())
  }

  async getFile(key: string, dest: string) {
    const res = await this.request('GET', this.#k(key), { okStatuses: [404] })
    if (res.status === 404) { await res.body?.cancel(); return false }
    await responseToFile(res, dest)
    return true
  }

  async list(prefix: string): Promise<ListItem[]> {
    const base = this.cfg.prefix ? this.cfg.prefix.replace(/^\/+|\/+$/g, '') + '/' : ''
    const full = base + prefix
    const out: ListItem[] = []
    let token: string | undefined
    do {
      const query: [string, string][] = [['list-type', '2'], ['prefix', full]]
      if (token) query.push(['continuation-token', token])
      const xml = await (await this.request('GET', '', { query })).text()
      for (const c of xmlAll(xml, 'Contents')) {
        const k = xmlDecode(xmlFirst(c, 'Key') ?? '')
        if (!k.startsWith(base)) continue
        const mod = xmlFirst(c, 'LastModified') // TES-587: the orphans scan keeps recent files
        out.push({ key: k.slice(base.length), size: Number(xmlFirst(c, 'Size') ?? 0), ...(mod && Number.isFinite(Date.parse(mod)) ? { modifiedAt: new Date(Date.parse(mod)).toISOString() } : {}) })
      }
      token = xmlFirst(xml, 'IsTruncated') === 'true' ? xmlFirst(xml, 'NextContinuationToken') : undefined
    } while (token)
    return out
  }

  async delete(key: string) {
    const res = await this.request('DELETE', this.#k(key), { okStatuses: [404] })
    await res.body?.cancel()
  }

  async exists(key: string) {
    const res = await this.request('HEAD', this.#k(key), { okStatuses: [404] })
    await res.body?.cancel()
    return res.status !== 404
  }

  test() { return roundTripTest(this) }
}
