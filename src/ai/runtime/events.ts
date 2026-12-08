// TES-551 (M2 leftover, design §6.6): the progress of a run as Server-Sent Events, GET /v1/projects/:pid/ai/runs/:id/events
// (src/server/routes/ai-agents.ts). One hub per app keeps the open streams and polls their runs once a second (the
// runner may work in another process: the database is the source of truth, so the stream reads it, not memory).
//
//   event: welcome   once: the run (as GET …/ai/runs/:id shows it, without the step list)
//   event: step      a step started or finished: { step } as in GET …/ai/runs/:id (a step that started and finished
//                    between two passes is sent once, finished). `id:` is the resume point: the first step whose end the
//                    reader has not seen yet
//   event: run       the run's status, waiting state or totals changed: { run }
//   event: end       the run ended (succeeded, failed, cancelled, timed_out): { status }; the stream closes
//   event: ping      heartbeat (the reader's access is checked again each time; goaway when it is gone)
//   event: reconnect the stream reached its maximum age: reconnect with Last-Event-ID
//
// Last-Event-ID (or ?after=<seq>) resumes there: every step from that one on is sent again in its current state (a
// step sent twice replaces itself; nothing is missed). At most RUN_EVENTS.maxPerUser streams per user or token.
import type { App } from '../../server/context.ts'
import { StreamHub, type HubSubscriber } from '../../lib/stream-hub.ts'
import type { Run, RunStep, RunStore } from './store.ts'

/** Tunables (tests change them). */
export const RUN_EVENTS = { pollMs: 1_000, heartbeatMs: 20_000, maxPerUser: 10, maxTotal: 500, maxAgeMs: 30 * 60_000 }

const TERMINAL = new Set(['succeeded', 'failed', 'cancelled', 'timed_out'])
export const isTerminal = (status: string) => TERMINAL.has(status)

/** Parse a Last-Event-ID (a step number from 1); null when absent or not one of ours. */
export function parseResume(v: string | null | undefined): number | null {
  const m = /^(\d{1,9})$/.exec(String(v ?? '').trim())
  return m && Number(m[1]) >= 1 ? Number(m[1]) : null
}

/** What a stream shows of the run (the route decides: no lease holder, no starter reference). */
export type RunView = (r: Run) => Record<string, unknown>

export interface RunSubscriber extends HubSubscriber {
  runId: string
  send(event: string, data: unknown, id?: string | null): void
  end(event?: string, data?: Record<string, unknown>): void
  /** The highest step number sent. */
  top: number
  /** Steps sent as started and not yet as finished. */
  open: Set<number>
  /** The run's signature when it was sent last (status, waiting, totals). */
  sig: string
  view: RunView
}

const sigOf = (r: Run) => JSON.stringify([r.status, r.waiting, r.steps, r.toolCalls, r.tokensIn, r.tokensOut, r.costUsd, r.tainted, r.updatedAt])

export class RunEvents extends StreamHub<RunSubscriber> {
  readonly runs: RunStore
  #timer: NodeJS.Timeout | null = null
  constructor(runs: RunStore) {
    super({ maxPerKey: () => RUN_EVENTS.maxPerUser, maxTotal: () => RUN_EVENTS.maxTotal, heartbeatMs: () => RUN_EVENTS.heartbeatMs,
      onFirst: () => this.#start(), onIdle: () => this.#stop() })
    this.runs = runs
  }
  #start() { if (!this.#timer) { this.#timer = setInterval(() => this.poll(), RUN_EVENTS.pollMs); this.#timer.unref() } }
  #stop() { if (this.#timer) { clearInterval(this.#timer); this.#timer = null } }

  /** Open a stream: the welcome, every step from `from` on (all of them without it), and `end` when the run already ended. */
  open(s: RunSubscriber, from: number | null): void {
    const run = this.runs.get(s.runId)
    if (!run) { s.end('end', { status: 'gone' }); return }
    s.sig = sigOf(run)
    s.send('welcome', { type: 'welcome', run: s.view(run), pollSeconds: RUN_EVENTS.pollMs / 1000, heartbeatSeconds: RUN_EVENTS.heartbeatMs / 1000, at: new Date().toISOString() })
    s.top = (from ?? 1) - 1
    this.#steps(s, this.runs.stepsFrom(s.runId, from ?? 1), true)
    if (isTerminal(run.status)) s.end('end', { status: run.status })
  }

  /** One pass over the open streams (the timer calls it; tests too). */
  poll(): void {
    for (const s of this.subscribers()) {
      try {
        const run = this.runs.get(s.runId)
        if (!run) { s.end('end', { status: 'gone' }); continue }
        this.#steps(s, this.runs.stepsFrom(s.runId, this.#resume(s)), false)
        const sig = sigOf(run)
        if (sig !== s.sig) { s.sig = sig; s.send('run', { type: 'run', run: s.view(run) }) }
        if (isTerminal(run.status)) s.end('end', { status: run.status })
      } catch { /* the database closed: the stream ends on its next write */ }
    }
  }

  /** The first step whose end the reader has not seen. */
  #resume(s: RunSubscriber): number { return s.open.size ? Math.min(...s.open) : s.top + 1 }

  #steps(s: RunSubscriber, steps: RunStep[], all: boolean) {
    for (const st of steps) {
      const finished = !!st.finishedAt
      const known = st.seq <= s.top
      // Sent already: a running step again only when it finished since; a finished step never again.
      if (!all && known && !(finished && s.open.has(st.seq))) continue
      if (finished) s.open.delete(st.seq)
      else s.open.add(st.seq)
      if (st.seq > s.top) s.top = st.seq
      s.send('step', { type: 'step', step: st }, String(this.#resume(s)))
    }
  }
}

const hubs = new WeakMap<App, RunEvents>()
/** The run events hub of an app. */
export function runEvents(app: App, runs: RunStore): RunEvents {
  let h = hubs.get(app)
  if (!h) hubs.set(app, (h = new RunEvents(runs)))
  return h
}
