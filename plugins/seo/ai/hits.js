// AI crawler hits, counted by the plugin itself. Crawlers visit the website, not the CMS, so the CMS analytics module
// never sees them. The website's handlers (separe/next/seo) forward the visitor's user agent (header `x-geo-user-agent`) when they
// fetch llms.txt or a Markdown page, and `reportBotHits` in the Next.js helper posts page hits in batches. Counts are
// kept per day in the plugin store (`hits:YYYY-MM-DD` → { token: { llms, md, html, other } }), 90 days.
import { AI_BOTS, AI_CATEGORIES, classifyUserAgent, groupOf } from './bots.js'

export const KINDS = ['llms', 'md', 'html', 'other']
const KEEP_DAYS = 90

const day = (d = new Date()) => d.toISOString().slice(0, 10)

/**
 * TES-471: a user agent is a claim anyone can send. A hit from a caller with a token or session (the website's read
 * token, which forwards the crawler's user agent) is counted as reported: forging it needs a project credential. An
 * anonymous hit is counted at most ANON_PER_WINDOW times per client address and project in ANON_WINDOW_MS, so a script
 * that sends `User-Agent: GPTBot` in a loop cannot inflate the report. Real crawlers fetch llms.txt and Markdown pages
 * far less often than that from one address.
 */
export const ANON_PER_WINDOW = 30
export const ANON_WINDOW_MS = 60_000
const MAX_TRACKED = 10_000
/** `projectId␀ip` → { start, n } */
const anonWindows = new Map()

/** May an anonymous hit from `ip` be counted now? Fixed one-minute windows per project and address. */
export function anonymousHitAllowed(projectId, ip, now = Date.now()) {
  const key = `${projectId}\u0000${ip || 'unknown'}`
  let w = anonWindows.get(key)
  if (!w || now - w.start >= ANON_WINDOW_MS) {
    if (!w && anonWindows.size >= MAX_TRACKED) {
      for (const [k, v] of anonWindows) if (now - v.start >= ANON_WINDOW_MS) anonWindows.delete(k)
      // Still full: an address flood. Drop the oldest windows rather than grow without bound.
      for (const k of anonWindows.keys()) { if (anonWindows.size < MAX_TRACKED) break; anonWindows.delete(k) }
    }
    w = { start: now, n: 0 }
    anonWindows.delete(key) // re-insert: Map order is the age order the flood eviction relies on
    anonWindows.set(key, w)
  }
  if (w.n >= ANON_PER_WINDOW) return false
  w.n++
  return true
}

/** For tests: forget the anonymous windows. */
export function resetHitLimits() { anonWindows.clear() }

/**
 * Count one hit (or `count`) for a user agent; returns the bot or null when the agent is not an AI bot.
 * `from` says who reports it: `{ anonymous: true, ip }` is rate-limited per address (see above).
 */
export function countHit(ctx, ua, kind, count = 1, at = new Date(), from = null) {
  const bot = classifyUserAgent(ua)
  if (!bot || ctx.options?.hitsTracking === false) return bot
  if (from?.anonymous && !anonymousHitAllowed(ctx.project?.id ?? '', from.ip, at.getTime())) return bot
  addHits(ctx, [{ token: bot.token, kind, count }], at)
  return bot
}

/** Add hits `{ token, kind, count }` (tokens from the catalogue only) to today's bucket. */
export function addHits(ctx, hits, at = new Date()) {
  const key = `hits:${day(at)}`
  const stored = ctx.store.get(key)
  const bucket = stored ?? {}
  let added = 0
  for (const h of hits) {
    const bot = AI_BOTS.find((b) => b.token === h.token)
    const n = Math.min(Math.max(0, Math.floor(Number(h.count ?? 1))), 1_000_000)
    if (!bot || !n) continue
    const kind = KINDS.includes(h.kind) ? h.kind : 'other'
    const row = (bucket[bot.token] ??= {})
    row[kind] = (row[kind] ?? 0) + n
    added += n
  }
  if (added) {
    ctx.store.set(key, bucket)
    // Old days are dropped when a day's bucket is started (once a day), not on every crawler hit.
    if (!stored) prune(ctx, at)
  }
  return added
}

function prune(ctx, at) {
  const cutoff = day(new Date(at.getTime() - KEEP_DAYS * 86400_000))
  for (const { key } of ctx.store.list('hits:')) if (key.slice(5) < cutoff) ctx.store.delete(key)
}

/**
 * Hits of the last `days` days: totals per group (training, search, user) and kind, per bot (with its firewall
 * category, TES-331), and a daily series.
 * `{ days, since, total, byGroup: { training, search, user }, byKind, bots: [{ token, vendor, category, categoryTitle, group, total, llms, md, html, other }], daily: [{ day, training, search, user }] }`
 */
export function hitsReport(ctx, days = 30, now = new Date()) {
  const d = Math.min(Math.max(1, Math.floor(Number(days) || 30)), KEEP_DAYS)
  const since = day(new Date(now.getTime() - (d - 1) * 86400_000))
  const bots = new Map()
  const byGroup = { training: 0, search: 0, user: 0 }
  const byKind = Object.fromEntries(KINDS.map((k) => [k, 0]))
  const daily = new Map()
  for (let i = d - 1; i >= 0; i--) daily.set(day(new Date(now.getTime() - i * 86400_000)), { training: 0, search: 0, user: 0 })
  for (const { key, value } of ctx.store.list('hits:')) {
    const dd = key.slice(5)
    if (dd < since || !value || typeof value !== 'object') continue
    for (const [token, kinds] of Object.entries(value)) {
      const bot = AI_BOTS.find((b) => b.token === token)
      if (!bot) continue
      const group = groupOf(bot.category)
      const row = bots.get(token) ?? { token, vendor: bot.vendor, category: bot.category, categoryTitle: AI_CATEGORIES[bot.category]?.title ?? bot.category, group, total: 0, llms: 0, md: 0, html: 0, other: 0 }
      for (const [k, n] of Object.entries(kinds ?? {})) {
        const kind = KINDS.includes(k) ? k : 'other'
        row[kind] += n
        row.total += n
        byKind[kind] += n
        byGroup[group] += n
        const dayRow = daily.get(dd)
        if (dayRow) dayRow[group] += n
      }
      bots.set(token, row)
    }
  }
  const total = Object.values(byGroup).reduce((a, b) => a + b, 0)
  return {
    days: d, since, total, byGroup, byKind,
    bots: [...bots.values()].sort((a, b) => b.total - a.total),
    daily: [...daily.entries()].map(([dd, v]) => ({ day: dd, ...v })),
    tracking: ctx.options?.hitsTracking === false ? 'off' : 'on',
  }
}
