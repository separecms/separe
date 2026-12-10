// TES-767: the dimensions of the security log in the one filter grammar (src/lib/filters.ts: comma lists, `not.`,
// "(none)", prefixes with *, `q`), with the period of analytics (range=24h or from/to, src/analytics/filters.ts) and
// the `ip` and `status` dimensions it shares with the analytics request log. Lists, summaries, exports, the live
// streams and the MCP tools of Sign-ins and Live traffic all read these, as SQL and as a predicate.
//
//   kind        sign_in, firewall, probe, denied, ban
//   hit         person, bot, agent, warning, blocked (the type of a hit in Live traffic)
//   result      how a sign-in ended (success, password, unknown_account, … src/security/events.ts)
//   method      the first factor of a sign-in (password, magic_link, …); factor: totp, recovery_code, (none)
//   action      the event (auth.login, auth.login_failed, firewall.block, …; auth.* is a prefix)
//   user        the account's user id;  account: the address of the account, or the one someone tried
//   ip          an address, a CIDR range or a prefix* (src/lib/ip-filter.ts)
//   country     two letters;  uaClass: browser, bot, ai, tool, unknown;  userAgent: the whole header
//   status      2xx … 5xx, error, or a code;  httpMethod: GET, POST, …;  path: a path or a prefix*
//   rule        the firewall rule;  scope: the project of a firewall decision, or - for the instance
import { NONE, filtersMatch, filtersOut as paramsOut, filtersSql, invalidFilterValue, parseFilters, starPrefix, usedDims, type Filters, type SqlTerm } from '../lib/filters.ts'
import { LIKE_ESCAPE, likeEscape } from '../store/like.ts'
import { checkIpValue, ipMatches, ipSqlTerm } from '../lib/ip-filter.ts'
import { METHODS as HTTP_METHODS, checkStatusValue, statusMatches, statusSql } from '../analytics/filters.ts'
import { FACTORS, HITS, KINDS, RESULTS, UA_CLASSES } from './events.ts'

export const SECURITY_DIMS = ['kind', 'hit', 'result', 'method', 'factor', 'action', 'user', 'account', 'ip', 'country', 'uaClass', 'userAgent', 'status', 'httpMethod', 'path', 'rule', 'scope', 'q'] as const
export type SecurityDim = typeof SECURITY_DIMS[number]
export type SecurityDims = Filters<SecurityDim>

/** Dimension → column of security_events. */
export const COLUMN: Record<Exclude<SecurityDim, 'q'>, string> = {
  kind: 'kind', hit: 'hit', result: 'result', method: 'method', factor: 'factor', action: 'action', user: 'user_id', account: 'identifier', ip: 'ip', country: 'country',
  uaClass: 'ua_class', userAgent: 'user_agent', status: 'status', httpMethod: 'http_method', path: 'path', rule: 'rule', scope: 'scope',
}
const PREFIXED: ReadonlySet<SecurityDim> = new Set(['action', 'path', 'rule', 'userAgent', 'account'])

function check(dim: SecurityDim, v: string): string {
  const oneOf = (list: readonly string[]) => { if (v !== NONE && !list.includes(v)) throw invalidFilterValue(dim, v, `${dim} is one of ${list.join(', ')}`); return v }
  switch (dim) {
    case 'kind': return oneOf(KINDS)
    case 'hit': return oneOf(HITS)
    case 'result': return oneOf(RESULTS)
    case 'factor': return oneOf(FACTORS)
    case 'uaClass': return oneOf(UA_CLASSES)
    case 'method': if (v !== NONE && !/^[a-z_]{1,40}$/.test(v)) throw invalidFilterValue(dim, v, 'A sign-in method such as password or magic_link'); return v
    case 'action': if (!/^[a-z0-9_.]{1,80}\*?$/.test(v)) throw invalidFilterValue(dim, v, 'An event such as auth.login_failed; auth.* matches every sign-in event'); return v
    case 'user': if (v !== NONE && !/^[A-Za-z0-9_-]{1,64}$/.test(v)) throw invalidFilterValue(dim, v, 'A user id (usr_…)'); return v
    case 'account': return v === NONE ? v : v.trim().toLowerCase()
    case 'ip': return checkIpValue(v)
    case 'country': { const c = v.toUpperCase(); if (v !== NONE && !/^[A-Z]{2}$/.test(c)) throw invalidFilterValue(dim, v, 'A two-letter country code such as DE'); return v === NONE ? v : c }
    case 'status': return checkStatusValue(v)
    case 'httpMethod': { const m = v.toUpperCase(); if (!HTTP_METHODS.includes(m)) throw invalidFilterValue(dim, v, `httpMethod is one of ${HTTP_METHODS.join(', ')}`); return m }
    case 'path': if (v !== NONE && !v.startsWith('/')) throw invalidFilterValue(dim, v, 'A path starts with /; end it with * for a prefix (/v1/auth/*)'); return v
    case 'rule': if (v !== NONE && !/^[\w.:/-]{1,100}\*?$/.test(v)) throw invalidFilterValue(dim, v, 'A firewall rule id such as auto-ban or protect-sign-in/login'); return v
    case 'scope': return v === '-' ? NONE : v
    default: return v
  }
}

/** The security dimensions of a query string (400 bad_request with a hint for an invalid value). */
export function parseSecurityDims(q: Record<string, string | undefined>): SecurityDims {
  return parseFilters<SecurityDim>(q, { dims: SECURITY_DIMS, check })
}

/** The filters as query parameters, what every answer echoes. */
export const securityFiltersOut = (d: SecurityDims) => paramsOut(d, SECURITY_DIMS, (dim, v) => (dim === 'scope' && v === NONE ? '-' : v))

/** WHERE terms of the filters on security_events. */
export function securityDimSql(d: SecurityDims): { w: string[]; a: unknown[] } {
  const term = (dim: SecurityDim, col: string, x: string): SqlTerm | undefined => {
    if (x === NONE) return undefined
    if (dim === 'ip') return ipSqlTerm('ip', 'ip_hex', x)
    if (dim === 'status') return statusSql(col, x)
    if (dim === 'q') {
      const cols = ['identifier', 'path', 'user_agent', 'ip', 'rule', 'action', 'country']
      return { sql: `(${cols.map((c) => `${c} LIKE ? ${LIKE_ESCAPE}`).join(' OR ')})`, args: cols.map(() => `%${likeEscape(x)}%`), nullSafe: true }
    }
    const prefix = PREFIXED.has(dim) ? starPrefix(x) : null
    if (prefix !== null) return { sql: `${col} LIKE ? ${LIKE_ESCAPE}`, args: [likeEscape(prefix) + '%'] }
    return undefined
  }
  const r = filtersSql(d, SECURITY_DIMS, (dim) => {
    const col = dim === 'q' ? 'identifier' : COLUMN[dim]
    return { col, term: (x) => term(dim, col, x) }
  }, { nullable: true })
  return { w: r.w, a: r.a }
}

/** An event as the predicate reads it (the API shape of src/security/store.ts). */
export interface MatchRow {
  kind: string; hit: string; result: string | null; method: string | null; factor: string | null; action: string; userId: string | null; account: string | null; ip: string | null
  country: string | null; uaClass: string | null; userAgent: string | null; status: number | null; httpMethod: string | null; path: string | null; rule: string | null; scope: string | null
}

/** The same filters as a predicate (the live streams). */
export function securityRowMatches(row: MatchRow, d: SecurityDims): boolean {
  if (!usedDims(d).length) return true
  const val: Record<Exclude<SecurityDim, 'q'>, unknown> = {
    kind: row.kind, hit: row.hit, result: row.result, method: row.method, factor: row.factor, action: row.action, user: row.userId, account: row.account, ip: row.ip, country: row.country,
    uaClass: row.uaClass, userAgent: row.userAgent, status: row.status, httpMethod: row.httpMethod, path: row.path, rule: row.rule, scope: row.scope,
  }
  return filtersMatch(d, (dim, x) => {
    if (dim === 'q') { const s = x.toLowerCase(); return [row.account, row.path, row.userAgent, row.ip, row.rule, row.action, row.country].some((y) => typeof y === 'string' && y.toLowerCase().includes(s)) }
    const v = val[dim]
    if (x === NONE) return v === null || v === undefined || v === ''
    if (dim === 'ip') return ipMatches(v, x)
    if (dim === 'status') return v !== null && statusMatches(v, x)
    const prefix = PREFIXED.has(dim) ? starPrefix(x) : null
    if (prefix !== null) return typeof v === 'string' && v.startsWith(prefix)
    return v === x
  })
}
