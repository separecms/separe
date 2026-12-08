// AWS Signature Version 4 (header-based) with node:crypto. Verified against the official aws-sig-v4-test-suite
// vectors and the S3 documentation examples (test/dataops-targets.test.ts).
import { createHash, createHmac } from 'node:crypto'

export interface Credentials { accessKeyId: string; secretAccessKey: string; sessionToken?: string }

export interface SignInput {
  method: string
  host: string
  /** Decoded path, e.g. "/bucket/my key.txt"; each segment is RFC 3986 encoded exactly once. */
  path: string
  query?: [string, string][]
  /** Headers to sign (besides host, x-amz-date and x-amz-security-token, which are added). */
  headers?: Record<string, string>
  /** Hex SHA-256 of the payload, or "UNSIGNED-PAYLOAD". */
  payloadHash: string
  region: string
  service: string
  credentials: Credentials
  date?: Date
}

export interface Signed {
  headers: Record<string, string>
  canonicalRequest: string
  stringToSign: string
  signature: string
  authorization: string
}

export const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
export const sha256hex = (data: string | Uint8Array) => createHash('sha256').update(data).digest('hex')
const hmac = (key: string | Buffer, data: string) => createHmac('sha256', key).update(data, 'utf8').digest()

/** RFC 3986 encoding (unreserved: A-Z a-z 0-9 - . _ ~). */
export function uriEncode(s: string): string {
  return encodeURIComponent(s).replace(/[!'()*]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase()}`)
}
export const encodePath = (path: string) => path.split('/').map(uriEncode).join('/')

export function amzDate(d: Date): string {
  return d.toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')
}

export function canonicalQuery(query: [string, string][] = []): string {
  return query.map(([k, v]) => [uriEncode(k), uriEncode(v)] as const)
    .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0))
    .map(([k, v]) => `${k}=${v}`).join('&')
}

export function signingKey(secret: string, date: string, region: string, service: string): Buffer {
  return hmac(hmac(hmac(hmac(`AWS4${secret}`, date), region), service), 'aws4_request')
}

export function signV4(input: SignInput): Signed {
  const now = amzDate(input.date ?? new Date())
  const day = now.slice(0, 8)
  const headers: Record<string, string> = {}
  for (const [k, v] of Object.entries(input.headers ?? {})) headers[k.toLowerCase()] = v
  headers.host = input.host
  headers['x-amz-date'] = now
  if (input.credentials.sessionToken) headers['x-amz-security-token'] = input.credentials.sessionToken
  const names = Object.keys(headers).sort()
  const canonicalHeaders = names.map((n) => `${n}:${String(headers[n]).trim().replace(/\s+/g, ' ')}\n`).join('')
  const signedHeaders = names.join(';')
  const canonicalRequest = [input.method.toUpperCase(), encodePath(input.path || '/'), canonicalQuery(input.query), canonicalHeaders, signedHeaders, input.payloadHash].join('\n')
  const scope = `${day}/${input.region}/${input.service}/aws4_request`
  const stringToSign = ['AWS4-HMAC-SHA256', now, scope, sha256hex(canonicalRequest)].join('\n')
  const signature = createHmac('sha256', signingKey(input.credentials.secretAccessKey, day, input.region, input.service)).update(stringToSign, 'utf8').digest('hex')
  const authorization = `AWS4-HMAC-SHA256 Credential=${input.credentials.accessKeyId}/${scope}, SignedHeaders=${signedHeaders}, Signature=${signature}`
  return { headers: { ...headers, authorization }, canonicalRequest, stringToSign, signature, authorization }
}
