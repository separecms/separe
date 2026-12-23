// WS-W (TES-260): firewall and bot protection for the CMS. One instance per App (firewall(app)).
//
// Request path (no I/O, nothing compiled per request):
//   pre  (before authentication): requests without credentials are evaluated at once, as `anonymous`.
//   post (after authentication):  requests with a session cookie or Authorization header are evaluated with their
//                                 principal. Instance admins and in-process MCP dispatches are never evaluated.
// Instance rules apply to every request, project rules to the paths of that project (classify.ts). Decisions go on the
// context (`c.set('firewall', …)`, the contract with analytics) and into an in-memory ring of recent events.
import { redactUnsubscribePath } from '../email/redact.ts' // TES-530: the decision log never keeps an unsubscribe token
import { noteError, type ErrorNote } from '../analytics/collector.ts' // TES-357
import { env } from '../config.ts'
import type { Context, MiddlewareHandler } from 'hono'
import { createHash, randomBytes } from 'node:crypto'
import { join } from 'node:path'
import type { App } from '../server/context.ts'
import type { Principal } from '../auth/permissions.ts'
import { clientIp } from '../identity/request.ts'
import { internalPrincipal } from '../mcp/dispatch.ts'
import { stmt, tx } from '../store/sqlite/db.ts'
import { nowIso } from '../lib/ids.ts'
import { SepareError, isSqliteBusy } from '../lib/errors.ts'
import { moduleEnabled } from '../modules.ts' // 0.17 (WS-C)
import {
  compileFirewall, evaluateFirewall, explainFirewall, effectiveRules, uaPatterns, parseIp, ipKey, parseCidr, formatIp, TokenBuckets, LISTS_VERSION, PRESETS, entryCategory,
  type FirewallProgram, type FirewallRequest, type FirewallDecision, type FirewallPrincipalKind, type Explanation, type FirewallRule,
} from '../../sdk/firewall.js'
import { classifyPath, type RouteInfo } from './classify.ts'
import { geoip } from './geoip.ts'
import { withDefaults, type FirewallSettings } from './settings.ts'
import {
  resolveLists, validateListsDocument, listsDiff, compareDotted, configuredListsUrl, httpsListsFetcher, LIST_NAMES,
  type ActiveLists, type ListsDocument, type ListsFetcher, type ListsSource, type ListName,
} from './lists.ts'
import {
  LIST_SOURCES, SOURCE_IDS, NORMALIZERS, NORMALIZER_VERSION, SKIP_REASONS, httpsSourceFetcher, mergeSources, withAdditions, sourceDiff,
  type SourceId, type SourceInfo, type SourceFetcher, type StoredEntry, type SkippedEntry, type DiffEntry, type Normalized,
} from './sources.ts' // WS-R
import type { ActivityInput } from '../activity/log.ts'
import { SharedBuckets, SharedState, type SharedBan, type SharedStats } from './shared.ts'
import type { ActivityAction } from '../activity/actions.ts'
import { hasSessionCookie } from '../auth/cookie-name.ts' // TES-746

/** The decision handoff to analytics. */
export interface FirewallContextDecision { action: 'allow' | 'block' | 'rate_limit' | 'log'; ruleId?: string; reason?: string }

export type ScopeKey = '*' | string
interface Scope {
  key: ScopeKey
  banned: (req: FirewallRequest) => Ban | null
  settings: FirewallSettings
  program: FirewallProgram
  active: boolean
}
/** `ip` is an address, an IPv6 /64, or (TES-767) a CIDR range. `hits`: requests it refused in this process. */
export interface Ban { scope: ScopeKey; ip: string; reason: string; auto: boolean; createdAt: number; until: number; hits?: number }

type Range = { v: 4; start: number; end: number } | { v: 6; start: bigint; end: bigint }
/**
 * TES-767: the key of a ban: an IPv4 address, an IPv6 /64 (ipKey), or a CIDR range in canonical form
 * (203.0.113.0/24). A /32 is its address and an IPv6 /64 its ipKey, so one client never has two keys. Null: not an
 * address or range.
 */
export function banKey(input: string): string | null {
  const s = String(input ?? '').trim()
  if (!s.includes('/')) { const p = parseIp(s); return p ? ipKey(p) : null }
  const r = parseCidr(s) as Range | string
  if (typeof r === 'string') return null
  const bits = Number(s.split('/')[1])
  const mapped = r.v === 4 && s.split('/')[0].includes(':')
  const b = mapped ? bits - 96 : bits
  if (r.v === 4 && b === 32) return formatIp({ v: 4, n: r.start })
  if (r.v === 6 && b === 64) return ipKey({ v: 6, n: r.start })
  return `${formatIp({ v: r.v, n: r.start } as never)}/${b}`
}
const rangeOf = (key: string): Range | null => {
  if (!key.includes('/') || /\/64$/.test(key) && key.includes(':')) return null
  const r = parseCidr(key) as Range | string
  return typeof r === 'string' ? null : r
}
interface FirewallEvent {
  id: number; at: string; scope: ScopeKey; layer: 'cms' | 'site'; action: 'block' | 'rate_limit' | 'log' | 'allow' | 'ban'
  ruleId: string; reason?: string; monitor?: boolean; ip?: string; method?: string; path?: string; userAgent?: string; country?: string; count?: number
}
interface SiteReport { projectId: string; counters: { ruleId: string; action: string; count: number; monitor?: boolean }[]; from?: string; to?: string }

const RING = 300
const ACTIONS_STRENGTH: Record<string, number> = { allow: 1, log: 2, rate_limit: 3, block: 4 }
const clip = (s: string | null | undefined, n: number) => (s ? (s.length > n ? s.slice(0, n) + '…' : s) : undefined)
const ttlText = (s: number) => (s >= 3600 ? `${Math.round(s / 360) / 10} h` : s >= 60 ? `${Math.round(s / 6) / 10} min` : `${s} s`)

/** SEPARE_FIREWALL_SHARED: `sqlite` shares buckets, bans and settings changes between processes on one host. */
function sharedBackend(): 'memory' | 'sqlite' {
  const v = (env.raw('SEPARE_FIREWALL_SHARED') ?? '').toLowerCase()
  if (v === 'sqlite') return 'sqlite'
  if (v && !['memory', 'off', '0', 'false'].includes(v)) console.error(`[separe] firewall: SEPARE_FIREWALL_SHARED=${v} is not a backend (sqlite, memory); using memory`)
  return 'memory'
}

/** Push interval of the shared rate-limit state (multi-process, SEPARE_FIREWALL_SHARED=sqlite), ms. */
const SHARED_SYNC_MS = 250

export class Firewall {
  app: App
  /** Rate-limit state. SharedBuckets (sqlite backend) also count what this process consumed, for the shared sync. */
  buckets: TokenBuckets = sharedBackend() === 'sqlite' ? new SharedBuckets() : new TokenBuckets()
  /** The shared backend (SEPARE_FIREWALL_SHARED=sqlite), or null for in-memory state per process. */
  readonly shared: SharedState | null = null
  /** The curated user-agent lists in use (built-in, or a newer lists document). */
  lists!: ActiveLists
  /** Downloads a lists document (replaced in tests). */
  listsFetcher: ListsFetcher
  /** Downloads a public list source (replaced in tests). WS-R */
  sourceFetcher: SourceFetcher
  /** The entries applied from public sources (WS-R). */
  #applied: AppliedSources | null = null
  #instance!: Scope
  #projects = new Map<string, Scope | null>()
  /** Projects whose firewall is not off: when empty (and the instance is off) requests skip the firewall entirely. */
  #activePids = new Set<string>()
  #bans = new Map<ScopeKey, Map<string, Ban>>()
  /** TES-767: the range bans of each scope (also in #bans under their key), tested after the exact key. */
  #ranges = new Map<ScopeKey, Map<string, Range>>()
  #strikes = new Map<string, { n: number; start: number }>()
  #events = new Map<ScopeKey, { ring: FirewallEvent[]; next: number }>()
  #counters = new Map<ScopeKey, Map<string, Record<string, number>>>()
  #seq = 0
  #pendingBans: (Ban | { delete: true; scope: ScopeKey; ip: string })[] = []
  #flushScheduled = false
  #reportListeners = new Set<(r: SiteReport) => void>()

  constructor(app: App) {
    this.app = app
    this.listsFetcher = httpsListsFetcher(app.config.publicUrl)
    this.sourceFetcher = httpsSourceFetcher(app.config.publicUrl)
    if (this.buckets instanceof SharedBuckets) {
      const file = join(app.config.dataDir, 'firewall-shared.db')
      const ms = SHARED_SYNC_MS
      this.shared = new SharedState(file, ms)
    }
    this.lists = this.#loadLists()
    this.reloadInstance()
    this.#loadBans()
    for (const r of stmt(app.admin.db, "SELECT scope, settings FROM firewall_settings WHERE scope <> '*'").all() as { scope: string; settings: string }[]) {
      try { if (isActive(JSON.parse(r.settings))) this.#activePids.add(r.scope) } catch { /* ignore a corrupt row */ }
    }
  }

  /**
   * 0.17: the break-glass switch is the module switch: `separe-server instance off firewall` on the server stops every
   * rule, ban and limit (a running server sees it within seconds).
   */
  get disabled(): boolean { return !moduleEnabled(this.app, 'firewall') }
  get geoipAvailable(): boolean { return !!geoip() }

  // ---------------------------------------------------------------- settings
  #read(scope: ScopeKey): FirewallSettings {
    const row = stmt(this.app.admin.db, 'SELECT settings FROM firewall_settings WHERE scope = ?').get(scope) as { settings: string } | undefined
    let v: Partial<FirewallSettings> | null = null
    try { v = row ? JSON.parse(row.settings) : null } catch { v = null }
    return withDefaults(v)
  }
  #write(scope: ScopeKey, s: FirewallSettings) {
    stmt(this.app.admin.db, 'INSERT INTO firewall_settings (scope, settings, updated_at) VALUES (?, ?, ?) ON CONFLICT(scope) DO UPDATE SET settings = excluded.settings, updated_at = excluded.updated_at')
      .run(scope, JSON.stringify(s), nowIso())
  }
  instanceSettings(): FirewallSettings { return this.#read('*') }
  saveInstanceSettings(s: FirewallSettings) { this.#write('*', s); this.reloadInstance(); this.shared?.queueChange('*') }
  projectSettings(pid: string): FirewallSettings { return this.#read(pid) }
  saveProjectSettings(pid: string, s: FirewallSettings) { this.#write(pid, s); this.invalidate(pid); this.shared?.queueChange(pid) }

  #compile(key: ScopeKey, settings: FirewallSettings): Scope {
    const program = compileFirewall(settings, { layer: 'cms', scope: key === '*' ? 'instance' : 'project', withBans: true, lists: this.lists.lists })
    return { key, settings, program, active: settings.mode !== 'off', banned: this.#banLookup(key) }
  }
  reloadInstance() { this.#instance = this.#compile('*', this.instanceSettings()) }
  /** Drop the compiled rules of a project (settings changed or project deleted). */
  invalidate(pid: string) {
    this.#projects.delete(pid)
    if (this.app.admin.storedProject(pid) && isActive(this.#read(pid))) this.#activePids.add(pid)
    else this.#activePids.delete(pid)
  }

  #project(pid: string): Scope | null {
    if (!moduleEnabled(this.app, 'firewall', pid)) return null // 0.17: the module is off for this project
    if (!this.#activePids.has(pid)) return null // no I/O for projects without an active firewall (or unknown ids)
    if (this.app.admin.inTrash(pid)) return null // TES-925: answers like an unknown project; its rules are back with it
    let s = this.#projects.get(pid)
    if (s !== undefined) return s
    const fw = this.#read(pid)
    s = fw.mode !== 'off' ? this.#compile(pid, fw) : null
    if (this.#projects.size > 10_000) this.#projects.clear()
    this.#projects.set(pid, s)
    return s
  }

  // ---------------------------------------------------------------- middleware
  /** Before authentication (after analytics). */
  pre(): MiddlewareHandler<any> {
    return async (c, next) => {
      if ((!this.#instance.active && !this.#activePids.size) || this.disabled || internalPrincipal(c.env)) return next()
      const method = c.req.method
      const route = classifyPath(c.req.path, method)
      const proj = route.pid ? this.#project(route.pid) : null
      const inst = this.#instance.active ? this.#instance : null
      if (!inst && !proj) return next()
      const credentialed = !!c.req.header('authorization') || hasSessionCookie(c.req.header('cookie'))
      if (credentialed) c.set('firewallRoute', route)
      else {
        const req = this.#request(c, route, 'anonymous', undefined, undefined, !!(inst?.program.usesCountry || proj?.program.usesCountry))
        const blocked = this.#decide(c, req, inst, proj)
        if (blocked) return blocked
      }
      if (!inst?.settings.autoBan.enabled && !proj?.settings.autoBan.enabled) return next()
      await next()
      this.#observe(c, route, inst, proj)
    }
  }

  /** After authentication: requests with credentials. */
  post(): MiddlewareHandler<any> {
    return async (c, next) => {
      const route = c.get('firewallRoute') as RouteInfo | undefined
      if (!route) return next()
      const p = c.get('principal') as Principal
      if (p.kind === 'user' && p.user.isInstanceAdmin) return next() // never lock out instance admins
      let pid = route.pid
      if (!pid && p.kind === 'token') pid = p.token.projectId // /mcp with a project token
      const proj = pid ? this.#project(pid) : null
      const inst = this.#instance.active ? this.#instance : null
      if (!inst && !proj) return next()
      const kind: FirewallPrincipalKind = p.kind === 'anonymous' ? 'anonymous' : p.kind === 'user' ? 'user' : p.kind === 'personal' || route.group === 'mcp' ? 'agent' : 'token'
      const id = p.kind === 'token' || p.kind === 'organization' || p.kind === 'instance' ? p.token.id : p.kind === 'user' ? p.user.id : p.kind === 'personal' ? p.credential.id : undefined
      const req = this.#request(c, route, kind, id, p.kind === 'token' ? p.token.id : undefined, !!(inst?.program.usesCountry || proj?.program.usesCountry))
      const blocked = this.#decide(c, req, inst, proj)
      if (blocked) return blocked
      return next()
    }
  }

  #request(c: Context, route: RouteInfo, principal: FirewallPrincipalKind, principalId: string | undefined, tokenId: string | undefined, country: boolean): FirewallRequest {
    const ip = clientIp(c)
    const reader = country ? geoip() : null
    return {
      ip, ua: c.req.header('user-agent') ?? '', path: c.req.path, method: c.req.method, group: route.group, principal, principalId, tokenId,
      headers: c.req.raw.headers,
      ...(reader ? { country: () => { const p = parseIp(ip); return p ? reader.country(p) : '' } } : {}),
    }
  }

  #banLookup(scope: ScopeKey) {
    return (req: FirewallRequest) => {
      const m = this.#bans.get(scope)
      if (!m?.size || req.principal !== 'anonymous') return null // bans stop anonymous traffic; signed-in users keep working
      const p = req._ip !== undefined ? req._ip : (req._ip = parseIp(req.ip))
      let b = m.get(ipKey(p))
      if (!b && p) {
        const rs = this.#ranges.get(scope)
        if (rs?.size) for (const [k, r] of rs) { if (r.v === p.v && p.n >= r.start && p.n <= r.end) { b = m.get(k); if (b) break } }
      }
      if (!b) return null
      if (b.until <= Date.now()) { this.#drop(scope, b.ip); return null }
      b.hits = (b.hits ?? 0) + 1
      return b
    }
  }

  /** Evaluate the instance, then the project scope. Returns the response for a block / rate limit, else undefined. */
  #decide(c: Context, req: FirewallRequest, inst: Scope | null, proj: Scope | null): Response | undefined {
    let best: FirewallContextDecision | undefined
    for (const scope of [inst, proj]) {
      if (!scope) continue
      const d = evaluateFirewall(scope.program, req, { buckets: this.buckets, prefix: scope.key, banned: scope.banned })
      if (!d) continue
      if (d.logs) for (const id of d.logs) this.#record(scope.key, 'cms', 'log', id, req, { reason: 'Matched a log rule' })
      const monitor = scope.settings.mode === 'monitor' && (d.action === 'block' || d.action === 'rate_limit')
      if (d.action !== 'log') this.#record(scope.key, 'cms', d.action, d.ruleId, req, { reason: d.reason, monitor })
      if (d.ban && req.principal === 'anonymous') this.#ruleBan(scope, d.ruleId, d.ban, req, monitor)
      const out: FirewallContextDecision = monitor
        ? { action: 'log', ruleId: d.ruleId, reason: `monitor: would ${d.action === 'block' ? 'block' : 'rate limit'}${d.reason ? ` (${d.reason})` : ''}` }
        : { action: d.action, ruleId: d.ruleId, ...(d.reason ? { reason: d.reason } : {}) }
      if (!best || ACTIONS_STRENGTH[out.action] >= ACTIONS_STRENGTH[best.action]) { best = out; c.set('firewall', out) }
      if (!monitor && (d.action === 'block' || d.action === 'rate_limit')) return this.#respond(c, d)
    }
    return undefined
  }

  #respond(c: Context, d: FirewallDecision): Response {
    const headers: Record<string, string> = { 'content-type': 'application/json; charset=UTF-8', 'x-content-type-options': 'nosniff', 'cache-control': 'no-store' }
    let status: number, body: unknown
    if (d.action === 'rate_limit') {
      status = 429
      headers['retry-after'] = String(d.retryAfter ?? 1)
      headers['x-ratelimit-limit'] = String(d.limit ?? 0)
      headers['x-ratelimit-remaining'] = '0'
      headers['x-ratelimit-reset'] = String(d.retryAfter ?? 1)
      body = { error: { code: 'firewall_rate_limited', message: `Too many requests: limited to ${d.limit} per ${ttlText(d.windowSeconds ?? 60)} by firewall rule "${d.ruleId}"`,
        details: { ruleId: d.ruleId, limit: d.limit, windowSeconds: d.windowSeconds, retryAfter: d.retryAfter }, hint: `Retry after ${d.retryAfter}s. Servers that call the API often should use an API token` } }
    } else if (d.banned) {
      status = 403
      headers['retry-after'] = String(d.retryAfter ?? 60)
      body = { error: { code: 'firewall_banned', message: 'This address is temporarily banned after repeated failed requests', details: { ruleId: 'auto-ban', retryAfter: d.retryAfter },
        hint: `Retry after ${d.retryAfter}s. A project admin can lift the ban under Settings › Firewall (Bans)` } }
    } else {
      status = 403
      body = { error: { code: 'firewall_blocked', message: `Request blocked by firewall rule "${d.ruleId}"`, details: { ruleId: d.ruleId },
        hint: 'If this is your own traffic, a project admin can explain the match with the firewall test console (Settings › Firewall, Test) and add an allow rule' } }
    }
    noteError(c, (body as { error: ErrorNote }).error) // TES-357: the request log keeps the code, message and hint
    c.res = new Response(JSON.stringify(body), { status, headers })
    return c.res
  }

  /** Auto-ban: count anonymous 4xx responses per client; ban at the threshold. */
  #observe(c: Context, route: RouteInfo, inst: Scope | null, proj: Scope | null) {
    const status = c.res?.status ?? 200
    if (status < 400 || status >= 500) return
    const fw = c.get('firewall') as FirewallContextDecision | undefined
    if (fw?.ruleId === 'auto-ban' || c.get('addressRefused') === 'person') return // TES-993: a person with an open tab outside the allowed addresses is no attacker
    const p = c.get('principal') as Principal | undefined
    if (p && p.kind !== 'anonymous') return
    for (const scope of [inst, proj]) {
      const ab = scope?.settings.autoBan
      if (!scope || !ab?.enabled || !ab.statuses.includes(status)) continue
      const key = ipKey(parseIp(clientIp(c)))
      if (!key) continue
      const n = this.#strike(`${scope.key}|${key}`, ab.threshold, ab.windowSeconds)
      if (n) this.ban(scope.key, key, ab.banSeconds, `auto-ban: ${n} responses with status ${ab.statuses.join('/')} within ${ab.windowSeconds}s (last: ${status} on ${route.group})`, { auto: true, persist: ab.persist })
    }
  }

  /**
   * TES-764: a block rule with `ban` (the "Secret-file probes" preset): count its matches per client; at `hits` within
   * the window the client is banned in the rule's scope. In monitor mode nothing is banned: the event log says it would.
   */
  #ruleBan(scope: Scope, ruleId: string, b: { hits: number; windowSeconds: number; banSeconds: number }, req: FirewallRequest, monitor: boolean) {
    const key = ipKey(req._ip !== undefined ? req._ip : (req._ip = parseIp(req.ip)))
    if (!key) return
    const n = this.#strike(`${scope.key}|rule:${ruleId}|${key}`, b.hits, b.windowSeconds)
    if (!n) return
    const reason = `${ruleId}: ${n} matches within ${b.windowSeconds}s`
    if (monitor) this.#push(scope.key, { at: nowIso(), scope: scope.key, layer: 'cms', action: 'ban', ruleId, reason: `monitor: would ban for ${ttlText(b.banSeconds)} (${reason})`, ip: key, monitor: true })
    else this.ban(scope.key, key, b.banSeconds, reason, { auto: true, ruleId })
  }

  /** One strike for `key`: the count when it reached `limit` within `windowSeconds` (the strikes start over), else 0. */
  #strike(key: string, limit: number, windowSeconds: number): number {
    const now = Date.now()
    let s = this.#strikes.get(key)
    if (!s || now - s.start > windowSeconds * 1000) { s = { n: 0, start: now }; this.#strikes.set(key, s) }
    const n = ++s.n
    if (n >= limit) this.#strikes.delete(key)
    if (this.#strikes.size > 100_000) this.#sweepStrikes(now)
    return n >= limit ? n : 0
  }
  #sweepStrikes(now: number) { for (const [k, s] of this.#strikes) if (now - s.start > 3600_000) this.#strikes.delete(k); if (this.#strikes.size > 100_000) this.#strikes.clear() }

  // ---------------------------------------------------------------- bans
  /** One ban into the maps (a range also into #ranges); keeps the hit count of a ban it replaces. */
  #put(b: Ban) {
    let m = this.#bans.get(b.scope)
    if (!m) { m = new Map(); this.#bans.set(b.scope, m) }
    const prev = m.get(b.ip)
    if (prev?.hits && b.hits === undefined) b.hits = prev.hits
    m.set(b.ip, b)
    const r = rangeOf(b.ip)
    if (r) { let rs = this.#ranges.get(b.scope); if (!rs) { rs = new Map(); this.#ranges.set(b.scope, rs) } rs.set(b.ip, r) }
    if (m.size > 50_000) for (const k of m.keys()) { this.#drop(b.scope, k); if (m.size <= 45_000) break }
  }
  #drop(scope: ScopeKey, key: string): boolean {
    this.#ranges.get(scope)?.delete(key)
    return this.#bans.get(scope)?.delete(key) ?? false
  }

  /** Ban an address, an IPv6 /64 or (TES-767) a CIDR range in a scope for `seconds`. */
  ban(scope: ScopeKey, ip: string, seconds: number, reason: string, opts: { auto?: boolean; persist?: boolean; /** the rule that banned (default auto-ban) */ ruleId?: string } = {}): Ban {
    const key = banKey(ip) ?? ip
    const now = Date.now()
    const b: Ban = { scope, ip: key, reason, auto: !!opts.auto, createdAt: now, until: now + seconds * 1000 }
    this.#put(b)
    this.#push(scope, { at: new Date(now).toISOString(), scope, layer: 'cms', action: 'ban', ruleId: opts.ruleId ?? 'auto-ban', reason, ip: key, monitor: false })
    if (opts.persist !== false) this.#queue(b)
    this.shared?.queueBan(b)
    this.app.activity.security?.ban(b, 'ban') // TES-767: the security log (never throws)
    return b
  }
  unban(scope: ScopeKey, ip: string): boolean {
    const key = banKey(ip) ?? ip
    const b = this.#bans.get(scope)?.get(key)
    const had = this.#drop(scope, key)
    this.#queue({ delete: true, scope, ip: key })
    this.shared?.queueUnban(scope, key)
    for (const k of this.#strikes.keys()) if (k.startsWith(`${scope}|`) && k.endsWith(`|${key}`)) this.#strikes.delete(k)
    if (b) this.app.activity.security?.ban(b, 'unban')
    return had
  }
  bans(scope: ScopeKey): Ban[] {
    const now = Date.now()
    const m = this.#bans.get(scope)
    if (!m) return []
    for (const [k, b] of m) if (b.until <= now) this.#drop(scope, k)
    return [...m.values()].sort((a, b) => b.createdAt - a.createdAt)
  }
  /** TES-767: the scopes that hold bans (the instance is '*'). */
  banScopes(): ScopeKey[] { return [...this.#bans.keys()] }
  /** TES-767: the bans of a scope that cover an address (its own key, its /64, or a range that holds it). */
  bansCovering(scope: ScopeKey, ip: string): Ban[] {
    const p = parseIp(ip)
    if (!p) return []
    const now = Date.now()
    return this.bans(scope).filter((b) => {
      if (b.until <= now) return false
      if (b.ip === ipKey(p)) return true
      const r = rangeOf(b.ip)
      return !!r && r.v === p.v && p.n >= r.start && p.n <= r.end
    })
  }
  #queue(x: Ban | { delete: true; scope: ScopeKey; ip: string }) {
    this.#pendingBans.push(x)
    if (this.#flushScheduled) return
    this.#flushScheduled = true
    setImmediate(() => this.flushBans()) // never a synchronous disk write on the request path
  }
  flushBans() {
    this.#flushScheduled = false
    const items = this.#pendingBans.splice(0)
    if (!items.length) return
    try {
      const db = this.app.admin.db
      const del = stmt(db, 'DELETE FROM firewall_bans WHERE scope = ? AND ip = ?')
      const ins = stmt(db, 'INSERT INTO firewall_bans (scope, ip, reason, auto, created_at, expires_at) VALUES (?,?,?,?,?,?) ON CONFLICT(scope, ip) DO UPDATE SET reason = excluded.reason, auto = excluded.auto, created_at = excluded.created_at, expires_at = excluded.expires_at')
      tx(db, () => {
        for (const x of items) {
          if ('delete' in x) del.run(x.scope, x.ip)
          else ins.run(x.scope, x.ip, x.reason, x.auto ? 1 : 0, new Date(x.createdAt).toISOString(), new Date(x.until).toISOString())
        }
        stmt(db, 'DELETE FROM firewall_bans WHERE expires_at < ?').run(nowIso())
      })
    } catch (e) {
      // TES-460: a locked file (heavy maintenance): the bans hold in memory already; storing them waits and is retried.
      if (isSqliteBusy(e)) {
        this.#pendingBans.unshift(...items)
        if (!this.#retryTimer) { this.#retryTimer = setTimeout(() => { this.#retryTimer = null; this.flushBans() }, 5000); this.#retryTimer.unref() }
        return
      }
      console.error('[separe] firewall: could not store bans', e)
    }
  }
  #retryTimer: NodeJS.Timeout | null = null
  #loadBans() {
    try {
      const rows = stmt(this.app.admin.db, 'SELECT * FROM firewall_bans WHERE expires_at > ?').all(nowIso()) as { scope: string; ip: string; reason: string; auto: number; created_at: string; expires_at: string }[]
      for (const r of rows) this.#put({ scope: r.scope, ip: r.ip, reason: r.reason, auto: !!r.auto, createdAt: Date.parse(r.created_at), until: Date.parse(r.expires_at) })
    } catch { /* table missing on a database that has not migrated yet */ }
  }

  // ---------------------------------------------------------------- events and counters
  #record(scope: ScopeKey, layer: 'cms' | 'site', action: FirewallEvent['action'], ruleId: string, req: FirewallRequest | null, extra: { reason?: string; monitor?: boolean; count?: number }) {
    let m = this.#counters.get(scope)
    if (!m) { m = new Map(); this.#counters.set(scope, m) }
    let ctr = m.get(ruleId)
    if (!ctr) { if (m.size > 2000) m.clear(); ctr = {}; m.set(ruleId, ctr) }
    const name = `${layer === 'site' ? 'site:' : ''}${extra.monitor ? 'monitor:' : ''}${action}`
    ctr[name] = (ctr[name] ?? 0) + (extra.count ?? 1)
    ctr.lastAt = Date.now()
    if (action === 'allow') return // allows are counted, not listed
    this.#push(scope, {
      at: new Date().toISOString(), scope, layer, action, ruleId, reason: clip(extra.reason, 200), monitor: !!extra.monitor, count: extra.count,
      ...(req ? { ip: req.ip, method: req.method, path: clip(redactUnsubscribePath(req.path), 200), userAgent: clip(req.ua, 200), ...(typeof req.country === 'string' && req.country ? { country: req.country } : {}) } : {}),
    })
  }
  #push(scope: ScopeKey, e: Omit<FirewallEvent, 'id'>) {
    let r = this.#events.get(scope)
    if (!r) { r = { ring: [], next: 0 }; this.#events.set(scope, r) }
    const ev = { id: ++this.#seq, ...e } as FirewallEvent
    if (r.ring.length < RING) r.ring.push(ev)
    else { r.ring[r.next] = ev; r.next = (r.next + 1) % RING }
  }
  /** Recent events, newest first. */
  events(scope: ScopeKey, opts: { limit?: number; action?: string; since?: number } = {}): FirewallEvent[] {
    const r = this.#events.get(scope)
    if (!r) return []
    let list = [...r.ring].sort((a, b) => b.id - a.id)
    if (opts.action) list = list.filter((e) => e.action === opts.action)
    if (opts.since) list = list.filter((e) => e.id > opts.since!)
    return list.slice(0, Math.min(opts.limit ?? 100, RING))
  }
  /** Per-rule counters since start: `{ ruleId: { block, rate_limit, log, allow, "monitor:block", "site:block", …, lastAt } }`. */
  counters(scope: ScopeKey): Record<string, Record<string, number>> {
    return Object.fromEntries(this.#counters.get(scope) ?? [])
  }

  // ---------------------------------------------------------------- website helper
  /** The compiled-rule snapshot for withSepareFirewall: website rules, presets expanded, lists inlined. */
  snapshot(pid: string) {
    const s = this.projectSettings(pid)
    const rules = s.mode === 'off' ? [] : effectiveRules(s, 'site', 'project').map((r) => {
      const { source: _s, presetId: _p, ...rule } = r as FirewallRule & { source?: string; presetId?: string }
      const m = { ...rule.match }
      if (m.userAgentList) { m.userAgent = uaPatterns(m, this.lists.lists); delete m.userAgentList }
      return { ...rule, layer: 'site' as const, match: m }
    })
    const body = { mode: s.mode, listsVersion: this.lists.version, rules }
    const version = createHash('sha256').update(JSON.stringify(body)).digest('base64url').slice(0, 16)
    return { version, generatedAt: new Date().toISOString(), ...body, report: { path: `/v1/projects/${pid}/firewall/report`, intervalSeconds: 60 } }
  }
  /** Aggregated counters from a website helper. */
  report(r: SiteReport) {
    for (const c of r.counters) {
      const action = (c.action === 'block' || c.action === 'rate_limit' || c.action === 'log' ? c.action : 'log') as FirewallEvent['action']
      this.#record(r.projectId, 'site', action, c.ruleId, null, { count: c.count, monitor: c.monitor, reason: `website: ${c.count} × ${action}${c.monitor ? ' (monitor)' : ''}` })
    }
    for (const fn of this.#reportListeners) { try { fn(r) } catch (e) { console.error('[separe] firewall report listener failed', e) } }
  }
  /** Analytics hook: called with every website report (aggregated counters). Returns an unsubscribe function. */
  onSiteReport(fn: (r: SiteReport) => void) { this.#reportListeners.add(fn); return () => this.#reportListeners.delete(fn) }

  // ---------------------------------------------------------------- curated lists (TES-269)
  /** The stored lists document (firewall_lists), or null for the built-in lists. */
  #storedDocument(): Parameters<typeof resolveLists>[0] {
    try {
      const r = stmt(this.app.admin.db, 'SELECT version, source, url, document, updated_at, updated_by FROM firewall_lists WHERE id = 1').get() as
        { version: string; source: ListsSource; url: string | null; document: string; updated_at: string; updated_by: string | null } | undefined
      if (!r) return null
      return { version: r.version, source: r.source, url: r.url, document: JSON.parse(r.document) as ListsDocument, updatedAt: r.updated_at, updatedBy: r.updated_by }
    } catch { return null } // table missing on a database that has not migrated yet, or a corrupt row
  }
  /** The lists without the entries from public sources: built-in, or a lists document over them. */
  #baseLists(): ActiveLists { return resolveLists(this.#storedDocument()) }
  /** A base with the applied source entries on top. */
  #withApplied(base: ActiveLists, applied: AppliedSources | null): ActiveLists {
    if (!applied) return base
    return { ...base, lists: withAdditions(base.lists, applied.entries), sourcesAppliedAt: applied.appliedAt }
  }
  #loadLists(): ActiveLists {
    this.#applied = this.#sourcesRow().applied
    return this.#withApplied(this.#baseLists(), this.#applied)
  }
  /** Re-read the stored lists; recompile every scope when they changed. Returns true when they changed. */
  reloadLists(): boolean {
    const next = this.#loadLists()
    if (next.version === this.lists.version && next.updatedAt === this.lists.updatedAt && next.source === this.lists.source && next.sourcesAppliedAt === this.lists.sourcesAppliedAt) return false
    this.lists = next
    this.reloadInstance()
    this.#projects.clear()
    return true
  }
  #listsChanged() {
    this.lists = this.#loadLists()
    this.reloadInstance()
    this.#projects.clear()
    this.shared?.queueChange('#lists')
  }
  /** The active lists for the Studio, the API and agents (entries only with `entries`). */
  listsInfo(entries = false): ListsInfo {
    const l = this.lists
    const a = this.#applied
    const added = Object.fromEntries(LIST_NAMES.map((n) => [n, a?.entries?.[n]?.length ?? 0]))
    return {
      version: l.version, source: l.source, builtinVersion: LISTS_VERSION, ...(l.url ? { url: l.url } : {}), ...(l.updatedAt ? { updatedAt: l.updatedAt } : {}), ...(l.updatedBy ? { updatedBy: l.updatedBy } : {}),
      replaced: l.replaced, urlConfigured: !!configuredListsUrl(), names: Object.fromEntries(LIST_NAMES.map((n) => [n, l.lists[n].length])),
      added, sources: { selected: this.#sourcesRow().selected, ...(a ? { appliedAt: a.appliedAt, ...(a.appliedBy ? { appliedBy: a.appliedBy } : {}) } : {}) },
      ...(entries ? { lists: l.lists, sourceEntries: a?.entries ?? {}, categories: this.#categories(l.lists, a) } : {}),
    }
  }
  /** TES-331: the category of every active entry, per list: from its source, or from the AI catalogue and the built-in table. */
  #categories(lists: Record<ListName, string[]>, applied: AppliedSources | null): Record<ListName, Record<string, string>> {
    const out = {} as Record<ListName, Record<string, string>>
    for (const n of LIST_NAMES) {
      const fromSource = new Map((applied?.entries?.[n] ?? []).map((e) => [e.pattern.toLowerCase(), e.category]))
      out[n] = Object.fromEntries(lists[n].map((p) => [p, fromSource.get(p.toLowerCase()) ?? entryCategory(n, p)]))
    }
    return out
  }
  /**
   * Make a lists document the active lists. Refuses documents older than the built-in lists and (without `force`)
   * documents that are not newer than the active ones. `dryRun` validates and returns the change without storing it.
   * Entries applied from public sources stay on top of the document.
   */
  applyListsDocument(input: unknown, meta: { source: Exclude<ListsSource, 'builtin'>; url?: string; by?: string }, opts: { dryRun?: boolean; force?: boolean } = {}): ListsUpdateResult {
    const doc = validateListsDocument(input)
    if (compareDotted(doc.version, LISTS_VERSION) < 0) {
      throw new SepareError(409, 'firewall_lists_outdated', `Lists version ${doc.version} is older than the lists built into this release (${LISTS_VERSION})`, {
        details: { version: doc.version, builtinVersion: LISTS_VERSION, activeVersion: this.lists.version }, hint: 'The built-in lists are newer; publish a document with a higher version' })
    }
    const active = this.lists
    const next = this.#withApplied(resolveLists({ version: doc.version, source: meta.source, url: meta.url, document: doc, updatedAt: nowIso(), updatedBy: meta.by }), this.#applied)
    const diff = listsDiff(active.lists, next.lists)
    const cmp = compareDotted(doc.version, active.version)
    const unchanged = cmp === 0 && !Object.keys(diff).length
    if (unchanged) return { changed: false, ...(opts.dryRun ? { dryRun: true } : {}), lists: this.listsInfo(), diff, note: `Version ${doc.version} is already active` }
    if (cmp <= 0 && !opts.force) {
      throw new SepareError(409, 'firewall_lists_outdated', cmp === 0 ? `Version ${doc.version} is already active with different entries` : `Lists version ${doc.version} is older than the active version ${active.version}`, {
        details: { version: doc.version, activeVersion: active.version, diff }, hint: cmp === 0 ? 'Give the changed document a higher version, or pass force: true to replace the active lists anyway' : 'Pass force: true to go back to an older version on purpose' })
    }
    if (opts.dryRun) return { dryRun: true, changed: true, lists: { ...this.listsInfo(), version: next.version, source: next.source, replaced: next.replaced, names: Object.fromEntries(LIST_NAMES.map((n) => [n, next.lists[n].length])) }, previous: this.listsInfo(), diff }
    const previous = this.listsInfo()
    this.#storeDocument(doc, meta.source, meta.url, next.updatedAt!, meta.by)
    this.#listsChanged()
    return { changed: true, lists: this.listsInfo(), previous, diff }
  }
  #storeDocument(doc: ListsDocument, source: Exclude<ListsSource, 'builtin'>, url: string | undefined, at: string, by: string | undefined) {
    stmt(this.app.admin.db, `INSERT INTO firewall_lists (id, version, source, url, document, updated_at, updated_by) VALUES (1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET version = excluded.version, source = excluded.source, url = excluded.url, document = excluded.document, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(doc.version, source, url ?? null, JSON.stringify(doc), at, by ?? null)
  }
  /** Go back to the lists built into this release: drops a lists document and the entries applied from public sources (the source selection stays). */
  resetLists(opts: { dryRun?: boolean; by?: string; actor?: ActivityInput['actor'] } = {}): ListsUpdateResult {
    const next = resolveLists(null)
    const diff = listsDiff(this.lists.lists, next.lists)
    const fromSources = LIST_NAMES.some((n) => this.#applied?.entries?.[n]?.length)
    const changed = this.lists.source !== 'builtin' || fromSources
    if (opts.dryRun || !changed) return { ...(opts.dryRun ? { dryRun: true } : {}), changed, lists: changed ? { ...this.listsInfo(), version: next.version, source: next.source, replaced: [], names: Object.fromEntries(LIST_NAMES.map((n) => [n, next.lists[n].length])) } : this.listsInfo(), diff }
    const previous = this.listsInfo()
    stmt(this.app.admin.db, 'DELETE FROM firewall_lists WHERE id = 1').run()
    const row = this.#sourcesRow()
    if (row.applied || row.pending) this.#saveSources({ applied: null, pending: null }, opts.by)
    this.#listsChanged()
    this.#audit('firewall.lists.reset', { previous: { version: previous.version, source: previous.source, added: previous.added }, counts: countsOf(diff) }, opts.actor)
    return { changed: true, lists: this.listsInfo(), previous, diff }
  }
  /** Download the document at SEPARE_FIREWALL_LISTS_URL and apply it. */
  async updateListsFromUrl(opts: { dryRun?: boolean; force?: boolean; by?: string } = {}): Promise<ListsUpdateResult> {
    const url = configuredListsUrl()
    if (!url) throw new SepareError(400, 'firewall_lists_url_missing', 'No lists URL is configured', { hint: 'Set SEPARE_FIREWALL_LISTS_URL to the https:// URL of a lists document and restart, or send the document itself ({ "document": { … } })' })
    const doc = await this.listsFetcher(url)
    return this.applyListsDocument(doc, { source: 'url', url, by: opts.by }, opts)
  }

  // ---------------------------------------------------------------- public list sources (WS-R)
  #sourcesRow(): SourcesRow {
    try {
      const r = stmt(this.app.admin.db, 'SELECT sources, applied, last_check, pending, updated_at, updated_by FROM firewall_list_sources WHERE id = 1').get() as
        { sources: string; applied: string | null; last_check: string | null; pending: string | null; updated_at: string; updated_by: string | null } | undefined
      const parse = (s: string | null | undefined) => { try { return s ? JSON.parse(s) : null } catch { return null } }
      const selected = (parse(r?.sources) ?? []) as string[]
      const applied = parse(r?.applied) as AppliedSources | null
      const pending = parse(r?.pending) as PendingCheck | null
      return { selected: SOURCE_IDS.filter((id) => selected.includes(id)), applied, lastCheck: parse(r?.last_check), pending, updatedAt: r?.updated_at ?? null, updatedBy: r?.updated_by ?? null }
    } catch { return { selected: [], applied: null, lastCheck: null, pending: null, updatedAt: null, updatedBy: null } } // not migrated yet
  }
  #saveSources(patch: Partial<Pick<SourcesRow, 'selected' | 'applied' | 'lastCheck' | 'pending'>>, by?: string) {
    const next = { ...this.#sourcesRow(), ...patch }
    const j = (v: unknown) => (v == null ? null : JSON.stringify(v))
    stmt(this.app.admin.db, `INSERT INTO firewall_list_sources (id, sources, applied, last_check, pending, updated_at, updated_by) VALUES (1, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET sources = excluded.sources, applied = excluded.applied, last_check = excluded.last_check, pending = excluded.pending, updated_at = excluded.updated_at, updated_by = excluded.updated_by`)
      .run(JSON.stringify(next.selected), j(next.applied), j(next.lastCheck), j(next.pending), nowIso(), by ?? null)
  }
  #audit(action: ActivityAction, details: Record<string, unknown>, actor?: ActivityInput['actor']) {
    try { this.app.activity?.record({ action, projectId: null, details, actor: actor ?? { kind: 'system', id: null, label: 'separe' } }) } catch { /* best effort */ }
  }

  /** The public sources, which are selected, and the last check and apply. */
  listSources(): ListSourcesInfo {
    const row = this.#sourcesRow()
    const url = configuredListsUrl()
    return {
      sources: SOURCE_IDS.map((id) => ({ ...LIST_SOURCES[id], enabled: row.selected.includes(id) })),
      selected: row.selected,
      custom: { configured: !!url, ...(url ? { url } : {}) },
      lastCheck: row.lastCheck,
      applied: row.applied ? { appliedAt: row.applied.appliedAt, appliedBy: row.applied.appliedBy, checkId: row.applied.checkId, selected: row.applied.selected, versions: row.applied.versions, added: Object.fromEntries(LIST_NAMES.map((n) => [n, row.applied!.entries?.[n]?.length ?? 0])) } : null,
      pending: row.pending ? { checkId: row.pending.id, checkedAt: row.pending.at, expiresAt: row.pending.expiresAt, counts: row.pending.counts } : null,
      lists: this.listsInfo(),
    }
  }

  /** Choose the sources (none, one or both). The lists change only when a check is applied; a pending check is dropped. */
  setListSources(input: unknown, opts: { by?: string; actor?: ActivityInput['actor'] } = {}): ListSourcesInfo {
    if (!Array.isArray(input) || input.some((x) => typeof x !== 'string' || !SOURCE_IDS.includes(x as SourceId))) {
      throw new SepareError(400, 'invalid_firewall_list_sources', `sources must be an array of source ids (${SOURCE_IDS.join(', ')}); [] for none`, { hint: 'Example: { "sources": ["ai-robots-txt", "crawler-user-agents"] }. Then check for updates and apply the change' })
    }
    const next = SOURCE_IDS.filter((id) => (input as string[]).includes(id))
    const previous = this.#sourcesRow().selected
    if (next.join() !== previous.join()) {
      this.#saveSources({ selected: next, pending: null }, opts.by)
      this.#audit('firewall.lists.sources', { sources: next, previous }, opts.actor)
    }
    return this.listSources()
  }

  /** Who each entry of a list set comes from. */
  #originOf(base: ActiveLists, additions: Partial<Record<ListName, StoredEntry[]>> | null | undefined) {
    const index = new Map<string, StoredEntry>()
    for (const n of LIST_NAMES) for (const e of additions?.[n] ?? []) index.set(`${n}\0${e.pattern.toLowerCase()}`, e)
    return (list: ListName, pattern: string): DiffEntry => {
      const e = index.get(`${list}\0${pattern.toLowerCase()}`)
      if (e) return { pattern, source: e.source, category: e.category, ...(e.name && e.source === 'ai-robots-txt' ? { token: e.name } : {}) }
      return { pattern, source: base.replaced.includes(list) ? 'document' : 'builtin', category: entryCategory(list, pattern) } // TES-331: built-in entries have a category too
    }
  }

  /**
   * Dry run: download the selected sources (and SEPARE_FIREWALL_LISTS_URL when set), normalize them, merge them with
   * the base lists and return the change per list with each entry's source and category. Nothing changes until
   * applyLists() with the returned id. A source that fails keeps the entries it contributed before.
   */
  async checkLists(opts: { by?: string; actor?: ActivityInput['actor'] } = {}): Promise<ListsCheck> {
    const row = this.#sourcesRow()
    const results = await Promise.all(row.selected.map(async (id): Promise<SourceResult> => {
      const info = LIST_SOURCES[id]
      try {
        const f = await this.sourceFetcher(info.url, { maxBytes: info.maxBytes })
        let doc: unknown
        try { doc = JSON.parse(f.body) } catch { throw new SepareError(502, 'firewall_lists_fetch_failed', `${info.title} did not return JSON`, { hint: 'Try again later; the current lists stay active' }) }
        const normalized = NORMALIZERS[id](doc)
        return { id, status: 'ok', version: { url: info.url, ...(f.etag ? { etag: f.etag } : {}), sha256: f.sha256, bytes: f.bytes, fetchedAt: f.fetchedAt }, normalized }
      } catch (e) {
        const kept = LIST_NAMES.flatMap((n) => (row.applied?.entries?.[n] ?? []).filter((x) => x.source === id).map((x) => ({ ...x, list: n })))
        const err = { code: e instanceof SepareError ? e.code : 'firewall_lists_fetch_failed', message: (e as Error).message.slice(0, 300) }
        return { id, status: 'error', error: err, version: row.applied?.versions?.[id] ?? null, normalized: { source: id, total: 0, entries: kept, skipped: [] }, kept: kept.length }
      }
    }))
    // SEPARE_FIREWALL_LISTS_URL is an extra custom source: a newer lists document replaces the lists it names.
    const url = configuredListsUrl()
    const stored = this.#storedDocument()
    let custom: ListsCheck['custom']
    let customDoc: ListsDocument | undefined
    if (url) {
      try {
        const doc = validateListsDocument(await this.listsFetcher(url))
        const base = this.#baseLists()
        if (compareDotted(doc.version, LISTS_VERSION) < 0) custom = { url, status: 'outdated', version: doc.version }
        else if (compareDotted(doc.version, base.version) > 0) { customDoc = doc; custom = { url, status: 'ok', version: doc.version } }
        else custom = { url, status: 'unchanged', version: doc.version }
      } catch (e) {
        custom = { url, status: 'error', error: { code: e instanceof SepareError ? e.code : 'firewall_lists_fetch_failed', message: (e as Error).message.slice(0, 300) } }
      }
    }
    const base = customDoc ? resolveLists({ version: customDoc.version, source: 'url', url: url!, document: customDoc }) : resolveLists(stored)
    const { additions, skipped: mergeSkipped } = mergeSources(base.lists, results.map((r) => r.normalized))
    const next = withAdditions(base.lists, additions)
    const diff = sourceDiff({ lists: this.lists.lists, origin: this.#originOf(this.#baseLists(), this.#applied?.entries) }, { lists: next, origin: this.#originOf(base, additions) })
    const counts = countsOf(diff)
    const skipped = [...results.flatMap((r) => r.normalized.skipped), ...mergeSkipped]
    const sources: SourceCheck[] = results.map((r) => ({
      id: r.id, title: LIST_SOURCES[r.id].title, status: r.status, version: r.version,
      ...(r.error ? { error: r.error, kept: r.kept } : { total: r.normalized.total, entries: r.normalized.entries.length }),
      merged: LIST_NAMES.reduce((s, n) => s + additions[n].filter((x) => x.source === r.id).length, 0),
      skipped: countBy(skipped.filter((s) => s.source === r.id), (s) => s.reason),
    }))
    const now = Date.now()
    const check: ListsCheck = {
      id: randomBytes(8).toString('hex'), checkedAt: new Date(now).toISOString(), expiresAt: new Date(now + CHECK_TTL_MS).toISOString(), ...(opts.by ? { checkedBy: opts.by } : {}),
      upToDate: !Object.keys(diff).length, selected: row.selected, normalizerVersion: NORMALIZER_VERSION, sources, ...(custom ? { custom } : {}),
      counts, diff, skipped: skipped.slice(0, 300), skippedTotal: skipped.length, skipReasons: SKIP_REASONS,
    }
    const summary = { id: check.id, checkedAt: check.checkedAt, checkedBy: opts.by ?? null, upToDate: check.upToDate, selected: check.selected, counts, skippedTotal: check.skippedTotal,
      sources: sources.map(({ id, status, version, error, merged, skipped: sk }) => ({ id, status, version, ...(error ? { error } : {}), merged, skipped: sk })), ...(custom ? { custom } : {}) }
    const pending: PendingCheck | null = check.upToDate ? null : {
      id: check.id, at: check.checkedAt, expiresAt: check.expiresAt, by: opts.by ?? null, selected: row.selected, counts, fingerprint: fingerprint(this.lists.lists),
      versions: Object.fromEntries(results.flatMap((r) => (r.version ? [[r.id, r.version]] : []))), additions, ...(customDoc ? { customDoc, url: url! } : {}),
    }
    this.#saveSources({ lastCheck: summary, pending }, opts.by)
    this.#audit('firewall.lists.check', auditDetails(check.id, row.selected, sources, counts, check.upToDate, custom), opts.actor)
    return check
  }

  /**
   * Apply a check: `checkId` applies exactly what that check showed (409 firewall_lists_check_expired when it is not
   * the latest, older than an hour, or the lists changed since); without it, a new check runs first.
   */
  async applyLists(opts: { checkId?: string; by?: string; actor?: ActivityInput['actor'] } = {}): Promise<ListsApplyResult> {
    let row = this.#sourcesRow()
    let checkId = opts.checkId
    if (checkId !== undefined && (typeof checkId !== 'string' || !/^[0-9a-f]{16}$/.test(checkId))) throw new SepareError(400, 'invalid_firewall_list_sources', 'checkId must be the id a check returned', { hint: 'Run a check (POST /v1/instance/firewall/lists/check) and pass its id' })
    if (!checkId) { checkId = (await this.checkLists(opts)).id; row = this.#sourcesRow() }
    const p = row.pending
    if (!p || p.id !== checkId) {
      if (row.lastCheck?.id === checkId && row.lastCheck.upToDate) {
        this.#audit('firewall.lists.apply', { checkId, sources: row.selected, changed: false, upToDate: true }, opts.actor)
        return { changed: false, upToDate: true, checkId, lists: this.listsInfo(), counts: {}, note: 'The lists are up to date' }
      }
      throw expired('This check is not the latest one, or it was applied already')
    }
    if (Date.parse(p.expiresAt) < Date.now()) throw expired('This check is older than an hour')
    if (p.fingerprint !== fingerprint(this.lists.lists)) throw expired('The lists changed since this check')
    const previous = this.listsInfo()
    const at = nowIso()
    if (p.customDoc && p.url) this.#storeDocument(p.customDoc, 'url', p.url, at, opts.by)
    const applied: AppliedSources = { appliedAt: at, ...(opts.by ? { appliedBy: opts.by } : {}), checkId: p.id, selected: p.selected, versions: p.versions, entries: p.additions }
    this.#saveSources({ applied, pending: null, lastCheck: row.lastCheck ? { ...row.lastCheck, appliedAt: at } : row.lastCheck }, opts.by)
    this.#listsChanged()
    this.#audit('firewall.lists.apply', { checkId: p.id, sources: p.selected, versions: shortVersions(p.versions), counts: p.counts, changed: true, ...(p.customDoc ? { document: p.customDoc.version } : {}) }, opts.actor)
    return { changed: true, checkId: p.id, lists: this.listsInfo(), previous, counts: p.counts }
  }

  /** The activity log of the lists (checks, applies, resets, source changes, document updates), newest first. */
  listsHistory(limit = 20): ListsHistoryEntry[] {
    const r = this.app.identity?.activity.store.page({}, { project: { in: ['(none)'], not: [] }, action: { in: ['firewall.lists.*'], not: [] } }, { from: null, to: null },
      { offset: 0, pageSize: Math.min(100, Math.max(1, limit)), sort: 'time', order: 'desc' })
    return (r?.events ?? []).map((e) => ({ id: e.id, at: e.ts, action: e.action, actor: e.actor, details: e.details ?? {} }))
  }

  // ---------------------------------------------------------------- shared state (TES-269)
  /** One sync with the other processes (SEPARE_FIREWALL_SHARED=sqlite); a no-op with the in-memory backend. */
  syncShared(now = Date.now()): boolean {
    if (!this.shared || !(this.buckets instanceof SharedBuckets)) return false
    return this.shared.sync(this.buckets, {
      ban: (b: SharedBan) => {
        const known = this.#bans.get(b.scope)?.get(b.ip)
        this.#put({ ...b })
        if (!known || known.createdAt !== b.createdAt) this.#push(b.scope, { at: new Date(b.createdAt).toISOString(), scope: b.scope, layer: 'cms', action: 'ban', ruleId: 'auto-ban', reason: b.reason, ip: b.ip, monitor: false })
      },
      unban: (scope, ip) => { this.#drop(scope, ip) },
      changed: (scope) => {
        if (scope === '#lists') this.reloadLists()
        else if (scope === '*') this.reloadInstance()
        else this.invalidate(scope)
      },
    }, now)
  }
  /** The backend and, for sqlite, its sync statistics. */
  sharedInfo(): { backend: 'memory' } | SharedStats { return this.shared ? this.shared.stats() : { backend: 'memory' } }

  /**
   * Background work of a server process: the shared sync, a check for lists updated by the CLI or another process
   * (every minute), and the scheduled download from SEPARE_FIREWALL_LISTS_URL. Returns the stop function.
   */
  start(): () => void {
    // 0.17: nothing runs while the firewall module is off for the instance (the registry checks on every tick: it can be turned on at runtime).
    const jobs = this.app.jobs
    const stops: (() => void)[] = []
    if (this.shared) stops.push(jobs.every('firewall-shared-sync', { intervalMs: this.shared.intervalMs, module: 'firewall', run: () => this.syncShared() }))
    stops.push(jobs.every('firewall-lists-reload', {
      intervalMs: 60_000, module: 'firewall', run: () => { try { this.reloadLists() } catch { /* next minute */ } },
      // Shutdown: bans and the shared state are written once more.
      stop: () => { this.flushBans(); if (this.shared) { this.syncShared(); this.shared.close() } },
    }))
    // TES-450: bans hold IP addresses. Expired ones are deleted every hour, also while the module is off (no module
    // gate): otherwise they stay until the next ban is written, which never happens while the firewall is off.
    stops.push(jobs.every('firewall-ban-retention', {
      intervalMs: 3600_000, firstMs: 120_000,
      run: () => { stmt(this.app.admin.db, 'DELETE FROM firewall_bans WHERE expires_at < ?').run(nowIso()) },
    }))
    if (configuredListsUrl()) {
      // Curated lists are downloaded once a day (first 30 s after the start).
      stops.push(jobs.every('firewall-lists-update', {
        intervalMs: 24 * 3600_000, firstMs: 30_000, module: 'firewall',
        run: async () => {
          try {
            const r = await this.updateListsFromUrl({ by: 'scheduled' })
            if (r.changed) console.log(`  Firewall: curated lists updated to ${r.lists.version}`)
          } catch (e) { if (!(e instanceof SepareError && e.code === 'firewall_lists_outdated')) throw e }
        },
      }))
    }
    return () => { for (const stop of stops) stop() }
  }

  // ---------------------------------------------------------------- simulation and safety
  /**
   * Explain how a (simulated) request is evaluated against the instance and project rules, without counting it.
   * `candidate` replaces the stored settings of the given scope (to test unsaved changes).
   */
  explain(input: SimulatedRequest, pid: string | null, candidate?: { scope: ScopeKey; settings: FirewallSettings }) {
    const req = toRequest(input)
    const route = classifyPath(req.path, req.method)
    req.group = route.group
    const reader = geoip()
    if (!input.country && reader) req.country = parseIp(req.ip) ? reader.country(parseIp(req.ip)!) : ''
    const layer = input.layer === 'site' ? 'site' : 'cms'
    const scopes: { key: ScopeKey; settings: FirewallSettings }[] = []
    if (layer === 'cms') scopes.push({ key: '*', settings: candidate?.scope === '*' ? candidate.settings : this.instanceSettings() })
    const projectId = pid ?? route.pid
    if (projectId) scopes.push({ key: projectId, settings: candidate && candidate.scope === projectId ? candidate.settings : this.projectSettings(projectId) })
    const exempt = layer === 'cms' && input.principal === 'user' && input.instanceAdmin === true
    const results = scopes.map((s) => {
      const program = compileFirewall(s.settings, { layer, scope: s.key === '*' ? 'instance' : 'project', withBans: layer === 'cms', lists: this.lists.lists })
      const ex: Explanation = explainFirewall(program, req, { banned: this.#banLookup(s.key) })
      return { scope: s.key === '*' ? 'instance' : 'project', mode: s.settings.mode, enforced: s.settings.mode === 'enforce' && !exempt && !this.disabled, ...ex }
    })
    const final = results.find((r) => r.decision && r.mode !== 'off' && (r.decision.action === 'block' || r.decision.action === 'rate_limit'))
    const dormant = results.find((r) => r.mode === 'off' && r.decision && (r.decision.action === 'block' || r.decision.action === 'rate_limit'))
    const outcome = exempt ? 'allowed (instance admins are never blocked)' : this.disabled ? 'allowed (the firewall module is off)'
      : !final ? (dormant ? `allowed (the ${dormant.scope} firewall is off; enforcing it would ${dormant.decision!.action === 'block' ? 'block' : 'rate limit'} via rule ${dormant.decision!.ruleId})` : 'allowed') : final.mode === 'monitor' ? `logged only (monitor mode would ${final.decision!.action === 'block' ? 'block' : 'rate limit'})`
      : final.decision!.action === 'block' ? `blocked (403, rule ${final.decision!.ruleId})` : `rate limited by rule ${final.decision!.ruleId} once its limit is used up (429)`
    return { request: { ...input, ip: req.ip, path: req.path, method: req.method, group: route.group, projectId, country: typeof req.country === 'string' ? req.country || null : null, layer }, outcome, scopes: results }
  }

  /**
   * Requests the new settings would block for the admins who manage them: the caller, and (project) recent sessions of
   * the project's owners and admins, or (instance) instance admins signing in. Empty when nothing is locked out.
   */
  lockouts(scope: ScopeKey, settings: FirewallSettings, caller: { ip: string | null; userAgent: string | null; principal: Principal }) {
    if (settings.mode !== 'enforce') return []
    const program = compileFirewall(settings, { layer: 'cms', scope: scope === '*' ? 'instance' : 'project', lists: this.lists.lists })
    const who: { label: string; ip: string; ua: string; principal: FirewallPrincipalKind; id?: string; tokenId?: string; exempt?: boolean }[] = []
    const p = caller.principal
    const callerKind: FirewallPrincipalKind = p.kind === 'user' ? 'user' : p.kind === 'anonymous' ? 'anonymous' : p.kind === 'token' && p.via !== 'mcp' ? 'token' : 'agent'
    who.push({ label: p.kind === 'user' ? `you (${p.user.email})` : p.kind === 'token' ? `this credential (${p.token.label})` : 'you', ip: caller.ip ?? '', ua: caller.userAgent ?? '', principal: callerKind,
      id: p.kind === 'user' ? p.user.id : p.kind === 'token' ? p.token.id : undefined, tokenId: p.kind === 'token' ? p.token.id : undefined, exempt: p.kind === 'user' && p.user.isInstanceAdmin })
    const since = new Date(Date.now() - 7 * 86400_000).toISOString()
    const rows = (scope === '*'
      ? stmt(this.app.admin.db, `SELECT s.ip, s.user_agent, u.email, u.id FROM sessions s JOIN users u ON u.id = s.user_id
          WHERE u.is_instance_admin = 1 AND s.expires_at > ? AND s.last_seen_at > ? AND s.ip IS NOT NULL ORDER BY s.last_seen_at DESC LIMIT 50`).all(nowIso(), since)
      : stmt(this.app.admin.db, `SELECT s.ip, s.user_agent, u.email, u.id FROM sessions s JOIN users u ON u.id = s.user_id JOIN memberships m ON m.user_id = u.id AND m.project_id = ?
          WHERE m.role IN ('owner', 'admin') AND u.is_instance_admin = 0 AND s.expires_at > ? AND s.last_seen_at > ? AND s.ip IS NOT NULL ORDER BY s.last_seen_at DESC LIMIT 50`).all(scope, nowIso(), since)
    ) as { ip: string; user_agent: string | null; email: string; id: string }[]
    for (const r of rows) who.push({ label: `${r.email} (session from ${r.ip})`, ip: r.ip, ua: r.user_agent ?? '', principal: 'user', id: r.id, exempt: scope === '*' })
    const ds = scope === '*' ? 'production' : this.app.admin.project(scope)?.settings.defaultDataset ?? 'production'
    const requests: [string, string, boolean][] = scope === '*'
      ? [['GET', '/admin/', true], ['GET', '/v1/auth/me', true], ['POST', '/v1/auth/login', true]] // [method, path, anonymous]
      : [['GET', `/v1/projects/${scope}`, false], ['PATCH', `/v1/projects/${scope}/firewall`, false], ['GET', `/p/${scope}/v1/data/query/${ds}`, false]]
    const problems: { who: string; ip: string; request: string; ruleId: string }[] = []
    const seen = new Set<string>()
    for (const w of who) {
      for (const [method, path, anon] of requests) {
        if (!anon && w.exempt) continue // signed-in instance admins are exempt; their sign-in is not
        const kind = anon ? 'anonymous' : w.principal
        const req: FirewallRequest = { ip: w.ip, ua: w.ua, path: kind === 'agent' && !anon ? '/mcp' : path, method: kind === 'agent' && !anon ? 'POST' : method,
          group: classifyPath(kind === 'agent' && !anon ? '/mcp' : path, method).group, principal: kind, principalId: w.id, tokenId: anon ? undefined : w.tokenId,
          header: (n) => (n === 'user-agent' ? w.ua : n === 'accept' ? '*/*' : n === 'accept-language' ? 'en' : undefined) }
        const reader = geoip()
        if (reader) req.country = reader.country(w.ip)
        const d = evaluateFirewall(program, req, {})
        if (d?.action === 'block') {
          const k = `${w.ip}|${kind}|${d.ruleId}`
          if (seen.has(k)) continue
          seen.add(k)
          problems.push({ who: w.label, ip: w.ip, request: `${req.method} ${req.path}`, ruleId: d.ruleId })
        }
      }
    }
    return problems
  }
}

export interface ListsInfo {
  version: string; source: ListsSource; builtinVersion: string; url?: string; updatedAt?: string; updatedBy?: string
  replaced: string[]; urlConfigured: boolean; names: Record<string, number>; lists?: Record<string, string[]>
  /** WS-R: entries per list that came from public sources, and the selected sources. */
  added?: Record<string, number>
  sources?: { selected: SourceId[]; appliedAt?: string; appliedBy?: string }
  /** With entries: the entries from public sources with their source and category. */
  sourceEntries?: Partial<Record<ListName, StoredEntry[]>>
  /** TES-331, with entries: the category of every active entry per list (`ai-training`, `ai-search`, `seo`, …). */
  categories?: Record<ListName, Record<string, string>>
}

// ---------------------------------------------------------------- public list sources (WS-R)
/** A check is applied within an hour, or checked again. */
const CHECK_TTL_MS = 3600_000
export interface SourceVersion { url: string; etag?: string; sha256: string; bytes: number; fetchedAt: string }
interface AppliedSources { appliedAt: string; appliedBy?: string; checkId: string; selected: SourceId[]; versions: Partial<Record<SourceId, SourceVersion>>; entries: Partial<Record<ListName, StoredEntry[]>> }
interface PendingCheck {
  id: string; at: string; expiresAt: string; by: string | null; selected: SourceId[]; counts: Record<string, { added: number; removed: number }>
  /** The active lists the check compared against: applying after they changed would not do what the diff showed. */
  fingerprint: string
  versions: Partial<Record<SourceId, SourceVersion>>; additions: Record<ListName, StoredEntry[]>; customDoc?: ListsDocument; url?: string
}
interface SourcesRow { selected: SourceId[]; applied: AppliedSources | null; lastCheck: (Record<string, any> & { id: string; upToDate: boolean }) | null; pending: PendingCheck | null; updatedAt: string | null; updatedBy: string | null }
interface SourceResult { id: SourceId; status: 'ok' | 'error'; version: SourceVersion | null; normalized: Normalized; error?: { code: string; message: string }; kept?: number }
export interface SourceCheck {
  id: SourceId; title: string; status: 'ok' | 'error'; version: SourceVersion | null
  /** Entries in the source, and how many normalized to list entries. */
  total?: number; entries?: number
  /** Entries this source adds to the lists (after duplicates). */
  merged: number
  skipped: Record<string, number>
  /** A failed download keeps the entries the source added before (`kept`). */
  error?: { code: string; message: string }; kept?: number
}
export interface ListsCheck {
  id: string; checkedAt: string; expiresAt: string; checkedBy?: string; upToDate: boolean; selected: SourceId[]; normalizerVersion: number
  sources: SourceCheck[]
  custom?: { url: string; status: 'ok' | 'unchanged' | 'outdated' | 'error'; version?: string; error?: { code: string; message: string } }
  counts: Record<string, { added: number; removed: number }>
  diff: Record<string, { added: DiffEntry[]; removed: DiffEntry[] }>
  skipped: SkippedEntry[]; skippedTotal: number; skipReasons: Record<string, string>
}
interface ListsApplyResult { changed: boolean; upToDate?: boolean; checkId: string; lists: ListsInfo; previous?: ListsInfo; counts: Record<string, { added: number; removed: number }>; note?: string }
export interface ListSourcesInfo {
  sources: (SourceInfo & { enabled: boolean })[]
  selected: SourceId[]
  custom: { configured: boolean; url?: string }
  lastCheck: Record<string, unknown> | null
  applied: { appliedAt: string; appliedBy?: string; checkId: string; selected: SourceId[]; versions: Partial<Record<SourceId, SourceVersion>>; added: Record<string, number> } | null
  pending: { checkId: string; checkedAt: string; expiresAt: string; counts: Record<string, { added: number; removed: number }> } | null
  lists: ListsInfo
}
export interface ListsHistoryEntry { id: string; at: string; action: string; actor: { kind: string; id: string | null; label: string | null }; details: Record<string, unknown> }

const countsOf = (diff: Record<string, { added: unknown[]; removed: unknown[] }>) => Object.fromEntries(Object.entries(diff).map(([n, d]) => [n, { added: d.added.length, removed: d.removed.length }]))
function countBy<T>(xs: T[], key: (x: T) => string): Record<string, number> {
  const out: Record<string, number> = {}
  for (const x of xs) { const k = key(x); out[k] = (out[k] ?? 0) + 1 }
  return out
}
const fingerprint = (lists: Record<string, string[]>) => createHash('sha256').update(JSON.stringify(lists)).digest('base64url').slice(0, 22)
const expired = (why: string) => new SepareError(409, 'firewall_lists_check_expired', `${why}; check for updates again`, { hint: 'Check again (POST /v1/instance/firewall/lists/check), review the diff, then apply its id' })
const shortVersions = (v: Partial<Record<SourceId, SourceVersion | null>>) => Object.fromEntries(Object.entries(v).filter(([, x]) => x).map(([id, x]) => [id, { ...(x!.etag ? { etag: x!.etag } : {}), sha256: x!.sha256.slice(0, 12), fetchedAt: x!.fetchedAt }]))
function auditDetails(checkId: string, selected: SourceId[], sources: SourceCheck[], counts: Record<string, { added: number; removed: number }>, upToDate: boolean, custom: ListsCheck['custom']) {
  return {
    checkId, sources: selected, upToDate, counts,
    versions: shortVersions(Object.fromEntries(sources.map((s) => [s.id, s.version]))),
    skipped: Object.fromEntries(sources.map((s) => [s.id, s.skipped])),
    ...(sources.some((s) => s.error) ? { errors: sources.filter((s) => s.error).map((s) => ({ source: s.id, ...s.error, kept: s.kept })) } : {}),
    ...(custom ? { document: { status: custom.status, version: custom.version, ...(custom.error ? { error: custom.error.message } : {}) } } : {}),
  }
}
interface ListsUpdateResult { dryRun?: boolean; changed: boolean; lists: ListsInfo; previous?: ListsInfo; diff: Record<string, { added: string[]; removed: string[] }>; note?: string }

export interface SimulatedRequest {
  ip?: string; userAgent?: string | null; path?: string; method?: string; principal?: FirewallPrincipalKind; tokenId?: string; country?: string
  headers?: Record<string, string>; layer?: 'cms' | 'site'; instanceAdmin?: boolean
}
function toRequest(i: SimulatedRequest): FirewallRequest {
  const headers = Object.fromEntries(Object.entries(i.headers ?? {}).map(([k, v]) => [k.toLowerCase(), String(v)]))
  const ua = i.userAgent === null ? '' : i.userAgent ?? headers['user-agent'] ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15'
  if (ua) headers['user-agent'] = ua
  headers.accept ??= 'text/html,application/json'
  headers['accept-language'] ??= 'en'
  return {
    ip: i.ip ?? '203.0.113.10', ua, path: i.path ?? '/', method: (i.method ?? 'GET').toUpperCase(), principal: i.principal ?? 'anonymous',
    principalId: i.tokenId, tokenId: i.tokenId, country: i.country?.toUpperCase(), header: (n) => headers[n.toLowerCase()],
  }
}

/** Throw 400 firewall_self_lockout when the settings would lock out the people managing them. */
export function assertNoLockout(problems: ReturnType<Firewall['lockouts']>) {
  if (!problems.length) return
  const p = problems[0]
  throw new SepareError(400, 'firewall_self_lockout', `This change would block ${p.who}: ${p.request} matches rule "${p.ruleId}"`, {
    details: { problems },
    hint: `Add an allow rule for that address first (e.g. { "id": "admins", "action": "allow", "match": { "ip": ["${p.ip || '203.0.113.10'}"] } }), narrow the rule, switch to mode "monitor", or sign that session out. In an emergency, \`separe-server instance off firewall\` on the server turns the firewall off`,
  })
}

const instances = new WeakMap<App, Firewall>()
/** The firewall of an App (created on first use). */
export function firewall(app: App): Firewall {
  let f = instances.get(app)
  if (!f) {
    f = new Firewall(app)
    instances.set(app, f)
    // Deleting a project drops its firewall (settings, compiled rules, bans).
    const admin = app.admin
    const fw = f
    admin.deletion.project.add('firewall', (id) => () => {
      stmt(admin.db, 'DELETE FROM firewall_settings WHERE scope = ?').run(id)
      stmt(admin.db, 'DELETE FROM firewall_bans WHERE scope = ?').run(id)
      fw.invalidate(id)
    })
  }
  return f
}

const isActive = (s: { mode?: string } | null | undefined) => !!s?.mode && s.mode !== 'off'

/** Preset catalog for the Studio and agents. */
export function presetCatalog(scope: 'instance' | 'project') {
  return Object.entries(PRESETS).filter(([, p]) => p.scopes.includes(scope)).map(([id, p]) => ({ id, title: p.title, description: p.description, ...('tradeoff' in p && p.tradeoff ? { tradeoff: p.tradeoff as string, tradeoffLevel: (p as { tradeoffLevel?: string }).tradeoffLevel ?? 'info' } : {}),
    rules: p.rules.filter((r) => scope === 'project' || r.layer !== 'site').map((r) => ({ ...r, id: `${id}/${r.id}` })) })) // the instance has no website layer
}
