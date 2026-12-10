// 2026-12-01: "New sign-in to your Separe account", a security notice to the account's address when someone signs in
// to the Studio from a device the account has not signed in from before (docs/reference/emails.md
// § New sign-in). Called by startSession() (src/server/routes/auth.ts) for every sign-in method, before the session
// exists; it never throws and never waits for the mail transport.
//
// The rule:
//   - device: the browser family and operating system of the user agent ("Chrome on macOS"); network: the IPv4 /24 or
//     IPv6 /48 of the client address (clientIp(), so SEPARE_TRUSTED_PROXIES applies). Both are kept per account in
//     `sign_in_devices` as HMACs with a key of this server (migration 030), seen for 400 days.
//   - A notice goes out when the device is new for the account (TES-695: a known device on a new
//     network sends none; dynamic addresses made that noisy. The network is still recorded and named in the notice
//     and the sign-in history), unless:
//       the sign-in starts an account or continues a session the person already has (first-run setup, an accepted
//         invitation, the site address handoff);
//       it is the account's first sign-in (nothing known yet and no earlier sign-in);
//       the browser carries a valid known-browser cookie of this account (DEVICE_COOKIE, src/auth/magic-link.ts: it
//         signed in here before, within 180 days and since the last password reset or "sign out everywhere");
//       the same device had a notice in the last 24 hours (at most one a day per account and device).
//   - Accounts without rows (servers upgraded to this version) learn first from what the database already has: their
//     open sessions and the successful sign-ins the activity log keeps (90 days by default).
import type { App } from '../server/context.ts'
import type { User } from '../store/types.ts'
import { deviceOf, type DeviceInfo } from '../identity/device.ts'
import { privateIp } from '../lib/ip-privacy.ts'
import { subKey, hmacHex } from '../lib/keys.ts'
import { secretKeyFile } from '../setup/secret-key.ts'
import { securityNoticeEmail } from '../email/templates.ts'
import { sessionsUrl } from '../email/notices.ts'
import { countryText, deviceText } from '../email/details.ts'

const DAY = 864e5
/** One notice per account and device in this window. */
export const NOTICE_EVERY_MS = DAY
/** Devices and networks not seen for this long are forgotten (the session cleanup job). */
export const SIGN_IN_DEVICE_KEEP_MS = 400 * DAY
/** Sign-ins that never send the notice: they start an account or continue a session the person already has. */
export const QUIET_METHODS: ReadonlySet<string> = new Set(['setup', 'invitation', 'site_address_handoff'])

/** The device of a sign-in as compared: browser family and operating system. */
export const deviceKeyOf = (d: Pick<DeviceInfo, 'browser' | 'os'>) => `${d.browser}|${d.os ?? ''}`
/** The network of an address as compared: an IPv4 /24, an IPv6 /48 (the activity log's truncation); null without one. */
export const networkOf = (ip: string | null | undefined): string | null => (ip && !ip.startsWith('h:') ? privateIp(ip, 'truncate', null) : null)

export interface SignInCheck {
  notify: boolean
  /** Why: new (a notice), quiet_method, first, known_browser, known, daily_limit. */
  reason: 'new' | 'quiet_method' | 'first' | 'known_browser' | 'known' | 'daily_limit'
  newDevice: boolean
  newNetwork: boolean
}
export interface SignInFacts { ip: string | null; userAgent: string | null; method: string; /** a valid DEVICE_COOKIE of this account */ knownBrowser: boolean; now?: number }

type Row = { kind: string; key_hash: string; notified_at: string | null }

function hasher(app: App, userId: string) {
  const k = subKey('sign-in-devices', secretKeyFile(app.config))
  return (kind: 'device' | 'network', value: string) => hmacHex(k, `${kind}\n${userId}\n${value}`)
}

function remember(app: App, userId: string, kind: 'device' | 'network', hash: string, at: string) {
  app.admin.db.prepare('INSERT INTO sign_in_devices (user_id, kind, key_hash, first_seen_at, last_seen_at) VALUES (?,?,?,?,?) ON CONFLICT (user_id, kind, key_hash) DO UPDATE SET last_seen_at = excluded.last_seen_at')
    .run(userId, kind, hash, at, at)
}

/** An account without rows learns its open sessions and the successful sign-ins the activity log keeps. */
function learnHistory(app: App, user: User, hash: ReturnType<typeof hasher>, at: string): Row[] {
  const seen = new Map<string, Row>()
  const add = (kind: 'device' | 'network', value: string | null) => {
    if (!value) return
    const h = hash(kind, value)
    seen.set(`${kind}:${h}`, { kind, key_hash: h, notified_at: null })
  }
  for (const s of app.identity.store.sessions(user.id, app.admin.sessionLimits())) {
    if (s.userAgent) add('device', deviceKeyOf(deviceOf(s.userAgent)))
    add('network', networkOf(s.ip))
  }
  for (const e of app.activity.store.signIns(user.id, { offset: 0, limit: 200 }).events) {
    if (e.action !== 'auth.login') continue
    const d = (e.details as { device?: DeviceInfo } | null)?.device
    if (d?.browser || e.userAgent) add('device', deviceKeyOf(d?.browser ? d : deviceOf(e.userAgent)))
    add('network', networkOf(e.ip))
  }
  for (const r of seen.values()) remember(app, user.id, r.kind as 'device' | 'network', r.key_hash, at)
  return [...seen.values()]
}

/**
 * Record this sign-in's device and network for the account and decide whether it gets the notice (claiming the daily
 * slot of the device when it does). Call it before the new session exists.
 */
export function checkSignIn(app: App, user: User, s: SignInFacts): SignInCheck {
  const now = s.now ?? Date.now()
  const at = new Date(now).toISOString()
  const hash = hasher(app, user.id)
  const device = hash('device', deviceKeyOf(deviceOf(s.userAgent)))
  const net = networkOf(s.ip)
  const network = net ? hash('network', net) : null
  let rows = app.admin.db.prepare('SELECT kind, key_hash, notified_at FROM sign_in_devices WHERE user_id = ?').all(user.id) as Row[]
  if (!rows.length) rows = learnHistory(app, user, hash, at)
  const first = !rows.length && !user.lastLoginAt
  const deviceRow = rows.find((r) => r.kind === 'device' && r.key_hash === device)
  const newDevice = !deviceRow
  const newNetwork = !!network && !rows.some((r) => r.kind === 'network' && r.key_hash === network)
  remember(app, user.id, 'device', device, at)
  if (network) remember(app, user.id, 'network', network, at)
  const out = (reason: SignInCheck['reason'], notify = false): SignInCheck => ({ notify, reason, newDevice, newNetwork })
  if (QUIET_METHODS.has(s.method.split('+')[0])) return out('quiet_method')
  if (first) return out('first')
  if (s.knownBrowser) return out('known_browser')
  if (!newDevice) return out('known') // TES-695: a known device on a new network is not news
  // The daily slot of this device, claimed with one conditional write (several server processes send once between them).
  const claimed = Number(app.admin.db.prepare("UPDATE sign_in_devices SET notified_at = ? WHERE user_id = ? AND kind = 'device' AND key_hash = ? AND (notified_at IS NULL OR notified_at < ?)")
    .run(at, user.id, device, new Date(now - NOTICE_EVERY_MS).toISOString()).changes)
  return claimed ? out('new', true) : out('daily_limit')
}

/**
 * TES-767: is this country new for the account? Only when the account signed in before from a known country (the
 * last 200 sign-ins of the activity log): a first sign-in, or one without a country database, is never "new".
 */
export function isNewCountry(app: App, userId: string, country: string | null | undefined): boolean {
  if (!country) return false
  const seen = new Set<string>()
  for (const e of app.activity.store.signIns(userId, { offset: 0, limit: 200 }).events) {
    const c = e.action === 'auth.login' ? (e.details as { country?: unknown } | null)?.country : null
    if (typeof c === 'string' && c) seen.add(c)
  }
  return seen.size > 0 && !seen.has(country)
}

/** The notice for a check that says so. Never throws; the transport's answer is not waited for. */
export function sendNewSignInNotice(app: App, user: User, check: SignInCheck, s: { method: string; userAgent: string | null; country: string | null }) {
  const device = deviceText(s.userAgent) ?? 'an unknown device'
  const where = countryText(s.country)
  let host = app.config.publicUrl
  try { host = new URL(app.config.publicUrl).host || host } catch { /* as is */ }
  const what = check.newNetwork ? 'this device and this network' : 'this device'
  const msg = securityNoticeEmail({
    to: user.email,
    event: 'New sign-in to your Separe account',
    detail: `There was a new sign-in to your Separe account on ${host} from ${device}${where ? ` in ${where}` : ''}. Your account has not signed in from ${what} before.`,
    ifNotYou: 'If this was you, there is nothing to do. If it was not, change your password now, which signs out your other sessions, and sign out any session you do not know in Account › Sessions.',
    url: sessionsUrl(app),
    details: app.identity.details({ to: user.email, method: s.method, request: true,
      more: [{ label: 'New for this account', value: check.newNetwork ? 'Device and network' : 'Device (browser and system)' }] }),
  })
  void app.identity.mailer.send(msg).catch((e) => console.error('[separe] new sign-in notice', (e as Error).message))
}

/** Forget devices and networks not seen for SIGN_IN_DEVICE_KEEP_MS (the session cleanup job). */
export function pruneSignInDevices(app: App, now = Date.now()): number {
  try { return Number(app.admin.db.prepare('DELETE FROM sign_in_devices WHERE last_seen_at < ?').run(new Date(now - SIGN_IN_DEVICE_KEEP_MS).toISOString()).changes) } catch { return 0 }
}
