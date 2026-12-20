// TES-399 (0.79): the reachability probe, "Check from outside". A Separe server's own token round-trip
// (src/setup/site-address.ts) runs from the server itself, so it cannot see a cloud firewall when the public address
// sits on the server's own interface. A probe somewhere else on the internet can: Separe POSTs { host, token } to it,
// the probe fetches http://<host>/.well-known/separe-check/<token> on port 80 over IPv4 and IPv6, and answers per
// family { family, status, tokenMatched, error, ms }. Never the body, never an address, never a header.
//
// One module, two deployments: the optional route POST /v1/reach-probe of any Separe server (serve_probe on, Server admin ›
// Site address; src/server/routes/reach-probe.ts) and the Vercel function /api/reach of the website (separe-web; its sync script
// strips the types of this file into functions/api/_lib/reach-probe.mjs). So this file imports node: built-ins only
// and nothing else of Separe, and its syntax stays erasable TypeScript (no enum, namespace or parameter properties).
//
// It is a server-side request forgery surface by design, so the rules are narrow:
//  - the host is a DNS name or an IP literal, never a URL, a port or a path; obviously local names are refused;
//  - every address of a family is resolved once (A and AAAA through DNS, never /etc/hosts) and must be public:
//    IPv4 outside every special-purpose range, IPv6 inside global unicast 2000::/3 and outside the special ranges in
//    it. IPv4-mapped, IPv4-compatible, NAT64, 6to4 and Teredo forms are outside 2000::/3 or refused by name, so an
//    IPv6 form of a private IPv4 address never passes. One non-public address refuses the whole family;
//  - the connection goes to the address that was checked (an IP literal: no second lookup, so DNS rebinding cannot
//    swap it), port 80 only; the Host header carries the name;
//  - one redirect, only to https://<the same host>/.well-known/separe-check/<the same token> on port 443, to the same
//    checked address; nothing else is followed;
//  - 5 seconds per family for everything, the DNS lookup included (at most 3 s of it), response headers capped, the
//    body read up to 128 bytes and compared with the token, never returned;
//  - IPv6 is tried only when the probe itself has a route to the IPv6 internet; without one the answer says so
//    (probe_no_ipv6) instead of blaming the AAAA record;
//  - no logging: nothing here writes to the console or stores the host or the token; the rate limits keep counters in
//    memory for 10 minutes: per client network, and per address connected to (IPv4 /32, IPv6 /64), so many names for
//    one victim share one budget. Counters inside their window are never dropped: a full table answers 503 probe_busy.
// Guide: docs/self-hosting/site-address.md#check-from-outside · Security: docs/self-hosting/security.md#reachability-probe
import { BlockList, isIP, connect as tcpConnect } from 'node:net'
import { Resolver } from 'node:dns/promises'
import { createSocket as createUdpSocket } from 'node:dgram'
import { request as httpRequest, type IncomingMessage, type ClientRequest } from 'node:http'
import { request as httpsRequest } from 'node:https'

export const CHECK_PATH = '/.well-known/separe-check/'
/** Everything for one family: the DNS lookup, connect, the redirect, the body. */
export const FAMILY_TIMEOUT_MS = 5000
/** The lookups' share of it (both families at once, one try). */
export const DNS_TIMEOUT_MS = 3000
export const BODY_CAP = 128
export const REQUEST_BODY_CAP = 1024
export const TOKEN_RE = /^[A-Za-z0-9_-]{8,64}$/

export type ReachError =
  | 'no_address' // no A (IPv4) or AAAA (IPv6) record
  | 'not_public' // a private, loopback, link-local, reserved or otherwise special address: never contacted
  | 'dns' // the lookup failed (not "no record")
  | 'timeout' // no answer within the time: a firewall that drops packets
  | 'refused' // the connection was refused
  | 'unreachable' // no route to the address
  | 'reset' // the connection was closed before an answer
  | 'redirect_refused' // a redirect anywhere but the same check path over HTTPS on the same host
  | 'tls' // the TLS handshake after the redirect failed
  | 'too_large' // the body is longer than BODY_CAP: not a check token
  | 'bad_response' // not HTTP
  | 'probe_no_ipv6' // the probe itself has no route to the IPv6 internet: IPv6 not tested
  | 'rate_limited' // this address was checked too often in the last 10 minutes: not tested
  | 'failed' // anything else
export const REACH_ERRORS: readonly ReachError[] = ['no_address', 'not_public', 'dns', 'timeout', 'refused', 'unreachable', 'reset', 'redirect_refused', 'tls', 'too_large', 'bad_response', 'probe_no_ipv6', 'rate_limited', 'failed']

/** The whole answer for one family: nothing else ever leaves the probe. */
export interface ReachResult { family: 4 | 6; status: number | null; tokenMatched: boolean; error: ReachError | null; ms: number }
export interface ReachAnswer { results: ReachResult[] }

// ------------------------------------------------------------------------------------------------ addresses
// IPv4: every IANA special-purpose block (RFC 6890 and updates), the globally reachable ones included (AS112, AMT,
// the 6to4 relay anycast): a reachability check never needs them.
const V4_SPECIAL: [string, number][] = [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.31.196.0', 24], ['192.52.193.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16],
  ['192.175.48.0', 24], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
]
// IPv6: only global unicast (2000::/3) can pass, minus the special blocks inside it: IETF protocol assignments
// 2001::/23 (Teredo 2001::/32, benchmarking, ORCHID), documentation 2001:db8::/32 and 3fff::/20, and 6to4 2002::/16
// (it embeds an IPv4 address). Everything outside 2000::/3 is refused: ::, ::1, ::ffff:0:0/96 (IPv4-mapped),
// ::/96 (IPv4-compatible), 64:ff9b::/96 (NAT64), 100::/64, fc00::/7, fe80::/10, fec0::/10, ff00::/8 and the rest.
const V6_SPECIAL: [string, number][] = [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]

const v4Special = new BlockList()
for (const [net, len] of V4_SPECIAL) v4Special.addSubnet(net, len, 'ipv4')
const v6Global = new BlockList()
v6Global.addSubnet('2000::', 3, 'ipv6')
const v6Special = new BlockList()
for (const [net, len] of V6_SPECIAL) v6Special.addSubnet(net, len, 'ipv6')

/**
 * True only for an address a reachability check may connect to. Anything that is not a plain IPv4 dotted quad or a
 * plain IPv6 address (brackets, a zone id, an embedded dotted IPv4 tail, octal or short forms) is not public.
 */
export function isPublicAddress(ip: unknown): boolean {
  if (typeof ip !== 'string' || ip.length > 45 || /[^0-9a-fA-F.:]/.test(ip)) return false
  const kind = isIP(ip)
  if (kind === 4) {
    // isIP accepts only four decimal parts; leading zeros (octal in some parsers) are refused here.
    if (ip.split('.').some((p) => p.length > 1 && p.startsWith('0'))) return false
    return !v4Special.check(ip, 'ipv4') && ip !== '255.255.255.255'
  }
  if (kind === 6) {
    if (ip.includes('.')) return false // ::ffff:10.0.0.1 and other dotted tails: never a plain global address
    return v6Global.check(ip, 'ipv6') && !v6Special.check(ip, 'ipv6')
  }
  return false
}

// ------------------------------------------------------------------------------------------------ input
export class ProbeInputError extends Error {
  status: number
  code: string
  constructor(status: number, code: string, message: string) { super(message); this.status = status; this.code = code }
}

// Names that never resolve to a public server, or should never be asked about.
const LOCAL_NAME = /(^|\.)(localhost|local|localdomain|internal|intranet|lan|home|corp|private|invalid|test|example|onion|arpa|home\.arpa)$/
const LABEL = /^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/
const TLD = /^([a-z]{2,63}|xn--[a-z0-9-]{1,59})$/

/** The host to check: a DNS name (at least two labels, a real top-level label) or an IP literal ("[…]" for IPv6). */
export function parseProbeHost(input: unknown): { host: string; literal: 0 | 4 | 6 } {
  if (typeof input !== 'string') throw new ProbeInputError(422, 'invalid_host', 'host must be a string: a domain name such as cms.example.com or an IP address')
  let h = input.trim().toLowerCase()
  if (h.startsWith('[') && h.endsWith(']')) {
    h = h.slice(1, -1)
    if (isIP(h) !== 6) throw new ProbeInputError(422, 'invalid_host', 'host in brackets must be an IPv6 address')
  }
  if (!h || h.length > 253) throw new ProbeInputError(422, 'invalid_host', 'host must be a domain name or an IP address of at most 253 characters')
  const literal = isIP(h) as 0 | 4 | 6
  // IPv6 in its one spelling (compressed, as URL writes it), so the redirect rule compares like with like.
  if (literal === 6) { if (/[^0-9a-f:]/.test(h)) throw new ProbeInputError(422, 'invalid_host', 'host must be a plain IPv6 address (no zone id or dotted IPv4 tail)'); return { host: new URL(`http://[${h}]/`).hostname.slice(1, -1), literal } }
  if (literal) return { host: h, literal }
  if (h.endsWith('.')) h = h.slice(0, -1)
  const labels = h.split('.')
  if (labels.length < 2 || !labels.every((l) => LABEL.test(l)) || !TLD.test(labels.at(-1)!)) {
    throw new ProbeInputError(422, 'invalid_host', 'host must be a domain name such as cms.example.com or an IP address: no scheme, port, path or user')
  }
  if (LOCAL_NAME.test(h)) throw new ProbeInputError(422, 'invalid_host', 'host is a local or reserved name: the probe checks public addresses only')
  return { host: h, literal: 0 }
}

/** The request body: exactly { host, token }. */
export function parseProbeBody(body: unknown): { host: string; literal: 0 | 4 | 6; token: string } {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ProbeInputError(400, 'bad_request', 'The body must be a JSON object { "host": …, "token": … }')
  const keys = Object.keys(body)
  if (keys.some((k) => k !== 'host' && k !== 'token')) throw new ProbeInputError(400, 'bad_request', 'The body has only host and token')
  const { host, token } = body as { host?: unknown; token?: unknown }
  if (typeof token !== 'string' || !TOKEN_RE.test(token)) throw new ProbeInputError(422, 'invalid_token', 'token must be 8 to 64 letters, digits, "-" or "_" (a check token of the server)')
  return { ...parseProbeHost(host), token }
}

// ------------------------------------------------------------------------------------------------ the probe
export interface ProbeDeps {
  /** A and AAAA lookups; the default asks DNS (never /etc/hosts). An empty list is "no record". */
  resolve4?: (host: string) => Promise<string[]>
  resolve6?: (host: string) => Promise<string[]>
  /** Tests only: where a connection to a checked public address really goes (a local server). */
  dial?: (address: string, port: number, family: 4 | 6) => { host: string; port: number }
  /** Tests only: the http(s).request the probe calls (to see the options it builds). */
  request?: (https: boolean, options: Record<string, unknown>, onResponse: (res: IncomingMessage) => void) => ClientRequest
  /** Whether the probe can reach the IPv6 internet; the default asks the kernel (hasIpv6Route, cached a minute). */
  ipv6Route?: () => Promise<boolean>
  /** Whether a real IPv6 TCP connection leaves the probe; asked only after an IPv6 connect failed for lack of a route.
   *  The default connects to a public anycast address (hasIpv6Egress, cached a minute). */
  ipv6Egress?: () => Promise<boolean>
  timeoutMs?: number
  dnsTimeoutMs?: number
}

/** A gate per address connected to: 'ok', 'limited' (this address's budget is used up) or 'full' (no room to count). */
export type AddressGate = (address: string) => 'ok' | 'limited' | 'full'
export class ProbeBusyError extends Error { constructor() { super('probe_busy') } }

const NO_RECORD = new Set(['ENODATA', 'ENOTFOUND', 'NXDOMAIN', 'ENONAME'])

type Lookup = { addresses: string[]; error: ReachError | null }
const DNS_TIMEOUT = Symbol('dns timeout')
async function lookupFamily(host: string, literal: 0 | 4 | 6, family: 4 | 6, resolve: (h: string) => Promise<string[]>, budgetMs: number): Promise<Lookup> {
  if (literal) return literal === family ? { addresses: [host], error: null } : { addresses: [], error: 'no_address' }
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    // A resolver that never answers costs at most the budget, never the platform's whole time limit.
    const list = await Promise.race([resolve(host), new Promise<typeof DNS_TIMEOUT>((r) => { timer = setTimeout(() => r(DNS_TIMEOUT), Math.max(1, budgetMs)) })])
    if (list === DNS_TIMEOUT) return { addresses: [], error: 'dns' }
    return Array.isArray(list) && list.length ? { addresses: list.slice(0, 16).map(String), error: null } : { addresses: [], error: 'no_address' }
  } catch (e) {
    return { addresses: [], error: NO_RECORD.has(String((e as { code?: unknown }).code ?? '')) ? 'no_address' : 'dns' }
  } finally { clearTimeout(timer) }
}

// ------------------------------------------------------------------------------------------------ IPv6 egress
// Serverless platforms often have no IPv6 route out (AWS Lambda, so Vercel). A UDP connect() sends no packet: it only
// asks the kernel for a route, and fails with ENETUNREACH (or EADDRNOTAVAIL, EHOSTUNREACH, EAFNOSUPPORT) without one.
const IPV6_PROBE_TARGET = '2001:4860:4860::8888'
type UdpFactory = (type: 'udp6') => { connect(port: number, address: string, cb?: () => void): void; once(event: 'error', cb: (e: Error) => void): void; close(): void }
/** True when this machine has a route to the IPv6 internet. Never sends a packet; at most 1 s. */
export function hasIpv6Route(createSocket: UdpFactory = createUdpSocket as unknown as UdpFactory): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    let sock: ReturnType<UdpFactory> | null = null
    const finish = (ok: boolean) => { if (done) return; done = true; clearTimeout(timer); try { sock?.close() } catch { /* closed */ } resolve(ok) }
    const timer = setTimeout(() => finish(false), 1000)
    try {
      sock = createSocket('udp6')
      sock.once('error', () => finish(false))
      sock.connect(53, IPV6_PROBE_TARGET, () => finish(true))
    } catch { finish(false) }
  })
}
let ipv6Cache: { at: number; ok: boolean } | null = null
const cachedIpv6Route = async (): Promise<boolean> => {
  if (ipv6Cache && Date.now() - ipv6Cache.at < 60_000) return ipv6Cache.ok
  const ok = await hasIpv6Route()
  ipv6Cache = { at: Date.now(), ok }
  return ok
}

// A UDP connect() can succeed where no IPv6 TCP connection leaves the machine: AWS Lambda (so Vercel) has a local IPv6
// route but no way out, and every IPv6 connect then fails at once with ENETUNREACH. Seen on separe.dev in 0.81.1. After
// such a failure the probe opens one real TCP connection to a public anycast address; when that fails too, the probe
// has no IPv6 and says so (probe_no_ipv6) instead of blaming the checked host's AAAA record.
/** True when an IPv6 TCP connection leaves this machine: one connect to a public anycast address, at most 2 s. */
export function hasIpv6Egress(): Promise<boolean> {
  return new Promise((resolve) => {
    let done = false
    const sock = tcpConnect({ host: IPV6_PROBE_TARGET, port: 443, family: 6 })
    const finish = (ok: boolean) => { if (done) return; done = true; clearTimeout(timer); sock.destroy(); resolve(ok) }
    const timer = setTimeout(() => finish(false), 2000)
    sock.once('connect', () => finish(true))
    sock.once('error', () => finish(false))
  })
}
let egressCache: { at: number; ok: boolean } | null = null
const cachedIpv6Egress = async (): Promise<boolean> => {
  if (egressCache && Date.now() - egressCache.at < 60_000) return egressCache.ok
  const ok = await hasIpv6Egress()
  egressCache = { at: Date.now(), ok }
  if (!ok) ipv6Cache = { at: Date.now(), ok: false } // the next checks skip IPv6 at once
  return ok
}
/** A connect error that is about this machine's own network, not the checked host. */
const LOCAL_NO_ROUTE = /^(ENETUNREACH|EADDRNOTAVAIL|EAFNOSUPPORT|ENETDOWN)$/

const errorOf = (e: unknown): ReachError => {
  const code = String((e as { code?: unknown })?.code ?? '')
  if (code === 'PROBE_TIMEOUT' || code === 'ETIMEDOUT' || code === 'ESOCKETTIMEDOUT') return 'timeout'
  if (code === 'ECONNREFUSED') return 'refused'
  if (/^(ENETUNREACH|EHOSTUNREACH|EADDRNOTAVAIL|EAFNOSUPPORT|ENETDOWN|EHOSTDOWN)$/.test(code)) return 'unreachable'
  if (code === 'ECONNRESET' || code === 'EPIPE' || code === 'ECONNABORTED') return 'reset'
  if (code === 'PROBE_TOO_LARGE' || code === 'HPE_HEADER_OVERFLOW') return 'too_large'
  if (code.startsWith('HPE_')) return 'bad_response'
  if (code.startsWith('ERR_SSL') || code.startsWith('ERR_TLS') || code === 'EPROTO' || /CERT|SSL|TLS/.test(code)) return 'tls'
  return 'failed'
}

interface Hop { status: number; location: string | null; body: string; tooLarge: boolean }

/** One GET to the checked address. Rejects on network errors (with a code); never follows anything. */
function getOnce(o: { https: boolean; address: string; family: 4 | 6; host: string; literal: 0 | 4 | 6; path: string; deadline: number; dial?: ProbeDeps['dial']; request?: ProbeDeps['request'] }): Promise<Hop> {
  const port = o.https ? 443 : 80
  const target = o.dial ? o.dial(o.address, port, o.family) : { host: o.address, port }
  const hostHeader = o.literal === 6 ? `[${o.host}]` : o.host
  return new Promise((resolve, reject) => {
    let settled = false
    let req: ClientRequest | null = null
    const finish = (fn: () => void) => { if (!settled) { settled = true; clearTimeout(timer); fn() } }
    const fail = (code: string) => { const e = Object.assign(new Error(code), { code }); finish(() => reject(e)); req?.destroy() }
    const timer = setTimeout(() => fail('PROBE_TIMEOUT'), Math.max(1, o.deadline - Date.now()))
    const options = {
      host: target.host, port: target.port, path: o.path, method: 'GET', family: o.family, agent: false as const, setHost: false,
      // An IP literal never goes through a lookup; this one refuses any lookup, should one ever happen.
      lookup: (_h: string, _o: unknown, cb: (err: Error | null) => void) => cb(Object.assign(new Error('no lookups'), { code: 'EAI_FAIL' })),
      maxHeaderSize: 8192,
      headers: { host: hostHeader, 'user-agent': 'Separe reachability probe (+https://separe.dev/docs/self-hosting/site-address)', accept: 'text/plain', connection: 'close' },
      ...(o.https ? { rejectUnauthorized: false, ...(o.literal ? {} : { servername: o.host }) } : {}),
    }
    const onResponse = (res: IncomingMessage) => {
      const status = res.statusCode ?? 0
      const loc = res.headers.location
      const location = typeof loc === 'string' && loc.length <= 2048 ? loc : null
      const declared = Number(res.headers['content-length'] ?? 0)
      if (declared > BODY_CAP) { finish(() => resolve({ status, location, body: '', tooLarge: true })); res.destroy(); return }
      const chunks: Buffer[] = []
      let size = 0
      res.on('data', (c: Buffer) => {
        size += c.length
        if (size > BODY_CAP) { finish(() => resolve({ status, location, body: '', tooLarge: true })); res.destroy(); return }
        chunks.push(c)
      })
      res.on('end', () => finish(() => resolve({ status, location, body: Buffer.concat(chunks).toString('utf8'), tooLarge: false })))
      res.on('error', (e) => finish(() => reject(e)))
      res.on('aborted', () => fail('ECONNRESET'))
    }
    try {
      req = o.request ? o.request(o.https, options, onResponse) : (o.https ? httpsRequest : httpRequest)(options as never, onResponse)
    } catch (e) { finish(() => reject(e)); return }
    req.on('error', (e) => finish(() => reject(e)))
    req.end()
  })
}

/** The redirect target if it is exactly https://<host>/.well-known/separe-check/<token> on port 443, else null. */
export function sameCheckPathOverHttps(location: string | null, host: string, literal: 0 | 4 | 6, token: string): string | null {
  if (!location) return null
  const base = `http://${literal === 6 ? `[${host}]` : host}${CHECK_PATH}${token}`
  let t: URL
  try { t = new URL(location, base) } catch { return null }
  const name = t.hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  if (t.protocol !== 'https:' || name !== host || t.port !== '' || t.username || t.password || t.pathname !== `${CHECK_PATH}${token}`) return null
  return t.pathname
}

type Plan = { family: 4 | 6; address: string } | { family: 4 | 6; error: ReachError }
/** What a family will do: its one checked address, or why it is not tested. Never connects. */
async function planFamily(family: 4 | 6, found: Lookup, deps: ProbeDeps): Promise<Plan> {
  if (found.error) return { family, error: found.error }
  // One address that is not public refuses the family: a record set that mixes them is a trick or a mistake.
  if (!found.addresses.every(isPublicAddress) || found.addresses.some((a) => isIP(a) !== family)) return { family, error: 'not_public' }
  if (family === 6 && !(await (deps.ipv6Route ?? cachedIpv6Route)())) return { family, error: 'probe_no_ipv6' }
  return { family, address: found.addresses[0] }
}

async function probeFamily(plan: Plan, host: string, literal: 0 | 4 | 6, token: string, t0: number, deps: ProbeDeps): Promise<ReachResult> {
  const family = plan.family
  const done = (r: Omit<ReachResult, 'family' | 'ms'>): ReachResult => ({ family, ...r, ms: Date.now() - t0 })
  if ('error' in plan) return done({ status: null, tokenMatched: false, error: plan.error })
  const address = plan.address
  // The family's budget started before the DNS lookup.
  const deadline = t0 + (deps.timeoutMs ?? FAMILY_TIMEOUT_MS)
  if (Date.now() >= deadline) return done({ status: null, tokenMatched: false, error: 'timeout' })
  const path = `${CHECK_PATH}${token}`
  try {
    let hop = await getOnce({ https: false, address, family, host, literal, path, deadline, dial: deps.dial, request: deps.request })
    if ([301, 302, 303, 307, 308].includes(hop.status)) {
      const to = sameCheckPathOverHttps(hop.location, host, literal, token)
      if (!to) return done({ status: hop.status, tokenMatched: false, error: 'redirect_refused' })
      hop = await getOnce({ https: true, address, family, host, literal, path: to, deadline, dial: deps.dial, request: deps.request })
      // A second redirect is never followed.
    }
    if (hop.tooLarge) return done({ status: hop.status, tokenMatched: false, error: 'too_large' })
    return done({ status: hop.status, tokenMatched: hop.status === 200 && hop.body.trim() === token, error: null })
  } catch (e) {
    const code = String((e as { code?: unknown })?.code ?? '')
    if (family === 6 && LOCAL_NO_ROUTE.test(code) && !(await (deps.ipv6Egress ?? cachedIpv6Egress)())) {
      return done({ status: null, tokenMatched: false, error: 'probe_no_ipv6' })
    }
    return done({ status: null, tokenMatched: false, error: errorOf(e) })
  }
}

/**
 * The check itself, for an input that parseProbeBody accepted. Never throws for network problems. `gate` counts the
 * address each family connects to (the handler's per-address limit); 'full' throws ProbeBusyError before any connection.
 */
export async function probeReach(input: { host: string; literal: 0 | 4 | 6; token: string }, deps: ProbeDeps = {}, gate?: AddressGate): Promise<ReachAnswer> {
  const t0 = Date.now()
  const resolver = deps.resolve4 && deps.resolve6 ? null : new Resolver({ timeout: deps.dnsTimeoutMs ?? DNS_TIMEOUT_MS, tries: 1 })
  const r4 = deps.resolve4 ?? ((h: string) => resolver!.resolve4(h)), r6 = deps.resolve6 ?? ((h: string) => resolver!.resolve6(h))
  const budget = deps.dnsTimeoutMs ?? Math.min(DNS_TIMEOUT_MS, (deps.timeoutMs ?? FAMILY_TIMEOUT_MS) * 0.6)
  // Each family is resolved exactly once; the connection uses that answer (no second lookup to rebind).
  let found: [Lookup, Lookup]
  try {
    found = await Promise.all([lookupFamily(input.host, input.literal, 4, r4, budget), lookupFamily(input.host, input.literal, 6, r6, budget)])
  } finally { resolver?.cancel() }
  const plans = await Promise.all([planFamily(4, found[0], deps), planFamily(6, found[1], deps)])
  if (gate) {
    for (let i = 0; i < plans.length; i++) {
      const p = plans[i]
      if (!('address' in p)) continue
      const g = gate(p.address)
      if (g === 'full') throw new ProbeBusyError()
      if (g === 'limited') plans[i] = { family: p.family, error: 'rate_limited' }
    }
  }
  const results = await Promise.all(plans.map((p) => probeFamily(p, input.host, input.literal, input.token, t0, deps)))
  return { results }
}

// ------------------------------------------------------------------------------------------------ rate limits
/**
 * A fixed-window counter per key, in memory, with a bounded number of keys. A key inside its window is never dropped
 * (that would reset someone's count): when the table is full of live keys, a new key is refused with -1.
 */
export function createRateLimiter(o: { limit: number; windowMs: number; maxKeys?: number }) {
  const hits = new Map<string, { n: number; reset: number }>()
  const maxKeys = o.maxKeys ?? 50_000
  return {
    /** Counts one hit: 0 when allowed, the seconds to wait when over the limit, -1 when the table is full. */
    take(key: string, now = Date.now()): number {
      let e = hits.get(key)
      if (e && e.reset <= now) { hits.delete(key); e = undefined }
      if (!e) {
        if (hits.size >= maxKeys) for (const [k, v] of hits) if (v.reset <= now) hits.delete(k)
        if (hits.size >= maxKeys) return -1
        e = { n: 0, reset: now + o.windowMs }
        hits.set(key, e)
      }
      e.n++
      return e.n > o.limit ? Math.max(1, Math.ceil((e.reset - now) / 1000)) : 0
    },
    /** Gives one hit back (a request that was counted, then turned away as busy). */
    untake(key: string) { const e = hits.get(key); if (e && e.n > 0) e.n-- },
    get size() { return hits.size },
  }
}

/** A client's key for the limit: the IPv4 address, or the /64 network of an IPv6 address (one host holds a /64). */
export function clientKey(ip: string | null | undefined): string {
  const s = String(ip ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/%.*$/, '')
  if (isIP(s) === 4) return s
  if (isIP(s) === 6) {
    const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(s)
    if (mapped) return mapped[1]
    const [head, tail = ''] = s.split('::')
    const h = head ? head.split(':') : [], t = tail ? tail.split(':') : []
    const groups = s.includes('::') ? [...h, ...new Array(Math.max(0, 8 - h.length - t.length)).fill('0'), ...t] : h
    return `${groups.slice(0, 4).map((g) => g.replace(/^0+(?=.)/, '')).join(':')}::/64`
  }
  return 'unknown'
}

/** The key of an address connected to: IPv4 by /32, IPv6 by /64 (one host holds a /64). */
export const addressKey = (address: string): string => clientKey(address)

export interface ProbeLimits { client: ReturnType<typeof createRateLimiter>; address: ReturnType<typeof createRateLimiter>; inFlight: { n: number; max: number } }
/** 10 checks per client network and 20 connections per address in 10 minutes, at most 16 at once (per process). */
export const createProbeLimits = (o: { maxKeys?: number } = {}): ProbeLimits => ({
  client: createRateLimiter({ limit: 10, windowMs: 10 * 60_000, maxKeys: o.maxKeys }),
  address: createRateLimiter({ limit: 20, windowMs: 10 * 60_000, maxKeys: o.maxKeys }),
  inFlight: { n: 0, max: 16 },
})

// ------------------------------------------------------------------------------------------------ the HTTP handler
const HEADERS = { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' }
const json = (status: number, body: unknown, extra: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers: { ...HEADERS, ...extra } })
const problem = (status: number, code: string, message: string, extra: Record<string, string> = {}) => json(status, { error: { code, message } }, extra)

/** The request body as text, at most REQUEST_BODY_CAP bytes (null when it is larger). */
async function readCapped(req: Request): Promise<string | null> {
  if (Number(req.headers.get('content-length') ?? 0) > REQUEST_BODY_CAP) return null
  if (!req.body) return ''
  const reader = req.body.getReader()
  const chunks: Uint8Array[] = []
  let size = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    size += value.byteLength
    if (size > REQUEST_BODY_CAP) { await reader.cancel().catch(() => {}); return null }
    chunks.push(value)
  }
  return Buffer.concat(chunks).toString('utf8')
}

/**
 * POST { host, token } → 200 { results: [{ family, status, tokenMatched, error, ms }, …] }. The Web-standard handler both
 * deployments use: `clientIp` comes from the platform (Vercel's x-vercel-forwarded-for, Separe's trusted-proxy rules).
 * JSON only, so a browser on another site cannot send it without a CORS preflight, which is never allowed.
 */
export async function handleReachProbe(req: Request, o: { clientIp: string | null; limits: ProbeLimits; deps?: ProbeDeps }): Promise<Response> {
  if (req.method !== 'POST') return problem(405, 'method_not_allowed', 'Use POST with a JSON body { "host": …, "token": … }', { allow: 'POST' })
  if (!/^application\/json\s*(;|$)/i.test(req.headers.get('content-type') ?? '')) return problem(415, 'unsupported_media_type', 'Send Content-Type: application/json')
  const text = await readCapped(req)
  if (text === null) return problem(413, 'too_large', `The body is larger than ${REQUEST_BODY_CAP} bytes`)
  let input: ReturnType<typeof parseProbeBody>
  try { input = parseProbeBody(JSON.parse(text)) } catch (e) {
    if (e instanceof ProbeInputError) return problem(e.status, e.code, e.message)
    return problem(400, 'invalid_json', 'The body is not valid JSON')
  }
  const client = clientKey(o.clientIp)
  if (client === 'unknown') return problem(400, 'no_client_address', 'The probe cannot tell who is asking (no client address)')
  // Busy first: a request turned away for that is not charged to anyone's quota.
  const busy = () => problem(503, 'probe_busy', 'The probe is busy; try again in a minute', { 'retry-after': '60' })
  if (o.limits.inFlight.n >= o.limits.inFlight.max) return busy()
  const wait = o.limits.client.take(client)
  if (wait < 0) return busy()
  if (wait) return problem(429, 'rate_limited', `Too many checks; try again in ${wait} seconds`, { 'retry-after': String(wait) })
  o.limits.inFlight.n++
  const counted: string[] = []
  try {
    // Per address connected to, after resolving: many names that point at one address share its budget.
    const gate: AddressGate = (address) => {
      const key = addressKey(address)
      const w = o.limits.address.take(key)
      if (w >= 0) counted.push(key)
      return w < 0 ? 'full' : w > 0 ? 'limited' : 'ok'
    }
    return json(200, await probeReach(input, o.deps, gate))
  } catch (e) {
    // Turned away as busy before any connection: nothing is charged.
    if (e instanceof ProbeBusyError) { o.limits.client.untake(client); for (const k of counted) o.limits.address.untake(k); return busy() }
    throw e
  } finally { o.limits.inFlight.n-- }
}
