// TES-008: framework-free core of <SepareLive/>. Since TES-295 it lives in `separe/live`; this module re-exports
// it (with the `next-live` stream tag) so existing imports keep working.
import { startLive as start, liveTagsFor } from '../live.js'
import { hmacKey, hmacSha256, base64UrlEncode, timingSafeEqualString } from '../internal/crypto.js' // TES-315 S5

export { liveTagsFor, proofOf } from '../live.js'

/** `startLive` from `separe/live`, tagged `next-live` in the live-stream analytics. */
export const startLive = (options = {}) => start({ tag: 'next-live', ...options })

// ---------------------------------------------------------------- TES-283: signed live events
// Used by the revalidation server action (live-actions.js); kept here because a 'use server' module may export only
// actions, and so other frameworks can verify live events too.
const MAX_EVENTS = 64
const MAX_AGE_MS = 5 * 60_000
// Signatures already used in this process: each signed event expires its tags once (replays do nothing).
const used = new Map()

const keys = new Map()
async function liveKey(secret) {
  let k = keys.get(secret)
  if (!k) {
    k = await hmacKey(await hmacSha256(secret, 'separe-live-v1'))
    keys.set(secret, k)
  }
  return k
}
const str = (v, max = 200) => typeof v === 'string' && v.length > 0 && v.length <= max

/** The message Separe signs (src/live/index.ts liveSignature): a JSON array, the same bytes on both sides. */
function signedMessage(ev) {
  if (ev.type === 'change') {
    if (!str(ev.id) || !str(ev.at, 40) || !Array.isArray(ev.tags) || ev.tags.length > 1000 || !ev.tags.every((t) => str(t))) return null
    if (ev.scope !== undefined && ev.scope !== null && ev.scope !== 'dataset') return null
    return JSON.stringify(['separe-live-v1', 'change', ev.id, ev.at, ev.scope ?? null, ev.tags])
  }
  if (ev.type === 'restart') {
    // R-07: a restart names the project's root tag (`tags: ["separe:<projectId>"]`), covered by the signature.
    if (!str(ev.lastEventId) || !str(ev.at, 40) || !Array.isArray(ev.tags) || ev.tags.length > 10 || !ev.tags.every((t) => str(t))) return null
    return JSON.stringify(['separe-live-v1', 'restart', ev.lastEventId, ev.at, ev.tags])
  }
  return null
}

/**
 * Tags proven by signed live events (`separe:<projectId>:…`, or with `prefix` in place of `separe:<projectId>`); each
 * event counts once per process. A restart proves the project's root tag (everything).
 */
export async function verifiedLiveTags(events, secret, { prefix, now = Date.now() } = {}) {
  const out = new Set()
  if (!Array.isArray(events) || !secret) return out
  for (const [k, at] of used) if (now - at > MAX_AGE_MS) used.delete(k)
  const key = await liveKey(secret)
  for (const ev of events.slice(0, MAX_EVENTS)) {
    if (!ev || typeof ev !== 'object' || !str(ev.sig, 100)) continue
    const msg = signedMessage(ev)
    const at = Date.parse(ev.at)
    if (!msg || !Number.isFinite(at) || Math.abs(now - at) > MAX_AGE_MS) continue
    // A restart (missed changes) expires everything; it is used once per stream position, however many tabs send it.
    const once = ev.type === 'restart' ? `restart:${ev.lastEventId}` : ev.sig
    if (used.has(once)) continue
    if (!timingSafeEqualString(base64UrlEncode(await hmacSha256(key, msg)), ev.sig)) continue
    if (used.size >= 10_000) used.delete(used.keys().next().value)
    used.set(once, now)
    for (const t of liveTagsFor(ev, prefix)) out.add(t)
  }
  return out
}

