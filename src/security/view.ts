// TES-767: a stored security event as the API, the MCP tools and the Studio show it: the stored fields, the user agent
// read (browser, bot), the network of the address, and one plain-English sentence that says what happened.
import type { StoredEvent } from './store.ts'
import { RESULT_LABEL, type Result } from './events.ts'
import { readUserAgent, uaLabel, type UaInfo } from './ua.ts'
import { networkCidr } from '../lib/ip-filter.ts'

export interface SecurityEvent extends StoredEvent {
  network: string | null
  /** The account's name (or address) when the event names a user. */
  userName?: string | null
  ua: UaInfo & { label: string }
  /** What happened, in one sentence ("Someone tried to sign in to an unknown account, ana@example.com"). */
  sentence: string
  /** "Wrong password", "Blocked by rule auto-ban", "Probe of a secret path" … */
  label: string
}

const METHOD_WORD: Record<string, string> = {
  password: 'with a password', magic_link: 'with a sign-in link', sso: 'with single sign-on', setup: 'by setting up the server', invitation: 'by accepting an invitation',
  site_address_handoff: 'after a site address change', link: 'with an email link',
}
const FACTOR_WORD: Record<string, string> = { totp: 'and an authenticator code', recovery_code: 'and a recovery code' }

function who(e: StoredEvent, name?: string | null): string {
  return name ?? e.account ?? 'an account'
}

/** The short label of an event (the Result column). */
export function eventLabel(e: StoredEvent): string {
  if (e.kind === 'sign_in') {
    if (e.result) return RESULT_LABEL[e.result as Result] ?? e.result
    const a = e.action.replace(/^auth\./, '').replace(/[._]/g, ' ')
    return a.charAt(0).toUpperCase() + a.slice(1)
  }
  if (e.kind === 'probe') return e.status && e.status < 400 ? 'Probe of a secret path' : 'Probe of a secret path, refused'
  if (e.kind === 'ban') return e.action === 'firewall.unban' ? 'Ban lifted' : 'Banned'
  if (e.kind === 'firewall') {
    if (e.action === 'firewall.rate_limit') return 'Rate limited'
    if (e.action === 'firewall.monitor') return 'Would be blocked (monitor)'
    if (e.action === 'firewall.log') return 'Matched a log rule'
    return e.rule === 'auto-ban' ? 'Refused: banned' : 'Blocked'
  }
  if (e.status === 401) return 'Refused: not signed in'
  if (e.status === 403) return 'Refused: not allowed'
  if (e.status === 429) return 'Refused: too many requests'
  return `Refused (${e.status})`
}

/** One sentence of what happened, for people and agents. `name`: the account's name when the caller knows it. */
export function eventSentence(e: StoredEvent, ua: UaInfo & { label: string }, name?: string | null): string {
  const s = sentenceOf(e, ua, name).replace(/ \./g, '.').replace(/ ,/g, ',')
  return s.charAt(0).toUpperCase() + s.slice(1)
}
function sentenceOf(e: StoredEvent, ua: UaInfo & { label: string }, name?: string | null): string {
  const from = [e.ip ? `from ${e.ip}` : null, e.country ? `(${e.country})` : null].filter(Boolean).join(' ')
  const client = ua.bot ? ua.bot.name : ua.class === 'unknown' ? 'a client without a user agent' : ua.label
  const times = e.count > 1 ? `, ${e.count} times` : ''
  const m = e.method ? ` ${METHOD_WORD[e.method] ?? `with ${e.method.replace(/_/g, ' ')}`}${e.factor ? ` ${FACTOR_WORD[e.factor] ?? ''}` : ''}` : ''
  if (e.kind === 'sign_in') {
    switch (e.result) {
      case 'success': return `${who(e, name)} signed in${m} ${from} using ${client}.`.replace(/\s+/g, ' ')
      case 'password': return `Someone tried to sign in to ${who(e, name)} with a wrong password ${from}${times}.`.replace(/\s+/g, ' ')
      case 'unknown_account': return `Someone tried to sign in${m} to ${e.account ? e.account : 'an address'}, which has no account, ${from}${times}.`.replace(/\s+/g, ' ')
      case 'account_disabled': return `Someone tried to sign in to ${who(e, name)}, a disabled account, ${from}${times}.`.replace(/\s+/g, ' ')
      case 'account_inactive': return `Someone tried to sign in to ${who(e, name)}, an account that is not active yet, ${from}${times}.`.replace(/\s+/g, ' ')
      case 'two_factor': return `The password for ${who(e, name)} was right, but the two-factor code was wrong ${from}${times}.`.replace(/\s+/g, ' ')
      case 'locked': return `Sign-in to ${who(e, name)} is locked for 15 minutes after too many failed attempts ${from}.`.replace(/\s+/g, ' ')
      case 'rate_limited': return `A sign-in${e.account ? ` to ${e.account}` : ''} was refused before the password was checked: too many attempts ${from}${times}.`.replace(/\s+/g, ' ')
      case 'link_expired': return `An expired sign-in link for ${who(e, name)} was opened ${from}.`.replace(/\s+/g, ' ')
      case 'link_used': return `A sign-in link for ${who(e, name)} that was used already was opened again ${from}.`.replace(/\s+/g, ' ')
      case 'link_invalid': return `An invalid sign-in link was opened ${from}${times}.`.replace(/\s+/g, ' ')
      case 'other_browser': return `A sign-in link for ${who(e, name)} was opened in another browser than the one that asked for it ${from}.`.replace(/\s+/g, ' ')
    }
    if (e.result === 'address_not_allowed') { // TES-993: Allowed addresses
      const via = e.details?.via, token = typeof e.details?.token === 'string' ? `the token ${e.details.token}` : 'a token or an agent'
      return via === 'token' ? `A request with ${token} was refused ${from}: the address is not allowed${times}.`.replace(/\s+/g, ' ')
        : via === 'session' ? `${who(e, name)} was refused ${from}: the address is not allowed${times}. They are still signed in.`.replace(/\s+/g, ' ')
        : `An attempt to sign in was refused ${from} before the password was checked: the address is not allowed${times}.`.replace(/\s+/g, ' ')
    }
    if (e.action === 'auth.logout') return `${who(e, name)} signed out ${from}.`.replace(/\s+/g, ' ')
    if (e.action === 'auth.magic_link_sent') return `A sign-in link was sent to ${who(e, name)}, asked for ${from}.`.replace(/\s+/g, ' ')
    if (e.action === 'auth.magic_link_requested') return `A sign-in link was asked for ${e.account ?? 'an address'} ${from}; no link was sent.`.replace(/\s+/g, ' ')
    if (e.action === 'auth.password.reset_requested') return `A password reset was asked for ${who(e, name)} ${from}.`.replace(/\s+/g, ' ')
    if (e.action === 'auth.password.reset') return `The password of ${who(e, name)} was reset ${from}.`.replace(/\s+/g, ' ')
    return `${eventLabel(e)}: ${who(e, name)} ${from}.`.replace(/\s+/g, ' ')
  }
  const req = [e.httpMethod, e.path].filter(Boolean).join(' ')
  if (e.kind === 'probe') return `${client} ${from} asked for ${e.path}, a secret path scanners try${times}; the server answered ${e.status ?? '-'}.`.replace(/\s+/g, ' ')
  if (e.kind === 'ban') {
    const until = typeof e.details?.until === 'string' ? ` until ${e.details.until}` : ''
    if (e.action === 'firewall.unban') return `The ban of ${e.ip} was lifted${e.scope ? ` in project ${e.scope}` : ''}.`
    return `${e.ip} was banned${e.scope ? ` in project ${e.scope}` : ''}${until}: ${String(e.details?.reason ?? 'by an administrator')}.`
  }
  if (e.kind === 'firewall') {
    const what = e.action === 'firewall.rate_limit' ? 'rate limited' : e.action === 'firewall.monitor' ? 'matched (monitor mode, not blocked)' : e.action === 'firewall.log' ? 'logged' : 'blocked'
    return `The firewall ${what} ${req} ${from} by ${client}${e.rule ? `, rule ${e.rule}` : ''}${times}.`.replace(/\s+/g, ' ')
  }
  return `${req} ${from} by ${client} was answered ${e.status}${times}.`.replace(/\s+/g, ' ')
}

/** A stored event with its reading, network and sentence. `lists`: the firewall's active user-agent lists. */
export function viewEvent(e: StoredEvent, o: { lists?: Record<string, string[]>; name?: (userId: string) => string | null } = {}): SecurityEvent {
  const info = readUserAgent(e.userAgent, o.lists)
  const ua = { ...info, label: uaLabel(info) }
  const name = e.userId && o.name ? o.name(e.userId) : null
  return { ...e, network: networkCidr(e.ip), ...(e.userId ? { userName: name } : {}), ua, label: eventLabel(e), sentence: eventSentence(e, ua, name) }
}
