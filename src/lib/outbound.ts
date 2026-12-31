// WS-S (TES-212): outbound HTTP requests to URLs that users, agents or admins entered (asset imports, OAuth client
// metadata documents, webhooks, and since TES-239 HTTP-based backup targets through guardedFetch()). The address check runs at connect time inside the socket's DNS lookup, so a host
// name that resolves to a public address for a pre-check and to 127.0.0.1 a moment later (DNS rebinding) is refused,
// and so is every redirect hop. IPv4-mapped, IPv4-compatible, NAT64 and 6to4 IPv6 forms are unwrapped first.
import http from 'node:http'
import { env } from '../config.ts'
import https from 'node:https'
import { lookup as dnsLookup, type LookupAddress } from 'node:dns'
import { isIP } from 'node:net'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { SepareError } from './errors.ts'

// ---------------------------------------------------------------- address classification
const V4_BLOCKED: [number, number][] = [
  // [network, prefix length] as 32-bit numbers
  [0x00000000, 8], // 0.0.0.0/8 "this network"
  [0x0a000000, 8], // 10/8 private
  [0x64400000, 10], // 100.64/10 carrier-grade NAT
  [0x7f000000, 8], // 127/8 loopback
  [0xa9fe0000, 16], // 169.254/16 link-local (cloud metadata)
  [0xac100000, 12], // 172.16/12 private
  [0xc0000000, 24], // 192.0.0/24 IETF protocol assignments
  [0xc0000200, 24], // 192.0.2/24 documentation
  [0xc0a80000, 16], // 192.168/16 private
  [0xc6120000, 15], // 198.18/15 benchmarking
  [0xc6336400, 24], // 198.51.100/24 documentation
  [0xcb007100, 24], // 203.0.113/24 documentation
  [0xe0000000, 4], // 224/4 multicast
  [0xf0000000, 4], // 240/4 reserved + broadcast
]

function v4ToInt(ip: string): number | null {
  const p = ip.split('.')
  if (p.length !== 4) return null
  let n = 0
  for (const x of p) {
    if (!/^\d{1,3}$/.test(x) || Number(x) > 255) return null
    n = n * 256 + Number(x)
  }
  return n
}

function v4Blocked(n: number): boolean {
  return V4_BLOCKED.some(([net, len]) => (len === 0 ? true : (n >>> (32 - len)) === (net >>> (32 - len))))
}

/** Parse an IPv6 address (with optional embedded IPv4 tail) into 8 16-bit groups. */
function v6Groups(ip: string): number[] | null {
  let s = ip.toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  const v4 = /(\d+\.\d+\.\d+\.\d+)$/.exec(s)
  if (v4) {
    const n = v4ToInt(v4[1])
    if (n === null) return null
    s = s.slice(0, -v4[1].length) + `${(n >>> 16).toString(16)}:${(n & 0xffff).toString(16)}`
  }
  const halves = s.split('::')
  if (halves.length > 2) return null
  const parse = (part: string) => (part ? part.split(':').map((g) => (/^[0-9a-f]{1,4}$/.test(g) ? parseInt(g, 16) : NaN)) : [])
  const head = parse(halves[0])
  const rest = halves.length === 2 ? parse(halves[1]) : []
  const fill = 8 - head.length - rest.length
  if (halves.length === 2 ? fill < 0 : fill !== 0) return null
  const groups = [...head, ...new Array(Math.max(0, fill)).fill(0), ...rest]
  return groups.length === 8 && groups.every((g) => Number.isInteger(g) && g >= 0 && g <= 0xffff) ? groups : null
}

/** The IPv4 address an IPv6 address embeds (mapped, compatible, NAT64, 6to4), as a 32-bit number; null when it embeds none. */
function embeddedV4(g: number[]): number | null {
  const v4 = (hi: number, lo: number) => ((hi << 16) >>> 0) + lo
  const zeroPrefix = (n: number) => g.slice(0, n).every((x) => x === 0)
  if (zeroPrefix(5) && g[5] === 0xffff) return v4(g[6], g[7]) // ::ffff:a.b.c.d (mapped)
  if (zeroPrefix(6)) return v4(g[6], g[7]) // ::a.b.c.d (compatible, deprecated)
  if (g[0] === 0x64 && g[1] === 0xff9b && g.slice(2, 6).every((x) => x === 0)) return v4(g[6], g[7]) // NAT64
  if (g[0] === 0x2002) return v4(g[1], g[2]) // 6to4
  return null
}

/**
 * True for addresses an outbound request must not reach: loopback, private, link-local (cloud metadata), CGNAT,
 * multicast, reserved and documentation ranges, unique-local / site-local IPv6, and IPv6 forms that embed one of them.
 */
export function isPrivateAddress(ip: string): boolean {
  const kind = isIP(ip.replace(/^\[|\]$/g, '').replace(/%.*$/, ''))
  if (kind === 4) return v4Blocked(v4ToInt(ip)!)
  if (kind !== 6) return true // not an IP: refuse
  const g = v6Groups(ip)
  if (!g) return true
  const zeroPrefix = (n: number) => g.slice(0, n).every((x) => x === 0)
  if (zeroPrefix(8)) return true // ::
  if (zeroPrefix(7) && g[7] === 1) return true // ::1
  const v4 = embeddedV4(g)
  if (v4 !== null) return v4Blocked(v4)
  if (g[0] === 0x2001 && g[1] === 0) return true // Teredo (embeds an obfuscated IPv4)
  if (g[0] === 0x2001 && g[1] === 0x0db8) return true // documentation
  if (g[0] === 0x0100 && g.slice(1, 4).every((x) => x === 0)) return true // discard prefix
  if ((g[0] & 0xfe00) === 0xfc00) return true // fc00::/7 unique local
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if ((g[0] & 0xffc0) === 0xfec0) return true // fec0::/10 site-local (deprecated)
  if ((g[0] & 0xff00) === 0xff00) return true // multicast
  return false
}

/**
 * True for link-local addresses, where cloud metadata services live: 169.254/16, fe80::/10, the unspecified address
 * (0.0.0.0/8, ::), AWS's IPv6 metadata prefix fd00:ec2::/32, and every IPv6 form that embeds one of the IPv4 ranges.
 * The rule of callers that may reach private networks (a model server on localhost) but never the metadata service.
 */
export function isLinkLocalAddress(ip: string): boolean {
  const bare = ip.replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  const v4LinkLocal = (n: number) => (n >>> 16) === 0xa9fe || (n >>> 24) === 0
  const kind = isIP(bare)
  if (kind === 4) return v4LinkLocal(v4ToInt(bare)!)
  if (kind !== 6) return true // not an IP: refuse
  const g = v6Groups(bare)
  if (!g) return true
  if (g.slice(0, 7).every((x) => x === 0) && g[7] === 1) return false // ::1 is loopback, not an embedded 0.0.0.1
  const v4 = embeddedV4(g)
  if (v4 !== null) return v4LinkLocal(v4)
  if ((g[0] & 0xffc0) === 0xfe80) return true // fe80::/10 link-local
  if (g[0] === 0xfd00 && g[1] === 0x0ec2) return true // fd00:ec2::/32 (AWS instance metadata over IPv6)
  return false
}

const blocked = (host: string) => new SepareError(400, 'private_address', `Refusing to connect to ${host}: it resolves to a private, loopback or link-local address`, {
  hint: 'Outbound requests only go to public addresses. Self-hosted setups can allow private addresses with SEPARE_ALLOW_PRIVATE_NETWORK=1.',
})

const blockedLinkLocal = (host: string) => new SepareError(400, 'private_address', `Refusing to connect to ${host}: it resolves to a link-local address (cloud metadata)`, {
  hint: 'Link-local addresses (169.254.0.0/16, fe80::/10) are never reachable. Use the address of the service itself.',
})

type LookupCallback = (err: Error | null, address?: string | LookupAddress[], family?: number) => void
/** A `lookup` that refuses a host name when one of its addresses is `refused`: the check runs for every connection. */
const lookupRefusing = (refused: (ip: string) => boolean, error: (host: string) => SepareError) => (hostname: string, options: any, callback: LookupCallback) => {
  if (typeof options === 'function') { callback = options; options = {} }
  dnsLookup(hostname, { ...options, all: true }, (err, addrs: LookupAddress[]) => {
    if (err) return callback(err)
    if (!addrs.length || addrs.some((a) => refused(a.address))) return callback(error(hostname))
    if (options?.all) return callback(null, addrs)
    callback(null, addrs[0].address, addrs[0].family)
  })
}

/** A `lookup` for http(s).request / net.connect that refuses private addresses (runs for every connection). */
export const guardedLookup = lookupRefusing(isPrivateAddress, blocked)
/** The same for callers that may reach private networks: only link-local addresses are refused. */
export const linkLocalGuardedLookup = lookupRefusing(isLinkLocalAddress, blockedLinkLocal)

/**
 * Which addresses guardedFetch() may connect to. Nothing set: public addresses only. `allowPrivate`: every address.
 * `allowPrivate` with `denyLinkLocal`: private and loopback addresses, but never link-local ones (cloud metadata).
 */
export interface OutboundPolicy { allowPrivate?: boolean; denyLinkLocal?: boolean }

/**
 * Resolve a URL's host now and refuse private addresses: early, friendly validation when a URL is saved. Names that
 * do not resolve (yet) pass; the connect-time check in outboundRequest() is the real guard.
 */
export async function assertPublicUrl(url: string | URL): Promise<void> {
  const u = typeof url === 'string' ? new URL(url) : url
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (isIP(host)) { if (isPrivateAddress(host)) throw blocked(u.hostname); return }
  if (host === 'localhost' || host.endsWith('.localhost')) throw blocked(u.hostname)
  const addrs = await new Promise<LookupAddress[]>((resolve) => dnsLookup(host, { all: true }, (err, a) => resolve(err ? [] : a)))
  if (addrs.some((a) => isPrivateAddress(a.address))) throw blocked(u.hostname)
}

/**
 * Outbound requests (webhooks, CDN purge, preview checks, backup targets, automations, email, firewall lists, imports)
 * may reach private, loopback and link-local addresses only when SEPARE_ALLOW_PRIVATE_NETWORK allows it.
 * `1`/`true` allows, `0`/`false` forbids. Unset: allowed only when `publicUrl` is given and is a loopback host (local
 * development); calls without a public URL (URL imports) stay strict.
 */
export function allowPrivateNetwork(publicUrl?: string): boolean {
  const v = env.flag('SEPARE_ALLOW_PRIVATE_NETWORK')
  if (v !== undefined) return v
  if (!publicUrl) return false
  try {
    const host = new URL(publicUrl).hostname.replace(/^\[|\]$/g, '')
    return host === 'localhost' || host.endsWith('.localhost') || host === '::1' || /^127\./.test(host)
  } catch { return false }
}

// ---------------------------------------------------------------- requests
interface OutboundResponse { status: number; headers: Record<string, string>; body: Buffer; url: string }
interface OutboundOptions {
  method?: string
  headers?: Record<string, string>
  body?: string | Uint8Array
  /** Total time budget in milliseconds (default 30 s). */
  timeoutMs?: number
  /** Response body cap; larger responses fail with 413 (default 1 MB). */
  maxBytes?: number
  /** Skip the private-address guard (explicit opt-in by the caller's policy). */
  allowPrivate?: boolean
  /** Redirects to follow for GET/HEAD (default 3; never followed for other methods). */
  maxRedirects?: number
}

function once(u: URL, o: OutboundOptions, signal: AbortSignal): Promise<OutboundResponse> {
  return new Promise((resolve, reject) => {
    const host = u.hostname.replace(/^\[|\]$/g, '')
    // IP literals skip DNS lookup inside net.connect, so check them here.
    if (!o.allowPrivate && isIP(host) && isPrivateAddress(host)) return reject(blocked(u.hostname))
    const mod = u.protocol === 'https:' ? https : http
    // A connection of its own (TES-918): Node's shared agent keeps connections open and pools them by host and port, so a
    // request could go out on one the other server is just closing (ECONNRESET, and a POST cannot be sent again), or on one
    // that was opened without the address check.
    const req = mod.request(u, { method: o.method ?? 'GET', headers: o.headers, signal, agent: false, ...(o.allowPrivate ? {} : { lookup: guardedLookup as any }) }, (res) => {
      const chunks: Buffer[] = []
      let size = 0
      const max = o.maxBytes ?? 1024 * 1024
      const declared = Number(res.headers['content-length'] ?? 0)
      if (declared > max) { res.destroy(); return reject(new SepareError(413, 'too_large', 'Remote response too large')) }
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > max) { res.destroy(); reject(new SepareError(413, 'too_large', 'Remote response too large')); return }
        chunks.push(c)
      })
      res.on('end', () => {
        const headers: Record<string, string> = {}
        for (const [k, v] of Object.entries(res.headers)) if (v !== undefined) headers[k] = Array.isArray(v) ? v.join(', ') : v
        resolve({ status: res.statusCode ?? 0, headers, body: Buffer.concat(chunks), url: u.toString() })
      })
      res.on('error', reject)
    })
    req.on('error', (e) => reject(e instanceof SepareError ? e : (e as any)?.cause instanceof SepareError ? (e as any).cause : e))
    if (o.body !== undefined) req.write(o.body)
    req.end()
  })
}

/** Request headers kept when a redirect leaves the origin; the rest (authorization, cookies, API keys) are dropped. */
const CROSS_ORIGIN_SAFE = new Set(['accept', 'accept-language', 'user-agent'])

/** An http(s) request with the private-address guard on every hop, a time budget and a response size cap. */
export async function outboundRequest(url: string, o: OutboundOptions = {}): Promise<OutboundResponse> {
  const signal = AbortSignal.timeout(o.timeoutMs ?? 30_000)
  const method = (o.method ?? 'GET').toUpperCase()
  const follow = method === 'GET' || method === 'HEAD' ? o.maxRedirects ?? 3 : 0
  let current = url
  for (let hop = 0; ; hop++) {
    let u: URL
    try { u = new URL(current) } catch { throw new SepareError(400, 'invalid_url', `Invalid URL ${current}`) }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SepareError(400, 'invalid_url', 'Only http(s) URLs are allowed')
    const res = await once(u, { ...o, method }, signal)
    const location = res.headers.location
    if (res.status >= 300 && res.status < 400 && location && hop < follow) {
      const next = new URL(location, u)
      // A redirect to another origin never carries the caller's credentials (an automation's Authorization or API-key
      // header holding a secret): only content-negotiation headers and the user agent go along.
      if (next.origin !== u.origin && o.headers) o = { ...o, headers: Object.fromEntries(Object.entries(o.headers).filter(([k]) => CROSS_ORIGIN_SAFE.has(k.toLowerCase()))) }
      current = next.toString()
      continue
    }
    if (res.status >= 300 && res.status < 400 && location && follow > 0) throw new SepareError(400, 'invalid_url', 'Too many redirects')
    return res
  }
}

/**
 * WS-S (TES-239): a fetch() for clients that need streaming bodies (backup targets). Like outboundRequest(), the
 * address check runs inside the socket's DNS lookup, so the address that was checked is the address that is
 * connected to (no DNS-rebinding window), and redirects are never followed (3xx responses are returned as they are).
 * Request bodies may be strings, bytes, a web ReadableStream or what fetch() serializes itself (FormData, Blob,
 * URLSearchParams); the response body is streamed, not buffered. `policy`: `true` or `{ allowPrivate: true }` skips the
 * guard, `{ allowPrivate: true, denyLinkLocal: true }` refuses only link-local addresses (OutboundPolicy).
 */
export async function guardedFetch(url: string, init: RequestInit = {}, policy: boolean | OutboundPolicy = false): Promise<Response> {
  const allowPrivate = typeof policy === 'boolean' ? policy : !!policy.allowPrivate
  const denyLinkLocal = typeof policy !== 'boolean' && !!policy.denyLinkLocal
  const lookup = !allowPrivate ? guardedLookup : denyLinkLocal ? linkLocalGuardedLookup : undefined
  let u: URL
  try { u = new URL(url) } catch { throw new SepareError(400, 'invalid_url', 'Invalid URL') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new SepareError(400, 'invalid_url', 'Only http(s) URLs are allowed')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  // IP literals skip DNS lookup inside net.connect, so check them here.
  if (!allowPrivate && isIP(host) && isPrivateAddress(host)) throw blocked(u.hostname)
  if (allowPrivate && denyLinkLocal && isIP(host) && isLinkLocalAddress(host)) throw blockedLinkLocal(u.hostname)
  const method = (init.method ?? 'GET').toUpperCase()
  const headers: Record<string, string> = {}
  new Headers(init.headers).forEach((v, k) => { headers[k] = v })
  const body = init.body
  let bytes: Uint8Array | undefined
  let stream: ReadableStream<Uint8Array> | undefined
  if (body === undefined || body === null) { /* no body */ }
  else if (typeof body === 'string') bytes = Buffer.from(body, 'utf8')
  else if (body instanceof Uint8Array) bytes = body
  else if (body instanceof ArrayBuffer) bytes = new Uint8Array(body)
  else if (body instanceof ReadableStream) stream = body as ReadableStream<Uint8Array>
  else {
    // FormData, Blob, URLSearchParams: serialized the way fetch() does it, with the content type it would send.
    const serialized = new Response(body as BodyInit)
    bytes = new Uint8Array(await serialized.arrayBuffer())
    const type = serialized.headers.get('content-type')
    if (type && headers['content-type'] === undefined) headers['content-type'] = type
  }
  if (bytes && headers['content-length'] === undefined) headers['content-length'] = String(bytes.byteLength)
  if (!bytes && !stream && headers['content-length'] === undefined && !['GET', 'HEAD', 'DELETE', 'OPTIONS'].includes(method)) headers['content-length'] = '0'
  const mod = u.protocol === 'https:' ? https : http
  const res = await new Promise<http.IncomingMessage>((resolve, reject) => {
    // A connection of its own, as in once().
    const req = mod.request(u, { method, headers, signal: init.signal ?? undefined, agent: false, ...(lookup ? { lookup: lookup as any } : {}) }, resolve)
    req.on('error', (e) => reject(e instanceof SepareError ? e : (e as any)?.cause instanceof SepareError ? (e as any).cause : e))
    if (stream) pipeline(Readable.fromWeb(stream as any), req).catch((e) => req.destroy(e))
    else req.end(bytes)
  })
  const out = new Headers()
  for (let i = 0; i < res.rawHeaders.length; i += 2) out.append(res.rawHeaders[i], res.rawHeaders[i + 1])
  const status = res.statusCode ?? 0
  const nullBody = method === 'HEAD' || [101, 103, 204, 205, 304].includes(status)
  if (nullBody) res.resume()
  return new Response(nullBody ? null : (Readable.toWeb(res) as ReadableStream), { status, statusText: res.statusMessage, headers: out })
}
