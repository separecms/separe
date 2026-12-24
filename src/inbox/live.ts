// TES-843: live Inbox updates without polling. GET /v1/projects/:pid/inbox/events (src/server/routes/inbox.ts) is a
// Server-Sent Events stream of one person's Inbox in one project: `welcome` with the counts, then `inbox` with the new
// counts whenever the person's Inbox changed. The events carry the person's own numbers only (never an item, an id or
// anything of another person); the Studio reads the lists again when one comes.
//
// What wakes a stream: activity in the project (every task, comment, publish and decision records an entry), an Inbox
// notification for the person (notify) and the person's own snooze, done and read (setInboxState). A wake-up does not
// send by itself: each stream of the project computes its person's Inbox again (inboxPulse, with the person's current
// access) and sends only when its signature changed, so a person never hears of another person's Inbox. A heartbeat
// (every 15 s) re-checks the reader and computes the signature too, which catches what no listener hears (a snooze
// that ends, a change made by another server process).
//
// Computing an Inbox takes a few milliseconds, so a pass over many open Studios shares and yields: the streams of one
// person that reach the same are answered by one computation (sharedPulse), and other requests run between two people.
//
// The shared hub (src/lib/stream-hub.ts) and stream (src/server/sse.ts): at most 5 streams per person, a maximum age
// after which the Studio reconnects.
import type { App } from '../server/context.ts'
import { StreamHub, type HubSubscriber } from '../lib/stream-hub.ts'
import type { InboxPulse } from './service.ts'

export const INBOX_LIVE = { maxPerUser: 5, heartbeatMs: 15_000, maxAgeMs: 60 * 60_000, debounceMs: 250 }

export interface InboxSubscriber extends HubSubscriber {
  projectId: string
  userId: string
  /** Compute the person's Inbox again and send it when it changed. `shared`: what this pass computed for the person's other streams. */
  refresh(shared: Map<string, InboxPulse>): void
}

const turn = () => new Promise<void>((done) => { setImmediate(done) })

export class InboxHub extends StreamHub<InboxSubscriber> {
  /** Changes not yet sent, per project; `due` once their burst is over. */
  #waiting = new Map<string, { timer: NodeJS.Timeout; users: Set<string> | null; due: boolean }>()
  /** Projects with a pass under way: what changes meanwhile waits for its end, so passes never pile up. */
  #busy = new Set<string>()
  #beating = false

  constructor() { super({ maxPerKey: () => INBOX_LIVE.maxPerUser, heartbeatMs: () => INBOX_LIVE.heartbeatMs }) }

  /**
   * Something in the project may have changed someone's Inbox: the project's streams (or only those of `users`) compute
   * theirs again, once per burst (debounced). Cheap when nobody watches.
   */
  changed(projectId: string, users?: string[]) {
    if (!this.size || !this.subscribers().some((s) => s.projectId === projectId)) return
    const cur = this.#waiting.get(projectId)
    if (cur) {
      if (cur.users) { if (users) for (const u of users) cur.users.add(u); else cur.users = null }
      return
    }
    const timer = setTimeout(() => { void this.flush(projectId) }, INBOX_LIVE.debounceMs)
    timer.unref?.()
    this.#waiting.set(projectId, { timer, users: users ? new Set(users) : null, due: false })
  }

  /** Compute the waiting streams of a project now (the timer calls it; tests too). Resolves when they are answered. */
  async flush(projectId?: string): Promise<void> {
    const due = [...this.#waiting].filter(([pid]) => !projectId || pid === projectId)
    for (const [, w] of due) { clearTimeout(w.timer); w.due = true }
    await Promise.all(due.map(([pid]) => this.#pass(pid)))
  }

  async #pass(projectId: string): Promise<void> {
    if (this.#busy.has(projectId)) return
    this.#busy.add(projectId)
    try {
      for (let w = this.#waiting.get(projectId); w?.due; w = this.#waiting.get(projectId)) {
        this.#waiting.delete(projectId)
        const { users } = w
        await this.#refresh(this.subscribers().filter((s) => s.projectId === projectId && (!users || users.has(s.userId))))
      }
    } finally { this.#busy.delete(projectId) }
  }

  /** Refresh streams, one person of one project at a time. */
  async #refresh(streams: InboxSubscriber[]): Promise<void> {
    const people = new Map<string, InboxSubscriber[]>()
    for (const s of streams) { const key = `${s.projectId}|${s.userId}`; const own = people.get(key); if (own) own.push(s); else people.set(key, [s]) }
    let first = true
    for (const own of people.values()) {
      if (!first) await turn()
      first = false
      const open = new Set(this.subscribers()) // some may have closed meanwhile
      const shared = new Map<string, InboxPulse>()
      for (const s of own) if (open.has(s)) { try { s.refresh(shared) } catch { /* its stream ends on the next heartbeat */ } }
    }
  }

  /** The heartbeat also computes every open Inbox again, for what no listener hears. */
  override heartbeat() {
    super.heartbeat()
    if (this.#beating) return
    this.#beating = true
    void this.#refresh(this.subscribers()).finally(() => { this.#beating = false })
  }

  override close(reason = 'shutdown') {
    for (const w of this.#waiting.values()) clearTimeout(w.timer)
    this.#waiting.clear()
    super.close(reason)
  }
}

const hubs = new WeakMap<App, InboxHub>()
export function inboxLive(app: App): InboxHub {
  let h = hubs.get(app)
  if (!h) hubs.set(app, (h = new InboxHub()))
  return h
}

/** TES-890: a held call outside projects came or was decided: it is in Needs you of people in any project. */
export function outsideChanged(app: App) {
  const hub = inboxLive(app)
  for (const pid of new Set(hub.subscribers().map((s) => s.projectId))) inboxChanged(app, pid)
}

/** Wake the project's Inbox streams (see InboxHub.changed). Safe to call from anywhere: it never throws. */
export function inboxChanged(app: App, projectId: string | null | undefined, users?: string[]) {
  if (!projectId) return
  try { inboxLive(app).changed(projectId, users) } catch { /* a stream is a convenience: the write it follows must not fail */ }
}
