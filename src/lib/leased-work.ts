// Work on a claimed run under a lease with a heartbeat (TES-678): background AI agent runs (src/ai/runtime/runner.ts)
// and automation runs (src/automations/engine.ts). Only the loop is shared. Each caller keeps its own lease SQL, which
// differs too much to share: ai_runs claims with one conditional UPDATE (lease_until an ISO time, no concurrency
// limit), automation_runs in a transaction that also counts the automation's running runs (lease_until in ms, a
// holder id that names its host and pid, waiting runs claimable when due). See the report of TES-678.

/**
 * Run `work` on a run this process has just claimed: registered in `active` under `id` (so a second execute() of
 * the same run in this process waits for this one), `extend` every third of `leaseMs` (at least every second) while
 * it works, `fail` when it throws. Errors of `extend` and `fail` (a database closed at shutdown) are swallowed.
 * The returned promise never rejects.
 */
export function workUnderLease(active: Map<string, Promise<void>>, id: string, o: {
  leaseMs: number
  extend: () => unknown
  work: () => Promise<void>
  fail: (e: unknown) => void
  /** Runs the whole body (an async-context wrapper, e.g. outsideAiCall). */
  wrap?: (body: () => Promise<void>) => Promise<void>
}): Promise<void> {
  const body = async () => {
    const beat = setInterval(() => { try { o.extend() } catch { /* database closed */ } }, Math.max(1000, o.leaseMs / 3))
    beat.unref?.()
    try {
      await o.work()
    } catch (e) {
      try { o.fail(e) } catch { /* database closed */ }
    } finally {
      clearInterval(beat)
      active.delete(id)
    }
  }
  const p = o.wrap ? o.wrap(body) : body()
  active.set(id, p)
  return p
}
