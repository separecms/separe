// TES-396 (0.42): the site address (the CMS's public URL) as an instance setting, so it can be changed in the Studio,
// over the API, the CLI or MCP without editing files.
//
// - Precedence: SEPARE_PUBLIC_URL in the environment wins (the Studio shows the address as locked); else the stored
//   setting (meta key instance.site_address); else the default (http://localhost:<port>, or the programmatic config).
// - Certificates: Caddy uses on-demand TLS and asks GET /internal/tls/ask?domain=<host> before it requests one. Only the
//   current host, the previous one during the redirect grace period, a host whose change is under way, and the media
//   hosts are approved. The endpoint answers only direct requests from loopback or a private network (Caddy on the
//   Compose network), never a request that came through a proxy.
// - Reachability: a token round-trip. The server stores a check token (valid 10 minutes, any number of GETs), fetches
//   http://<host>/.well-known/separe-check/<token> through DNS, the cloud firewall and the proxy, and expects the token
//   back. Failures name the cause (no DNS, wrong A record, stale AAAA record, Cloudflare proxy, firewall, another server).
// - A change: dry run (what it affects, the checks) → the new host is marked pending (approved for a certificate) →
//   certificate warm-up → switch → the old host answers 301 for the grace period. Stored asset URLs move along unless
//   media are served from SEPARE_MEDIA_URL.
// Several processes may share one database (Postgres): every process re-reads the setting every 10 seconds.
// HTTP: src/server/routes/site-address.ts · MCP: src/mcp/tools/site-address.ts · CLI: src/cli/site-address.ts
// Guide: docs/self-hosting/site-address.md
import { lookup, resolve4, resolve6 } from 'node:dns/promises'
import { env as vars, processEnvironment, type Environment } from '../config.ts'
import { isIP } from 'node:net'
import { sleep } from '../lib/sleep.ts'
import { request as httpRequest, type IncomingMessage } from 'node:http'
import { request as httpsRequest } from 'node:https'
import { connect as tlsConnect, type PeerCertificate } from 'node:tls'
import type { App } from '../server/context.ts'
import type { SessionOrigin } from '../store/sqlite/admin-store.ts'
import { SepareError } from '../lib/errors.ts'
import { nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { mediaOnlyHosts } from '../config.ts'
import { instanceSettings, settingFromRows } from '../store/settings.ts'
import { rewriteAssetUrls } from '../media/rewrite-urls.ts'
import { applyBaseDomain, approvedProjectHost } from './project-hosts.ts' // TES-417 (functions only: the import cycle is safe)
import { notInTrash } from '../store/live-projects.ts' // TES-925: nothing runs for a project in the trash

export const META_KEY = 'instance.site_address'
const CHECKS_KEY = 'instance.site_address.checks'
export const CHECK_PATH = '/.well-known/separe-check/'
export const ASK_PATH = '/internal/tls/ask'
export const DEFAULT_GRACE_DAYS = 30
const CHECK_TTL_MS = 10 * 60_000

export interface StoredSiteAddress {
  url: string
  /** The address before the last change: answered with a 301 to `url` until `until`. */
  previous: { url: string; until: string } | null
  /** A change under way: the host is approved for a certificate (warm-up) before the switch. */
  pending: { url: string; since: string } | null
  updatedAt: string
  updatedBy: string | null
}

export type SiteAddressSource = 'env' | 'stored' | 'default'

// ------------------------------------------------------------------------------------------------ storage
type Db = App['admin']['db']
// Read from the database each time: check tokens and handoff tickets are written by one process and read by another a moment later.
const get = (db: Db, key: string): string | undefined => instanceSettings(db).raw(key, { fresh: true })
const put = (db: Db, key: string, value: unknown) => instanceSettings(db).set(key, value)

/** The stored site address (cached by the settings store until `meta` changes: the redirect check reads it on every request). */
export function readSiteAddress(db: Db): StoredSiteAddress | null {
  const v = instanceSettings(db).get<StoredSiteAddress>(META_KEY)
  return typeof v?.url === 'string' ? { url: v.url, previous: v.previous ?? null, pending: v.pending ?? null, updatedAt: v.updatedAt ?? '', updatedBy: v.updatedBy ?? null } : null
}
/** The stored address through a function that only runs SQL (the doctor and the CLI, without an App). */
export const siteAddressFromRows = (all: (sql: string, params?: unknown[]) => Record<string, unknown>[]): string | undefined => settingFromRows<{ url?: string }>(all, META_KEY)?.url
export function writeSiteAddress(db: Db, s: StoredSiteAddress | null) { put(db, META_KEY, s) }

/** SEPARE_PUBLIC_URL when it is set: the address is then locked (the environment wins). */
export const envSiteAddress = (env: Environment = processEnvironment()): string | undefined => vars.raw('SEPARE_PUBLIC_URL', env)?.replace(/\/+$/, '') || undefined

// ------------------------------------------------------------------------------------------------ the address itself
const invalid = (input: string, why: string) => new SepareError(422, 'invalid_site_address', `"${input}" is not a usable site address: ${why}`, {
  hint: 'Use a domain such as cms.example.com (https is added), a full origin such as https://cms.example.com, or an IP address',
})

/** Accepts "cms.example.com", "https://cms.example.com/", "203.0.113.7", "[2001:db8::1]" or an origin with a port; returns the origin. */
export function normalizeSiteAddress(input: unknown): string {
  if (typeof input !== 'string' || !input.trim()) throw new SepareError(422, 'invalid_site_address', 'url must be a non-empty string', { hint: 'For example { "url": "https://cms.example.com" }' })
  let s = input.trim()
  if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(s)) {
    const bare = s.replace(/\/+$/, '')
    s = `${isIP(bare) === 6 ? `[${bare}]` : bare}`
    s = `${/^(localhost|127\.|\[::1\])/i.test(s) ? 'http' : 'https'}://${s}`
  }
  let u: URL
  try { u = new URL(s) } catch { throw invalid(input, 'not a URL') }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') throw invalid(input, 'only http and https are possible')
  if (u.username || u.password) throw invalid(input, 'no user name or password in the address')
  if ((u.pathname !== '/' && u.pathname !== '') || u.search || u.hash) throw invalid(input, 'an origin only (no path, query or fragment): Separe serves the Studio at /admin/ and the API at /v1 of it')
  const host = u.hostname.replace(/^\[|\]$/g, '')
  if (!host) throw invalid(input, 'no host name')
  if (!isIP(host) && host !== 'localhost' && !/^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9-]{2,63}$/i.test(host)) throw invalid(input, 'not a valid host name')
  return u.origin
}

/** The host part a Host header or SNI carries (lower case, IPv6 without brackets, no port). */
export const hostOf = (url: string): string => { try { return new URL(url).hostname.toLowerCase().replace(/^\[|\]$/g, '') } catch { return '' } }
/** host[:port] as browsers send it in the Host header (default ports dropped by URL). */
const hostPortOf = (url: string): string => { try { return new URL(url).host.toLowerCase() } catch { return '' } }
const isLocalHost = (h: string) => h === 'localhost' || h.endsWith('.localhost') || /^127\./.test(h) || h === '::1'
/** Caddy asked at least once in this process: certificates come on demand. */
const lastAsk = new WeakMap<App, number>()
/** Caddy runs in front (the Compose profile tls, from .env) or has asked for a certificate. */
const caddyManaged = (app: App, env: Environment = processEnvironment()) => vars.list('COMPOSE_PROFILES', env).includes('tls') || lastAsk.has(app)
const isPrivateIp = (ip: string) => /^(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.|169\.254\.|::1$|f[cd][0-9a-f]{2}:|fe80:|::ffff:(10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|127\.))/i.test(ip)

// ------------------------------------------------------------------------------------------------ state of the instance
export interface SiteAddressView {
  url: string
  host: string
  source: SiteAddressSource
  locked: boolean
  lockHint: string | null
  previous: { url: string; until: string; redirecting: boolean } | null
  pending: { url: string; since: string } | null
  mediaUrl: string | null
  mediaHosts: string[]
  /** The server's own addresses as the installer found them (SEPARE_SERVER_IPS). */
  serverIps: string[]
  /** Caddy in front (Compose profile tls): certificates for a new address come on demand; staging = Let's Encrypt staging. */
  tls: { onDemand: boolean; staging: boolean }
  updatedAt: string | null
  updatedBy: string | null
}

const ipList = (name: 'SEPARE_SERVER_IPS' | 'SEPARE_IP_CERTIFICATE', env: Environment): string[] => vars.list(name, env).map((s) => s.replace(/^\[|\]$/g, '').trim()).filter((s) => isIP(s) > 0)
export const serverIps = (env: Environment = processEnvironment()): string[] => ipList('SEPARE_SERVER_IPS', env)
const staging = (env: Environment = processEnvironment()) => /staging/i.test(vars.raw('SEPARE_ACME_CA', env) ?? '')

export function siteAddressView(app: App): SiteAddressView {
  const stored = readSiteAddress(app.admin.db)
  const env = envSiteAddress()
  const source: SiteAddressSource = env ? 'env' : stored ? 'stored' : 'default'
  const url = app.config.publicUrl
  const prev = stored?.previous ?? null
  return {
    url, host: hostOf(url), source, locked: source === 'env',
    lockHint: env
      ? `SEPARE_PUBLIC_URL is set in the server's environment (.env) and wins over the setting. To change the address here, remove SEPARE_PUBLIC_URL from .env and restart (the current value is kept as the setting)`
      : null,
    previous: prev ? { ...prev, redirecting: Date.parse(prev.until) > Date.now() } : null,
    pending: stored?.pending ?? null,
    mediaUrl: app.config.mediaUrl ?? null,
    mediaHosts: mediaOnlyHosts(app.config),
    serverIps: serverIps(),
    tls: { onDemand: caddyManaged(app), staging: staging() },
    updatedAt: stored?.updatedAt ?? null,
    updatedBy: stored?.updatedBy ?? null,
  }
}

/**
 * At start (and every 10 s, src/main.ts): the environment wins; else the stored address replaces the configured one.
 * On the first start with SEPARE_PUBLIC_URL set (and not local), that value is stored too, so removing it from .env later
 * keeps the address and unlocks it.
 */
export function applySiteAddress(app: App, opts: { seed?: boolean } = {}): boolean {
  const db = app.admin.db
  let stored = readSiteAddress(db)
  const env = envSiteAddress()
  if (opts.seed && env && !stored && !isLocalHost(hostOf(env))) {
    try { stored = { url: normalizeSiteAddress(env), previous: null, pending: null, updatedAt: nowIso(), updatedBy: null }; writeSiteAddress(db, stored) } catch { /* an invalid env value: doctor reports it */ }
  }
  // The environment wins: loadConfig() already used it (or a programmatic override, which tests pass).
  const next = env ? undefined : stored?.url
  if (!next || next === app.config.publicUrl) return false
  app.config.publicUrl = next
  if (app.identity) app.identity.publicUrl = next
  return true
}

/** Re-reads the setting every `ms` (several processes may share the database). Returns the stop function. */
export function startSiteAddressSync(app: App, ms = 10_000): () => void {
  return app.jobs.every('site-address-sync', { intervalMs: ms, run: () => { try { applySiteAddress(app); applyBaseDomain(app) } catch { /* database busy: next round */ } } })
}

/** Hosts Caddy may get a certificate for (read from the database on every call, so the CLI and other processes count). */
export function approvedHosts(app: App, now = Date.now()): Set<string> {
  const out = new Set<string>()
  const add = (u: string | null | undefined) => { if (u) { const h = hostOf(u); if (h) out.add(h) } }
  add(app.config.publicUrl)
  const s = readSiteAddress(app.admin.db)
  const env = envSiteAddress()
  add(env ?? s?.url)
  if (s?.previous && Date.parse(s.previous.until) > now) add(s.previous.url)
  if (s?.pending && now - Date.parse(s.pending.since) < 30 * 60_000) add(s.pending.url)
  if (app.config.mediaUrl) add(app.config.mediaUrl)
  // The server's own addresses: a client without SNI gets the IP certificate through default_sni, and Caddy's on-demand
  // policy still asks for that name before it serves the stored certificate.
  for (const ip of [...serverIps(), ...ipList('SEPARE_IP_CERTIFICATE', processEnvironment())]) out.add(ip.toLowerCase())
  for (const h of app.config.mediaHosts ?? []) out.add(h.toLowerCase())
  return out
}

/**
 * GET /internal/tls/ask?domain=<host>: 200 when Caddy may get a certificate for the host, else 404. Only for direct
 * requests from loopback or a private network without proxy headers (`peer` undefined: in-process, tests).
 */
export function askAnswer(app: App, domain: string | undefined, req: { peer: string | undefined; forwarded: boolean }): boolean | null {
  if (req.forwarded) return null
  if (req.peer !== undefined && !isPrivateIp(req.peer)) return null
  lastAsk.set(app, Date.now())
  const name = (domain ?? '').trim().toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '')
  // TES-417: project hosts, <existing projectId>.<base> only (never arbitrary labels: Let's Encrypt limits).
  return !!name && (approvedHosts(app).has(name) || approvedProjectHost(app, name))
}

/** The redirect target for a request to the previous address during the grace period, else null. */
export function previousRedirect(app: App, hostHeader: string | undefined, pathAndQuery: string, now = Date.now()): string | null {
  if (!hostHeader) return null
  const s = readSiteAddress(app.admin.db)
  if (!s?.previous || Date.parse(s.previous.until) <= now) return null
  const h = hostHeader.toLowerCase()
  const prev = hostPortOf(s.previous.url)
  if (h !== prev || hostPortOf(app.config.publicUrl) === prev) return null
  return `${app.config.publicUrl}${pathAndQuery}`
}


// ------------------------------------------------------------------------------------------------ check tokens
interface CheckToken { token: string; expires: number }
function readChecks(db: Db): CheckToken[] {
  try { return (JSON.parse(get(db, CHECKS_KEY) ?? '[]') as CheckToken[]).filter((t) => t.expires > Date.now()) } catch { return [] }
}
function newCheckToken(db: Db): string {
  const token = randomSecret(18).replace(/[^A-Za-z0-9]/g, '').slice(0, 24) || randomSecret(18)
  put(db, CHECKS_KEY, [...readChecks(db).slice(-20), { token, expires: Date.now() + CHECK_TTL_MS }])
  return token
}
/** TES-399: a check token (10 minutes) for a round-trip run by someone else (Check from outside: src/setup/reach-check.ts). */
export const issueCheckToken = (app: App): string => newCheckToken(app.admin.db)
/** GET /.well-known/separe-check/<token>: the token itself while it is valid (any host), else nothing. */
export function checkTokenValid(app: App, token: string): boolean {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(token)) return false
  return readChecks(app.admin.db).some((t) => t.token === token)
}

// ------------------------------------------------------------------------------------------------ reachability
export type CheckCause = 'no_dns' | 'wrong_a' | 'stale_aaaa' | 'cloudflare' | 'firewall' | 'refused' | 'other_server' | 'unreachable'

interface Attempt {
  family: 4 | 6; address: string | null; ok: boolean; status?: number; ms: number; error?: string; code?: string; cloudflare?: boolean; tested: boolean
  /** TES-440: port 80 answered with a redirect to https://<same host>/<check path>, followed once. */
  redirect?: { to: string; status?: number; ok: boolean; trusted?: boolean; error?: string }
}
export interface SiteAddressCheck {
  url: string
  host: string
  ok: boolean
  cause: CheckCause | null
  message: string
  hint: string | null
  dns: { a: string[]; aaaa: string[]; serverIps: string[]; matches: boolean | null; skipped?: string }
  roundTrip: { url: string; attempts: Attempt[] }
  /**
   * TES-440: port 80 redirects to HTTPS and the token came back over HTTPS: a proxy in front (Traefik in Coolify or
   * Dokploy, a load balancer) holds the certificate, so Separe's own certificate step does not apply.
   */
  tlsByProxy: boolean
  warnings: string[]
}

export interface CheckDeps {
  resolve4?: (h: string) => Promise<string[]>
  resolve6?: (h: string) => Promise<string[]>
  /** One GET of `url` (http, or https after a redirect) over IPv4 or IPv6; the default uses node:http and node:https. */
  get?: (url: string, family: 4 | 6) => Promise<{ status: number; body: string; headers: Record<string, string | string[] | undefined>; address: string | null; trusted?: boolean }>
  timeoutMs?: number
}

function httpGet(url: string, family: 4 | 6, timeoutMs: number): Promise<{ status: number; body: string; headers: IncomingMessage['headers']; address: string | null; trusted?: boolean }> {
  const https = url.startsWith('https:')
  const request = https ? httpsRequest : httpRequest
  return new Promise((resolve, reject) => {
    // HTTPS (TES-440, after a redirect from port 80): the certificate is not required to be valid yet; `trusted` says.
    const req = request(url, { method: 'GET', family, timeout: timeoutMs, ...(https ? { rejectUnauthorized: false } : {}), headers: { 'user-agent': 'Separe site address check', accept: 'text/plain' } }, (res) => {
      let body = ''
      res.setEncoding('utf8')
      res.on('data', (c: string) => { if (body.length < 2000) body += c })
      const trusted = https ? (res.socket as { authorized?: boolean } | null)?.authorized === true : undefined
      res.on('end', () => resolve({ status: res.statusCode ?? 0, body, headers: res.headers, address: res.socket?.remoteAddress ?? null, ...(https ? { trusted } : {}) }))
      res.on('error', reject)
    })
    req.on('timeout', () => { const e = new Error(`no answer within ${Math.round(timeoutMs / 1000)} s`) as Error & { code: string }; e.code = 'ETIMEDOUT'; req.destroy(e) })
    req.on('error', reject)
    req.end()
  })
}

const HINTS: Record<CheckCause, (c: { host: string; ips: string[]; a: string[]; aaaa: string[]; status?: number }) => string> = {
  no_dns: (c) => `Add an A record for ${c.host} pointing at ${c.ips.find((i) => isIP(i) === 4) ?? "this server's IP address"}, wait a few minutes, and check again`,
  wrong_a: (c) => `Change the A record of ${c.host} from ${c.a.join(', ')} to ${c.ips.filter((i) => isIP(i) === 4).join(', ') || "this server's IP address"}, wait a few minutes, and check again`,
  stale_aaaa: (c) => `Let's Encrypt tries IPv6 first: remove the AAAA record of ${c.host} (${c.aaaa.join(', ')}) or point it at ${c.ips.find((i) => isIP(i) === 6) ?? "this server's IPv6 address"}`,
  cloudflare: (c) => `${c.host} is behind the Cloudflare proxy (orange cloud). Set the record to "DNS only" until the certificate is issued; afterwards the proxy works with SSL/TLS mode "Full (strict)"`,
  firewall: (c) => `Port 80 of ${c.host} did not answer. Open ports 80 and 443 (TCP) in the provider's cloud firewall and in the server's firewall (ufw allow 80,443/tcp)`,
  refused: (c) => `Nothing accepts connections on port 80 of ${c.host}. Start the proxy (docker compose up -d caddy), or make sure port 80 reaches it`,
  other_server: (c) => `Another web server answered on ${c.host} (HTTP ${c.status ?? '?'}). The record may still point at an old server, or a proxy in front does not pass ${CHECK_PATH} to Separe`,
  unreachable: (c) => `${c.host} cannot be reached from this server. Check the A record and the network`,
}
const MESSAGES: Record<CheckCause, (host: string) => string> = {
  no_dns: (h) => `${h} has no A or AAAA record yet`,
  wrong_a: (h) => `${h} points at another server`,
  stale_aaaa: (h) => `${h} has an AAAA (IPv6) record that does not reach this server`,
  cloudflare: (h) => `${h} is behind the Cloudflare proxy`,
  firewall: (h) => `Port 80 of ${h} does not answer: a firewall is probably blocking it`,
  refused: (h) => `Nothing listens on port 80 of ${h}`,
  other_server: (h) => `Another web server answers on ${h}`,
  unreachable: (h) => `${h} cannot be reached from this server`,
}

/** DNS, then the token round-trip over IPv4 and IPv6. Never throws for network problems: `ok` and `cause` say what failed. */
export async function checkSiteAddress(app: App, input: string, deps: CheckDeps = {}): Promise<SiteAddressCheck> {
  const url = normalizeSiteAddress(input)
  const u = new URL(url)
  const host = hostOf(url)
  const timeoutMs = deps.timeoutMs ?? 8000
  const r4 = deps.resolve4 ?? resolve4, r6 = deps.resolve6 ?? resolve6
  const warnings: string[] = []
  const ips = new Set(serverIps())
  // The current address points at this server too (unless it is local): its addresses count as ours.
  const cur = hostOf(app.config.publicUrl)
  if (cur && !isLocalHost(cur) && cur !== host) {
    if (isIP(cur)) ips.add(cur)
    else for (const ip of [...await r4(cur).catch(() => []), ...await r6(cur).catch(() => [])]) ips.add(ip)
  }
  const known = [...ips]
  const literal = isIP(host)
  let a: string[] = [], aaaa: string[] = []
  let skipped: string | undefined
  if (literal) { (literal === 4 ? a : aaaa).push(host); skipped = 'an IP address needs no DNS' }
  else if (isLocalHost(host)) { a = await lookup(host, { all: true }).then((l) => l.filter((x) => x.family === 4).map((x) => x.address)).catch(() => ['127.0.0.1']); skipped = 'a local name' }
  else { a = await r4(host).catch(() => []); aaaa = await r6(host).catch(() => []) }
  const known4 = known.filter((i) => isIP(i) === 4), known6 = known.filter((i) => isIP(i) === 6)
  const matches = skipped ? null : known.length ? a.some((x) => ips.has(x)) || aaaa.some((x) => ips.has(x)) : null

  // The round-trip: http on port 80 (where the ACME HTTP challenge arrives), or the address's own port for http:// URLs.
  const token = newCheckToken(app.admin.db)
  const base = u.protocol === 'http:' ? u.origin : `http://${u.hostname}${u.port && u.port !== '443' ? `:${u.port}` : ''}`
  const checkUrl = `${base}${CHECK_PATH}${token}`
  const get = deps.get ?? ((url2: string, family: 4 | 6) => httpGet(url2, family, timeoutMs))
  const attempts: Attempt[] = []
  // TES-440: a proxy in front (Traefik in Coolify and Dokploy) may answer port 80 with a redirect to HTTPS. One redirect
  // is followed, only to https://<the same host>/.well-known/separe-check/<the same token> on port 443 (or the address's
  // own https port): nothing else is fetched.
  const httpsTwin = (location: unknown): string | null => {
    if (typeof location !== 'string' || !location) return null
    let t: URL
    try { t = new URL(location, checkUrl) } catch { return null }
    const ports = ['', '443', ...(u.protocol === 'https:' && u.port ? [u.port] : [])]
    if (t.protocol !== 'https:' || t.hostname.toLowerCase() !== u.hostname.toLowerCase() || !ports.includes(t.port) || t.pathname !== `${CHECK_PATH}${token}` || t.username || t.password) return null
    return `${t.origin}${t.pathname}`
  }
  const attempt = async (family: 4 | 6) => {
    const t0 = performance.now()
    try {
      const r = await get(checkUrl, family)
      const cf = !!r.headers['cf-ray'] || /cloudflare/i.test(String(r.headers.server ?? ''))
      let ok = r.status === 200 && r.body.trim() === token
      let redirect: Attempt['redirect']
      const to = !ok && !cf && [301, 302, 303, 307, 308].includes(r.status) ? httpsTwin(r.headers.location) : null
      if (to) {
        try {
          const r2 = await get(to, family)
          ok = r2.status === 200 && r2.body.trim() === token
          redirect = { to: to.replace(token, '<token>'), status: r2.status, ok, ...(r2.trusted !== undefined ? { trusted: r2.trusted } : {}) }
        } catch (e) { redirect = { to: to.replace(token, '<token>'), ok: false, error: (e as Error).message } }
      }
      attempts.push({ family, address: r.address, ok, status: r.status, ms: Math.round(performance.now() - t0), cloudflare: cf || undefined, tested: true, ...(redirect ? { redirect } : {}) })
    } catch (e) {
      const code = String((e as { code?: string }).code ?? '')
      // No IPv6 route from here (a Docker network without IPv6): the AAAA record is not tested, not failed.
      const untestable = family === 6 && /^(ENETUNREACH|EADDRNOTAVAIL|EAFNOSUPPORT|EHOSTUNREACH)$/.test(code)
      attempts.push({ family, address: null, ok: false, ms: Math.round(performance.now() - t0), error: (e as Error).message, code, tested: !untestable })
    }
  }
  if (a.length || literal === 4 || (!literal && !aaaa.length)) await attempt(4)
  if (aaaa.length) await attempt(6)

  const v4 = attempts.find((x) => x.family === 4), v6 = attempts.find((x) => x.family === 6)
  let cause: CheckCause | null = null
  let status: number | undefined
  const failed = (x: Attempt | undefined) => !!x && x.tested && !x.ok
  if (!skipped && !a.length && !aaaa.length) cause = 'no_dns'
  else if ([v4, v6].some((x) => x?.cloudflare && !x.ok)) cause = 'cloudflare'
  else if (failed(v4)) {
    status = v4!.status
    if (matches === false && !known4.some((i) => a.includes(i))) cause = 'wrong_a'
    else if (v4!.status !== undefined) cause = 'other_server'
    else cause = v4!.code === 'ETIMEDOUT' ? 'firewall' : v4!.code === 'ECONNREFUSED' ? 'refused' : v4!.code === 'ENOTFOUND' ? 'no_dns' : 'unreachable'
  } else if (aaaa.length && (failed(v6) || (known6.length && !aaaa.some((x) => known6.includes(x))) || (!known6.length && v6 && !v6.tested && v4?.ok && literal !== 6 && serverIps().length > 0))) {
    cause = 'stale_aaaa'
  }
  if (!cause && v4?.ok && [v4, v6].some((x) => x?.cloudflare)) warnings.push(`${host} is behind the Cloudflare proxy: the check passed, but certificates need SSL/TLS mode "Full (strict)" and no "Always Use HTTPS" on the challenge path`)
  if (!cause && v6 && !v6.tested) warnings.push(`${host} has an AAAA record that could not be tested from here (no IPv6 route); make sure it is this server's IPv6 address`)
  if (!cause && known.length && matches === false) warnings.push(`${host} resolves to ${[...a, ...aaaa].join(', ')}, not to the addresses this server knows (${known.join(', ')}), but the round-trip reached it (a proxy or NAT in front?)`)
  // TES-440: the token came back over HTTPS after a redirect: a proxy in front holds the certificate.
  const tlsByProxy = !cause && attempts.some((x) => x.ok && x.redirect?.ok)
  if (tlsByProxy) {
    warnings.push(`Port 80 of ${host} redirects to HTTPS and the token came back over HTTPS: a proxy in front (such as Traefik in Coolify or Dokploy) holds the certificate. Change the address with "Skip the certificate" (skipCertificate): Separe's own certificate step does not apply`)
    if (attempts.some((x) => x.redirect?.ok && x.redirect.trusted === false)) warnings.push(`The certificate the proxy serves for ${host} is not trusted (yet): browsers will warn until the proxy has a valid one`)
    if (!vars.isSet('SEPARE_TRUSTED_PROXIES')) warnings.push('Set SEPARE_TRUSTED_PROXIES (private for a proxy on the Docker network, as in Coolify and Dokploy) so Separe sees the visitors\' addresses and the HTTPS scheme, not the proxy\'s')
  }
  const hintArgs = { host, ips: known, a, aaaa, status }
  const failedRedirect = cause === 'other_server' ? v4?.redirect ?? v6?.redirect : undefined
  return {
    url, host, ok: !cause, cause,
    message: cause ? MESSAGES[cause](host) : `${host} reaches this server (token round-trip over ${attempts.filter((x) => x.ok).map((x) => `IPv${x.family}${x.redirect?.ok ? ' via HTTPS' : ''}`).join(' and ')})`,
    hint: cause ? `${HINTS[cause](hintArgs)}${failedRedirect ? `. Port 80 redirects to ${failedRedirect.to}, which answered ${failedRedirect.status ? `HTTP ${failedRedirect.status}` : failedRedirect.error ?? 'nothing'} without the token: the proxy there does not pass ${CHECK_PATH} to Separe` : ''}` : null,
    dns: { a, aaaa, serverIps: known, matches, ...(skipped ? { skipped } : {}) },
    roundTrip: { url: checkUrl.replace(token, '<token>'), attempts },
    tlsByProxy,
    warnings,
  }
}

// ------------------------------------------------------------------------------------------------ certificate warm-up
export interface CertificateResult { ok: boolean; trusted: boolean; staging: boolean; issuer: string | null; validTo: string | null; names: string[]; ms: number; error?: string }

/** One TLS handshake with the host (SNI = the name; none for an IP). Resolves the peer certificate; never throws. */
export function probeCertificate(host: string, port = 443, timeoutMs = 15_000): Promise<CertificateResult> {
  const t0 = performance.now()
  return new Promise((resolve) => {
    const done = (r: Omit<CertificateResult, 'ms'>) => resolve({ ...r, ms: Math.round(performance.now() - t0) })
    const sock = tlsConnect({ host, port, servername: isIP(host) ? undefined : host, rejectUnauthorized: false, timeout: timeoutMs, ALPNProtocols: ['http/1.1'] }, () => {
      const cert = sock.getPeerCertificate() as PeerCertificate
      const names = String(cert?.subjectaltname ?? '').split(/,\s*/).map((s) => s.replace(/^(DNS|IP Address):/, '').toLowerCase()).filter(Boolean)
      const issuer = cert?.issuer ? [cert.issuer.O, cert.issuer.CN].filter(Boolean).join(' ') : null
      const isStaging = /staging/i.test(issuer ?? '')
      const covers = names.includes(host.toLowerCase()) || names.some((n) => n.startsWith('*.') && host.toLowerCase().endsWith(n.slice(1)))
      const trusted = sock.authorized && covers
      sock.end()
      done({ ok: covers && (trusted || (isStaging && staging())), trusted, staging: isStaging, issuer, validTo: cert?.valid_to ? new Date(cert.valid_to).toISOString() : null, names,
        ...(covers ? {} : { error: `the certificate is for ${names.join(', ') || 'another name'}` }), ...(!covers || trusted || isStaging ? {} : { error: String(sock.authorizationError ?? 'not trusted') }) })
    })
    sock.on('timeout', () => { sock.destroy(); done({ ok: false, trusted: false, staging: false, issuer: null, validTo: null, names: [], error: 'no TLS answer in time' }) })
    sock.on('error', (e) => done({ ok: false, trusted: false, staging: false, issuer: null, validTo: null, names: [], error: e.message }))
  })
}

/** Handshakes until the host serves a valid certificate (Caddy gets it on demand at the first one) or the time is up. */
export async function warmUpCertificate(host: string, opts: { timeoutMs?: number; port?: number; probe?: typeof probeCertificate } = {}): Promise<CertificateResult> {
  const until = Date.now() + (opts.timeoutMs ?? 90_000)
  const probe = opts.probe ?? probeCertificate
  let last: CertificateResult
  do {
    last = await probe(host, opts.port ?? 443)
    if (last.ok || Date.now() + 3000 >= until) return last
    await sleep(3000)
  } while (Date.now() < until)
  return last
}

// ------------------------------------------------------------------------------------------------ what a change affects
export interface Affect { id: string; title: string; impact: string; count?: number; items?: string[] }

export function changeAffects(app: App, from: string, to: string, graceDays: number): Affect[] {
  const db = app.admin.db
  const now = nowIso()
  const one = (sql: string, ...args: unknown[]) => Number((db.prepare(sql).get(...(args as never[])) as Record<string, unknown> | undefined)?.n ?? 0)
  const fromOrigin = new URL(from).origin
  const grace = graceDays > 0 ? `for ${graceDays} day${graceDays === 1 ? '' : 's'}` : 'not at all (grace period 0)'
  const sessions = one('SELECT COUNT(*) AS n FROM sessions WHERE expires_at > ?', now)
  const grants = one(`SELECT COUNT(*) AS n FROM oauth_grants WHERE resource LIKE ? AND ${notInTrash()}`, `${fromOrigin}/%`)
  const cors = (db.prepare('SELECT p.name AS project, c.origin FROM cors_origins c JOIN projects p ON p.id = c.project_id WHERE p.deleted_at IS NULL AND c.origin = ?').all(fromOrigin) as { project: string; origin: string }[]).map((r) => `${r.project}: ${r.origin}`)
  const hooks = (db.prepare("SELECT p.name AS project, w.name, w.url FROM webhooks w JOIN projects p ON p.id = w.project_id WHERE p.deleted_at IS NULL AND w.url LIKE ?").all(`${fromOrigin}%`) as { project: string; name: string; url: string }[]).map((r) => `${r.project}: ${r.name} (${r.url})`)
  const settings = app.admin.listProjects().filter((p) => JSON.stringify(p.settings ?? {}).includes(fromOrigin)).map((p) => p.name)
  let assets = 0
  const viaMedia = !!app.config.mediaUrl
  if (!viaMedia) {
    for (const p of app.admin.listProjects()) {
      if (p.archivedAt) continue
      try { assets += rewriteAssetUrlsPreview(app, p, to) } catch { /* an unreadable project: counted as 0 */ }
    }
  }
  return [
    { id: 'sessions', title: 'Studio sign-ins', impact: 'Browser sessions belong to an address: everyone signs in again on the new address. The person who makes the change from the Studio gets a one-time link that keeps them signed in (10 minutes).', count: sessions },
    { id: 'oauth', title: 'Agents connected with OAuth', impact: `OAuth tokens (MCP clients, separe login) are bound to ${fromOrigin}/mcp and ${fromOrigin}/v1: those agents connect again. Personal agent tokens and API tokens keep working.`, count: grants },
    { id: 'mcp', title: 'MCP endpoint', impact: `The MCP URL becomes ${to}/mcp. Update the agents' configuration (separe agents mcp does it).` },
    { id: 'emails', title: 'Links in emails', impact: `New emails link to ${to}. Links already sent (invitations, password resets) keep working through the redirect ${grace}.` },
    { id: 'websites', title: 'Websites and apps', impact: `Point SEPARE_URL (the API address) of your websites at ${to}. Requests to the old address are redirected ${grace}.` },
    { id: 'cors', title: 'CORS origins', impact: cors.length ? 'These allowed origins name the old address; replace them in the project settings.' : 'No allowed origin names the old address.', count: cors.length, items: cors },
    { id: 'webhooks', title: 'Webhooks', impact: hooks.length ? 'These webhooks call the old address; change their URLs.' : 'No webhook calls the old address.', count: hooks.length, items: hooks },
    { id: 'preview', title: 'Preview and project settings', impact: settings.length ? 'The settings of these projects mention the old address (preview URLs, links); review them.' : 'No project setting mentions the old address.', count: settings.length, items: settings },
    { id: 'assets', title: 'Stored media URLs', impact: viaMedia ? `Media are served from SEPARE_MEDIA_URL (${app.config.mediaUrl}): their URLs do not change.` : 'Asset documents keep an absolute URL; the change rewrites them to the new address.', count: assets },
    { id: 'twoFactor', title: 'Two-factor apps', impact: 'Authenticator entries keep working; their label still shows the old address.' },
  ]
}

/** How many asset URLs of a project would change if the media base were `to` (a dry run against a temporary base). */
function rewriteAssetUrlsPreview(app: App, project: Parameters<typeof rewriteAssetUrls>[1], to: string): number {
  const before = app.config.publicUrl
  app.config.publicUrl = to
  try { return rewriteAssetUrls(app, project, { dryRun: true }).changed } finally { app.config.publicUrl = before }
}

// ------------------------------------------------------------------------------------------------ the change
export interface ChangeOptions {
  dryRun?: boolean
  graceDays?: number
  /** Skip the DNS check and the round-trip (a proxy that cannot pass the check path; an address only you can reach). */
  skipChecks?: boolean
  /** Skip the certificate warm-up (TLS ends at your own proxy, which has a certificate already). */
  skipCertificate?: boolean
  by?: string | null
  deps?: CheckDeps & { probe?: typeof probeCertificate; warmupTimeoutMs?: number }
}

export interface ChangeResult {
  dryRun: boolean
  changed: boolean
  from: string
  to: string
  graceDays: number
  previous: { url: string; until: string } | null
  affects: Affect[]
  checks: SiteAddressCheck | null
  certificate: CertificateResult | null
  assets: { rewritten: number } | null
}

const locked = () => new SepareError(409, 'site_address_locked', 'The site address is set by SEPARE_PUBLIC_URL in the server\'s environment', {
  hint: 'Remove SEPARE_PUBLIC_URL from .env and restart the server (its value is kept as the setting); then change the address here',
})

export async function changeSiteAddress(app: App, input: unknown, o: ChangeOptions = {}): Promise<ChangeResult> {
  if (envSiteAddress()) throw locked()
  const to = normalizeSiteAddress(input)
  const graceDays = o.graceDays ?? DEFAULT_GRACE_DAYS
  if (!Number.isInteger(graceDays) || graceDays < 0 || graceDays > 365) throw new SepareError(422, 'invalid_site_address', 'graceDays must be a whole number from 0 to 365', { hint: 'How long the old address redirects to the new one; the default is 30' })
  const from = app.config.publicUrl
  const base: Omit<ChangeResult, 'affects' | 'checks'> = { dryRun: !!o.dryRun, changed: false, from, to, graceDays, previous: null, certificate: null, assets: null }
  if (to === from) return { ...base, affects: [], checks: null }
  const affects = changeAffects(app, from, to, graceDays)
  const checks = o.skipChecks ? null : await checkSiteAddress(app, to, o.deps)
  if (o.dryRun) return { ...base, affects, checks }
  if (checks && !checks.ok) {
    throw new SepareError(422, 'site_address_unreachable', `${checks.message}; the address was not changed`, { details: { cause: checks.cause, check: checks }, hint: `${checks.hint}. Or pass skipChecks when a proxy in front cannot pass the check` })
  }
  const db = app.admin.db
  const stored = readSiteAddress(db)
  const host = hostOf(to)
  let certificate: CertificateResult | null = null
  if (to.startsWith('https://') && !o.skipCertificate) {
    // Approve the host for an on-demand certificate, then shake hands until it is served.
    writeSiteAddress(db, { url: stored?.url ?? from, previous: stored?.previous ?? null, pending: { url: to, since: nowIso() }, updatedAt: stored?.updatedAt ?? nowIso(), updatedBy: stored?.updatedBy ?? null })
    const port = Number(new URL(to).port || 443)
    certificate = await warmUpCertificate(host, { port, timeoutMs: o.deps?.warmupTimeoutMs, probe: o.deps?.probe })
    if (!certificate.ok) {
      const now = readSiteAddress(db)
      if (now) writeSiteAddress(db, { ...now, pending: null })
      throw new SepareError(502, 'site_address_certificate_failed', `No valid certificate for ${host}: ${certificate.error ?? 'not issued'}; the address was not changed`, {
        details: { certificate }, hint: `Caddy's log says why (docker compose logs caddy). Let's Encrypt allows 5 certificates per name a week. If TLS ends at your own proxy, pass skipCertificate`,
      })
    }
  }
  const until = new Date(Date.now() + graceDays * 864e5).toISOString()
  // No redirect from a local address (the default http://localhost:<port> before the first change).
  const previous = graceDays > 0 && !isLocalHost(hostOf(from)) ? { url: from, until } : null
  writeSiteAddress(db, { url: to, previous, pending: null, updatedAt: nowIso(), updatedBy: o.by ?? null })
  applySiteAddress(app)
  let rewritten = 0
  if (!app.config.mediaUrl) for (const p of app.admin.listProjects()) if (!p.archivedAt) { try { rewritten += rewriteAssetUrls(app, p, { author: o.by ?? undefined }).changed } catch { /* reported by media rewrite-urls later */ } }
  return { ...base, changed: true, previous, affects, checks, certificate, assets: { rewritten } }
}

/** Store an address without checks (the installer, before the first start). */
export function setSiteAddressDirect(app: App, input: unknown, by: string | null = null): StoredSiteAddress {
  if (envSiteAddress()) throw locked()
  const url = normalizeSiteAddress(input)
  const stored = readSiteAddress(app.admin.db)
  const next: StoredSiteAddress = { url, previous: stored?.previous ?? null, pending: null, updatedAt: nowIso(), updatedBy: by }
  writeSiteAddress(app.admin.db, next)
  applySiteAddress(app)
  return next
}

// ------------------------------------------------------------------------------------------------ sign-in handoff
// TES-398: browser sessions belong to an address, so after a change the person who made it would sign in again on the
// new one. The change hands them a one-time ticket instead: 32 random bytes, stored only as a SHA-256 hash (meta
// instance.site_address.handoffs), valid for 10 minutes, for one user, redeemable once and only on the new address's
// host (POST /v1/auth/handoff there). The Studio puts it in the URL fragment, which browsers never send to a server or
// in a Referer, and removes it from the address bar before it redeems it.
const HANDOFF_KEY = 'instance.site_address.handoffs'
export const HANDOFF_TTL_MS = 10 * 60_000
/** TES-582: `origin` is how the session was made (single sign-on, a second factor): the new one opens no more. */
interface Handoff { hash: string; userId: string; host: string; remember: boolean; expires: number; origin?: SessionOrigin }
const readHandoffs = (db: Db, now = Date.now()): Handoff[] => {
  try { return (JSON.parse(get(db, HANDOFF_KEY) ?? '[]') as Handoff[]).filter((x) => x.expires > now) } catch { return [] }
}

/** A ticket for `userId` to sign in on `to` (the new site address) without the password. */
export function createHandoff(app: App, o: { userId: string; to: string; remember: boolean; origin?: SessionOrigin }): { ticket: string; url: string; expiresAt: string } {
  const ticket = randomSecret(32)
  const expires = Date.now() + HANDOFF_TTL_MS
  put(app.admin.db, HANDOFF_KEY, [...readHandoffs(app.admin.db).slice(-20), { hash: sha256(ticket), userId: o.userId, host: hostPortOf(o.to), remember: o.remember, expires, ...(o.origin ? { origin: o.origin } : {}) }])
  return { ticket, url: `${o.to}/admin/#handoff=${encodeURIComponent(ticket)}`, expiresAt: new Date(expires).toISOString() }
}

/**
 * Redeem a ticket on `host` (host[:port] of the request). Single use: a ticket is removed when it is presented, also
 * on the wrong host (compare-and-set, so two processes cannot both redeem it). Null when it is unknown, expired, used
 * or for another host.
 */
export function redeemHandoff(app: App, ticket: unknown, host: string | null | undefined): { userId: string; remember: boolean; origin: SessionOrigin } | null {
  if (typeof ticket !== 'string' || ticket.length < 20 || ticket.length > 200) return null
  const db = app.admin.db
  const hash = sha256(ticket)
  for (let i = 0; i < 5; i++) {
    const raw = get(db, HANDOFF_KEY) ?? null
    let all: Handoff[] = []
    try { all = JSON.parse(raw ?? '[]') as Handoff[] } catch { /* none */ }
    const hit = all.find((x) => x.hash === hash)
    if (!hit) return null
    const rest = JSON.stringify(all.filter((x) => x.hash !== hash && x.expires > Date.now()))
    const swapped = raw === null ? false : instanceSettings(db).compareAndSet(HANDOFF_KEY, raw, rest)
    if (!swapped) continue // another process changed the list: read it again
    if (hit.expires <= Date.now() || !host || host.toLowerCase().replace(/:(443|80)$/, '') !== hit.host) return null
    return { userId: hit.userId, remember: hit.remember, origin: hit.origin ?? {} }
  }
  return null
}

/** End the redirect from the previous address now. */
export function endGracePeriod(app: App): void {
  const s = readSiteAddress(app.admin.db)
  if (s?.previous) writeSiteAddress(app.admin.db, { ...s, previous: null })
}
