// 2026-12-01: the technical details of account and security emails: the "Details" block of the layout
// (src/email/templates.ts, `details` of every template). The top of an email says what happened and what to do; the
// details say when, which account, who did it and through what, and from where. docs/reference/emails.md § Details.
//
//   accountDetails(app.admin, { to, server, by, method, request: true })   the rows of one email
//   emailDetails(facts)                                                     the same from explicit facts (tests, previews)
//
// Rules:
//   - Only facts the server has. A row whose value is unknown is left out; nothing is looked up over the network.
//   - The request facts (IP address, location, device) come from the request context
//     (src/identity/request.ts): the client address of clientIp() under SEPARE_TRUSTED_PROXIES, the user agent, and the
//     country of a trusted proxy's geo header or of the local GeoIP database (SEPARE_GEOIP_DB). They are added only with
//     `request: true`: when the recipient is the person whose account it is and the request was made on that account
//     (their own change, a sign-in, a link asked for their address). Mail about someone else's act (an administrator's
//     change, a new admin token told to the administrators, an invitation) says who and through what, not from where.
//   - The time in the recipient's zone (Account › Notifications, else the one zone their projects share) and in UTC;
//     UTC alone when the server knows no zone for them.
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import type { EmailDetail } from './templates.ts'
import { currentRequest } from '../identity/request.ts'
import { deviceOf } from '../identity/device.ts'
import { geoip } from '../firewall/geoip.ts'
import { digestSchedule } from './notifications.ts'

export type { EmailDetail }

/** What a details block can say. Every field is optional; an empty one is left out. */
export interface DetailFacts {
  /** When it happened (ms); default now. */
  at?: number
  /** The recipient's IANA time zone; UTC is always shown. */
  timeZone?: string | null
  /** The account the email is about. */
  account?: string | null
  /** Who did it: a person, an app or agent, or "Separe server". */
  by?: string | null
  /** Through what: the Studio, MCP, the API, the command line. */
  via?: string | null
  /** How the person signed in (a sign-in method key: password, magic_link, password+totp…). */
  method?: string | null
  ip?: string | null
  /** ISO 3166-1 alpha-2. */
  country?: string | null
  userAgent?: string | null
  /** The public URL of the server. */
  server?: string | null
  /** Rows of the email itself (an app's name, why it was sent), after who and how. */
  more?: EmailDetail[]
}

/** "2026-12-01 14:03:12 UTC", or "2026-12-01 15:03:12 Europe/Bratislava (2026-12-01 14:03:12 UTC)". */
export function whenText(at: number, timeZone?: string | null): string {
  const d = new Date(at)
  const iso = d.toISOString()
  const utc = `${iso.slice(0, 10)} ${iso.slice(11, 19)} UTC`
  if (!timeZone || timeZone === 'UTC' || timeZone === 'Etc/UTC') return utc
  try {
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' })
      .formatToParts(d).map((x) => [x.type, x.value]))
    return `${p.year}-${p.month}-${p.day} ${p.hour}:${p.minute}:${p.second} ${timeZone} (${utc})`
  } catch { return utc }
}

/** "Firefox on macOS", "Safari on iOS (phone)", "Unknown browser"; null without a user agent. */
export function deviceText(ua: string | null | undefined): string | null {
  if (!ua) return null
  const d = deviceOf(ua)
  const browser = d.type === 'script' ? 'A script or command-line client' : d.browser === 'Browser' || d.browser === 'Unknown' ? 'Unknown browser' : d.browser
  return `${browser}${d.os ? ` on ${d.os}` : ''}${d.type === 'mobile' ? ' (phone)' : d.type === 'tablet' ? ' (tablet)' : ''}`
}

const regions = (() => { try { return new Intl.DisplayNames(['en'], { type: 'region' }) } catch { return null } })()
/** "Slovakia" for SK (the code when the name is unknown). */
export function countryText(code: string | null | undefined): string | null {
  if (!code || !/^[A-Z]{2}$/.test(code)) return null
  try { return regions?.of(code) ?? code } catch { return code }
}

const METHODS: Record<string, string> = { password: 'Password', magic_link: 'Sign-in link by email', setup: 'First-run setup', invitation: 'Accepted invitation', site_address_handoff: 'Site address change' }
/** "Password and a two-factor code" for password+totp. */
export function methodText(m: string | null | undefined): string | null {
  if (!m) return null
  const [first, second] = m.split('+')
  const base = METHODS[first] ?? first
  return second === 'totp' ? `${base} and a two-factor code` : second === 'recovery_code' ? `${base} and a recovery code` : base
}

const VIA: Record<string, string> = { studio: 'Studio', mcp: 'MCP', api: 'API', cli: 'Command line', plugin: 'Plugin', webhook: 'Webhook', system: 'Separe server' }

/**
 * The rows, in a fixed order: when, account, who, how, why; then where from; then the server. TES-695 (owner,
 * 2026-12-02): the raw user agent is not a row; Device says the same in words.
 */
export function emailDetails(f: DetailFacts): EmailDetail[] {
  const rows: (EmailDetail | null)[] = [
    { label: 'When', value: whenText(f.at ?? Date.now(), f.timeZone) },
    f.account ? { label: 'Account', value: f.account } : null,
    f.by ? { label: 'Done by', value: f.by } : null,
    f.via ? { label: 'Via', value: f.via } : null,
    methodText(f.method) ? { label: 'Sign-in method', value: methodText(f.method)! } : null,
    ...(f.more ?? []),
    deviceText(f.userAgent) ? { label: 'Device', value: deviceText(f.userAgent)! } : null,
    f.ip ? { label: 'IP address', value: f.ip } : null,
    countryText(f.country) ? { label: 'Location', value: `${countryText(f.country)} (from the IP address)` } : null,
    f.server ? { label: 'Server', value: f.server } : null,
  ]
  return rows.filter((r): r is EmailDetail => !!r && !!r.value)
}

/**
 * Who acted, for "Done by": a person's address (and the agent acting for them), or an API token by its label.
 * `role` is added after a person ("administrator" for an administrator's change to someone else's account).
 */
export function principalText(p: Principal | null | undefined, role?: string): string | null {
  if (!p) return null
  if (p.kind === 'user') return `${p.user.email}${role ? ` (${role})` : ''}${p.agent ? `, through ${p.agent.label ? `the agent “${p.agent.label}”` : 'an agent'}` : ''}`
  if (p.kind === 'token') return `The API token “${p.token.label}”`
  return null
}

/** The facts of the request being served (none outside a request: a job, the CLI). */
export function requestFacts(): { ip: string | null; userAgent: string | null; country: string | null; via: string | null } {
  const r = currentRequest()
  const ip = r.ip && r.ip !== 'local' ? r.ip : null
  let country: string | null = null
  try { country = r.country?.() ?? null } catch { /* no geo header */ }
  if (!country && ip) { try { country = geoip()?.country(ip) || null } catch { /* no database */ } }
  let via: string | null = null
  try {
    const m = r.meta?.()
    if (m) via = `${VIA[m.via] ?? m.via}${m.client && m.via !== 'studio' ? ` (${m.client})` : ''}`
  } catch { /* outside a request */ }
  return { ip, userAgent: r.userAgent ?? null, country, via }
}

export interface AccountDetailsInput {
  /** The recipient (their time zone is looked up by this address). */
  to: string
  /** The server's public URL. */
  server: string
  /** The account the email is about, when it is not the recipient's own (an admin notice); default `to`. */
  account?: string | null
  by?: string | null
  method?: string | null
  /** Add where the request came from (IP address, location, device): see the rules at the top. */
  request?: boolean
  more?: EmailDetail[]
  at?: number
}

/** The details of an account or security email sent now, from the request being served. Never throws. */
export function accountDetails(admin: App['admin'], o: AccountDetailsInput): EmailDetail[] {
  try {
    let timeZone: string | null = null
    try { const u = admin.userByEmail(o.to); if (u) timeZone = digestSchedule({ admin }, u).timeZone } catch { /* UTC */ }
    const r = requestFacts()
    return emailDetails({
      at: o.at, timeZone, account: o.account === undefined ? o.to : o.account, by: o.by, via: r.via, method: o.method, more: o.more, server: o.server,
      ...(o.request ? { ip: r.ip, country: r.country, userAgent: r.userAgent } : {}),
    })
  } catch { return [] }
}
