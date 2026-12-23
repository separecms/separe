// TES-993: Server admin › Security › Allowed addresses: people sign in and work only from the listed IP addresses and
// ranges. Off by default, one list for the server, for everybody (instance admins included). Stored as the instance
// setting `instance.allowedAddresses`; GET|PATCH /v1/instance/allowed-addresses (src/server/routes/allowed-addresses.ts).
// Agents neither read nor change it (src/auth/agent-boundaries.ts).
//
// The gate (`addressGate`) runs in the authentication middleware of src/server/http.ts, before a session, a token, a
// password or a link is looked at. From an address that is not on the list:
//
//   /v1/auth/**                     refused (403 address_not_allowed): every way to sign in, whatever the request
//                                   carries, so the answer says nothing about an account and uses up no link or code
//   a session cookie                refused on every route, unless the route is declared `fromAnywhere`
//                                   (src/server/route-facts.ts: public files, share links, form intake, health); there
//                                   the cookie is ignored and the request is anonymous. A new route is refused by default
//   a token (Authorization: Bearer) refused only while `credentials` is on (tokens, agents, MCP, /oauth/token)
//   anything else                   as if the setting were off: the public API, forms, media, webhooks
//
// A refused session is neither ended nor touched: back on an allowed network the person goes on where they were. Open
// live streams close when their address leaves the list (`watchStream`), also when the CLI or another server process
// changed it. The way back in is always on the server:
//   separe-server instance off allowed_addresses
import type { Context } from 'hono'
import { compileIpSet, formatIp, parseCidr, parseIp } from '../../sdk/firewall.js'
import { clientIp, fromTrustedProxy, geoCountry, peerAddress, PLATFORM_CLIENT_HEADERS } from '../identity/request.ts'
import { networkCidr } from '../lib/ip-filter.ts'
import { nowIso, sha256 } from '../lib/ids.ts'
import { isObj } from '../lib/json.ts'
import { SepareError } from '../lib/errors.ts'
import type { App } from '../server/context.ts'
import type { RouteFacts } from '../server/route-facts.ts'
import type { Env } from '../server/routes/shared.ts'
import { securityLog } from '../security/log.ts'
import { stmt } from '../store/sqlite/db.ts'

export const ALLOWED_ADDRESSES_KEY = 'instance.allowedAddresses'
/** The name of the setting in `separe-server instance on|off`. */
export const ALLOWED_ADDRESSES_NAME = 'allowed_addresses'
export const ALLOWED_ADDRESSES_RECOVERY = `separe-server instance off ${ALLOWED_ADDRESSES_NAME}`
const DOCS = 'https://separe.dev/docs/self-hosting/security#allowed-addresses'
/** Entries on the list, characters of a note, and the widest ranges (a shorter prefix lets in a large part of the internet). */
export const ADDRESS_LIMITS = { entries: 200, note: 200, v4: 8, v6: 16 } as const

export interface AllowedAddress { address: string; note: string; addedAt: string | null; addedBy: string | null }
interface Stored { enabled?: boolean; credentials?: boolean; entries?: readonly AllowedAddress[]; revision?: number; updatedAt?: string; updatedBy?: string | null }
export interface AllowedAddresses {
  enabled: boolean
  /** Tokens, agents and MCP connections too. */
  credentials: boolean
  entries: readonly AllowedAddress[]
  revision: number
  updatedAt: string | null
  updatedBy: string | null
  has(ip: string): boolean
}

// ------------------------------------------------------------------------------------------------ the setting
const compiled = new WeakMap<App, { value: Stored | undefined; state: AllowedAddresses }>()

function compile(v: Stored | undefined): AllowedAddresses {
  const entries = Array.isArray(v?.entries) ? v.entries : []
  let set: ReturnType<typeof compileIpSet> | undefined
  return {
    enabled: v?.enabled === true, credentials: v?.credentials === true, entries, revision: v?.revision ?? 0, updatedAt: v?.updatedAt ?? null, updatedBy: v?.updatedBy ?? null,
    has: (ip) => (set ??= compileIpSet(entries.map((e) => e.address))).has(parseIp(ip)),
  }
}

/**
 * The setting as it is now. Compiled once per stored value: the settings cache answers with the same frozen object
 * until the row changes, whoever changed it (this process, the CLI, another server).
 */
export function allowedAddresses(app: App): AllowedAddresses {
  const last = compiled.get(app)
  let value = app.admin.settings.get<Stored>(ALLOWED_ADDRESSES_KEY)
  if (last && last.value === value) return last.state
  // The settings reader answers a failed read with "nothing stored". A list that was there a moment ago is read again,
  // and that read may throw: a database error never opens the door.
  if (value === undefined) {
    const row = stmt(app.admin.db, 'SELECT value FROM meta WHERE key = ?').get(ALLOWED_ADDRESSES_KEY) as { value: string } | undefined
    if (row) value = JSON.parse(row.value) as Stored
  }
  const state = compile(value)
  compiled.set(app, { value, state })
  return state
}

const bad = (message: string, details: Record<string, unknown>, hint: string) => new SepareError(400, 'invalid_allowed_address', message, { details, hint })
const FORMS = 'Use an address such as 203.0.113.7 or 2001:db8::7, or a range such as 203.0.113.0/24 or 2001:db8:1::/48'

/** One address or range in its one spelling (203.0.113.7/24 → 203.0.113.0/24, ::ffff:203.0.113.7 → 203.0.113.7), or what is wrong with it. */
export function normalizeAddress(input: unknown): { address: string } | { message: string; hint: string } {
  const text = typeof input === 'string' ? input.trim() : ''
  if (!text) return { message: 'Enter an address or a range', hint: FORMS }
  const r = parseCidr(text)
  if (typeof r === 'string') {
    const prefix = /^[^/]+\/(.*)$/.exec(text)
    if (prefix && parseIp(text.split('/')[0])) return { message: `${text}: the number after the slash is not a prefix length`, hint: `Use /${ADDRESS_LIMITS.v4} to /32 after an IPv4 address and /${ADDRESS_LIMITS.v6} to /128 after an IPv6 address, such as 203.0.113.0/24` }
    return { message: `${text.slice(0, 80)} is not an IP address or a range`, hint: FORMS }
  }
  const bits = r.v === 4 ? 32 - Math.round(Math.log2(r.end - r.start + 1)) : 128 - ((r.end - r.start + 1n).toString(2).length - 1)
  const start = formatIp(r.v === 4 ? { v: 4, n: r.start } : { v: 6, n: r.start })
  // fc00::/7 are the private IPv6 networks, as 10.0.0.0/8 is for IPv4.
  const max = r.v === 4 ? ADDRESS_LIMITS.v4 : r.start >> 121n === 0x7en ? 7 : ADDRESS_LIMITS.v6
  if (bits < max) return { message: `${text} is too wide: it lets in ${bits === 0 ? 'every address' : 'a large part of the internet'}`, hint: `The widest range is /${ADDRESS_LIMITS.v4} for IPv4 and /${ADDRESS_LIMITS.v6} for IPv6. Enter the addresses of your office or VPN` }
  return { address: bits === (r.v === 4 ? 32 : 128) ? start : `${start}/${bits}` }
}

/** The entries of a request, checked and in one spelling. Every problem at once, each with its index (`details.problems`). */
export function checkEntries(input: unknown, before: readonly AllowedAddress[], by: string | null): AllowedAddress[] {
  if (!Array.isArray(input)) throw bad('entries must be a list', { path: 'entries' }, `Send [{ "address": "203.0.113.0/24", "note": "Office" }]. ${FORMS}`)
  if (input.length > ADDRESS_LIMITS.entries) throw bad(`The list holds at most ${ADDRESS_LIMITS.entries} entries`, { path: 'entries', max: ADDRESS_LIMITS.entries }, 'Join neighbouring addresses into one range')
  const old = new Map(before.map((e) => [e.address, e]))
  const seen = new Map<string, number>()
  const problems: { index: number; field: 'address' | 'note'; message: string; hint: string }[] = []
  const out: AllowedAddress[] = []
  input.forEach((e, index) => {
    const o = typeof e === 'string' ? { address: e } as Record<string, unknown> : isObj(e) ? e : {}
    const a = normalizeAddress(o.address)
    if (!('address' in a)) { problems.push({ index, field: 'address', ...a }); return }
    const note = o.note === undefined || o.note === null ? '' : o.note
    if (typeof note !== 'string' || note.trim().length > ADDRESS_LIMITS.note) { problems.push({ index, field: 'note', message: `The note of ${a.address} is too long`, hint: `A note has at most ${ADDRESS_LIMITS.note} characters` }); return }
    if (seen.has(a.address)) { problems.push({ index, field: 'address', message: `${a.address} is on the list already`, hint: 'Edit the entry that is there, or enter another address' }); return }
    seen.set(a.address, index)
    const kept = old.get(a.address)
    out.push({ address: a.address, note: note.replace(/\s+/g, ' ').trim(), addedAt: kept ? kept.addedAt : nowIso(), addedBy: kept ? kept.addedBy : by })
  })
  if (problems.length) throw bad(problems.length === 1 ? problems[0].message : `${problems.length} entries need a fix. The first: ${problems[0].message}`, { problems }, problems[0].hint)
  return out
}

export interface AddressChange { enabled?: boolean; credentials?: boolean; entries?: AllowedAddress[] }
export interface AddressDiff { enabled?: boolean; credentials?: boolean; added?: string[]; removed?: string[]; notes?: number }

/** What a change does to the setting (nothing for a change that changes nothing). */
export function diffOf(now: AllowedAddresses, change: AddressChange): AddressDiff {
  const d: AddressDiff = {}
  if (change.enabled !== undefined && change.enabled !== now.enabled) d.enabled = change.enabled
  if (change.credentials !== undefined && change.credentials !== now.credentials) d.credentials = change.credentials
  if (change.entries) {
    const was = new Map(now.entries.map((e) => [e.address, e.note])), is = new Map(change.entries.map((e) => [e.address, e.note]))
    const added = [...is.keys()].filter((a) => !was.has(a)), removed = [...was.keys()].filter((a) => !is.has(a))
    const notes = [...is].filter(([a, n]) => was.has(a) && was.get(a) !== n).length
    if (added.length) d.added = added
    if (removed.length) d.removed = removed
    if (notes) d.notes = notes
  }
  return d
}

/** The setting with a change applied, without storing it. */
export const preview = (now: AllowedAddresses, change: AddressChange): AllowedAddresses =>
  compile({ enabled: change.enabled ?? now.enabled, credentials: change.credentials ?? now.credentials, entries: change.entries ?? now.entries, revision: now.revision })

/** An empty list lets nobody in, so it cannot be on (the API and the CLI). */
export const emptyList = () => new SepareError(409, 'allowed_addresses_empty', 'The list is empty, so nobody could sign in', {
  hint: 'Add an address or a range first in Server admin › Security › Allowed addresses, or turn the setting off' })

/**
 * Store a change and close the live streams it shuts out. The caller checked it (the route: the lock-out guard and the
 * confirmation; the CLI: an empty list). Recorded in the activity log with what changed and how many addresses; the
 * addresses themselves stay on the page, because agents may read the activity log and not this list.
 */
export function setAllowedAddresses(app: App, change: AddressChange, o: { by: string | null; actor: Parameters<App['activity']['record']>[0]['actor'] }): AddressDiff {
  const now = allowedAddresses(app)
  const diff = diffOf(now, change)
  if (!Object.keys(diff).length) return diff
  const next = preview(now, change)
  app.admin.settings.set(ALLOWED_ADDRESSES_KEY, { enabled: next.enabled, credentials: next.credentials, entries: next.entries, revision: now.revision + 1, updatedAt: nowIso(), updatedBy: o.by } satisfies Stored)
  app.activity.record({ action: 'instance.allowed_addresses_updated', actor: o.actor, target: { type: 'instance', id: 'allowed-addresses' }, details: {
    ...(diff.enabled !== undefined ? { enabled: diff.enabled } : {}), ...(diff.credentials !== undefined ? { credentials: diff.credentials } : {}),
    ...(diff.added ? { added: diff.added.length } : {}), ...(diff.removed ? { removed: diff.removed.length } : {}), ...(diff.notes ? { notes: diff.notes } : {}), entries: next.entries.length } })
  recheckStreams(app)
  return diff
}

// ------------------------------------------------------------------------------------------------ the gate
/** What the gate says about one request. `ignoreSession`: serve it as anonymous. `error`: refuse it. */
export interface GateAnswer { ignoreSession: boolean; error: SepareError | null }
const PASS: GateAnswer = Object.freeze({ ignoreSession: false, error: null })
const IGNORE: GateAnswer = Object.freeze({ ignoreSession: true, error: null })

/** 403 address_not_allowed: the address of the caller, and nothing about the list or an account. */
export function addressNotAllowed(address: string, credential = false): SepareError {
  return new SepareError(403, 'address_not_allowed', credential ? `This server accepts tokens and agents only from allowed addresses, and ${address} is not one of them` : `You can use this server only from allowed addresses, and ${address} is not one of them`, {
    details: { address }, headers: { 'Cache-Control': 'no-store' },
    hint: 'Connect from an allowed network, such as your office or its VPN, or ask an administrator of this server to add this address in Server admin › Security › Allowed addresses',
  })
}

/**
 * Judge a request before its credentials are read. `cookie` is the session cookie that would count, `bearer` the token
 * that would (a metrics scrape or another service's own token is neither), `facts` those of the matched route.
 */
export function addressGate(app: App, c: Context<Env>, o: { cookie: string | undefined; bearer: string | null; facts: RouteFacts | undefined; path: string }): GateAnswer {
  const s = allowedAddresses(app)
  if (!s.enabled) return PASS
  const ip = clientIp(c)
  if (s.has(ip)) return PASS
  const read = c.req.method === 'GET' || c.req.method === 'HEAD'
  const signIn = o.path.startsWith('/v1/auth/') || c.req.path.startsWith('/v1/auth/')
  if (o.bearer !== null) {
    // A token may read who it is; it never opens the sign-in routes, where a password could be tried with it.
    if (!s.credentials && (!signIn || read)) return PASS
    return refuse(app, c, ip, s.credentials ? 'token' : 'sign_in', o)
  }
  if (signIn) return refuse(app, c, ip, o.cookie === undefined ? 'sign_in' : 'session', o)
  if (s.credentials && c.req.path === '/oauth/token') return refuse(app, c, ip, 'token', o)
  if (o.cookie === undefined) return PASS
  return o.facts?.fromAnywhere ? IGNORE : refuse(app, c, ip, 'session', o)
}

function refuse(app: App, c: Context<Env>, ip: string, via: 'sign_in' | 'session' | 'token', o: { cookie: string | undefined; bearer: string | null }): GateAnswer {
  // Who it was, for the log only: the lookup neither touches the session nor changes the answer.
  const user = via === 'session' && o.cookie !== undefined ? app.admin.session(o.cookie, { touch: false })?.user : undefined
  const token = via === 'token' && o.bearer ? stmt(app.admin.db, 'SELECT label, project_id FROM api_tokens WHERE token_hash = ?').get(sha256(o.bearer)) as { label: string; project_id: string } | undefined : undefined
  c.set('addressRefused', user ? 'person' : 'unknown')
  securityLog(app).record({
    kind: 'sign_in', action: via === 'token' ? 'auth.token_address_refused' : 'auth.address_refused', hit: 'warning', result: 'address_not_allowed', method: null, fold: true,
    // The request context (its browser, country and id) starts after the gate.
    ip, userAgent: c.req.header('user-agent') ?? null, country: geoCountry(c), requestId: c.get('requestId') ?? null, userId: user?.id ?? null, identifier: user?.email ?? null, scope: token?.project_id ?? null, details: { via, ...(token ? { token: token.label } : {}) },
  })
  return { ignoreSession: false, error: addressNotAllowed(ip, via === 'token') }
}

// ------------------------------------------------------------------------------------------------ live streams
interface Watched { ip: string; credential: boolean; close: () => void }
const streams = new WeakMap<App, { open: Set<Watched>; timer: NodeJS.Timeout | null; seen: number | null }>()
/** How often open streams look for a change by another process (the CLI, a second server). A change here counts at once. */
export const STREAM_CHECK_MS = 2000

/**
 * A live stream (SSE) of a person or a token: its connection closes when its address leaves the list. The browser
 * connects again and hears 403. Streams of anonymous readers are never watched.
 */
export function watchStream(app: App, c: Context<Env>): void {
  const p = c.get('principal')
  const out = (c.env as { outgoing?: { destroy(): void; once(e: 'close', fn: () => void): void; destroyed?: boolean } } | undefined)?.outgoing
  if (!p || p.kind === 'anonymous' || !out || out.destroyed) return
  let w = streams.get(app)
  if (!w) streams.set(app, w = { open: new Set(), timer: null, seen: null })
  const all = w
  const one: Watched = { ip: clientIp(c), credential: p.kind !== 'user', close: () => out.destroy() }
  all.open.add(one)
  out.once('close', () => { all.open.delete(one); if (!all.open.size && all.timer) { clearInterval(all.timer); all.timer = null } })
  if (!all.timer) { all.timer = setInterval(() => recheckStreams(app), STREAM_CHECK_MS); all.timer.unref() }
}

/** Close the open streams that the list no longer allows. */
export function recheckStreams(app: App): void {
  const all = streams.get(app)
  if (!all?.open.size) return
  let s: AllowedAddresses
  try { s = allowedAddresses(app) } catch { return } // the database is away: the next check decides
  if (!s.enabled) return
  for (const w of [...all.open]) if ((!w.credential || s.credentials) && !s.has(w.ip)) w.close()
}

// ------------------------------------------------------------------------------------------------ the lock-out guard
const PRIVATE = compileIpSet(['127.0.0.0/8', '::1', '10.0.0.0/8', '172.16.0.0/12', '192.168.0.0/16', '169.254.0.0/16', 'fc00::/7', 'fe80::/10'])
/** Is the server's own address one that private clients reach directly (localhost, a private address, a local name)? */
export function isLocalHost(url: string): boolean {
  let host: string
  try { host = new URL(url).hostname.replace(/^\[|\]$/g, '').toLowerCase() } catch { return false }
  if (parseIp(host)) return PRIVATE.has(parseIp(host))
  return !host.includes('.') || /\.(localhost|local|internal|intranet|lan|home|corp|test|home\.arpa)$/.test(host)
}
/** Headers that a proxy or a CDN writes. */
const FORWARDED = ['x-forwarded-for', 'forwarded', 'x-real-ip', 'cf-connecting-ip', 'true-client-ip', ...PLATFORM_CLIENT_HEADERS]

export interface AddressProblem { code: string; message: string; hint: string }
/**
 * Does the server see the real address of whoever sent this request? With a proxy in between that
 * SEPARE_TRUSTED_PROXIES does not name, every client has the proxy's address: a list would let everybody in, or nobody.
 */
export function clientAddressProblem(app: App, c: Context<Env>): AddressProblem | null {
  const ip = clientIp(c), peer = peerAddress(c)
  const problem = (message: string, hint: string): AddressProblem => ({ code: 'client_address_unknown', message, hint: `${hint}. Then restart Separe` })
  const seen = parseIp(peer ?? '')
  const at = seen ? formatIp(seen) : 'an unknown address'
  if (fromTrustedProxy(c)) {
    if (seen && ip === at && !(PRIVATE.has(seen) && isLocalHost(app.config.publicUrl))) return problem(`The proxy at ${at} does not tell Separe who connects: every request seems to come from the proxy`, 'Let the proxy send X-Forwarded-For with the address of the client')
    for (const h of ['cf-connecting-ip', 'true-client-ip']) {
      const cdn = parseIp((c.req.header(h) ?? '').trim())
      if (cdn && formatIp(cdn) !== ip) return problem(`Separe sees ${ip}, the address of a CDN in front of your proxy, and not yours`, 'Set the address ranges of the CDN as trusted in your proxy, or add them to SEPARE_TRUSTED_PROXIES')
    }
    return null
  }
  const forwarded = FORWARDED.some((h) => c.req.header(h) !== undefined)
  if (forwarded || (seen && PRIVATE.has(seen) && !isLocalHost(app.config.publicUrl))) {
    return problem(`Separe sees only the address of a proxy (${at}), not the address of who connects`, 'Set SEPARE_TRUSTED_PROXIES to your proxy: loopback for a proxy on this machine, private for Docker or a private network, or its address')
  }
  return null
}

/** What "Add my address" offers: the address, or the /64 of an IPv6 one (a device changes its address inside it). */
export function suggestedAddress(ip: string): string | null {
  const p = parseIp(ip)
  if (!p) return null
  return p.v === 6 && p.n !== 1n ? networkCidr(ip) : formatIp(p)
}

/** Refuse a change that would shut out the person who makes it, or that cannot work on this server. */
export function assertNoLockout(app: App, c: Context<Env>, next: AllowedAddresses): void {
  if (!next.enabled) return
  if (!next.entries.length) throw emptyList()
  const problem = clientAddressProblem(app, c)
  if (problem) throw new SepareError(409, problem.code, problem.message, { hint: `${problem.hint}. Guide: ${DOCS}` })
  const ip = clientIp(c)
  if (!next.has(ip)) {
    throw new SepareError(409, 'address_self_lockout', `Your own address, ${ip}, would not be on the list, so you would lock yourself out`, {
      details: { address: ip, suggestion: suggestedAddress(ip) }, hint: `Keep ${suggestedAddress(ip) ?? 'your address'} on the list, or add it first` })
  }
}

export interface ShutOut { userId: string; email: string; name: string | null; address: string; lastSeenAt: string }
/**
 * Administrators whose sessions of the last seven days were started from addresses that the list would refuse (a
 * warning, not a block), and that get in now. `own` is the caller's session: their address of today was checked already.
 */
export function adminsShutOut(app: App, now: AllowedAddresses, next: AllowedAddresses, own?: string): ShutOut[] {
  if (!next.enabled) return []
  const rows = stmt(app.admin.db, `SELECT s.id_hash, s.ip, s.last_seen_at, u.id, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id
    WHERE u.is_instance_admin = 1 AND s.expires_at > ? AND s.last_seen_at > ? AND s.ip IS NOT NULL ORDER BY s.last_seen_at DESC LIMIT 200`).all(nowIso(), new Date(Date.now() - 7 * 86_400_000).toISOString()) as
    { id_hash: string; ip: string; last_seen_at: string; id: string; email: string; name: string | null }[]
  const out = new Map<string, ShutOut>()
  for (const r of rows) {
    const key = `${r.id}|${r.ip}`
    if (r.id_hash === own || !parseIp(r.ip) || out.has(key) || next.has(r.ip) || (now.enabled && !now.has(r.ip))) continue
    out.set(key, { userId: r.id, email: r.email, name: r.name, address: r.ip, lastSeenAt: r.last_seen_at })
  }
  return [...out.values()].slice(0, 20)
}

/** The entry that lets an address in (the narrowest), or null. */
export function matchingEntry(entries: readonly { address: string; note: string }[], ip: string): { address: string; note: string } | null {
  const bits = (a: string) => Number(a.split('/')[1] ?? 128)
  const hits = entries.filter((e) => compileIpSet([e.address]).has(parseIp(ip))).sort((a, b) => bits(b.address) - bits(a.address))
  return hits[0] ? { address: hits[0].address, note: hits[0].note } : null
}
