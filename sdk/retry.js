// SPDX-License-Identifier: MIT
// TES-704: reads that fail on the way are tried again. A website build opens many connections at once, and one
// dropped connection or one 503 during a restart should not fail a page or send it to a fallback. Only requests that
// are safe to repeat are retried: GET and HEAD. Writes are never sent twice by the client.

/** The answers worth another try: the server or a proxy in front of it was briefly unavailable. */
const RETRY_STATUS = new Set([502, 503, 504])
/** A 429 is retried only when the server asks for a short wait. */
const MAX_RETRY_AFTER_MS = 5000
export const DEFAULT_MAX_RETRIES = 3

const sleep = (ms, signal) => new Promise((resolve, reject) => {
  if (signal?.aborted) return reject(signal.reason ?? new Error('aborted'))
  const t = setTimeout(() => { signal?.removeEventListener?.('abort', onAbort); resolve() }, ms)
  const onAbort = () => { clearTimeout(t); reject(signal.reason ?? new Error('aborted')) }
  signal?.addEventListener?.('abort', onAbort, { once: true })
})

/** 250 ms, 500 ms, 1 s, … (at most 4 s), with jitter so parallel readers do not come back together. */
export const defaultRetryDelay = (attempt) => Math.min(4000, 250 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5)

function retryAfterMs(res) {
  const v = res.headers?.get?.('retry-after')
  if (!v) return null
  const s = Number(v)
  if (Number.isFinite(s)) return Math.max(0, s * 1000)
  const at = Date.parse(v)
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : null
}

/**
 * Wrap a fetch implementation: a GET or HEAD that throws (no connection, a reset, a timeout of the network) or
 * answers 502, 503, 504, or 429 with a Retry-After of at most 5 seconds, is sent again, up to `maxRetries` times.
 * An aborted request is never retried. `maxRetries: 0` returns the implementation unchanged.
 */
export function withRetries(fetchImpl, { maxRetries = DEFAULT_MAX_RETRIES, retryDelay = defaultRetryDelay } = {}) {
  const max = Number.isFinite(maxRetries) ? Math.max(0, Math.floor(maxRetries)) : DEFAULT_MAX_RETRIES
  if (!max) return fetchImpl
  return async (url, init) => {
    const method = String(init?.method ?? 'GET').toUpperCase()
    if (method !== 'GET' && method !== 'HEAD') return fetchImpl(url, init)
    const signal = init?.signal
    for (let attempt = 1; ; attempt++) {
      let wait
      try {
        const res = await fetchImpl(url, init)
        if (attempt > max) return res
        if (RETRY_STATUS.has(res.status)) wait = retryAfterMs(res) ?? retryDelay(attempt)
        else if (res.status === 429) { const ra = retryAfterMs(res); if (ra === null || ra > MAX_RETRY_AFTER_MS) return res; wait = ra }
        else return res
        if (wait > MAX_RETRY_AFTER_MS) return res
        // Release the connection; never wait for it (a teed body resolves only when its other branch is read).
        try { res.body?.cancel?.()?.catch?.(() => {}) } catch { /* the body is not needed */ }
      } catch (e) {
        if (attempt > max || signal?.aborted || e?.name === 'AbortError') throw e
        wait = retryDelay(attempt)
      }
      await sleep(wait, signal)
    }
  }
}
