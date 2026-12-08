// The site search's limit per visitor (app/[site]/[lang]/search). The page searches from this server, so the CMS sees
// one caller, this server: with the read token it does not limit per visitor, and without it every visitor would
// share this server's one anonymous limit. This limits each visitor, in memory, per address (an IPv6 /64 counts as
// one). A deployment with several instances limits per instance, which is what it is for: a visitor cannot make this
// server send the CMS searches without end.
import { headers } from 'next/headers'

/** Searches per minute one visitor may run. */
const PER_MINUTE = 30
const WINDOW_MS = 60_000
const MAX_VISITORS = 10_000
/** Visitor → its window; a Map keeps insertion order, so the first entries are the oldest windows. */
const seen = new Map<string, { count: number; reset: number }>()

/** The 64-bit prefix of an IPv6 address as 4 groups ("2001:db8:0:1"), `::` expanded; null when it is not IPv6. */
export function ipv6Prefix(ip: string): string | null {
  const s = ip.replace(/^\[|\]$/g, '').split('%')[0]
  if (!s.includes(':')) return null
  const [head, tail, extra] = s.split('::')
  if (extra !== undefined) return null
  const left = head ? head.split(':') : []
  const right = tail !== undefined && tail ? tail.split(':') : []
  // An embedded IPv4 tail ("::ffff:192.0.2.1") counts as two groups.
  const expandV4 = (g: string[]) => g.flatMap((x) => (x.includes('.') ? ['0', '0'] : [x]))
  const l = expandV4(left), r = expandV4(right)
  const groups = tail === undefined ? l : [...l, ...Array(Math.max(0, 8 - l.length - r.length)).fill('0'), ...r]
  if (groups.length !== 8 || !groups.every((g) => /^[0-9a-f]{1,4}$/i.test(g))) return null
  return groups.slice(0, 4).map((g) => parseInt(g, 16).toString(16)).join(':')
}

/**
 * The visitor's address. Trust assumption: the platform's proxy in front of this server sets X-Real-IP, or appends the
 * client to X-Forwarded-For; the leftmost entries of X-Forwarded-For are whatever the client sent, so never those.
 */
async function visitor(): Promise<string> {
  const h = await headers()
  const real = h.get('x-real-ip')?.trim()
  const forwarded = h.get('x-forwarded-for')?.split(',').map((x) => x.trim()).filter(Boolean).at(-1)
  const ip = real || forwarded || ''
  return ipv6Prefix(ip) ?? (ip || 'unknown')
}

/** Room for a new visitor: expired windows go first, then the oldest entries, never everyone's counters. */
function makeRoom(now: number) {
  for (const [k, v] of seen) if (now >= v.reset) seen.delete(k)
  for (const k of seen.keys()) { if (seen.size < MAX_VISITORS) break; seen.delete(k) }
}

/** True when this visitor may search now (and counts the search). */
export async function allowSearch(): Promise<boolean> {
  const key = await visitor()
  const now = Date.now()
  let s = seen.get(key)
  if (s && now >= s.reset) { seen.delete(key); s = undefined }
  if (!s) {
    if (seen.size >= MAX_VISITORS) makeRoom(now)
    seen.set(key, (s = { count: 0, reset: now + WINDOW_MS }))
  }
  s.count++
  return s.count <= PER_MINUTE
}
