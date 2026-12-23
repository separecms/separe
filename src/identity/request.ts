// Per-request context (client IP, user agent) carried through async calls, so deep code (content commits,
// schema saves) can attribute audit entries without threading request objects through every API.
import { AsyncLocalStorage } from 'node:async_hooks'
import { env } from '../config.ts'
import type { Context } from 'hono'
import { BlockList, isIP } from 'node:net'

interface RequestInfo {
  ip: string | null; userAgent: string | null; /** WS-N: the analytics record of the request (src/analytics/collector.ts). */ analytics?: unknown
  /** 0.34 (TES-365): the request id, surface (via) and client of the request, for the activity log (computed on first use). */
  meta?: () => RequestMeta
  /** TES-493: the request runs as `user` on behalf of `admin` ("See as another user"); the activity log names both. */
  seeAs?: { id: string; admin: { id: string; label: string }; user: { id: string; label: string } }
  /** 2026-12-01: the client's country from a trusted proxy's geo header (geoCountry), for the details of account emails. */
  country?: () => string | null
}
export interface RequestMeta { requestId: string | null; via: 'studio' | 'mcp' | 'api' | 'cli' | 'plugin' | 'webhook' | 'chat' | 'system'; client: string | null }
export const requestContext = new AsyncLocalStorage<RequestInfo>()
export const currentRequest = (): RequestInfo => requestContext.getStore() ?? { ip: null, userAgent: null }

// ------------------------------------------------------------------------------------------------ trusted proxies
// TES-464: SEPARE_TRUSTED_PROXIES lists the reverse proxies whose X-Forwarded-For, X-Real-IP, X-Forwarded-Host,
// X-Forwarded-Proto and CDN geo headers Separe believes: IP addresses, CIDR ranges and the keywords `loopback`
// (127.0.0.0/8, ::1) and `private` (10.0.0.0/8, 172.16.0.0/12, 192.168.0.0/16, fc00::/7). Unset (the default): no
// forwarded header is trusted, whoever sends it; the client is the socket peer. A request is trusted only when the
// peer that connected is in the list. In-process requests without a socket (tests, internal dispatch) count as
// loopback peers.
// TES-529: the platform keywords `fly` (Fly.io) and `digitalocean` (App Platform) trust the private ranges the
// platform's proxy connects from, and read the client address from the header that proxy sets (`Fly-Client-IP`,
// `do-connecting-ip`) before X-Forwarded-For: those proxies put their own edge address at the right end of it. The
// header counts only with the keyword, never for `private` alone: a generic proxy (Caddy, Traefik) passes a client-sent
// `Fly-Client-IP` through unchanged.

interface ProxyList { list: BlockList; any: boolean; invalid: string[]; /** Client-address headers of the named platforms, read first. */ headers: string[] }
type Range = [string, number, 'ipv4' | 'ipv6']
const PRIVATE: Range[] = [['10.0.0.0', 8, 'ipv4'], ['172.16.0.0', 12, 'ipv4'], ['192.168.0.0', 16, 'ipv4'], ['fc00::', 7, 'ipv6']]
const KEYWORDS: Record<string, { ranges: Range[]; header?: string }> = {
  loopback: { ranges: [['127.0.0.0', 8, 'ipv4'], ['::1', 128, 'ipv6']] },
  private: { ranges: PRIVATE },
  fly: { ranges: PRIVATE, header: 'fly-client-ip' },
  digitalocean: { ranges: PRIVATE, header: 'do-connecting-ip' },
}
/** The platform headers clientIp() may read (the TLS ask endpoint refuses requests that carry one). */
export const PLATFORM_CLIENT_HEADERS = Object.values(KEYWORDS).flatMap((k) => (k.header ? [k.header] : []))
let parsed: { raw: string; value: ProxyList } | null = null
const warned = new Set<string>()

/** The parsed SEPARE_TRUSTED_PROXIES (cached per value; invalid entries are ignored and reported by the doctor). */
export function trustedProxies(raw = env.raw('SEPARE_TRUSTED_PROXIES') ?? ''): ProxyList {
  if (parsed?.raw === raw) return parsed.value
  const list = new BlockList()
  const invalid: string[] = []
  const headers: string[] = []
  let any = false
  for (const entry of raw.split(/[\s,]+/).map((x) => x.trim()).filter(Boolean)) {
    const kw = KEYWORDS[entry.toLowerCase()]
    if (kw) {
      for (const [net, bits, type] of kw.ranges) list.addSubnet(net, bits, type)
      if (kw.header && !headers.includes(kw.header)) headers.push(kw.header)
      any = true
      continue
    }
    const [addr, bitsText, extra] = entry.split('/')
    const ip = plainIp(addr)
    const type = isIP(ip) === 4 ? 'ipv4' : isIP(ip) === 6 ? 'ipv6' : null
    const max = type === 'ipv4' ? 32 : 128
    const bits = bitsText === undefined ? max : /^\d{1,3}$/.test(bitsText) ? Number(bitsText) : NaN
    if (!type || extra !== undefined || !(bits >= 0 && bits <= max)) { invalid.push(entry); continue }
    list.addSubnet(ip, bits, type)
    any = true
  }
  if (invalid.length && !warned.has(raw)) {
    warned.add(raw)
    console.warn(`[separe] SEPARE_TRUSTED_PROXIES: ignored ${invalid.map((x) => JSON.stringify(x)).join(', ')} (use IP addresses, CIDR ranges, loopback, private, fly or digitalocean)`)
  }
  const value = { list, any, invalid, headers }
  parsed = { raw, value }
  return value
}

/** An address without the IPv4-mapped IPv6 prefix and zone ("::ffff:10.0.0.1" → "10.0.0.1"). */
function plainIp(a: string): string {
  const s = a.trim().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  return /^::ffff:\d+\.\d+\.\d+\.\d+$/i.test(s) ? s.slice(7) : s
}

/** The address of a forwarded hop, without the port some proxies add ("203.0.113.7:4711", "[2001:db8::7]:4711"); '' when it is none. */
function hopIp(hop: string): string {
  const s = hop.trim()
  const ip = plainIp(/^(\d+\.\d+\.\d+\.\d+):\d{1,5}$/.exec(s)?.[1] ?? /^(\[[^\]]+\]):\d{1,5}$/.exec(s)?.[1] ?? s)
  return isIP(ip) ? ip : ''
}

/** Is this address one of the trusted proxies? */
export function isTrustedProxy(address: string | undefined, proxies = trustedProxies()): boolean {
  if (!proxies.any) return false
  if (address === undefined) return proxies.list.check('127.0.0.1', 'ipv4') // in-process: a loopback peer
  const ip = plainIp(address)
  const v = isIP(ip)
  return v === 4 ? proxies.list.check(ip, 'ipv4') : v === 6 ? proxies.list.check(ip, 'ipv6') : false
}

/** The address of the socket peer (undefined for in-process requests). */
export function peerAddress(c: Context<any>): string | undefined {
  return (c.env as { incoming?: { socket?: { remoteAddress?: string } } } | undefined)?.incoming?.socket?.remoteAddress
}

/** True when the request came from a trusted proxy, so its forwarded headers count. */
export function fromTrustedProxy(c: Context<any>): boolean { return isTrustedProxy(peerAddress(c)) }

/**
 * Client IP. Without a trusted proxy in front: the socket peer (forwarded headers are ignored: anyone could send them
 * to dodge rate limits and the firewall). From a trusted proxy: the client-address header of a platform named in the
 * list (TES-529: `Fly-Client-IP`, `do-connecting-ip`), then X-Forwarded-For read from the right, skipping the trusted
 * proxies of a chain; the first untrusted hop is the client (the left end is whatever the client sent and is used only
 * when every hop is trusted). A hop that is no address ends the search at the proxy that wrote it: what is left of it may
 * be the client's own claim (TES-993). Without X-Forwarded-For: X-Real-IP, then the peer.
 */
export function clientIp(c: Context<any>): string {
  const peer = peerAddress(c)
  const proxies = trustedProxies()
  if (isTrustedProxy(peer, proxies)) {
    for (const h of proxies.headers) {
      const ip = hopIp(c.req.header(h) ?? '')
      if (ip) return ip
    }
    const xff = c.req.header('x-forwarded-for')
    if (xff) {
      let from = peer
      for (const hop of xff.split(',').reverse()) {
        const ip = hopIp(hop)
        if (!ip) break
        from = ip
        if (!isTrustedProxy(ip, proxies)) break
      }
      return from ? plainIp(from) : 'local'
    }
    const real = hopIp(c.req.header('x-real-ip') ?? '')
    if (real) return real
  }
  return peer ? plainIp(peer) : 'local'
}

/** The last value of a forwarded header (the one the nearest proxy set), or null. */
const lastValue = (v: string | undefined): string | null => {
  const parts = (v ?? '').split(',').map((x) => x.trim()).filter(Boolean)
  return parts.length ? parts[parts.length - 1] : null
}

/** The host the client asked for: X-Forwarded-Host from a trusted proxy, else the Host header (lower case). */
export function requestHost(c: Context<any>): string | null {
  return hostOfRequest(c.req.raw, peerAddress(c))
}
/**
 * requestHost() for a raw Request and the socket peer (routing runs before the context exists). `orUrl`: without a
 * Host header (in-process requests), the URL's host.
 */
export function hostOfRequest(req: Request, peer: string | undefined, orUrl = false): string | null {
  const fwd = isTrustedProxy(peer) ? lastValue(req.headers.get('x-forwarded-host') ?? undefined) : null
  let h = fwd && /^[a-z0-9.:[\]-]{1,300}$/i.test(fwd) ? fwd : req.headers.get('host')
  if (!h && orUrl) { try { h = new URL(req.url).host } catch { h = null } }
  return h ? h.toLowerCase() : null
}

/** The protocol the client used: X-Forwarded-Proto from a trusted proxy, else the connection's own. */
export function requestProto(c: Context<any>): 'http' | 'https' {
  const fwd = fromTrustedProxy(c) ? lastValue(c.req.header('x-forwarded-proto'))?.toLowerCase() : null
  if (fwd === 'https' || fwd === 'http') return fwd
  try { return new URL(c.req.url).protocol === 'https:' ? 'https' : 'http' } catch { return 'http' }
}

/** The origin the client used (`https://example.com`), from requestProto() and requestHost(). */
export function requestOrigin(c: Context<any>): string {
  const host = requestHost(c)
  if (!host) { try { return new URL(c.req.url).origin } catch { return '' } }
  return `${requestProto(c)}://${host}`
}

/**
 * TES-377: the client's country (ISO 3166-1 alpha-2) from a geo header a trusted reverse proxy or CDN sets
 * (Cloudflare `cf-ipcountry`, Vercel `x-vercel-ip-country`, CloudFront `cloudfront-viewer-country`, or a generic
 * `x-country-code`). Only from a trusted proxy (TES-464): anyone else could send the header. No GeoIP database: null
 * when no such header arrives. Unknown and Tor markers (XX, T1) are null too.
 */
export const GEO_HEADERS = ['cf-ipcountry', 'x-vercel-ip-country', 'cloudfront-viewer-country', 'x-country-code'] as const
export function geoCountry(c: Context<any>): string | null {
  if (!fromTrustedProxy(c)) return null
  for (const h of GEO_HEADERS) {
    const v = c.req.header(h)?.trim().toUpperCase()
    if (v && /^[A-Z]{2}$/.test(v) && v !== 'XX' && v !== 'T1') return v
  }
  return null
}
