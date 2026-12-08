// The one HTTP retry loop of the server (TES-678): the backup targets (src/dataops/targets/http-util.ts) and the LLM
// providers (src/ai/provider.ts). Each caller keeps its own policy: how often, which statuses, how long to wait.
import { sleep } from './sleep.ts'

export type FetchLike = (url: string, init: RequestInit) => Promise<Response>

export interface RetryPolicy {
  /** Attempts after the first one. */
  retries: number
  /** Time limit of each attempt (combined with `init.signal` when the caller passes one). */
  timeoutMs: number
  /** Which answers are tried again (while attempts are left); every other answer is returned as it is. */
  retryStatus: (status: number) => boolean
  /** The wait before attempt `attempt + 1`; `res` is the answer that is tried again, or null after a network error. */
  delayMs: (attempt: number, res: Response | null) => number
}

/**
 * fetch with a per-attempt timeout and retries on network errors and on the statuses the policy names. Returns the
 * last answer (also a retryable status once the attempts are used up); throws the last network error. A request
 * the caller aborted (`init.signal`) is never tried again: its error is thrown at once. The body must be re-sendable.
 */
export async function fetchWithRetry(f: FetchLike, url: string, init: RequestInit, policy: RetryPolicy): Promise<Response> {
  for (let attempt = 0; ; attempt++) {
    let res: Response
    try {
      const timeout = AbortSignal.timeout(policy.timeoutMs)
      res = await f(url, { ...init, signal: init.signal ? AbortSignal.any([init.signal, timeout]) : timeout })
    } catch (e) {
      if (init.signal?.aborted || attempt >= policy.retries) throw e
      await sleep(policy.delayMs(attempt, null))
      continue
    }
    if (!policy.retryStatus(res.status) || attempt >= policy.retries) return res
    await res.body?.cancel().catch(() => {})
    await sleep(policy.delayMs(attempt, res))
  }
}

/** `Retry-After` in seconds (the delay form) as milliseconds, capped; null when absent, zero, or an HTTP date. */
export function retryAfterMs(res: Response, capMs: number): number | null {
  const s = Number(res.headers.get('retry-after'))
  return Number.isFinite(s) && s > 0 ? Math.min(s * 1000, capMs) : null
}
