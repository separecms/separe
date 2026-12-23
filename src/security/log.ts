// TES-767: the security log. What it keeps, in `security_events` (migration 045, src/security/store.ts):
//
//   sign_in   every auth.* event of the activity log, mirrored with the full client address (the activity log keeps
//             it truncated or hashed), whatever activity categories an admin records; and sign-in attempts that name
//             no account (unknown address, invalid link, refused before the password check), which the activity log,
//             keyed to people, cannot hold. Core: always on.
//   firewall, probe, denied, ban
//             with the firewall module on for the instance (and `traffic` on in the settings): firewall decisions,
//             probes of secret paths, anonymous requests answered 401/403/429, bans and lifted bans.
//
// Writes never touch the request path: an event is pushed to a buffer that is written once a second in one
// transaction. Anonymous events of one kind from one client fold into one row while they repeat within a minute
// (`count`, `last_ts`), so a scanner's thousand requests are a handful of rows; a sign-in row takes one minute at most,
// so counts over a short window are right. After a write with failed sign-ins the spike alert looks at them
// (src/security/alerts.ts), never on the request path. Events are deleted after
// `retentionDays` (default 7) by the hourly job `security-retention`. The privacy rule: an attempted account is kept
// only when it is a valid email address (src/security/events.ts attemptedIdentifier); passwords, tokens, codes and
// links are never part of an event.
import type { Context } from 'hono'
import type { App } from '../server/context.ts'
import type { ActivityEvent } from '../activity/types.ts'
import type { SecuritySink, SignInAttempt } from '../activity/log.ts'
import { clientIp, currentRequest, geoCountry } from '../identity/request.ts'
import { geoip } from '../firewall/geoip.ts'
import { parseIp } from '../../sdk/firewall.js'
import { newId } from '../lib/ids.ts'
import { moduleEnabled } from '../modules.ts'
import { firewall } from '../firewall/index.ts'
import { StreamHub, type HubSubscriber } from '../lib/stream-hub.ts'
import { ipHex } from '../lib/ip-filter.ts'
import { redactPath, redactQuery, refererOrigin } from '../lib/redact.ts'
import { SecurityStore, type SecurityRow, type StoredEvent, toStored } from './store.ts'
import { attemptedIdentifier, resultOf, splitMethod, type Hit } from './events.ts'
import { securitySettings } from './settings.ts'
import { classifyPath, isProbePath } from '../firewall/classify.ts'
import { groupOf } from '../analytics/collector.ts'
import { readUserAgent } from './ua.ts'
import { securityRowMatches, type SecurityDims } from './filters.ts'
import { viewEvent, type SecurityEvent } from './view.ts'
import { SignInAlerts, isFailedSignIn } from './alerts.ts'

export const SECURITY = { flushMs: 1000, foldMs: 60_000, maxBuffer: 5000, maxPerUser: 5, heartbeatMs: 15_000, maxAgeMs: 60 * 60_000 }

/** One open live stream (Sign-ins or Live traffic). */
export interface SecuritySubscriber extends HubSubscriber {
  kinds: readonly string[] | null
  dims: SecurityDims
  send(event: string, data: unknown, id?: string): void
}

export class SecurityHub extends StreamHub<SecuritySubscriber> {
  constructor() { super({ maxPerKey: () => SECURITY.maxPerUser, heartbeatMs: () => SECURITY.heartbeatMs }) }
  publish(events: SecurityEvent[], kind: 'event' | 'update') {
    for (const s of this.subscribers()) {
      for (const e of events) {
        if (s.kinds && !s.kinds.includes(e.kind)) continue
        if (!securityRowMatches(e, s.dims)) continue
        s.send(kind, e, e.id)
      }
    }
  }
}

/** Fields of a new event; the log fills the time, the client (address, country, user agent) and the request id. */
export type EventInput = Omit<SecurityRow, 'id' | 'ts' | 'lastTs' | 'count' | 'ipHex' | 'hit'> & { hit?: Hit; ts?: string; fold?: boolean }

const keyOfPrincipal = (p: { kind: string } | undefined) => (!p || p.kind === 'anonymous' ? 'anonymous' : p.kind)

export class SecurityLog implements SecuritySink {
  readonly app: App
  readonly store: SecurityStore
  readonly hub = new SecurityHub()
  readonly alerts: SignInAlerts
  #rows: SecurityRow[] = []
  #bumps = new Map<string, { n: number; lastTs: string; row: SecurityRow }>()
  /** Fold key → the row it adds to (pending or written) and when it last grew. */
  #fold = new Map<string, { row: SecurityRow; at: number; written: boolean }>()
  #timer: NodeJS.Timeout | null = null
  #last = 0
  closed = false

  constructor(app: App) { this.app = app; this.store = new SecurityStore(app.admin.db); this.alerts = new SignInAlerts(app, this.store) }

  #now(): string { const t = Math.max(Date.now(), this.#last + 1); this.#last = t; return new Date(t).toISOString() }
  /** The active user-agent lists of the firewall (bot names), or the built-in ones while it was never loaded. */
  lists(): Record<string, string[]> | undefined {
    try { return firewall(this.app).lists?.lists as Record<string, string[]> | undefined } catch { return undefined }
  }

  /** Add an event. Never throws, never waits. */
  record(input: EventInput): void {
    if (this.closed) return
    try {
      const req = currentRequest()
      const ip = input.ip === undefined ? req.ip : input.ip
      const ua = input.userAgent === undefined ? req.userAgent : input.userAgent
      let country = input.country ?? null
      if (!country && ip) { try { country = req.country?.() || geoCountryOf(ip) } catch { country = null } }
      const uaClass = input.uaClass ?? readUserAgent(ua, this.lists()).class
      const ts = input.ts ?? this.#now()
      const row: SecurityRow = {
        ...input, id: newId('sev'), ts, lastTs: ts, count: 1, hit: input.hit ?? 'person', ip: ip ?? null, ipHex: ipHex(ip), country: country || null, userAgent: ua ?? null, uaClass,
        requestId: input.requestId ?? req.meta?.()?.requestId ?? null,
      }
      delete (row as { fold?: boolean }).fold
      if (input.fold) {
        const key = [row.kind, row.action, row.result, row.ip, row.identifier, row.path, row.status, row.rule, row.scope, row.uaClass].join('|')
        const f = this.#fold.get(key)
        const now = Date.parse(ts)
        if (f && now - (row.kind === 'sign_in' ? Date.parse(f.row.ts) : f.at) < SECURITY.foldMs) {
          f.at = now
          f.row.count++
          f.row.lastTs = ts
          if (f.written) { const b = this.#bumps.get(f.row.id) ?? { n: 0, lastTs: ts, row: f.row }; b.n++; b.lastTs = ts; this.#bumps.set(f.row.id, b) }
          this.#schedule()
          return
        }
        if (this.#fold.size > 20_000) this.#sweep(now)
        this.#fold.set(key, { row, at: now, written: false })
      }
      if (this.#rows.length >= SECURITY.maxBuffer) this.#rows.shift() // a flood never grows memory without bound
      this.#rows.push(row)
      this.#schedule()
    } catch (e) { console.error('[separe security] failed to record', input.action, (e as Error).message) }
  }

  #sweep(now: number) { for (const [k, f] of this.#fold) if (now - f.at >= SECURITY.foldMs) this.#fold.delete(k) }
  #schedule() {
    if (this.#timer) return
    this.#timer = setTimeout(() => { this.#timer = null; this.flush() }, SECURITY.flushMs)
    this.#timer.unref()
  }

  /** Write the buffer now (reads call it first, so a list shows what just happened). */
  flush() {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    const rows = this.#rows.splice(0)
    const bumps = [...this.#bumps].map(([id, b]) => ({ id, ...b }))
    this.#bumps.clear()
    if (!rows.length && !bumps.length) return
    try {
      this.#nameAccounts(rows)
      this.store.write(rows, bumps)
    } catch (e) {
      console.error('[separe security] could not write events', (e as Error).message)
      return
    }
    for (const f of this.#fold.values()) if (!f.written && rows.includes(f.row)) f.written = true
    const failed = [...rows, ...bumps.map((b) => b.row)].filter(isFailedSignIn)
    if (failed.length) this.alerts.failed(failed.flatMap((r) => (r.userId ? [r.userId] : [])))
    if (this.hub.size) {
      try {
        const lists = this.lists()
        const name = (id: string) => this.#userName(id)
        if (rows.length) this.hub.publish(rows.map((r) => viewEvent(toStoredRow(r), { lists, name })), 'event')
        if (bumps.length) {
          const folded = [...this.#fold.values()].filter((f) => bumps.some((b) => b.id === f.row.id)).map((f) => viewEvent(toStoredRow(f.row), { lists, name }))
          if (folded.length) this.hub.publish(folded, 'update')
        }
      } catch { /* live never breaks recording */ }
    }
  }

  /**
   * An attempt refused before the password check (too many attempts) names an address only. When it is an account's, the
   * row gets the account: looked up here, in one query per write, so the answer to the client takes no longer for it.
   */
  #nameAccounts(rows: SecurityRow[]) {
    const open = rows.filter((r) => r.kind === 'sign_in' && !r.userId && r.identifier && r.result && r.result !== 'unknown_account')
    if (!open.length) return
    const ids = this.store.userIds([...new Set(open.map((r) => r.identifier!))])
    for (const r of open) r.userId = ids.get(r.identifier!) ?? null
  }

  #userName(id: string): string | null { try { const u = this.app.admin.userById(id); return u ? u.name || u.email : null } catch { return null } }

  /** Delete events past the retention (the hourly job). */
  retain(now = Date.now()): number {
    this.flush()
    const days = securitySettings(this.app).retentionDays
    return this.store.deleteBefore(new Date(now - days * 86_400_000).toISOString())
  }

  /** Is security traffic recorded now (the firewall module on for the instance, and the setting)? */
  recordsTraffic(): boolean {
    try { return moduleEnabled(this.app, 'firewall') && securitySettings(this.app).traffic } catch { return false }
  }

  // ---------------------------------------------------------------------------------------------- SecuritySink
  /** Every auth.* activity event, mirrored with the full address. */
  event(e: Omit<ActivityEvent, 'id'> & { id: string | null }, ip: string | null) {
    const d = (e.details ?? {}) as Record<string, unknown>
    const attempt = e.action === 'auth.login' || e.action === 'auth.login_failed'
    const { method, factor } = splitMethod(d.method)
    const userId = e.target.type === 'user' ? e.target.id : e.actor.kind === 'user' ? e.actor.id : null
    const result = e.action === 'auth.login' ? 'success' : e.action === 'auth.login_failed' ? (d.locked ? 'locked' : resultOf(d.reason)) : null
    const identifier = attemptedIdentifier(d.email) ?? attemptedIdentifier(e.actor.kind === 'user' ? e.actor.label : null)
    const extra: Record<string, unknown> = {}
    for (const k of ['remember', 'newDevice', 'newNetwork', 'newCountry', 'notice', 'reason', 'locked', 'sessionsRevoked', 'count', 'byAdmin'] as const) if (d[k] !== undefined) extra[k] = d[k]
    if (e.actor.kind === 'user' && e.actor.id !== userId) extra.by = { id: e.actor.id, label: e.actor.label }
    this.record({
      kind: 'sign_in', action: e.action, hit: result && result !== 'success' ? 'warning' : 'person', result, method: attempt || method ? method : null, factor, userId, identifier,
      ip, country: typeof d.country === 'string' ? d.country : null, ts: e.ts,
      sessionId: typeof d.session === 'string' ? d.session : null, auditId: e.id, requestId: e.requestId,
      details: Object.keys(extra).length ? extra : null,
    })
  }

  attempt(a: SignInAttempt) {
    this.record({
      kind: 'sign_in', action: a.action, hit: 'warning', result: a.locked ? 'locked' : a.result, method: a.method, identifier: attemptedIdentifier(a.identifier), fold: true,
      details: a.locked ? { reason: a.result, locked: true } : null,
    })
  }

  ban(b: { scope: string; ip: string; reason: string; auto: boolean; createdAt: number; until: number }, change: 'ban' | 'unban') {
    if (!this.recordsTraffic()) return
    const ip = b.ip.replace(/\/64$/, '')
    this.record({
      kind: 'ban', action: change === 'ban' ? 'firewall.ban' : 'firewall.unban', hit: 'blocked', ip: parseIp(ip) ? ip : null, rule: b.auto ? 'auto-ban' : 'manual', scope: b.scope === '*' ? null : b.scope,
      userAgent: null, country: null,
      details: { target: b.ip, reason: b.reason, auto: b.auto, until: new Date(b.until).toISOString(), ...(change === 'unban' ? { liftedAt: new Date().toISOString() } : {}) },
    })
  }

  // ---------------------------------------------------------------------------------------------- traffic
  /** After a request (a middleware next to analytics): firewall decisions, probes and refused anonymous requests. */
  observe(c: Context, started: number) {
    if (this.closed) return
    const path = c.req.path
    if (path === '/healthz' || c.get('addressRefused')) return // TES-993: a refused address has its own event
    const status = c.res?.status ?? 200
    const fw = c.get('firewall') as { action: string; ruleId: string; reason?: string } | undefined
    const principal = c.get('principal') as { kind: string; agent?: unknown } | undefined
    const anon = keyOfPrincipal(principal) === 'anonymous'
    let kind: 'firewall' | 'probe' | 'denied' | null = null, action = '', hit: Hit = 'warning'
    if (fw && fw.action !== 'allow') {
      kind = 'firewall'
      const monitor = fw.action === 'log' && fw.reason?.startsWith('monitor:')
      action = monitor ? 'firewall.monitor' : `firewall.${fw.action}`
      hit = fw.action === 'block' || fw.action === 'rate_limit' ? 'blocked' : 'warning'
    } else if (isProbePath(path)) { kind = 'probe'; action = 'probe' }
    else if (anon && (status === 401 || status === 403 || status === 429) && !path.startsWith('/v1/auth/')) { kind = 'denied'; action = `denied.${status}` }
    if (!kind || !this.recordsTraffic()) return // the cheap tests first: most requests are none of these
    const url = c.req.url
    const q = url.indexOf('?')
    const qs = q >= 0 ? url.slice(q + 1, q + 1 + 2000) : null
    const len = Number(c.res?.headers.get('content-length') ?? NaN)
    const route = c.req.routePath && c.req.routePath !== '*' ? c.req.routePath : path
    let params: Record<string, string> = {}
    try { params = c.req.param() as Record<string, string> } catch { params = {} }
    const pid = params.pid ?? classifyPath(path, c.req.method).pid // the one route-prefix table (src/firewall/classify.ts)
    this.record({
      kind, action, hit, httpMethod: c.req.method, path: redactPath(route, path), status, rule: fw?.ruleId ?? null, scope: pid, fold: true,
      // Outside the request context (this runs after the routes): the client from the request itself.
      ip: clientIp(c), userAgent: c.req.header('user-agent') ?? null, country: geoCountry(c), requestId: (c.get('requestId') as string | undefined) ?? null,
      details: {
        ms: Math.round((performance.now() - started) * 10) / 10, ...(Number.isFinite(len) ? { bytes: len } : {}), group: groupOf(route), ...(params.dataset ? { dataset: params.dataset.slice(0, 64) } : {}), ...(qs ? { query: redactQuery(qs) } : {}),
        ...(c.req.header('referer') ? { referer: refererOrigin(c.req.header('referer') ?? null) } : {}), ...(c.req.header('origin') ? { origin: c.req.header('origin')!.slice(0, 200) } : {}),
        ...(fw?.reason ? { reason: fw.reason.slice(0, 300) } : {}), ...(principal && !anon ? { principal: principal.kind } : {}),
      },
    })
  }

  close() { this.flush(); this.alerts.close(); this.closed = true; this.hub.close() }
}

/** A buffered row as the store would return it. */
function toStoredRow(r: SecurityRow): StoredEvent {
  return toStored({ id: r.id, ts: r.ts, last_ts: r.lastTs, count: r.count, kind: r.kind, action: r.action, hit: r.hit, result: r.result, method: r.method, factor: r.factor, user_id: r.userId,
    identifier: r.identifier, ip: r.ip, country: r.country, user_agent: r.userAgent, ua_class: r.uaClass, http_method: r.httpMethod, path: r.path, status: r.status, rule: r.rule, scope: r.scope,
    request_id: r.requestId, session_id: r.sessionId, audit_id: r.auditId, details: r.details ? JSON.stringify(r.details) : null })
}

function geoCountryOf(ip: string): string | null {
  const reader = geoip()
  if (!reader) return null
  const p = parseIp(ip)
  return p ? reader.country(p) || null : null
}

const logs = new WeakMap<App, SecurityLog>()
/** The security log of an App (created on first use). */
export function securityLog(app: App): SecurityLog {
  let l = logs.get(app)
  if (!l) { l = new SecurityLog(app); logs.set(app, l) }
  return l
}

/**
 * Wire the log into the App (src/server/context.ts): the activity log hands it every auth.* event and the sign-in
 * attempts without an account, the firewall its bans. The log itself is created on the first event.
 */
export function installSecurityLog(app: App) {
  app.activity.security = {
    event: (e, ip) => securityLog(app).event(e, ip),
    attempt: (a) => securityLog(app).attempt(a),
    ban: (b, change) => { try { securityLog(app).ban(b, change) } catch (e) { console.error('[separe security] ban event', (e as Error).message) } },
  }
}

/** The hourly retention job and the last write at shutdown (src/main.ts). */
export function startSecurityLog(app: App) {
  app.jobs.every('security-retention', {
    intervalMs: 3600_000, firstMs: 90_000,
    run: () => { securityLog(app).retain() },
    stop: () => { securityLog(app).flush() },
  })
}
