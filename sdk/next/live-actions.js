'use server'
// TES-008: the server action <SepareLive/> calls to expire Next cache tags after a live change event. Like every
// server action it is a public endpoint, so input is bounded: only `separe:<projectId>…` tags (or tags under
// SEPARE_LIVE_TAG_PREFIX), at most 64 per call, and (without a secret) at most 20 calls per second per server process.
//
// TES-283 (audit R-18): with a secret (SEPARE_LIVE_SECRET, else SEPARE_PREVIEW_SECRET: the project's preview
// secret), only tags proven by signed live events are expired. Separe signs every live event with a sub-key of the
// project's preview secret; the client passes the events along, and this action checks each signature, its age
// (5 minutes) and that it was not used before in this process. Without a secret the action keeps the old behaviour.

import { verifiedLiveTags } from './live-core.js'

let windowStart = 0
let calls = 0
let warned = false
const MAX_TAGS = 64

/**
 * Expire `tags` (`separe:<projectId>…`, or under SEPARE_LIVE_TAG_PREFIX when the app replaces `separe:<projectId>`).
 * `proof.events` are the signed live events the tags came from (<SepareLive/> sends them); with a secret configured,
 * only tags they prove are expired.
 */
export async function revalidateSepareTags(tags, proof) {
  const env = typeof process !== 'undefined' ? process.env : {}
  const prefix = env.SEPARE_LIVE_TAG_PREFIX || undefined
  const secret = env.SEPARE_LIVE_SECRET === 'off' ? null : env.SEPARE_LIVE_SECRET || env.SEPARE_PREVIEW_SECRET || null
  if (!Array.isArray(tags)) return { revalidated: [] }
  const under = (t) => (prefix ? t === prefix || t.startsWith(`${prefix}:`) : /^separe:[\w-]+(:|$)/.test(t))
  const valid = (t) => typeof t === 'string' && t.length <= 200 && under(t) && /^[\w.:-]+$/.test(t)
  const requested = [...new Set(tags.filter(valid))]
  let list
  let rejected = 0
  if (secret) {
    // The signed events decide what expires, not the caller: a valid event always expires all of its tags (once per
    // process), so replaying captured events with fewer tags cannot use them up. Single use bounds the work by real
    // changes, so this path needs no call rate limit.
    const proven = await verifiedLiveTags(proof?.events, secret, { prefix })
    list = [...proven].filter(valid)
    rejected = requested.filter((t) => !proven.has(t)).length
  } else {
    const now = Date.now()
    if (now - windowStart > 1000) { windowStart = now; calls = 0 }
    if (++calls > 20) return { revalidated: [], throttled: true }
    if (!warned && env.SEPARE_LIVE_SECRET !== 'off') {
      warned = true
      console.warn('[separe] revalidateSepareTags: set SEPARE_LIVE_SECRET (the project\'s preview secret) so only tags from signed live events are expired')
    }
    list = requested
  }
  list = list.slice(0, MAX_TAGS)
  if (list.length) {
    const cache = await import('next/cache')
    // updateTag expires at once (read-your-writes), so the refresh that follows renders the new content.
    for (const t of list) {
      if (typeof cache.updateTag === 'function') cache.updateTag(t)
      else cache.revalidateTag(t)
    }
  }
  return rejected ? { revalidated: list, rejected } : { revalidated: list }
}
