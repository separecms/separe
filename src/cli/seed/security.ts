// TES-767: the Demo site's security log (Server admin › Security › Sign-ins and Live traffic): a week of sign-ins of
// the demo team (a new device, two-factor, Remember me), failed attempts, a lockout, sign-in links, password spraying
// against addresses that have no account, probes of secret paths, firewall decisions, refused requests and a ban.
// The members of the demo organization joined before that week, so its administrators see theirs (Organization settings ›
// Sign-ins), and the lockout is a sign-in alert in the Inbox.
// Addresses are documentation ranges (RFC 5737, RFC 3849): none of them is a real client.
import type { App } from '../../server/context.ts'
import { newId } from '../../lib/ids.ts'
import { ipHex } from '../../lib/ip-filter.ts'
import { firewall } from '../../firewall/index.ts'
import { orgAdministrators } from '../../email/notices.ts'
import { SIGN_IN_ALERTS_KEY, type SignInAlert } from '../../security/alerts.ts'
import { securityLog } from '../../security/log.ts'
import { readUserAgent } from '../../security/ua.ts'
import type { SecurityRow } from '../../security/store.ts'

const UA = {
  chromeMac: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_5) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
  firefoxWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:133.0) Gecko/20100101 Firefox/133.0',
  safariPhone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
  edgeWin: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0',
  python: 'python-requests/2.32.3',
  curl: 'curl/8.7.1',
  gpt: 'Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)',
  scanner: 'Mozilla/5.0 (compatible; PathScanner/2.1)',
}

/** The address the demo bans (password spraying), for the docs and tests. */
export const DEMO_BANNED_IP = '203.0.113.66'
/** Addresses that were tried and have no account (only valid email addresses are ever stored). */
export const DEMO_UNKNOWN_ACCOUNTS = ['admin@example.com', 'root@example.com', 'test@example.com', 'info@example.com', 'webmaster@example.com', 'support@example.com']

interface Ev extends Partial<SecurityRow> { ago: number; kind: string; action: string }

/** Traffic actions are built like the recorder builds them (src/security/log.ts observe); they are not activity-log actions. */
const fwAction = (a: 'block' | 'rate_limit' | 'monitor') => `firewall.${a}`
const denied = (status: number) => `denied.${status}`

export function seedSecurityLog(app: App, people: { owner: { id: string; email: string }; team: { id: string; email: string; key: string }[] }): number {
  const log = securityLog(app)
  const now = Date.now()
  const H = 3_600_000, M = 60_000
  const user = (key: string) => people.team.find((p) => p.key === key)
  const lists = log.lists()
  const ev: Ev[] = []
  const signIn = (ago: number, u: { id: string; email: string }, ip: string, country: string, ua: string, more: Partial<SecurityRow> = {}) =>
    ev.push({ ago, kind: 'sign_in', action: 'auth.login', result: 'success', method: 'password', userId: u.id, identifier: u.email, ip, country, userAgent: ua, sessionId: newId('ses'), ...more })
  const failed = (ago: number, u: { id: string; email: string } | null, identifier: string, result: string, ip: string, country: string, ua: string, more: Partial<SecurityRow> = {}) =>
    ev.push({ ago, kind: 'sign_in', action: 'auth.login_failed', hit: 'warning', result, method: 'password', userId: u?.id ?? null, identifier, ip, country, userAgent: ua, ...more })

  // The owner: every working day from the office, once from a new laptop at home (Remember me).
  for (let d = 6; d >= 0; d--) signIn(d * 24 * H + 9 * H, people.owner, '198.51.100.24', 'DE', UA.chromeMac, { details: { remember: false } })
  signIn(26 * H, people.owner, '203.0.113.40', 'NL', UA.firefoxWin, { details: { remember: true, newDevice: true, newCountry: true } })
  // The team: two-factor, a phone, sign-in links.
  const mira = user('mira'), leo = user('leo'), sam = user('sam'), lena = user('lena')
  if (mira) {
    signIn(3 * H, mira, '198.51.100.31', 'AT', UA.safariPhone, { factor: 'totp', details: { remember: true } })
    failed(3 * H + 2 * M, mira, mira.email, 'two_factor', '198.51.100.31', 'AT', UA.safariPhone, { factor: 'totp' })
    ev.push({ ago: 30 * H, kind: 'sign_in', action: 'auth.login_failed', hit: 'warning', result: 'link_expired', method: 'magic_link', userId: mira.id, identifier: mira.email, ip: '198.51.100.31', country: 'AT', userAgent: UA.safariPhone })
    signIn(29 * H, mira, '198.51.100.31', 'AT', UA.safariPhone, { method: 'magic_link' })
  }
  if (leo) {
    failed(5 * H, leo, leo.email, 'password', '198.51.100.52', 'CZ', UA.edgeWin, { count: 2 })
    signIn(5 * H - 3 * M, leo, '198.51.100.52', 'CZ', UA.edgeWin)
  }
  if (lena) signIn(50 * H, lena, '2001:db8:4a1::17', 'DE', UA.firefoxWin)

  // Password spraying from one address: unknown accounts, then a real one until it locks.
  DEMO_UNKNOWN_ACCOUNTS.forEach((a, i) => failed(2 * H - i * 2 * M, null, a, 'unknown_account', DEMO_BANNED_IP, 'RU', UA.python, { count: 3 + (i % 3) }))
  if (sam) {
    failed(2 * H - 14 * M, sam, sam.email, 'password', DEMO_BANNED_IP, 'RU', UA.python, { count: 9 })
    ev.push({ ago: 2 * H - 15 * M, kind: 'sign_in', action: 'auth.login_failed', hit: 'warning', result: 'locked', method: 'password', userId: sam.id, identifier: sam.email, ip: DEMO_BANNED_IP, country: 'RU', userAgent: UA.python, details: { locked: true } })
    failed(2 * H - 16 * M, sam, sam.email, 'rate_limited', DEMO_BANNED_IP, 'RU', UA.python, { count: 6 })
  }
  ev.push({ ago: 2 * H - 16 * M, kind: 'firewall', action: fwAction('rate_limit'), hit: 'blocked', httpMethod: 'POST', path: '/v1/auth/login', status: 429, rule: 'protect-sign-in/sign-in-rate', userAgent: UA.python, ip: DEMO_BANNED_IP, country: 'RU', count: 41, details: { ms: 0.4, group: 'auth', reason: 'rate limit: 20 per 60 s by ip' } })
  ev.push({ ago: 50 * M, kind: 'firewall', action: fwAction('block'), hit: 'blocked', httpMethod: 'POST', path: '/v1/auth/login', status: 403, rule: 'auto-ban', userAgent: UA.python, ip: DEMO_BANNED_IP, country: 'RU', count: 12, details: { ms: 0.2, group: 'auth', reason: 'banned' } })
  // Unknown addresses that asked for sign-in links and password resets (no link or mail was sent).
  ev.push({ ago: 7 * H, kind: 'sign_in', action: 'auth.magic_link_requested', hit: 'warning', result: 'unknown_account', method: 'magic_link', identifier: 'ceo@example.com', ip: '192.0.2.77', country: 'US', userAgent: UA.chromeMac })
  ev.push({ ago: 20 * H, kind: 'sign_in', action: 'auth.password.reset_requested', hit: 'warning', result: 'unknown_account', method: 'password_reset', identifier: 'billing@example.com', ip: '192.0.2.77', country: 'US', userAgent: UA.chromeMac })

  // Scanners: probes of secret paths, refused API calls, an AI crawler the firewall blocks.
  for (const [i, p] of ['/.env', '/.git/config', '/config.json', '/.aws/credentials', '/backup.sql', '/phpinfo.php', '/server-status'].entries()) {
    ev.push({ ago: 4 * H - i * M, kind: 'probe', action: 'probe', hit: 'warning', httpMethod: 'GET', path: p, status: 404, userAgent: UA.scanner, ip: '192.0.2.150', country: 'SG', count: 1 + (i % 2), details: { ms: 0.8, group: 'other' } })
  }
  ev.push({ ago: 26 * H, kind: 'probe', action: 'probe', hit: 'warning', httpMethod: 'GET', path: '/.env', status: 404, userAgent: UA.curl, ip: '2001:db8:beef::9', country: 'BR', details: { ms: 0.6, group: 'other' } })
  ev.push({ ago: 40 * M, kind: 'denied', action: denied(401), hit: 'warning', httpMethod: 'GET', path: '/v1/projects/:pid/members', status: 401, userAgent: UA.curl, ip: '192.0.2.150', country: 'SG', count: 4, details: { ms: 1.1, group: 'admin' } })
  ev.push({ ago: 90 * M, kind: 'firewall', action: fwAction('block'), hit: 'blocked', httpMethod: 'GET', path: '/p/:pid/:ver/data/query/:dataset', status: 403, rule: 'ai-training/ai-training', userAgent: UA.gpt, ip: '198.51.100.200', country: 'US', count: 18, details: { ms: 0.3, group: 'query', dataset: 'production' } })
  ev.push({ ago: 6 * H, kind: 'firewall', action: fwAction('monitor'), hit: 'warning', httpMethod: 'POST', path: '/v1/auth/login', status: 401, rule: 'protect-sign-in/sign-in-tools', userAgent: UA.curl, ip: '192.0.2.31', country: 'GB', details: { ms: 0.5, group: 'auth', reason: 'monitor: an HTTP tool on sign-in' } })

  const rows: SecurityRow[] = ev.map((e) => {
    const ts = new Date(now - e.ago).toISOString()
    const { ago: _ago, ...rest } = e
    return {
      id: newId('sev'), ts, lastTs: ts, count: 1, hit: 'person', ...rest,
      ipHex: ipHex(e.ip ?? null), uaClass: readUserAgent(e.userAgent ?? null, lists).class,
      ...(e.count && e.count > 1 ? { lastTs: new Date(now - e.ago + Math.min(e.ago - 1000, e.count * 20_000)).toISOString() } : {}),
    } as SecurityRow
  })
  rows.sort((a, b) => a.ts.localeCompare(b.ts))
  log.store.write(rows, [])
  // The sprayer is banned on the whole server for a week (Live traffic › Bans), which records its ban event too.
  const fw = firewall(app)
  fw.ban('*', DEMO_BANNED_IP, 7 * 86_400, 'Password spraying against unknown accounts (demo)')
  fw.flushBans() // now: the seed's process may end before the deferred write
  log.flush()
  return rows.length + 1
}

/**
 * The demo people joined the demo organization before the week of the log (a membership only gets older, never newer),
 * and the attack on Sam's account is an alert its administrators have in their Inbox. It is written as told already: no
 * email goes out. Not over the alerts of a server that has some.
 */
export function seedOrganizationSignIns(app: App, organizationId: string, people: { ownerId: string; team: string[]; attacked: string | null }): void {
  const joined = new Date(Date.now() - 30 * 86_400_000).toISOString()
  const stmt = app.admin.db.prepare('UPDATE organization_members SET created_at = ? WHERE organization_id = ? AND user_id = ? AND created_at > ?')
  for (const id of [people.ownerId, ...people.team]) stmt.run(joined, organizationId, id, joined)
  if (!people.attacked) return
  const at = Date.now() - 101 * 60_000
  const alert = { at: new Date(at).toISOString(), minutes: 10, from: new Date(at - 10 * 60_000).toISOString(), failures: 16, accounts: 1, addresses: 1, userId: people.attacked }
  const others = orgAdministrators(app, organizationId).map((u) => u.id).filter((id) => id !== people.ownerId)
  app.admin.settings.compareAndSet(SIGN_IN_ALERTS_KEY, null, JSON.stringify({ paused: {}, recent: [
    { id: newId('sal'), scope: 'account', ...alert, to: [people.ownerId] }, { id: newId('sal'), scope: 'organization', organizationId, ...alert, to: others },
  ] satisfies SignInAlert[] }))
}
