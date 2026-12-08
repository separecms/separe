// 0.34 (N1, TES-365): the live activity stream behind GET …/activity/live (Server-Sent Events). In memory, per process:
// the recorder publishes every new or coalesced event; each open stream checks its own visibility and filters.
// The shared hub (src/lib/stream-hub.ts) and stream (src/server/sse.ts): at most 5 streams per reader, a heartbeat
// that re-checks the reader's credentials, a maximum age after which the client reconnects.
import type { ActivityEvent } from './types.ts'
import { StreamHub, type HubSubscriber } from '../lib/stream-hub.ts'

export interface ActivitySubscriber extends HubSubscriber {
  /** Visibility and filters of the stream. */
  accepts(e: ActivityEvent): boolean
  send(event: string, data: unknown, id?: string): void
}

export const ACTIVITY_LIVE = { maxPerUser: 5, heartbeatMs: 15_000, maxAgeMs: 60 * 60_000 }

export class ActivityHub extends StreamHub<ActivitySubscriber> {
  constructor() { super({ maxPerKey: () => ACTIVITY_LIVE.maxPerUser, heartbeatMs: () => ACTIVITY_LIVE.heartbeatMs }) }

  publish(e: ActivityEvent, kind: 'created' | 'updated') {
    for (const s of this.subscribers()) {
      let ok = false
      try { ok = s.accepts(e) } catch { ok = false }
      if (ok) s.send('activity', { ...e, change: kind }, `${e.ts}|${e.id}`)
    }
  }
}
