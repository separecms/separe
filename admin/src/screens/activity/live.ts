// 0.34 (TES-365): live activity. New events stream in over Server-Sent Events (GET …/activity/live, `activity`
// events, each with its cursor as the SSE id); without a stream (stream limit) the list is polled with `after=<cursor>` every five seconds. A
// coalesced edit that grows arrives again under the same id and replaces its row. Pausing keeps new events in a buffer.
// The stream, polling and the pause buffer are lib/live-stream.ts.
import { useEventStream, useLiveRows, type StreamMode } from '@/lib/live-stream'
import { normalize, type ActivityEvent } from '@/lib/activity'
import type { ApiQuery } from '@/lib/analytics-filters'
import type { ActivitySource } from './source'

export type LiveMode = StreamMode
const MAX = 300

/** Newest first, one row per id (a newer copy of an id wins). */
export function mergeEvents(news: ActivityEvent[], cur: ActivityEvent[]): ActivityEvent[] {
  const ids = new Set(news.map((e) => e.id))
  return [...news, ...cur.filter((e) => !ids.has(e.id))].sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts)).slice(0, MAX)
}

const eventId = (e: ActivityEvent) => e.id

/** 0.121 (H): the server's lead of a request (src/activity/store.ts pageByRequest): content, other modules, reviews, tool calls. */
const rank = (e: ActivityEvent) => (e.action.startsWith('mcp.') ? 0 : (e.category === 'content' || e.category === 'media') ? 3 : e.action === 'agent.review_approved' || e.action === 'agent.review_rejected' ? 1 : 2)
/**
 * 0.121 (H): live events join the rows of their request: one row per request id, led like the server leads (then the
 * newest), the others folded under it. Events without a request id stand alone. Order: newest lead first.
 */
export function foldByRequest(rows: ActivityEvent[]): ActivityEvent[] {
  const groups = new Map<string, ActivityEvent[]>()
  const out: ActivityEvent[] = []
  for (const r of rows) {
    if (!r.requestId) { out.push(r); continue }
    const members = [r, ...(r.folded ?? [])].map((x) => ({ ...x, folded: undefined }))
    const g = groups.get(r.requestId)
    if (g) { for (const m of members) if (!g.some((x) => x.id === m.id)) g.push(m) } else groups.set(r.requestId, members)
  }
  for (const g of groups.values()) {
    const lead = [...g].sort((a, b) => rank(b) - rank(a) || b.ts.localeCompare(a.ts) || b.id.localeCompare(a.id))[0]
    const folded = g.filter((x) => x.id !== lead.id).sort((a, b) => a.ts.localeCompare(b.ts))
    out.push(folded.length ? { ...lead, folded } : lead)
  }
  return out.sort((a, b) => Date.parse(b.ts) - Date.parse(a.ts))
}

export function useLiveActivity(src: ActivitySource, query: ApiQuery, enabled: boolean) {
  const list = useLiveRows(mergeEvents, eventId)
  // The period does not apply: live is "from now on".
  const live = { ...query }
  delete live.range; delete live.from; delete live.to; delete live.archive
  const key = `${JSON.stringify(live)} ${src.key}`
  const mode = useEventStream(enabled ? (alive) => {
    list.clear()
    /** The cursor of the newest event seen: the stream resumes from it, polling asks for what changed after it. */
    let latest: string | null = null
    const add = (events: ActivityEvent[]) => { if (alive()) list.add(events) }
    return {
      // Start from the newest event, so only what happens from now on streams in.
      start: async () => { latest = (await src.api.list({ ...live, page: 1, pageSize: 1 })).cursor ?? null },
      url: () => src.api.liveUrl({ ...live, ...(latest ? { after: latest } : {}) }),
      on: {
        activity: (data, m) => { if (m.lastEventId) latest = m.lastEventId; add([normalize(JSON.parse(data))]) },
        welcome: (data) => { const w = JSON.parse(data); if (!latest && w.cursor) latest = w.cursor },
      },
      poll: async () => {
        if (!latest) { latest = (await src.api.list({ ...live, page: 1, pageSize: 1 })).cursor ?? null; return }
        const r = await src.api.tail({ ...live, after: latest, pageSize: 100 })
        if (r.cursor) latest = r.cursor
        add(r.events)
      },
      pollMs: 5000,
    }
  } : null, key)
  return { events: list.rows, waiting: list.waiting, paused: list.paused, mode, fresh: list.fresh, pause: list.pause, resume: list.resume, clear: list.clear }
}
