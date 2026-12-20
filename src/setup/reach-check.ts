// TES-399 (0.79): "Check from outside" for Server admin › Site address. The server's own round-trip (checkSiteAddress) runs
// from the server, so a cloud firewall in front of an address that sits on the server's own interface stays invisible.
// On request only (a button, an MCP call; never automatically), Separe POSTs { host, token } to a probe somewhere else
// (src/lib/reach-probe.ts: the website's /api/reach, or any Separe server that serves the probe), which
// fetches http://<host>/.well-known/separe-check/<token> over IPv4 and IPv6 and answers per family.
//
// The probe URL is an instance setting (meta key instance.site_address.reach_probe, hard rule 12: not an environment
// variable): https://separe.dev/api/reach/ by default, any URL of the admin's choice, or "" for off. Changing it asks
// a person for the step-up confirmation, like the site address (src/server/routes/site-address.ts).
// TES-888: whether this server answers other servers' checks (POST /v1/reach-probe) is the instance setting
// instance.site_address.serve_probe { enabled } (Server admin › Site address, off by default; serveProbeView).
// The probe learns the host and, by resolving it, the server's address; the token is a check token, valid for 10
// minutes (any number of fetches in that time, like the server's own round-trip).
import type { App } from '../server/context.ts'
import { isIP } from 'node:net'
import { SepareError } from '../lib/errors.ts'
import { nowIso } from '../lib/ids.ts'
import { instanceSettings } from '../store/settings.ts'
import { allowPrivateNetwork, isPrivateAddress, outboundRequest } from '../lib/outbound.ts'
import { REACH_ERRORS, type ReachError } from '../lib/reach-probe.ts'
import { hostOf, issueCheckToken, normalizeSiteAddress, serverIps, CHECK_PATH } from './site-address.ts'

export const REACH_PROBE_KEY = 'instance.site_address.reach_probe'
export const DEFAULT_REACH_PROBE_URL = 'https://separe.dev/api/reach/'
const PROBE_TIMEOUT_MS = 20_000

interface StoredProbe { url: string; updatedAt: string; updatedBy: string | null }
export interface ReachProbeView {
  /** The probe URL in use; "" when Check from outside is off. */
  url: string
  enabled: boolean
  source: 'default' | 'stored'
  defaultUrl: string
  updatedAt: string | null
  updatedBy: string | null
}

const readStored = (app: App): StoredProbe | null => {
  const v = instanceSettings(app.admin.db).get<StoredProbe>(REACH_PROBE_KEY)
  return v && typeof v.url === 'string' ? v : null
}

export function reachProbeView(app: App): ReachProbeView {
  const s = readStored(app)
  const url = s ? s.url : DEFAULT_REACH_PROBE_URL
  return { url, enabled: !!url, source: s ? 'stored' : 'default', defaultUrl: DEFAULT_REACH_PROBE_URL, updatedAt: s?.updatedAt ?? null, updatedBy: s?.updatedBy ?? null }
}

// ------------------------------------------------------------------------------------------------ serving the probe
/** TES-888: does this server answer POST /v1/reach-probe for other servers? (Off by default.) */
export const SERVE_PROBE_KEY = 'instance.site_address.serve_probe'
interface StoredServe { enabled: boolean; updatedAt?: string; updatedBy?: string | null }
export interface ServeProbeView { enabled: boolean; updatedAt: string | null; updatedBy: string | null }
export function serveProbeView(app: App): ServeProbeView {
  const v = instanceSettings(app.admin.db).get<StoredServe>(SERVE_PROBE_KEY)
  return { enabled: v?.enabled === true, updatedAt: v?.updatedAt ?? null, updatedBy: v?.updatedBy ?? null }
}
/** Switch serving the probe; off is not stored (the default). */
export function setServeProbe(app: App, enabled: boolean, by: string | null): { changed: boolean; serveProbe: ServeProbeView } {
  if (serveProbeView(app).enabled === enabled) return { changed: false, serveProbe: serveProbeView(app) }
  instanceSettings(app.admin.db).set(SERVE_PROBE_KEY, enabled ? { enabled: true, updatedAt: nowIso(), updatedBy: by } : null)
  return { changed: true, serveProbe: serveProbeView(app) }
}

const invalidProbe = (why: string) => new SepareError(422, 'invalid_reach_probe', `Not a usable probe URL: ${why}`, {
  hint: `Use an https URL such as ${DEFAULT_REACH_PROBE_URL} (the default), the /v1/reach-probe URL of a Separe server that serves the probe (Server admin › Site address), or "" to turn Check from outside off`,
})

/**
 * "" or "off": off; "default" or null: the default; else an https URL without credentials or a fragment. http only
 * where private networks are allowed (SEPARE_ALLOW_PRIVATE_NETWORK, a loopback site address: local probes in
 * development and tests): elsewhere a plain-text probe would carry the host and the token in the clear.
 */
export function normalizeProbeUrl(app: App, input: unknown): string {
  if (input === '' || input === 'off') return ''
  if (input === null || input === 'default') return DEFAULT_REACH_PROBE_URL
  if (typeof input !== 'string' || input.length > 500) throw invalidProbe('url must be a string of at most 500 characters')
  let u: URL
  try { u = new URL(input.trim()) } catch { throw invalidProbe('not a URL') }
  if (u.protocol === 'http:' && !allowPrivateNetwork(app.config.publicUrl)) throw invalidProbe('only https is possible (http only for local probes, with SEPARE_ALLOW_PRIVATE_NETWORK=1)')
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalidProbe('only https is possible')
  if (u.username || u.password) throw invalidProbe('no user name or password in the URL')
  if (u.hash) throw invalidProbe('no fragment')
  return u.toString()
}

/** Store the probe URL (url: "" turns Check from outside off, "default" or null… see normalizeProbeUrl). */
export function setReachProbe(app: App, input: unknown, by: string | null): { changed: boolean; from: string; to: string; reachProbe: ReachProbeView } {
  const to = normalizeProbeUrl(app, input)
  const from = reachProbeView(app).url
  if (to === from) return { changed: false, from, to, reachProbe: reachProbeView(app) }
  // The default is not stored: a later default (another probe) then applies.
  instanceSettings(app.admin.db).set(REACH_PROBE_KEY, to === DEFAULT_REACH_PROBE_URL ? null : { url: to, updatedAt: nowIso(), updatedBy: by })
  return { changed: true, from, to, reachProbe: reachProbeView(app) }
}

// ------------------------------------------------------------------------------------------------ the check
export interface OutsideFamily {
  family: 4 | 6
  /** true: the token came back; false: it did not; null: not tested (no record of that family). */
  ok: boolean | null
  status: number | null
  tokenMatched: boolean
  error: ReachError | null
  ms: number
  title: string
  hint: string | null
}
export interface OutsideCheck {
  url: string
  host: string
  probe: string
  ok: boolean
  message: string
  results: OutsideFamily[]
  checkedAt: string
}

export interface OutsideDeps { timeoutMs?: number }

const isLocal = (h: string) => h === 'localhost' || h.endsWith('.localhost') || (isIP(h) > 0 && isPrivateAddress(h))

function describe(r: { family: 4 | 6; status: number | null; tokenMatched: boolean; error: ReachError | null }, host: string, ips: string[]): Pick<OutsideFamily, 'ok' | 'title' | 'hint'> {
  const v = `IPv${r.family}`
  const record = r.family === 4 ? 'A' : 'AAAA'
  const mine = ips.filter((i) => isIP(i) === r.family)
  if (r.tokenMatched) return { ok: true, title: `Reaches this server over ${v}`, hint: null }
  switch (r.error) {
    case 'probe_no_ipv6':
      return { ok: null, title: 'Not tested from outside: the probe cannot reach IPv6', hint: 'The probe has no IPv6 connection of its own, so IPv6 was not tested. A probe with IPv6 can test it' }
    case 'rate_limited':
      return { ok: null, title: `Not tested: the probe checked this ${v} address too often`, hint: 'The probe allows 20 checks of one address in 10 minutes. Try again later' }
    case 'no_address':
      // The site address is an IP literal of the other family: there are no DNS records to add (an install without a domain).
      if (isIP(host)) {
        const other = mine[0] ? ` (this server's IPv${r.family} address is ${mine[0]})` : ''
        return { ok: null, title: `${v} not tested: the site address is an IPv${isIP(host)} address`, hint: `To be reachable over ${v} too, use a domain with both an A and an AAAA record${other}` }
      }
      return r.family === 6
        ? { ok: null, title: 'No AAAA record: IPv6 not tested', hint: mine.length ? `This server has the IPv6 address ${mine[0]}. Add an AAAA record for ${host} pointing at it, or leave IPv6 out` : null }
        : { ok: false, title: 'No A record', hint: `Add an A record for ${host} pointing at ${mine[0] ?? "this server's IPv4 address"}` }
    case 'not_public':
      return { ok: false, title: `The ${record} record is not a public address`, hint: `${host} resolves to a private, loopback or reserved ${v} address, which nobody on the internet can reach. Point the ${record} record at ${mine[0] ?? "the server's public address"}` }
    case 'timeout':
      return { ok: false, title: `Port 80 does not answer over ${v}`, hint: `A firewall in front of the server probably drops it. Open TCP ports 80 and 443 in the provider's cloud firewall (security group) as well as on the server (ufw allow 80,443/tcp). The server's own check cannot see a cloud firewall` }
    case 'refused':
      return { ok: false, title: `Port 80 refuses connections over ${v}`, hint: `Nothing accepts connections on port 80 at that address, or a firewall rejects them. Start the proxy (docker compose up -d caddy) and make sure port 80 reaches it${r.family === 6 ? ', also over IPv6' : ''}` }
    case 'unreachable':
      return { ok: false, title: `The ${v} address cannot be reached`, hint: r.family === 6 ? `The probe has no route to the AAAA record of ${host}: the address may be wrong or not routed. Fix the AAAA record, or remove it` : `The probe has no route to the A record of ${host}. Check the A record` }
    case 'redirect_refused':
      return { ok: false, title: 'Port 80 redirects elsewhere', hint: `Port 80 answered HTTP ${r.status ?? '3xx'} with a redirect to another address than https://${host}${CHECK_PATH}…. Let ${CHECK_PATH} through to Separe, or redirect it to the same path over HTTPS` }
    case 'tls':
      return { ok: false, title: 'The redirect to HTTPS failed', hint: `Port 80 redirects to HTTPS, but no TLS connection to port 443 of ${host} came up over ${v}. Check the proxy's certificate and that port 443 is open` }
    case 'too_large':
    case 'bad_response':
      return { ok: false, title: 'Another web server answers', hint: `Port 80 answered${r.status ? ` HTTP ${r.status}` : ''}, but not with this server's token: the ${record} record may point at an old server, or a proxy in front does not pass ${CHECK_PATH} to Separe` }
    case 'dns':
      return { ok: false, title: `The ${record} lookup failed`, hint: `The probe could not resolve ${host} (a DNS server did not answer). Try again in a minute` }
    case 'reset':
    case 'failed':
      return { ok: false, title: 'The check failed', hint: 'The connection broke off before an answer. Try again in a minute' }
    default:
      return { ok: false, title: 'Another web server answers', hint: `Port 80 answered HTTP ${r.status ?? '?'} without this server's token: the ${record} record may point at an old server, or a proxy in front does not pass ${CHECK_PATH} to Separe` }
  }
}

const probeError = (status: number, code: string, message: string, hint: string, details?: Record<string, unknown>) => new SepareError(status, code, message, { hint, ...(details ? { details } : {}) })

/** Only the fields the probe contract has; anything else in its answer is ignored. */
function readAnswer(body: Buffer): { family: 4 | 6; status: number | null; tokenMatched: boolean; error: ReachError | null; ms: number }[] | null {
  let v: unknown
  try { v = JSON.parse(body.toString('utf8')) } catch { return null }
  const list = (v as { results?: unknown })?.results
  if (!Array.isArray(list) || list.length > 2) return null
  const out = []
  for (const r of list as Record<string, unknown>[]) {
    if (!r || (r.family !== 4 && r.family !== 6) || typeof r.tokenMatched !== 'boolean') return null
    const status = Number.isInteger(r.status) && (r.status as number) >= 100 && (r.status as number) <= 599 ? r.status as number : null
    const error = r.error === null || r.error === undefined ? null : (REACH_ERRORS as readonly unknown[]).includes(r.error) ? r.error as ReachError : 'failed'
    const ms = Number.isFinite(r.ms) ? Math.max(0, Math.min(60_000, Math.round(r.ms as number))) : 0
    out.push({ family: r.family as 4 | 6, status, tokenMatched: r.tokenMatched, error, ms })
  }
  return out
}

/** POST the probe once; a 307/308 to the same URL with or without a trailing slash is followed once (the body goes along). */
async function callProbe(app: App, probe: string, body: string, timeoutMs: number) {
  const send = (url: string) => outboundRequest(url, {
    method: 'POST', body, timeoutMs, maxBytes: 4096, maxRedirects: 0, allowPrivate: allowPrivateNetwork(app.config.publicUrl),
    headers: { 'content-type': 'application/json', accept: 'application/json', 'user-agent': 'Separe site address check' },
  })
  let res = await send(probe)
  if ((res.status === 307 || res.status === 308) && res.headers.location) {
    const from = new URL(probe)
    let to: URL | null = null
    try { to = new URL(res.headers.location, from) } catch { /* not followed */ }
    const trim = (p: string) => p.replace(/\/+$/, '')
    if (to && to.origin === from.origin && to.search === from.search && to.pathname !== from.pathname && trim(to.pathname) === trim(from.pathname)) res = await send(to.toString())
  }
  return res
}

/**
 * Ask the probe to fetch this server's check token from outside. `input` defaults to the current site address. Throws
 * 409 reach_probe_off, 422 reach_probe_local (a local or private address), 429 reach_probe_rate_limited and 502
 * reach_probe_unavailable / reach_probe_refused; network problems of the address itself are results, not errors.
 */
export async function checkFromOutside(app: App, input: unknown, deps: OutsideDeps = {}): Promise<OutsideCheck> {
  const url = normalizeSiteAddress(input === undefined || input === null || input === '' ? app.config.publicUrl : input)
  const host = hostOf(url)
  const probe = reachProbeView(app).url
  if (!probe) throw new SepareError(409, 'reach_probe_off', 'Check from outside is off: no probe URL is set', {
    hint: `Set one in Server admin › Site address, or PUT /v1/instance/site-address/reach-probe { "url": "${DEFAULT_REACH_PROBE_URL}" } (MCP call_api)` })
  if (isLocal(host)) throw new SepareError(422, 'reach_probe_local', `${host} is a local or private address: nobody outside can reach it`, {
    hint: 'Check from outside works for a public domain or IP address. Give the server one first (Server admin › Site address)' })
  const token = issueCheckToken(app)
  let res: Awaited<ReturnType<typeof callProbe>>
  try {
    res = await callProbe(app, probe, JSON.stringify({ host: isIP(host) === 6 ? `[${host}]` : host, token }), deps.timeoutMs ?? PROBE_TIMEOUT_MS)
  } catch (e) {
    throw probeError(502, 'reach_probe_unavailable', `The probe at ${new URL(probe).origin} did not answer`, 'Try again later, or set another probe URL in Server admin › Site address', { reason: (e as { code?: string }).code ?? 'network' })
  }
  // Nothing the probe writes reaches people or agents as text: a number, or a plain code, or nothing.
  if (res.status === 429) {
    const n = /^\s*\d{1,9}\s*$/.test(res.headers['retry-after'] ?? '') ? Number(res.headers['retry-after']) : 60
    const wait = Math.min(3600, Math.max(1, n))
    throw probeError(429, 'reach_probe_rate_limited', 'The probe refused: too many checks', `Wait ${wait} seconds and check again`, { retryAfter: wait })
  }
  if (res.status !== 200) {
    let code: string | undefined
    try {
      const raw = JSON.parse(res.body.toString('utf8'))?.error?.code
      if (raw !== undefined && raw !== null) code = typeof raw === 'string' && /^[a-z_]{1,64}$/.test(raw) ? raw : 'probe_error'
    } catch { /* not JSON */ }
    throw probeError(502, 'reach_probe_refused', `The probe at ${new URL(probe).origin} answered HTTP ${res.status}${code ? ` (${code})` : ''}`,
      res.status === 404 ? 'Check the probe URL: a Separe server answers only when it serves the probe (its Server admin › Site address)' : 'Check the probe URL in Server admin › Site address, or try again later', { status: res.status, ...(code ? { code } : {}) })
  }
  const answer = readAnswer(res.body)
  if (!answer) throw probeError(502, 'reach_probe_unavailable', `The probe at ${new URL(probe).origin} gave an answer Separe does not understand`, 'Check the probe URL: it must be a Separe reachability probe (POST { host, token })')
  const ips = serverIps()
  const results: OutsideFamily[] = ([4, 6] as const).map((family) => {
    const r = answer.find((x) => x.family === family) ?? { family, status: null, tokenMatched: false, error: 'failed' as const, ms: 0 }
    return { ...r, ...describe(r, host, ips) }
  })
  // A family without a record (IPv6 without AAAA) is not a failure; every family that has one must pass.
  const ok = results.every((r) => r.ok !== false) && results.some((r) => r.ok === true)
  const passed = results.filter((r) => r.ok === true).map((r) => `IPv${r.family}`)
  return {
    url, host, probe, ok, checkedAt: nowIso(), results,
    message: ok ? `${host} reaches this server from outside (${passed.join(' and ')})` : `${host} does not reach this server from outside over ${results.filter((r) => r.ok === false).map((r) => `IPv${r.family}`).join(' and ')}`,
  }
}
