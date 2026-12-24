// TES-363 (0.32, M1): the live request stream behind GET …/analytics/live (Server-Sent Events). Everything is in
// memory and only runs while someone watches: the collector notes each finished request in a short ring (the last
// minute, for the once-a-second stats), and after each flush it publishes the request log rows it just wrote (with
// their ids, so a click opens the request and `after=<id>` resumes). Nothing here touches the database.
import type { Collector, RecordedRequest } from './collector.ts'
import { groupOf } from './collector.ts'
import { fingerprint } from './fingerprint.ts'
import { liveRow } from './store.ts'
import type { RawRow } from './batch.ts'
import { rowMatches, usedDims, type Dims } from './filters.ts'
import { add as addHist, quantiles, type Hist } from './hist.ts'
import { StreamHub, type HubSubscriber } from '../lib/stream-hub.ts'

/** One open stream. `send` writes an SSE frame; `beat` and `close` come from the stream (src/server/sse.ts). */
export interface LiveSubscriber extends HubSubscriber {
  project: string | null
  scope: string[] | null
  dims: Dims
  send(event: string, data: unknown, id?: number): void
}

export const LIVE = { maxPerUser: 5, statsMs: 1000, heartbeatMs: 15_000, maxAgeMs: 60 * 60_000, windowMs: 60_000, ringMax: 50_000 }

export class LiveHub extends StreamHub<LiveSubscriber> {
  #ring: RecordedRequest[] = []
  #ringSince = 0
  #stats: NodeJS.Timeout | null = null
  readonly collector: Collector
  constructor(c: Collector) {
    super({
      maxPerKey: () => LIVE.maxPerUser, heartbeatMs: () => LIVE.heartbeatMs,
      // The ring and the once-a-second stats only exist while someone watches.
      onFirst: () => { this.#ring = []; this.#ringSince = Date.now(); this.#stats = setInterval(() => this.#tick(), LIVE.statsMs); this.#stats.unref() },
      onIdle: () => { if (this.#stats) clearInterval(this.#stats); this.#stats = null; this.#ring = [] },
    })
    this.collector = c
  }

  /** A finished request (hot path while someone watches: one array push). */
  note(rec: RecordedRequest) {
    this.#ring.push(rec)
    if (this.#ring.length > LIVE.ringMax) this.#ring.splice(0, this.#ring.length - LIVE.ringMax / 2)
  }

  /** Request log rows just written (they carry their ids): sent to every stream that may see them. */
  publish(rows: RawRow[]) {
    const out = rows.map((r) => ({ r, row: liveRow(r) }))
    for (const s of this.subscribers()) {
      const filtered = usedDims(s.dims).length > 0
      for (const { r, row } of out) {
        if (!visible(s, r.project, r.dataset)) continue
        if (filtered && !rowMatches(row, s.dims)) continue
        s.send('request', row, row.id)
      }
    }
  }


  /** rps, errors and p95 over the last minute for one stream's filters. */
  stats(s: LiveSubscriber, now = Date.now()) {
    const from = now - LIVE.windowMs
    const window = Math.max(1, Math.min(LIVE.windowMs, now - this.#ringSince) / 1000)
    const filtered = usedDims(s.dims).length > 0
    const h: Hist = new Map()
    let n = 0, errors = 0, max = 0
    for (let i = this.#ring.length - 1; i >= 0; i--) {
      const r = this.#ring[i]
      if (r.ts < from) break
      if (!visible(s, r.project ?? '', r.dataset)) continue
      if (filtered && !rowMatches(view(r), s.dims)) continue
      n++
      if (r.status >= 400) errors++
      addHist(h, r.ms)
      if (r.ms > max) max = r.ms
    }
    const [p95] = quantiles(h, [0.95], max)
    return { at: new Date(now).toISOString(), windowSeconds: Math.round(window), requests: n, rps: Math.round((n / window) * 100) / 100, errors, errorRate: n ? Math.round((errors / n) * 10000) / 10000 : null, p95 }
  }

  #tick() {
    const now = Date.now()
    // The ring keeps one minute.
    let cut = 0
    while (cut < this.#ring.length && this.#ring[cut].ts < now - LIVE.windowMs) cut++
    if (cut) this.#ring.splice(0, cut)
    for (const s of this.subscribers()) s.send('stats', this.stats(s, now))
  }

}

/** Project and dataset scope of a stream. Dataset-scoped readers never see rows without a dataset. */
function visible(s: LiveSubscriber, project: string, dataset: string | null): boolean {
  if (s.project !== null && project !== s.project) return false
  if (s.scope && (!dataset || !s.scope.includes(dataset))) return false
  return true
}

/** A recorded request in the request row shape the filters understand (the fingerprint only when a filter asks for it). */
function view(r: RecordedRequest): Record<string, unknown> {
  return {
    project: r.project ?? '', dataset: r.dataset, group: groupOf(r.route), actorKind: r.principal, source: r.source, origin: r.origin, client: r.client, tag: r.tag, method: r.method,
    route: r.route, status: r.status, types: r.types ?? [], tool: r.tool, actor: r.actor, cache: r.cache, firewall: r.fw ? { action: r.fw.action } : null, path: r.path,
    error: r.err?.code ?? r.error, actorLabel: r.actorLabel, ms: r.ms, requestId: r.rid,
    get fingerprint() { return r.query !== null ? fingerprint(r.query).id : null },
  }
}
