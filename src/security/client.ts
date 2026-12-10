// TES-767: one client address as Sign-ins and Live traffic show it: the address, its network, the host name (reverse
// DNS, cached, switchable), the country and city (SEPARE_GEOIP_DB), the user agents it used, the counts of the
// security log (last hour, 24 hours, first and last seen, accounts it tried), its bans and the firewall rule that
// allows or blocks it. The network owner (RDAP) is a separate lookup an admin asks for (rdapLookup).
import { reverse } from 'node:dns/promises'
import type { App } from '../server/context.ts'
import { SepareError } from '../lib/errors.ts'
import { parseIp, formatIp, ipKey } from '../../sdk/firewall.js'
import { firewall, banKey } from '../firewall/index.ts'
import { geoip } from '../firewall/geoip.ts'
import { cidrHexRange, networkCidr } from '../lib/ip-filter.ts'
import { securitySettings } from './settings.ts'
import { securityLog } from './log.ts'
import { readUserAgent, uaLabel } from './ua.ts'

const HOUR = 3600_000

export const invalidClient = (v: string) => new SepareError(400, 'invalid_client_address', `"${v.slice(0, 80)}" is not an IPv4 or IPv6 address`, {
  hint: 'Pass one address, e.g. /v1/instance/security/clients/203.0.113.7 (an IPv6 address may be written with %3A for :)' })

/** The canonical form of an address, or a 400. */
export function clientAddress(v: string): string {
  const p = parseIp(decodeURIComponent(String(v ?? '')).trim())
  if (!p) throw invalidClient(String(v ?? ''))
  return formatIp(p)
}

// ------------------------------------------------------------------------------------------------ reverse DNS
const rdnsCache = new Map<string, { name: string | null; at: number }>()
export const RDNS = { ttlMs: HOUR, timeoutMs: 1500, pageWaitMs: 300, max: 10_000 }
/** A test seam: the resolver (node:dns by default). */
export const rdnsResolver: { reverse: (ip: string) => Promise<string[]> } = { reverse }

const rdnsInflight = new Map<string, Promise<string | null>>()
/** The host name of an address (cached for an hour), or null: none, the lookup failed, or reverse DNS is off. */
export async function hostName(app: App, ip: string): Promise<{ name: string | null; looked: boolean }> {
  if (!securitySettings(app).reverseDns) return { name: null, looked: false }
  const hit = rdnsCache.get(ip)
  if (hit && Date.now() - hit.at < RDNS.ttlMs) return { name: hit.name, looked: true }
  let job = rdnsInflight.get(ip) // one lookup per address at a time
  if (!job) {
    job = (async () => {
      let name: string | null = null
      try {
        const names = await Promise.race([rdnsResolver.reverse(ip), new Promise<string[]>((_, no) => setTimeout(() => no(new Error('timeout')), RDNS.timeoutMs).unref())])
        name = names[0]?.slice(0, 253) ?? null
      } catch { name = null }
      if (rdnsCache.size >= RDNS.max) rdnsCache.clear()
      rdnsCache.set(ip, { name, at: Date.now() })
      rdnsInflight.delete(ip)
      return name
    })()
    rdnsInflight.set(ip, job)
  }
  return { name: await job, looked: true }
}
/** The cached host name of an address for a live stream (no wait): a miss starts the lookup for the next event. */
export function cachedHostName(app: App, ip: string | null): string | null {
  if (!ip || !securitySettings(app).reverseDns) return null
  const hit = rdnsCache.get(ip)
  if (hit && Date.now() - hit.at < RDNS.ttlMs) return hit.name
  if (!hit) void hostName(app, ip)
  return null
}
/**
 * Host names of several addresses at once (a page of a list), at most `max` new lookups, waiting at most `waitMs`:
 * a slow resolver never holds a page back; the names that are not back yet fill the cache for the next load.
 */
export async function hostNames(app: App, ips: string[], max = 50, waitMs = RDNS.pageWaitMs): Promise<Record<string, string | null>> {
  if (!securitySettings(app).reverseDns) return {}
  const uniq = [...new Set(ips.filter(Boolean))].slice(0, max)
  const out: Record<string, string | null> = {}
  const all = Promise.all(uniq.map(async (ip) => { out[ip] = (await hostName(app, ip)).name }))
  await Promise.race([all, new Promise((done) => setTimeout(done, waitMs).unref())])
  return { ...out }
}

// ------------------------------------------------------------------------------------------------ geo
export function geoOf(ip: string): { country: string | null; city: string | null; region: string | null; asn: string | null } {
  const r = geoip()
  if (!r) return { country: null, city: null, region: null, asn: null }
  try {
    const rec = r.lookup(ip) ?? {}
    const name = (x: any) => (x?.names?.en as string | undefined) ?? null
    return { country: r.country(ip) || null, city: name(rec.city), region: name(rec.subdivisions?.[0]), asn: rec.autonomous_system_organization ?? null }
  } catch { return { country: null, city: null, region: null, asn: null } }
}

// ------------------------------------------------------------------------------------------------ firewall state
/** Bans that cover the address in every scope, and the firewall rules that name it (block or allow lists). */
export function firewallState(app: App, ip: string) {
  const fw = firewall(app)
  const scopes = ['*', ...fw.banScopes().filter((s) => s !== '*')]
  const bans = scopes.flatMap((s) => fw.bansCovering(s, ip)).map((b) => ({ scope: b.scope === '*' ? null : b.scope, target: b.ip, reason: b.reason, auto: b.auto,
    since: new Date(b.createdAt).toISOString(), until: new Date(b.until).toISOString(), hits: b.hits ?? 0 }))
  const p = parseIp(ip)!
  const rules: { scope: string | null; ruleId: string; action: string; entry: string }[] = []
  const check = (scope: string | null, rs: { id: string; action: string; enabled?: boolean; match: { ip?: string[] } }[]) => {
    for (const r of rs) {
      if (r.enabled === false || !r.match.ip?.length || Object.keys(r.match).length !== 1) continue
      for (const e of r.match.ip) {
        const range = cidrHexRange(e)
        const h = cidrHexRange(ip)
        if (range && h && h[0] >= range[0] && h[0] <= range[1]) rules.push({ scope, ruleId: r.id, action: r.action, entry: e })
      }
    }
  }
  check(null, fw.instanceSettings().rules)
  return { bans, rules, key: ipKey(p), instanceMode: fw.instanceSettings().mode }
}

// ------------------------------------------------------------------------------------------------ detail
export async function clientDetail(app: App, ip: string, o: { account?: string } = {}) {
  const log = securityLog(app)
  log.flush()
  const now = Date.now()
  const since = { hour: new Date(now - HOUR).toISOString(), day: new Date(now - 24 * HOUR).toISOString() }
  const range = cidrHexRange(ip)!
  const net = networkCidr(ip)
  const counts = log.store.client(range, since)
  const netCounts = net ? log.store.client(cidrHexRange(net)!, since) : null
  const latest = log.store.page({ dims: { ip: { in: [ip], not: [] } } }, { offset: 0, pageSize: 50 }).events
  const agents = new Map<string, number>()
  for (const e of latest) if (e.userAgent) agents.set(e.userAgent, (agents.get(e.userAgent) ?? 0) + e.count)
  const lists = log.lists()
  const userAgents = [...agents].sort((a, b) => b[1] - a[1]).slice(0, 5).map(([ua, n]) => { const u = readUserAgent(ua, lists); return { userAgent: ua, count: n, ...u, label: uaLabel(u) } })
  const lastDecision = latest.find((e) => e.kind === 'firewall' || (e.kind === 'ban' && e.action === 'firewall.ban'))
  const host = await hostName(app, ip)
  const account = o.account ? log.store.account(o.account, since.day) : null
  return {
    ip, network: net, hostName: host.name, reverseDns: host.looked ? 'looked_up' : 'off', ...geoOf(ip),
    counts: { lastHour: counts.lastHour, last24h: counts.last24h, failed24h: counts.failed24h, failedLastHour: counts.failedHour, signIns24h: counts.signIns24h, total: counts.total, byKind: counts.byKind },
    firstSeen: counts.firstSeen, lastSeen: counts.lastSeen,
    network24h: netCounts ? { last24h: netCounts.last24h, failed24h: netCounts.failed24h, accounts: netCounts.accountsTotal } : null,
    accounts: counts.accounts, accountsTotal: counts.accountsTotal,
    ...(account ? { account: { address: o.account, ips: account.ips, ipsTotal: account.ipsTotal } } : {}),
    userAgents,
    lastDecision: lastDecision ? { time: lastDecision.time, action: lastDecision.action, rule: lastDecision.rule, scope: lastDecision.scope } : null,
    firewall: firewallState(app, ip),
    retentionDays: securitySettings(app).retentionDays,
  }
}

// ------------------------------------------------------------------------------------------------ RDAP
export const RDAP = { url: 'https://rdap.org/ip/', ttlMs: 24 * HOUR, timeoutMs: 6000, max: 2000 }
const rdapCache = new Map<string, { at: number; value: RdapInfo }>()
export interface RdapInfo { network: string | null; name: string | null; handle: string | null; country: string | null; owner: string | null; abuse: string | null; range: string | null; registry: string | null; source: string; cached: boolean }
/** A test seam: the outbound request (fetch by default). */
export const rdapFetcher: { fetch: (url: string, init: RequestInit) => Promise<Response> } = { fetch: (u, i) => fetch(u, i) }

const vcardValue = (entity: any, key: string): string | null => {
  const props = entity?.vcardArray?.[1]
  if (!Array.isArray(props)) return null
  const p = props.find((x: any) => Array.isArray(x) && x[0] === key)
  const v = p?.[3]
  return typeof v === 'string' ? v.slice(0, 200) : Array.isArray(v) ? String(v[0] ?? '').slice(0, 200) : null
}
function entitiesOf(x: any, out: any[] = [], depth = 0): any[] {
  if (depth > 3 || !Array.isArray(x?.entities)) return out
  for (const e of x.entities) { out.push(e); entitiesOf(e, out, depth + 1) }
  return out
}

/**
 * Who holds the network of an address: one RDAP query (rdap.org forwards it to the regional registry), cached for a
 * day per network. Sends the address to that service, so it runs only when an admin asks (Look up).
 */
export async function rdapLookup(ip: string): Promise<RdapInfo> {
  const net = networkCidr(ip) ?? ip
  const hit = rdapCache.get(net)
  if (hit && Date.now() - hit.at < RDAP.ttlMs) return { ...hit.value, cached: true }
  let res: Response
  try {
    res = await rdapFetcher.fetch(RDAP.url + encodeURIComponent(ip), { headers: { accept: 'application/rdap+json, application/json' }, signal: AbortSignal.timeout(RDAP.timeoutMs), redirect: 'follow' })
  } catch (e) {
    throw new SepareError(502, 'rdap_unavailable', 'The network registry did not answer', { details: { reason: (e as Error).name === 'TimeoutError' ? 'timeout' : 'network' }, hint: 'Try again in a minute; the server needs outbound HTTPS to rdap.org' })
  }
  if (res.status === 404) throw new SepareError(404, 'rdap_not_found', 'No registry knows this address', { hint: 'Private, reserved and documentation addresses (10.0.0.0/8, 192.168.0.0/16, 203.0.113.0/24, …) are in no public registry' })
  if (!res.ok) throw new SepareError(502, 'rdap_unavailable', `The network registry answered ${res.status}`, { details: { status: res.status }, hint: 'Try again later' })
  let j: any
  try { const text = await res.text(); j = JSON.parse(text.slice(0, 500_000)) } catch { throw new SepareError(502, 'rdap_unavailable', 'The network registry sent an answer that is not RDAP', { hint: 'Try again later' }) }
  const ents = entitiesOf(j)
  const owner = ents.find((e) => e.roles?.includes('registrant')) ?? ents.find((e) => e.roles?.includes('administrative')) ?? ents[0]
  const abuse = ents.find((e) => e.roles?.includes('abuse'))
  const cidr = Array.isArray(j.cidr0_cidrs) && j.cidr0_cidrs[0] ? `${j.cidr0_cidrs[0].v4prefix ?? j.cidr0_cidrs[0].v6prefix}/${j.cidr0_cidrs[0].length}` : null
  const value: RdapInfo = {
    network: cidr, name: typeof j.name === 'string' ? j.name.slice(0, 200) : null, handle: typeof j.handle === 'string' ? j.handle.slice(0, 100) : null,
    country: typeof j.country === 'string' ? j.country.slice(0, 2).toUpperCase() : null, owner: owner ? vcardValue(owner, 'fn') : null, abuse: abuse ? vcardValue(abuse, 'email') : null,
    range: j.startAddress && j.endAddress ? `${String(j.startAddress).slice(0, 45)} – ${String(j.endAddress).slice(0, 45)}` : null,
    registry: typeof j.port43 === 'string' ? j.port43.slice(0, 100) : null, source: 'rdap.org', cached: false,
  }
  if (rdapCache.size >= RDAP.max) rdapCache.clear()
  rdapCache.set(net, { at: Date.now(), value })
  return value
}

/** Is this a valid block target (an address or a CIDR range)? Its canonical key, or a 400. */
export function blockTarget(v: unknown): string {
  const k = typeof v === 'string' ? banKey(v) : null
  if (!k) throw new SepareError(400, 'invalid_block_target', 'target must be an IPv4 or IPv6 address or a CIDR range', { details: { target: typeof v === 'string' ? v.slice(0, 80) : null },
    hint: 'Examples: "203.0.113.7", "203.0.113.0/24", "2001:db8::/48" (an IPv6 address blocks its /64)' })
  return k
}
