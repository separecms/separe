// TES-537: links sent by email: sign-in links (the magic link sign-in method; routes in src/server/routes/sign-in.ts) and
// step-up confirmation links (src/auth/step-up.ts), in one table (`magic_links`, `kind`).
//
//   POST /v1/auth/magic-link          { email, remember? }  → always { ok: true } (no account enumeration)
//   POST /v1/auth/magic-link/verify   { ticket }            → a session, or the two-factor step
//
// - Single use, 15 minutes, bound to the browser that asked: the request sets a random nonce in an HttpOnly cookie
//   (NONCE_COOKIE, path /v1/auth/magic-link, SameSite=Strict) and the row keeps its hash; the link works only with it.
//   A forwarded or scanned link cannot sign in anywhere else, and a wrong browser does not use the link up.
// - Mail-scanner safe: the link opens a Studio page (/admin/sign-in/link#ticket=…, the token in the fragment, so it is
//   never in a request line, an access log or a Referer) with a Sign in button; nothing signs in on GET.
// - Limits, counted in the database (every server process sees them; a restart does not reset them):
//     per address and network (PAIR_LIMITS) and per network (IP_LIMITS; IPv6 by /64): 429 with Retry-After. They
//       count every request, with or without an account, so the answer never says whether an account exists, and
//       someone elsewhere cannot use up another person's allowance;
//     per address, the emails actually sent (SEND_LIMITS): above it the answer is the same 200 and nothing is sent.
//       A browser that signed in to that account on this server before (DEVICE_COOKIE) passes this cap.
// - People only: the routes refuse API tokens, agent credentials and in-process (MCP) calls.
// - The email is an account email (sensitive: no unsubscribe, never kept in the email log, never retried: the queued
//   copy is stored with the link redacted, src/email/service.ts; transcripts and logs show `[redacted]`).
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { networkKey } from '../lib/rate-limit.ts'
import { newId, nowIso, randomSecret, sha256 } from '../lib/ids.ts'
import { safeEqual } from './crypto.ts'
import { isEmail } from '../email/mailer.ts'
import { magicLinkEmail } from '../email/templates.ts'
import { subKey, hmacHex } from '../lib/keys.ts'
import { secretKeyFile } from '../setup/secret-key.ts'

export const MAGIC_LINK_TTL_MS = 15 * 60e3
export const NONCE_COOKIE = 'separe_signin'
export const NONCE_PATH = '/v1/auth/magic-link'
/** A browser that signed in on this server before (HMAC-signed for one account; sent only to the magic-link routes). */
export const DEVICE_COOKIE = 'separe_device'
export const DEVICE_MAX_AGE_S = 180 * 86400
/** TES-602 (review): the known-browser cookie goes with every API request (sign-in, sign-in links, step-up), not only the links. */
export const DEVICE_PATH = '/v1'
/** Requests per address and network: 429 past them. */
export const PAIR_LIMITS = [{ limit: 5, windowMs: 15 * 60e3 }, { limit: 20, windowMs: 24 * 3600e3 }]
/** Requests per network (an IPv4 address, an IPv6 /64): 429 past them. */
export const IP_LIMITS = [{ limit: 20, windowMs: 15 * 60e3 }, { limit: 100, windowMs: 24 * 3600e3 }]
/** Emails sent per address: past them the same answer and no email (a known browser passes). */
export const SEND_LIMITS = [{ limit: 10, windowMs: 3600e3 }, { limit: 30, windowMs: 24 * 3600e3 }]
/** Rows are kept a day (the longest window), then deleted by the session cleanup job. */
const KEEP_MS = 24 * 3600e3

/** An address as a mailbox: lower case, without a `+tag` (ann+1@x.test and Ann@X.test count as one). For the limits only. */
export const mailbox = (a: string) => { const s = a.trim().toLowerCase(); const at = s.lastIndexOf('@'); return at > 0 ? s.slice(0, at).replace(/\+.*$/, '') + s.slice(at) : s }
const addressHash = (email: string) => sha256(`address|${mailbox(email)}`)
/** The exact address (a link works only for the address it went to). */
export const emailHash = (email: string) => sha256(`email|${email.trim().toLowerCase()}`)

/** The network of an IP for the per-IP limit: an IPv4 address (also IPv4-mapped), or the /64 of an IPv6 address. */
export const ipGroup = (ip: string): string => networkKey(ip)
const ipHash = (ip: string) => sha256(`ip|${ipGroup(ip)}`)
/** A nonce or ticket as this module makes them: 32 random bytes, base64url. */
export const isToken = (v: unknown): v is string => typeof v === 'string' && /^[A-Za-z0-9_-]{43}$/.test(v)
export const newNonce = () => randomSecret(32)

/** The Studio page a link opens (the token in the fragment): sign-in, step-up, invitation, reset and email-change links. */
export const linkUrl = (publicUrl: string, ticket: string, page = 'sign-in/link') => `${publicUrl.replace(/\/$/, '')}/admin/${page}#ticket=${ticket}`

// ------------------------------------------------------------------------------------------------ known browsers
// `v1.<issued, ms>.<random>.<HMAC of all three and the account>`: valid for DEVICE_MAX_AGE_S, and only when issued
// after the account's last password reset or "sign out everywhere" (forgetDevices).
const deviceKey = (app: App) => subKey('known-browser', secretKeyFile(app.config))
const deviceMac = (app: App, issued: string, r: string, userId: string) => hmacHex(deviceKey(app), `device:v1\n${issued}\n${r}\n${userId}`)
const devicesAfterKey = (userId: string) => `devices.after:${userId}`
/** The cookie value that marks this browser as having signed in to `userId` here. */
export const deviceCookieFor = (app: App, userId: string) => { const issued = String(Date.now()); const r = randomSecret(16); return `v1.${issued}.${r}.${deviceMac(app, issued, r, userId)}` }
/** Did this browser sign in to `userId` here, recently enough and since its last reset? */
export function knownDevice(app: App, cookie: string | undefined, userId: string): boolean {
  const m = typeof cookie === 'string' ? /^v1\.(\d{1,15})\.([A-Za-z0-9_-]{22})\.([A-Za-z0-9_-]{43})$/.exec(cookie) : null
  if (!m) return false
  const [, issued, r, mac] = m
  if (!safeEqual(mac, deviceMac(app, issued, r, userId))) return false
  const at = Number(issued)
  const after = app.admin.settings.get<string>(devicesAfterKey(userId))
  return Date.now() - at < DEVICE_MAX_AGE_S * 1000 && at <= Date.now() + 60e3 && (typeof after !== 'string' || at > Date.parse(after))
}
/**
 * TES-602 (review): may a sign-in (or a step-up password) for `email` pass the per-network failure limit? Only a
 * browser that signed in to that account here before (DEVICE_COOKIE, set on every sign-in). The account is looked up
 * only when a well-formed known-browser cookie is sent, so a refused request costs no password hash and answers the
 * same for every address (second review: no record of which accounts signed in from a network, which would tell them).
 */
export function passesNetworkLimit(app: App, _network: string, email: string, cookie: string | undefined, userId?: string): boolean {
  if (typeof cookie !== 'string' || !cookie.startsWith('v1.')) return false
  const id = userId ?? app.admin.userByEmail(email)?.id
  return !!id && knownDevice(app, cookie, id)
}
/** Known browsers of `userId` stop counting (a password reset, "sign out everywhere", a disabled account). */
export function forgetDevices(admin: Pick<App['admin'], 'settings'>, userId: string) {
  try { admin.settings.set(devicesAfterKey(userId), nowIso()) } catch { /* a read-only database */ }
}

// ------------------------------------------------------------------------------------------------ limits
function tooMany(what: string, retryAfter: number): SepareError {
  return new SepareError(429, 'rate_limited', `Too many email links were asked for ${what}; try again later`, { details: { retryAfter }, headers: { 'Retry-After': String(retryAfter) },
    hint: `Wait ${Math.max(1, Math.ceil(retryAfter / 60))} minutes, or use the last link you got (it works for 15 minutes)` })
}

/** Seconds until a window of `where` has room again, or 0 when every window has room. */
export function windowWait(app: App, where: string, args: string[], windows: { limit: number; windowMs: number }[], now: number): number {
  let wait = 0
  for (const w of windows) {
    const rows = app.admin.db.prepare(`SELECT created_at FROM magic_links WHERE ${where} AND created_at > ? ORDER BY created_at DESC LIMIT ?`)
      .all(...args, new Date(now - w.windowMs).toISOString(), w.limit) as { created_at: string }[]
    if (rows.length >= w.limit) wait = Math.max(wait, Math.max(1, Math.ceil((Date.parse(rows[w.limit - 1].created_at) + w.windowMs - now) / 1000)))
  }
  return wait
}

export interface LinkRequest { email: unknown; ip: string; nonce: string; remember: boolean; device?: string | null; actor?: User | null; /** DEVICE_COOKIE */ known?: string }

/**
 * Ask for a sign-in link. Answers the same way whether an account exists or not: the limits count every address, a
 * row is stored for every request, and the email goes out after the answer (its timing never shows). Throws 400 for
 * an address that is not one, 429 past a limit of this network.
 */
export function requestMagicLink(app: App, r: LinkRequest): void {
  const email = String(r.email ?? '').trim().toLowerCase()
  if (!isEmail(email)) throw new SepareError(400, 'bad_request', 'Enter a valid email address', { details: { field: 'email' }, hint: 'Send { "email": "you@example.com" }' })
  const now = Date.now()
  const address = addressHash(email), ip = ipHash(r.ip)
  // No await between the checks and the insert: one process cannot interleave two requests here.
  // TES-767: refused, unknown and inactive requests are in the security log only (a buffer push: no timing difference).
  const refused = () => app.activity.attempt({ action: 'auth.magic_link_requested', result: 'rate_limited', method: 'magic_link', identifier: email })
  const ipWait = windowWait(app, "kind = 'sign_in' AND ip_hash = ?", [ip], IP_LIMITS, now) // TES-537: confirmation links have their own limits
  if (ipWait) { refused(); throw tooMany('from this network', ipWait) }
  const pairWait = windowWait(app, "kind = 'sign_in' AND address_hash = ? AND ip_hash = ?", [address, ip], PAIR_LIMITS, now)
  if (pairWait) { refused(); throw tooMany('for this address from this network', pairWait) }
  const u = app.admin.userByEmail(email)
  let user = u && u.status === 'active' ? u : null
  if (!user) app.activity.attempt({ action: 'auth.magic_link_requested', result: !u ? 'unknown_account' : u.status === 'disabled' ? 'account_disabled' : 'account_inactive', method: 'magic_link', identifier: email })
  // The sending cap: past it, nothing is sent unless this browser signed in to the account here before.
  if (user && windowWait(app, "kind = 'sign_in' AND address_hash = ? AND token_hash IS NOT NULL", [address], SEND_LIMITS, now) && !knownDevice(app, r.known, user.id)) user = null
  const ticket = user ? randomSecret(32) : null
  app.admin.db.prepare('INSERT INTO magic_links (id, kind, address_hash, email_hash, ip_hash, user_id, token_hash, nonce_hash, remember, created_at, expires_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
    .run(newId('mgl'), 'sign_in', address, emailHash(email), ip, user?.id ?? null, ticket ? sha256(ticket) : null, sha256(r.nonce), r.remember ? 1 : 0, new Date(now).toISOString(), new Date(now + MAGIC_LINK_TTL_MS).toISOString())
  if (!user || !ticket) return
  const to = user
  // After the answer: neither the activity row nor the transport may make known addresses slower.
  setImmediate(() => {
    try {
      app.activity.record({ action: 'auth.magic_link_sent', actor: r.actor ? { kind: 'user', id: r.actor.id, label: r.actor.email } : { kind: 'anonymous', id: null, label: null },
        target: { type: 'user', id: to.id }, details: { email: to.email, remember: r.remember, ...(r.device ? { device: r.device } : {}) } })
    } catch (e) { console.error('[separe] magic link: activity', (e as Error).message) }
    void app.identity.mailer.send(magicLinkEmail({ to: to.email, url: linkUrl(app.config.publicUrl, ticket), expiresInMs: MAGIC_LINK_TTL_MS, host: hostOf(app), device: r.device, details: app.identity.details({ to: to.email, request: true }) }), { source: 'account', sensitive: true })
      .catch((e) => console.error('[separe] magic link: send', (e as Error).message))
  })
}
export const hostOf = (app: App) => { try { return new URL(app.config.publicUrl).host } catch { return app.config.publicUrl } }

export interface LinkUse { user: User; remember: boolean }
type Row = { id: string; kind: string; email_hash: string | null; user_id: string | null; session_hash: string | null; nonce_hash: string; remember: number; expires_at: string; used_at: string | null }

export const invalidLink = () => new SepareError(400, 'magic_link_invalid', 'This sign-in link is invalid, has expired or was used already', {
  hint: 'Ask for a new link on the sign-in page (POST /v1/auth/magic-link). A link works once, for 15 minutes' })
export const otherBrowser = () => new SepareError(403, 'magic_link_other_browser', 'This sign-in link was asked for in another browser', {
  hint: 'Open the link in the browser where you asked for it, or ask for a new link in this browser. The link still works there until it expires' })

/** What a failed use was, for the activity log (`reason` of auth.login_failed); null when nothing names a user. */
export type LinkFailure = { userId: string; reason: 'link_expired' | 'link_used' | 'other_browser' | 'account_inactive' }

/**
 * Check and use a link of `kind`: the ticket must be known, unused, not expired, asked for in this browser (`nonce`,
 * the cookie) and, for a step-up link, by this session. A wrong browser does not use the link up. The account must
 * still be active with the exact address the link went to. Returns the row and the user; the link is used up.
 */
export function consumeLink(app: App, kind: 'sign_in' | 'step_up', ticket: unknown, nonce: string | undefined, o: { sessionHash?: string; invalid: () => SepareError; other: () => SepareError; onFailure?: (f: LinkFailure) => void }): { row: Row; user: User } {
  if (!isToken(ticket)) throw o.invalid()
  const row = app.admin.db.prepare('SELECT id, kind, email_hash, user_id, session_hash, nonce_hash, remember, expires_at, used_at FROM magic_links WHERE token_hash = ?').get(sha256(ticket)) as Row | undefined
  if (!row || !row.user_id || row.kind !== kind) throw o.invalid()
  const fail = (reason: LinkFailure['reason'], e: SepareError) => { o.onFailure?.({ userId: row.user_id!, reason }); return e }
  if (row.used_at) throw fail('link_used', o.invalid())
  if (Date.parse(row.expires_at) <= Date.now()) throw fail('link_expired', o.invalid())
  if (!isToken(nonce) || !safeEqual(sha256(nonce), row.nonce_hash)) throw fail('other_browser', o.other())
  if (kind === 'step_up' && (!o.sessionHash || !row.session_hash || !safeEqual(row.session_hash, o.sessionHash))) throw fail('other_browser', o.other())
  const user = app.admin.userById(row.user_id)
  if (!user || user.status !== 'active' || !row.email_hash || emailHash(user.email) !== row.email_hash) throw fail('account_inactive', o.invalid())
  const used = Number(app.admin.db.prepare('UPDATE magic_links SET used_at = ? WHERE id = ? AND used_at IS NULL').run(nowIso(), row.id).changes)
  if (used !== 1) throw fail('link_used', o.invalid())
  return { row, user }
}

/**
 * Use a sign-in link. On success the link and every other open sign-in link of the person stop working, and their
 * address counts as verified. `onFailure` hears about failures that name a user.
 */
export function useMagicLink(app: App, ticket: unknown, nonce: string | undefined, onFailure?: (f: LinkFailure) => void): LinkUse {
  const { row, user } = consumeLink(app, 'sign_in', ticket, nonce, { invalid: invalidLink, other: otherBrowser, onFailure })
  revokeMagicLinks(app.admin, user.id)
  app.admin.markEmailVerified(user.id)
  return { user: app.admin.userById(user.id)!, remember: Number(row.remember) === 1 }
}

/** Every open sign-in link of a person stops working (after a sign-in with one, a password reset, a disabled account). */
export function revokeMagicLinks(admin: Pick<App['admin'], 'db'>, userId: string) {
  try { admin.db.prepare("UPDATE magic_links SET used_at = ? WHERE user_id = ? AND kind = 'sign_in' AND used_at IS NULL").run(nowIso(), userId) } catch { /* no table */ }
}

/** Delete rows past the longest window (hourly, with the session cleanup). */
export function pruneMagicLinks(app: App, now = Date.now()): number {
  try { return Number(app.admin.db.prepare('DELETE FROM magic_links WHERE created_at < ?').run(new Date(now - KEEP_MS).toISOString()).changes) } catch { return 0 }
}
