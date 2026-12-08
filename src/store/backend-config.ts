// P (TES-013): the storage backends' connection URLs. Light on purpose (config.ts imports it and reads the variables).
//   SEPARE_DATABASE_URL=postgres://…   content and admin data in Postgres (default: SQLite in SEPARE_DATA_DIR)
//   SEPARE_S3_URL=s3://KEY:SECRET@host/bucket?region=…   media in S3-compatible object storage (default: SEPARE_DATA_DIR/blobs)
// Reference: docs/reference/configuration.md#storage, guide: docs/self-hosting/storage.md.
import { SepareError } from '../lib/errors.ts'

export interface S3BlobConfig {
  endpoint?: string
  bucket: string
  region?: string
  accessKeyId: string
  secretAccessKey: string
  sessionToken?: string
  /** Key prefix inside the bucket, e.g. "separe/". */
  prefix?: string
  /** Path-style URLs (endpoint/bucket/key). Default: path style for IPs and localhost, virtual-hosted otherwise. */
  forcePathStyle?: boolean
  /** Local read-through cache of originals (MB). */
  cacheMb?: number
  /** Create the bucket on start when it does not exist (`?createBucket=1`; for MinIO-style local setups). */
  createBucket?: boolean
}

const S3_URL_FORMAT = 's3://ACCESS_KEY:SECRET@endpoint-host[:port]/bucket?region=…&prefix=…&pathStyle=1&createBucket=1&cacheMb=…&sessionToken=…'
const S3_PARAMS = ['region', 'prefix', 'pathStyle', 'createBucket', 'cacheMb', 'sessionToken']

const badS3Url = (message: string, hint?: string) => new SepareError(500, 's3_url_invalid', `SEPARE_S3_URL: ${message}`, {
  hint: hint ?? `Use ${S3_URL_FORMAT} (URL-encode the key and secret; s3+http:// for a plain-HTTP endpoint such as a local MinIO; leave the host empty for AWS: s3://KEY:SECRET@/bucket?region=eu-central-1)`,
})

const flag = (name: string, v: string | null): boolean | undefined => {
  if (v === null) return undefined
  if (['1', 'true', 'yes', ''].includes(v.toLowerCase())) return true
  if (['0', 'false', 'no'].includes(v.toLowerCase())) return false
  throw badS3Url(`?${name}=${v} must be 1 or 0`)
}

/**
 * Parse an S3 connection URL. `s3://` talks HTTPS to the endpoint, `s3+http://` plain HTTP. No host (`s3://K:S@/bucket`)
 * or an `*.amazonaws.com` host means AWS (the endpoint follows the region). The path is the bucket, optionally followed by
 * the key prefix (`/bucket/site/`); `?prefix=` also sets it. Without credentials in the URL, AWS_ACCESS_KEY_ID and
 * AWS_SECRET_ACCESS_KEY are used.
 */
export function parseS3Url(url: string, e: { AWS_ACCESS_KEY_ID?: string; AWS_SECRET_ACCESS_KEY?: string } = {}): S3BlobConfig {
  const m = /^(s3|s3\+https?):\/\/(?:([^@/?#]*)@)?([^/?#]*)(\/[^?#]*)?(?:\?([^#]*))?$/i.exec(url.trim())
  if (!m) throw badS3Url(/^[a-z][a-z0-9+.-]*:/i.test(url.trim()) ? `"${url.trim().split(':')[0]}:" is not an S3 URL scheme (s3://, s3+http://)` : 'is not a URL')
  const scheme = m[1].toLowerCase()
  const dec = (s: string, what: string) => { try { return decodeURIComponent(s) } catch { throw badS3Url(`the ${what} is not URL-encoded correctly`) } }
  const [user = '', pass = ''] = m[2] === undefined ? [] : [m[2].slice(0, m[2].includes(':') ? m[2].indexOf(':') : m[2].length), m[2].includes(':') ? m[2].slice(m[2].indexOf(':') + 1) : '']
  const host = m[3].toLowerCase()
  const parts = (m[4] ?? '').split('/').filter(Boolean).map((p) => dec(p, 'path'))
  const q = new URLSearchParams(m[5] ?? '')
  for (const k of q.keys()) if (!S3_PARAMS.includes(k)) throw badS3Url(`unknown parameter ?${k}`, `Parameters: ${S3_PARAMS.join(', ')}`)
  const bucket = parts[0]
  if (!bucket) throw badS3Url('the bucket is missing (the first path segment)')
  if (!/^[a-z0-9][a-z0-9.-]{1,62}$/.test(bucket)) throw badS3Url(`"${bucket}" is not a valid bucket name`, 'Bucket names are 2 to 63 lowercase letters, digits, dots and hyphens')
  if (host && !/^(\[[0-9a-f:.]+\]|[a-z0-9.-]+)(:\d{1,5})?$/.test(host)) throw badS3Url(`"${host}" is not a host name`)
  const accessKeyId = user ? dec(user, 'access key') : e.AWS_ACCESS_KEY_ID
  const secretAccessKey = pass ? dec(pass, 'secret') : e.AWS_SECRET_ACCESS_KEY
  if (!accessKeyId || !secretAccessKey) throw badS3Url('the credentials are missing', `Put them in the URL: s3://ACCESS_KEY:SECRET@host/${bucket} (URL-encoded), or set AWS_ACCESS_KEY_ID and AWS_SECRET_ACCESS_KEY`)
  // AWS: no host, or the AWS S3 endpoint itself (the region can come from it).
  const aws = /^s3(?:[.-]([a-z0-9-]+))?\.amazonaws\.com$/.exec(host)
  if (aws && scheme === 's3+http') throw badS3Url('AWS needs HTTPS (s3://)')
  const region = q.get('region') || (aws?.[1] && aws[1] !== 'external-1' ? aws[1] : undefined) || undefined
  const endpoint = !host || aws ? undefined : `${scheme === 's3+http' ? 'http' : 'https'}://${host}`
  const cache = q.get('cacheMb')
  if (cache !== null && !(Number.isFinite(Number(cache)) && Number(cache) >= 0)) throw badS3Url(`?cacheMb=${cache} must be a number of megabytes`)
  const prefix = q.get('prefix') ?? (parts.length > 1 ? parts.slice(1).join('/') + '/' : undefined)
  return {
    endpoint, bucket, region, accessKeyId, secretAccessKey, sessionToken: q.get('sessionToken') || undefined, prefix: prefix || undefined,
    forcePathStyle: flag('pathStyle', q.get('pathStyle')), cacheMb: cache !== null ? Number(cache) : undefined, createBucket: flag('createBucket', q.get('createBucket')) ?? false,
  }
}

/** Build a SEPARE_S3_URL from its parts (`separe init`). `endpoint` is a full URL (https:// or http://) or empty for AWS. */
export function formatS3Url(o: { endpoint?: string; bucket: string; region?: string; accessKeyId: string; secretAccessKey: string; prefix?: string; forcePathStyle?: boolean; createBucket?: boolean }): string {
  const ep = o.endpoint ? new URL(o.endpoint) : null
  const scheme = ep?.protocol === 'http:' ? 's3+http' : 's3'
  const q = new URLSearchParams()
  if (o.region) q.set('region', o.region)
  if (o.prefix) q.set('prefix', o.prefix)
  if (o.forcePathStyle !== undefined) q.set('pathStyle', o.forcePathStyle ? '1' : '0')
  if (o.createBucket) q.set('createBucket', '1')
  const qs = q.toString()
  return `${scheme}://${encodeURIComponent(o.accessKeyId)}:${encodeURIComponent(o.secretAccessKey)}@${ep?.host ?? ''}/${o.bucket}${qs ? `?${qs}` : ''}`
}

/** A description of the storage without secrets (logs, status endpoints). */
export function describeS3(cfg: S3BlobConfig): string {
  let host = ''
  try { host = cfg.endpoint ? ` at ${new URL(cfg.endpoint).host}` : '' } catch { host = ' at an invalid endpoint' }
  return `s3://${cfg.bucket}/${(cfg.prefix ?? '').replace(/^\/+/, '')}${host}`
}
