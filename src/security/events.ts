// TES-767: the vocabulary of the security log (src/security/log.ts): what an event is, how a sign-in ended, the type
// of a hit in Live traffic, and the privacy rule for the attempted account.
import { isEmail } from '../email/mailer.ts'

/**
 *   sign_in   every auth.* event of the activity log (sign-ins, failures, sign-outs, resets, links, two-factor,
 *             step-up), plus attempts for addresses without an account
 *   firewall  a firewall decision: block, rate limit, monitor (would block or limit), a banned client refused
 *   probe     a request for a secret path that a scanner tries (/.env, /.git/config, …)
 *   denied    an anonymous request answered 401, 403 or 429 by the API itself
 *   ban       a client was banned (by hand or by auto-ban), or a ban was lifted
 */
export const KINDS = ['sign_in', 'firewall', 'probe', 'denied', 'ban'] as const
export type Kind = typeof KINDS[number]
/** The kinds Live traffic shows (sign-ins too); all of them need the firewall module except sign_in. */
export const TRAFFIC_KINDS: readonly Kind[] = ['firewall', 'probe', 'denied', 'ban']

/** How a sign-in event ended. */
export const RESULTS = [
  'success', 'password', 'unknown_account', 'account_disabled', 'account_inactive', 'two_factor', 'locked', 'rate_limited',
  'link_expired', 'link_used', 'link_invalid', 'other_browser', 'address_not_allowed', 'sso_refused',
] as const
export type Result = typeof RESULTS[number]
export const RESULT_LABEL: Record<Result, string> = {
  success: 'Succeeded', password: 'Wrong password', unknown_account: 'Unknown account', account_disabled: 'Account disabled', account_inactive: 'Account not active',
  two_factor: 'Two-factor code wrong', locked: 'Locked out', rate_limited: 'Refused: too many attempts', link_expired: 'Link expired', link_used: 'Link already used',
  link_invalid: 'Link invalid', other_browser: 'Link from another browser', address_not_allowed: 'Refused: address not allowed', sso_refused: 'Refused by single sign-on',
}
/** The results that are failures (for counts and the "failures" series). */
export const FAILED: ReadonlySet<string> = new Set(RESULTS.filter((r) => r !== 'success'))

/** The first factor of a sign-in. */
export const METHODS = ['password', 'magic_link', 'sso', 'setup', 'invitation', 'site_address_handoff', 'link', 'password_reset'] as const
export const FACTORS = ['totp', 'recovery_code'] as const

/** What a hit in Live traffic is, by icon and word (never by colour alone). */
export const HITS = ['person', 'bot', 'agent', 'warning', 'blocked'] as const
export type Hit = typeof HITS[number]

/** The user agent of a client, read: a browser, a known crawler or AI bot, an HTTP library, or nothing. */
export const UA_CLASSES = ['browser', 'bot', 'ai', 'tool', 'unknown'] as const
export type UaClass = typeof UA_CLASSES[number]

/**
 * The privacy rule: the address someone typed is kept only when it is a valid email address, so a password typed into
 * the email field is never stored. Lower case, at most 254 characters.
 */
export function attemptedIdentifier(v: unknown): string | null {
  if (typeof v !== 'string') return null
  const s = v.trim().toLowerCase()
  return s.length <= 254 && isEmail(s) ? s : null
}

/** "password+totp" → { method: password, factor: totp }. */
export function splitMethod(m: unknown): { method: string | null; factor: string | null } {
  if (typeof m !== 'string' || !m) return { method: null, factor: null }
  const [method, factor] = m.split('+')
  return { method: method.slice(0, 40), factor: factor ? factor.slice(0, 40) : null }
}

/** A sign-in failure reason as the activity log writes it (`reason` of auth.login_failed) → a result. */
export function resultOf(reason: unknown): Result {
  const r = String(reason ?? '')
  if (r === 'password') return 'password'
  if (r === 'two_factor') return 'two_factor'
  if (r === 'account disabled') return 'account_disabled'
  if (r.startsWith('account ') || r === 'account_inactive') return 'account_inactive'
  if (r === 'link_expired' || r === 'link_used' || r === 'other_browser' || r === 'link_invalid') return r
  if (r.startsWith('sso_')) return 'sso_refused' // TES-582
  if (r === 'unknown_account' || r === 'rate_limited' || r === 'locked') return r
  return 'password'
}
