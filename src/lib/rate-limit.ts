// TES-517 (B7): the one in-memory rate limiter (per process): sliding windows over the times of the counted hits.
//
//   const logins = new RateLimiter([{ limit: 10, windowMs: 15 * 60e3 }])   // fixed windows
//   if (!logins.allowed(key)) …; logins.hit(key)                            // count failures only
//   limiter.take(key, perMinute(60))                                        // windows chosen per call (a token's own limit)
//   limiter.take(key, [{ limit: 5, windowMs: 60e3 }, { limit: 50, windowMs: 3600e3 }])   // several windows at once
//
// Sign-in throttles, form submissions and agent, token and plugin limits all use it. CostBucket (below) limits cost
// instead of counts: the anonymous query budget (TES-601). Single process by design: a
// deployment with several server processes should also rate limit at the proxy.
import { formatIp, ipKey, parseIp } from '../../sdk/firewall.js'

export interface RateWindow { limit: number; windowMs: number }

/**
 * The key of a client address for per-address limits: an IPv4 address (also IPv4-mapped IPv6), or the /64 of an IPv6
 * address, since one subscriber or server holds a whole /64 (0.94.1, TES-598). Anything else is returned as it is.
 * IPv6 forms that carry one IPv4 client each are keyed per client, never as one /64 (review): NAT64 64:ff9b::/96 and
 * IPv4-compatible ::a.b.c.d by the IPv4 address, Teredo 2001::/32 by the client's IPv4 address, and local-use NAT64
 * 64:ff9b:1::/48 (the IPv4 address sits where the operator's prefix puts it) and link-local fe80::/10 by the full address.
 */
export function networkKey(ip: string | null | undefined): string {
  if (!ip) return ''
  const p = parseIp(ip.trim())
  if (!p) return ip
  if (p.v === 6) {
    const n = p.n
    const v4 = (x: bigint) => ipKey({ v: 4, n: Number(x & 0xffffffffn) })
    if (n >> 32n === 0x64ff9b0000000000000000n) return v4(n)
    if (n >> 32n === 0n && n > 1n) return v4(n)
    if (n >> 96n === 0x20010000n) return v4(~n)
    if (n >> 80n === 0x64ff9b0001n || n >> 118n === 0x3fan) return formatIp(p)
  }
  return ipKey(p)
}

export interface RateDecision {
  ok: boolean
  /** The limit of the tightest window (0 = unlimited). */
  limit: number
  /** Hits left in the tightest window, after this one when it was counted. */
  remaining: number
  /** Seconds until a hit is allowed again (0 while under the limit): for Retry-After. */
  retryAfter: number
  /** Seconds until the tightest window is empty again. */
  resetSeconds: number
}

/** One window of `limit` per minute (or per `windowMs`); a limit of 0 or less means unlimited. */
export const perMinute = (limit: number, windowMs = 60_000): RateWindow[] => (limit > 0 ? [{ limit, windowMs }] : [])

const UNLIMITED: RateDecision = { ok: true, limit: 0, remaining: Infinity, retryAfter: 0, resetSeconds: 0 }

interface Entry { times: number[]; horizonMs: number }

export class RateLimiter {
  #windows: RateWindow[]
  #entries = new Map<string, Entry>()
  #maxKeys: number
  #lastSweep = 0
  /** The clock (tests move it). */
  now: () => number = () => Date.now()

  constructor(windows: RateWindow[] = [], maxKeys = 50_000) {
    this.#windows = windows
    this.#maxKeys = maxKeys
  }

  /** The hits of a key that still count for `horizonMs`, oldest first. */
  #times(key: string, now: number, horizonMs: number): number[] {
    const e = this.#entries.get(key)
    if (!e) return []
    if (horizonMs > e.horizonMs) e.horizonMs = horizonMs
    let drop = 0
    while (drop < e.times.length && now - e.times[drop] >= e.horizonMs) drop++
    if (drop) e.times.splice(0, drop)
    if (!e.times.length) this.#entries.delete(key)
    return e.times
  }

  #decide(times: number[], windows: RateWindow[], now: number): RateDecision {
    if (!windows.length) return UNLIMITED
    let ok = true, retryAfter = 0
    let tight: { w: RateWindow; used: number; newest: number } | null = null
    for (const w of windows) {
      // The hits inside this window are a suffix of the list (it is sorted).
      let from = times.length
      while (from > 0 && now - times[from - 1] < w.windowMs) from--
      const used = times.length - from
      if (used >= w.limit) {
        ok = false
        // The hit that must leave the window before one more fits.
        const blocker = times[times.length - w.limit]
        retryAfter = Math.max(retryAfter, Math.max(1, Math.ceil((blocker + w.windowMs - now) / 1000)))
      }
      if (!tight || w.limit - used < tight.w.limit - tight.used) tight = { w, used, newest: used ? times[times.length - 1] : now }
    }
    const t = tight!
    return {
      ok, limit: t.w.limit, remaining: Math.max(0, t.w.limit - t.used), retryAfter,
      resetSeconds: t.used ? Math.max(1, Math.ceil((t.newest + t.w.windowMs - now) / 1000)) : 0,
    }
  }

  #horizon(windows: RateWindow[]): number { return windows.reduce((m, w) => Math.max(m, w.windowMs), 0) }

  /** Where a key stands, without counting a hit. */
  check(key: string, windows: RateWindow[] = this.#windows): RateDecision {
    const now = this.now()
    return this.#decide(this.#times(key, now, this.#horizon(windows)), windows, now)
  }

  /** Count a hit when the key is under every limit; the decision says whether it was. */
  take(key: string, windows: RateWindow[] = this.#windows): RateDecision {
    if (!windows.length) return UNLIMITED
    const now = this.now()
    const before = this.#decide(this.#times(key, now, this.#horizon(windows)), windows, now)
    if (!before.ok) return before
    this.#add(key, now, this.#horizon(windows))
    const after = this.#decide(this.#entries.get(key)?.times ?? [], windows, now)
    return { ...after, ok: true, retryAfter: 0 }
  }

  /** True while the key is under its limits (does not count a hit). */
  allowed(key: string, windows: RateWindow[] = this.#windows): boolean { return this.check(key, windows).ok }

  /** Count a hit whatever the limits say (failed attempts: a throttle that only counts what went wrong). */
  hit(key: string, windows: RateWindow[] = this.#windows) { const now = this.now(); this.#times(key, now, this.#horizon(windows)); this.#add(key, now, this.#horizon(windows)) }

  /** Seconds until the key may try again (0 while under its limits): for Retry-After. */
  retryAfter(key: string, windows: RateWindow[] = this.#windows): number { return this.check(key, windows).retryAfter }

  /** Forget one key, or every key. */
  reset(key?: string) { if (key === undefined) this.#entries.clear(); else this.#entries.delete(key) }

  #add(key: string, now: number, horizonMs: number) {
    let e = this.#entries.get(key)
    if (!e) this.#entries.set(key, (e = { times: [], horizonMs }))
    e.times.push(now)
    this.#sweep(now)
    if (this.#entries.size > this.#maxKeys) {
      // Drop the oldest keys (Map keeps insertion order).
      for (const k of this.#entries.keys()) { this.#entries.delete(k); if (this.#entries.size <= this.#maxKeys * 0.9) break }
    }
  }

  /** Drop keys whose hits all left their windows, now and then, so the map does not grow without bound. */
  #sweep(now: number) {
    if (now - this.#lastSweep < 60_000) return
    this.#lastSweep = now
    for (const [k, e] of this.#entries) if (!e.times.length || now - e.times[e.times.length - 1] >= e.horizonMs) this.#entries.delete(k)
  }
}

export interface CostDecision {
  ok: boolean
  /** Cost the key may still spend before it is refused (0 when refused). */
  remaining: number
  /** Seconds until the key may spend again (0 while it may): for Retry-After. */
  retryAfter: number
}

/**
 * TES-601: a token bucket of cost per key (milliseconds of query evaluation) instead of a count of requests. A key
 * holds up to `capacity`; spending drains it and it refills at `refillPerSecond`. A key is refused while its bucket is
 * empty. The cost of a call is known only afterwards, so it is charged in full: the level can go below zero, and the
 * key then waits until it is above zero again.
 *
 *   const budget = new CostBucket(10_000, 100)          // 10 s, refilled at 100 ms a second
 *   if (!budget.check(key).ok) …429; const t0 = performance.now(); work(); budget.charge(key, performance.now() - t0)
 */
export class CostBucket {
  readonly capacity: number
  readonly refillPerSecond: number
  #entries = new Map<string, { level: number; at: number }>()
  #maxKeys: number
  #lastSweep = 0
  /** The clock (tests move it). */
  now: () => number = () => Date.now()

  constructor(capacity: number, refillPerSecond: number, maxKeys = 50_000) {
    this.capacity = capacity
    this.refillPerSecond = refillPerSecond
    this.#maxKeys = maxKeys
  }

  /** The level of a key's bucket at `now` (full when the key is unknown). */
  #level(key: string, now: number): number {
    const e = this.#entries.get(key)
    if (!e) return this.capacity
    return Math.min(this.capacity, e.level + ((now - e.at) / 1000) * this.refillPerSecond)
  }

  /** May the key spend now? Charges nothing. */
  check(key: string): CostDecision {
    const level = this.#level(key, this.now())
    if (level > 0) return { ok: true, remaining: level, retryAfter: 0 }
    return { ok: false, remaining: 0, retryAfter: Math.max(1, Math.ceil(-level / this.refillPerSecond)) }
  }

  /** Spend `cost` from the key's bucket, whatever is left (the level may go below zero). */
  charge(key: string, cost: number) {
    if (!(cost > 0)) return
    const now = this.now()
    const level = this.#level(key, now) - cost
    this.#entries.delete(key) // re-inserted: the Map's order is the order of last use
    this.#entries.set(key, { level, at: now })
    this.#sweep(now)
    if (this.#entries.size > this.#maxKeys) {
      for (const k of this.#entries.keys()) { this.#entries.delete(k); if (this.#entries.size <= this.#maxKeys * 0.9) break }
    }
  }

  /** Forget one key, or every key. */
  reset(key?: string) { if (key === undefined) this.#entries.clear(); else this.#entries.delete(key) }

  /** Drop keys whose bucket is full again, now and then, so the map does not grow without bound. */
  #sweep(now: number) {
    if (now - this.#lastSweep < 60_000) return
    this.#lastSweep = now
    for (const [k, e] of this.#entries) if (e.level + ((now - e.at) / 1000) * this.refillPerSecond >= this.capacity) this.#entries.delete(k)
  }
}
