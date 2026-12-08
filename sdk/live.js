// TES-295: live content without React or Next. `startLive` listens to the live content API and calls `revalidate(tags)`
// (then `refresh()`) per burst of changes; `liveTagsFor` maps an event to cache tags; `createQueryCache` is a small
// in-memory cache for query results keyed by those tags, for servers that cache published queries themselves (Astro,
// SvelteKit, Nuxt, React Router, Hono, plain Node). `separe/next/live` re-exports `startLive` and `liveTagsFor`.
//
//   const cache = createQueryCache({ max: 500 })
//   const posts = await cache.fetch(client, '*[_type == "post"]{title}')     // tagged with the result's cacheTags
//   startLive({ client, revalidate: (tags) => cache.invalidate(tags) })     // long-running servers
//   // POST /api/revalidate: const hook = await readWebhook(request, secret); if (hook.ok) cache.invalidate(hook.tags)

import { prefixFor, rootOf, isRootTag, rebaseTags } from './internal/tags.js'

/**
 * Tags as the query API and `separeFetch` use them (R-07: `separe:<projectId>:type:<type>`, `…:doc:<id>`,
 * `…:untyped`, `…:routes`). A dataset-wide change and a `restart` give the project's root tag alone,
 * `separe:<projectId>` (everything). With `tagPrefix`, the `separe:<projectId>` part becomes the prefix.
 */
export function liveTagsFor(event, tagPrefix) {
  if (!event || (event.type !== 'change' && event.type !== 'restart')) return []
  const all = Array.isArray(event.tags) ? event.tags.filter((t) => typeof t === 'string') : []
  const tags = event.type === 'restart' || event.scope === 'dataset'
    ? [...new Set(all.map(rootOf).filter(Boolean))]
    : all.filter((t) => !/^separe:[^:]+:ds:/.test(t))
  return rebaseTags(tags, tagPrefix)
}

/**
 * TES-283: the fields of a live event its signature (`sig`) covers, what a website's revalidation endpoint needs to
 * check the event (separe/next/live `revalidateSepareTags`, `verifiedLiveTags`).
 */
export function proofOf(e) {
  return e.type === 'restart' ? { type: 'restart', lastEventId: e.lastEventId, at: e.at, tags: e.tags, sig: e.sig }
    : { type: 'change', id: e.id, at: e.at, ...(e.scope ? { scope: e.scope } : {}), tags: e.tags, sig: e.sig }
}

/**
 * Start listening. `revalidate(tags, { events })` (optional) runs first, then `refresh()`; bursts of changes within
 * `debounceMs` are merged into one round. `events` are the signed events behind the tags (TES-283; empty when the
 * project has no preview secret). A `restart` (missed changes) revalidates everything (the root tag
 * `separe:<projectId>`, or `tagPrefix`). Tags start with `separe:<projectId>` (the client's project) unless
 * `tagPrefix` replaces that part. Returns `stop()`.
 * Works in browsers, Node, Deno, Bun and edge runtimes (fetch streaming; the client reconnects on its own).
 */
export function startLive({ client, includeDrafts = false, token, tagPrefix, revalidate, refresh, onChange, onError, debounceMs = 150, tag = 'live' } = {}) {
  if (!client) throw new Error('startLive: `client` is required')
  const prefix = prefixFor(client, tagPrefix)
  const ac = new AbortController()
  const pending = new Set()
  let proofs = [] // TES-283: the signed events behind the pending tags
  let timer = null
  let running = Promise.resolve()

  const flush = () => {
    timer = null
    const tags = [...pending]
    const events = proofs
    pending.clear()
    proofs = []
    running = running.then(async () => {
      try {
        if (revalidate && tags.length) await revalidate(tags, { events })
      } catch (err) { onError?.(err) }
      if (!ac.signal.aborted) refresh?.()
    })
  }
  const schedule = (tags, e) => {
    for (const t of tags) pending.add(t)
    if (e?.sig && proofs.length < 64) proofs.push(proofOf(e))
    if (!timer) timer = setTimeout(flush, debounceMs)
  }

  ;(async () => {
    const stream = client.live.events({ includeDrafts, token, signal: ac.signal, tag })
    try {
      for await (const e of stream) {
        if (e.type === 'change') { onChange?.(e); schedule(liveTagsFor(e, prefix), e) }
        else if (e.type === 'restart') schedule([prefix], e)
        else if (e.type === 'goaway') { onError?.(new Error(`Live stream closed: ${e.reason}`)); return }
      }
    } catch (err) {
      if (!ac.signal.aborted) onError?.(err)
    }
  })()

  return function stop() {
    ac.abort()
    if (timer) clearTimeout(timer)
  }
}

/**
 * An in-memory cache for query results, invalidated by cache tags. Each entry carries the tags its loader returned
 * (for `fetch`: the query API's `cacheTags`, such as `separe:<projectId>:type:post`, `separe:<projectId>:doc:<id>`,
 * `separe:<projectId>:untyped`, plus your own; with `tagPrefix`, the `separe:<projectId>` part becomes the prefix).
 * `invalidate(tags)` drops the entries that carry one of them; a root tag (`separe:<projectId>`, or `tagPrefix`)
 * drops everything. Least recently used entries go first when `max` is reached; `maxAge` (seconds) also expires entries,
 * for content that changes without a publish (`publishedAt <= now()`). Failed loads are never cached.
 */
export function createQueryCache({ max = 500, maxAge, tagPrefix } = {}) {
  const entries = new Map()

  function get(key, load) {
    const hit = entries.get(key)
    if (hit && (!maxAge || Date.now() - hit.storedAt < maxAge * 1000)) {
      entries.delete(key) // keep the map in least-recently-used order
      entries.set(key, hit)
      return hit.promise
    }
    const entry = { promise: null, tags: new Set(), storedAt: Date.now(), settled: false }
    entry.promise = Promise.resolve().then(load).then(
      ({ result, tags }) => {
        for (const t of tags || []) entry.tags.add(String(t))
        entry.settled = true
        return result
      },
      (err) => {
        if (entries.get(key) === entry) entries.delete(key)
        throw err
      },
    )
    entries.set(key, entry)
    if (entries.size > max) entries.delete(entries.keys().next().value)
    return entry.promise
  }

  return {
    get,

    /** `client.fetch(query, params)` through the cache, tagged with the response's `cacheTags` and `options.tags`. */
    fetch(client, query, params = {}, options = {}) {
      const { tags = [], ...fetchOptions } = options
      const key = JSON.stringify([client.config?.().projectId, client.config?.().dataset, query, params, fetchOptions.perspective ?? null])
      return get(key, async () => {
        const res = await client.fetch(query, params, { ...fetchOptions, filterResponse: false })
        return { result: res.result, tags: [...rebaseTags(res.cacheTags || [], tagPrefix), ...tags] }
      })
    },

    invalidate(tags) {
      const wanted = new Set(Array.isArray(tags) ? tags : [tags])
      const all = [...wanted].some((t) => (tagPrefix ? t === tagPrefix : isRootTag(t)))
      let dropped = 0
      for (const [key, entry] of entries) {
        // A query still in flight may already be stale: drop it too.
        if (all || !entry.settled || [...entry.tags].some((t) => wanted.has(t))) {
          entries.delete(key)
          dropped++
        }
      }
      return dropped
    },

    clear() {
      const n = entries.size
      entries.clear()
      return n
    },

    get size() { return entries.size },
  }
}
