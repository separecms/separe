// TES-767: the `ip` dimension of the one filter grammar (src/lib/filters.ts), shared by the analytics request log and
// the security log. A value is an address (`203.0.113.7`, `2001:db8::1`), a CIDR range (`203.0.113.0/24`,
// `2001:db8::/48`) or a text prefix ending in `*` (`203.0.113.*`, what a truncated analytics address looks like).
//
// A table that keeps `ip_hex` (the address as 32 hex digits, IPv4 as IPv4-mapped IPv6: the security log) tests a
// range as one index range. A table that has only the address text (the analytics request log) tests an IPv4 range as
// the text prefixes that cover it exactly, and an IPv6 range by its leading groups.
import { parseCidr, parseIp, formatIp } from '../../sdk/firewall.js'
import { invalidFilterValue, type SqlTerm } from './filters.ts'
import { likeEscape, LIKE_ESCAPE } from '../store/like.ts'

type Parsed = { v: 4; n: number } | { v: 6; n: bigint }

/** The address as 32 lowercase hex digits (IPv4 as ::ffff:a.b.c.d), or null for no address. */
export function ipHex(ip: string | null | undefined): string | null {
  const p = parseIp(ip ?? '') as Parsed | null
  if (!p) return null
  const n = p.v === 4 ? (0xffffn << 32n) | BigInt(p.n) : p.n
  return n.toString(16).padStart(32, '0')
}

/** `[low, high]` of a CIDR range or address in ipHex form, or null when it is neither. */
export function cidrHexRange(value: string): [string, string] | null {
  const r = parseCidr(value) as { v: 4; start: number; end: number } | { v: 6; start: bigint; end: bigint } | string
  if (typeof r === 'string') return null
  const hex = (n: bigint) => n.toString(16).padStart(32, '0')
  if (r.v === 4) return [hex((0xffffn << 32n) | BigInt(r.start)), hex((0xffffn << 32n) | BigInt(r.end))]
  return [hex(r.start), hex(r.end)]
}

/** The network a client belongs to for people: an IPv4 /24 or an IPv6 /64 as CIDR text. */
export function networkCidr(ip: string | null | undefined): string | null {
  const p = parseIp(ip ?? '') as Parsed | null
  if (!p) return null
  if (p.v === 4) return `${formatIp({ v: 4, n: p.n - (p.n % 256) })}/24`
  return `${formatIp({ v: 6, n: (p.n >> 64n) << 64n })}/64`
}

/** Is the value an address, a range or a prefix? Returns it normalized (a canonical address), or throws a 400. */
export function checkIpValue(v: string): string {
  if (v.endsWith('*')) {
    if (!/^[0-9a-fA-F:.]{1,45}\*$/.test(v)) throw invalidFilterValue('ip', v, 'An address (203.0.113.7), a range (203.0.113.0/24, 2001:db8::/48) or a prefix ending in * (203.0.113.*)')
    return v.toLowerCase()
  }
  if (v.includes('/')) {
    if (typeof parseCidr(v) === 'string') throw invalidFilterValue('ip', v, 'A range is an address and a prefix length: 203.0.113.0/24 or 2001:db8::/48')
    return v.toLowerCase()
  }
  const p = parseIp(v) as Parsed | null
  if (!p) throw invalidFilterValue('ip', v, 'An address (203.0.113.7), a range (203.0.113.0/24, 2001:db8::/48) or a prefix ending in * (203.0.113.*)')
  return formatIp(p)
}

/** Does a stored address match one value of the `ip` dimension? (live streams, archive search) */
export function ipMatches(ip: unknown, v: string): boolean {
  if (typeof ip !== 'string' || !ip) return false
  if (v.endsWith('*')) return ip.toLowerCase().startsWith(v.slice(0, -1))
  if (v.includes('/')) {
    const r = cidrHexRange(v), h = ipHex(ip)
    return !!r && !!h && h >= r[0] && h <= r[1]
  }
  const p = parseIp(ip) as Parsed | null
  return p ? formatIp(p) === v : ip === v
}

/** IPv4 text prefixes that cover a range exactly (at most 256), or null when it needs more. */
function v4Prefixes(start: number, end: number): string[] | null {
  const size = end - start + 1
  const octets = size >= 2 ** 24 ? 1 : size >= 2 ** 16 ? 2 : size >= 2 ** 8 ? 3 : 4
  const step = 2 ** (8 * (4 - octets))
  if ((end - start + 1) / step > 256) return null
  const out: string[] = []
  for (let n = start; n <= end; n += step) {
    const parts = [Math.floor(n / 16777216), Math.floor(n / 65536) % 256, Math.floor(n / 256) % 256, n % 256].slice(0, octets)
    out.push(octets === 4 ? parts.join('.') : `${parts.join('.')}.`)
  }
  return out
}

/**
 * The SQL test of one `ip` value. `hexCol` is the ipHex column when the table has one (ranges become one index
 * range); otherwise ranges are text prefixes on `col`. Returns undefined when the table cannot apply the value.
 */
export function ipSqlTerm(col: string, hexCol: string | null, v: string): SqlTerm | undefined {
  if (v.endsWith('*')) return { sql: `${col} LIKE ? ${LIKE_ESCAPE}`, args: [likeEscape(v.slice(0, -1)) + '%'] }
  if (!v.includes('/')) {
    if (hexCol) return { sql: `${hexCol} = ?`, args: [ipHex(v)] }
    return { sql: `${col} = ?`, args: [v] }
  }
  if (hexCol) {
    const r = cidrHexRange(v)!
    return { sql: `(${hexCol} >= ? AND ${hexCol} <= ?)`, args: r }
  }
  const r = parseCidr(v) as { v: 4; start: number; end: number } | { v: 6; start: bigint; end: bigint }
  if (r.v === 4) {
    const prefixes = v4Prefixes(r.start, r.end)
    if (!prefixes) return undefined
    return { sql: `(${prefixes.map((p) => (p.endsWith('.') ? `${col} LIKE ? ${LIKE_ESCAPE}` : `${col} = ?`)).join(' OR ')})`, args: prefixes.map((p) => (p.endsWith('.') ? likeEscape(p) + '%' : p)) }
  }
  // IPv6 text: the groups before the range's first partial group (2001:db8::/32 → "2001:db8:").
  const bits = Number(v.split('/')[1])
  const groups = Math.floor(bits / 16)
  if (!groups) return undefined
  const full = (r.start as bigint).toString(16).padStart(32, '0').match(/.{4}/g)!.slice(0, groups).map((g) => g.replace(/^0+(?=.)/, ''))
  return { sql: `${col} LIKE ? ${LIKE_ESCAPE}`, args: [likeEscape(full.join(':') + ':') + '%'] }
}
