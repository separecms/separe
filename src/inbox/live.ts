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
// The shared hub (src/lib/stream-hub.ts) and stream (src/server/sse.ts): at most 5 streams per person, a maximum age
// after which the Studio reconnects.
import type { App } from '../server/context.ts'
import { StreamHub, type HubSubscriber } from '../lib/stream-hub.ts'

export const INBOX_LIVE = { maxPerUser: 5, heartbeatMs: 15_000, maxAgeMs: 60 * 60_000, debounceMs: 250 }

export interface InboxSubscriber extends HubSubscriber {
  projectId: string
  userId: string
  /** Compute the person's Inbox again and send it when it changed. */
  refresh(): void
}

export class InboxHub extends StreamHub<InboxSubscriber> {
  #waiting = new Map<string, { timer: NodeJS.Timeout; users: Set<string> | null }>()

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
    const timer = setTimeout(() => this.flush(projectId), INBOX_LIVE.debounceMs)
    timer.unref?.()
    this.#waiting.set(projectId, { timer, users: users ? new Set(users) : null })
  }

  /** Compute the waiting streams of a project now (the timer calls it; tests too). */
  flush(projectId?: string) {
    for (const [pid, w] of [...this.#waiting]) {
      if (projectId && pid !== projectId) continue
      clearTimeout(w.timer)
      this.#waiting.delete(pid)
      for (const s of this.subscribers()) {
        if (s.projectId !== pid || (w.users && !w.users.has(s.userId))) continue
        try { s.refresh() } catch { /* its stream ends on the next heartbeat */ }
      }
    }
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
