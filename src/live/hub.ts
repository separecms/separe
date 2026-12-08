// TES-008: the in-process live hub. Every committed write becomes one change record (ids and types of the touched
// documents, never their content). Records go into a bounded ring buffer per dataset (for Last-Event-ID resume and
// the MCP long poll) and are fanned out to the open subscriptions of that dataset. What each subscriber is told is
// decided by its `filter` (perspective, private types, read scope; see src/live/index.ts), so the hub itself stays
// policy-free.
//
// Single process: the hub lives in memory, like the content mirror and the query cache (docs/self-hosting/deployment.md).

import { StreamHub, type HubSubscriber } from '../lib/stream-hub.ts'
import { env, processEnvironment, type Environment } from '../config.ts'

export interface LiveChange {
  /** Full document id (`drafts.` prefix included). */
  id: string
  type: string
  /** Private asset flag (`private: true` on asset documents). */
  private?: boolean
  /**
   * TES-455: `_visibility` of a document of a type with per-document visibility, as subscribers are told about it:
   * "public" when it was public before or after the write (a document that just became private is a public change).
   */
  visibility?: 'public' | 'private'
  /** TES-482 (N1): a template (before or after the write): only principals who may list templates hear of it. */
  template?: true
  /** TES-434: the top-level fields the write changed (an update of a known document; small transactions only). */
  fields?: string[]
}

export interface LiveRecord {
  seq: number
  /** Event id `<boot>-<seq>` (SSE `id:`, Last-Event-ID, MCP `since`). */
  id: string
  at: string
  projectId: string
  datasetId: string
  dataset: string
  changes: LiveChange[]
  transactionId?: string
  /** Author id (user id, token id or "system"); only shown to readers. */
  author?: string
  agent?: { kind: string; label?: string; client?: string } | null
  /**
   * A change the hub noticed without a commit event (bulk import): no document list.
   * `publicChange` says whether anonymous readers may be told (the dataset's published content version moved).
   */
  coarse?: { publicChange: boolean }
  /**
   * WS-Y (Y-11): the transaction touched more documents than LIVE_LIMITS.maxIds. `changes` keeps one entry per
   * (type, draft, private) instead of every id, and subscribers get a dataset-scope event with the type tags.
   */
  truncated?: number
}

interface LiveSubscriber extends HubSubscriber {
  datasetId: string
  projectId: string
  dataset: string
  /** Connection-cap key (token, user or client IP). */
  key: string
  /** Called with every record of the dataset, in order. Must not throw. */
  push: (r: LiveRecord) => void
  /**
   * TES-434: a stream that asked for presence (`presence=1` or `presence=dataset`): called when the presence of a
   * document of the dataset changed, with the list builder (`mine`: the subscriber's principal key, to mark its own
   * entries) and who is in the document (`<principal>\0<session>`). Must not throw.
   */
  presence?: (documentId: string, entries: (mine: string | undefined) => unknown[], sessions: ReadonlySet<string>) => void
}

interface Ring { items: LiveRecord[]; start: number; droppedUpTo: number; gen?: number; contentVersion?: number }

interface LiveOptions {
  /** Records kept per dataset for resume (500). */
  bufferSize: number
  /** Open streams per client key (SEPARE_LIVE_MAX_PER_CLIENT, default 20). */
  maxPerClient: number
  /** Open streams per instance (SEPARE_LIVE_MAX_CONNECTIONS, default 2000). */
  maxConnections: number
  /** Keep-alive ping interval (25 seconds). */
  pingMs: number
  /** A stream is asked to reconnect after this long (an hour). */
  maxAgeMs: number
  /** How often datasets with subscribers are checked for changes made without a commit event (ms, default 1000). */
  pollMs: number
}

/** The defaults; SEPARE_LIVE_MAX_CONNECTIONS and SEPARE_LIVE_MAX_PER_CLIENT cap the open connections. */
export function liveOptionsFromEnv(e: Environment = processEnvironment()): LiveOptions {
  return {
    bufferSize: 500,
    maxPerClient: Math.max(1, Math.floor(env.num('SEPARE_LIVE_MAX_PER_CLIENT', e))),
    maxConnections: Math.max(1, Math.floor(env.num('SEPARE_LIVE_MAX_CONNECTIONS', e))),
    pingMs: 25_000,
    maxAgeMs: 3600_000,
    pollMs: 1000,
  }
}

/**
 * TES-598: the share of SEPARE_LIVE_MAX_CONNECTIONS anonymous streams may hold together. Public websites can hold many
 * anonymous streams, so they get most of the pool; the rest (200 of the default 2000) stays for members and tokens.
 */
export const ANONYMOUS_SHARE = 0.9
/** The anonymous slots of a pool: at least one, and one fewer than the pool when it has room for both. */
export const anonymousCap = (max: number): number => Math.max(1, Math.min(max - 1, Math.floor(max * ANONYMOUS_SHARE)))

type ResumeResult = { kind: 'none' } | { kind: 'replay'; records: LiveRecord[] } | { kind: 'restart'; reason: 'server_restarted' | 'history_too_old' | 'invalid_event_id' }

export class LiveHub {
  options: LiveOptions
  /** Process boot id: event ids of an earlier process are recognised as such and answered with `restart`. */
  readonly boot = (Date.now().toString(36) + Math.random().toString(36).slice(2, 6))
  #seq = 0
  #rings = new Map<string, Ring>()
  /** The subscribers of each dataset (the fan-out index); the shared hub holds all of them, the caps and the ping. */
  #subs = new Map<string, Set<LiveSubscriber>>()
  #streams: StreamHub<LiveSubscriber>
  #waiters = new Set<{ datasetId: string; wake: () => void }>()
  #poll: ReturnType<typeof setInterval> | null = null
  /** Called by the poller for datasets with subscribers: returns a coarse record to publish when something changed. */
  probe?: (where: { projectId: string; dataset: string }) => { gen: number; contentVersion: number } | null
  #where = new Map<string, { projectId: string; dataset: string }>()
  /** Slots held by anonymous readers (TES-598). */
  #anonymous = 0
  stats = { published: 0, delivered: 0, rejected: 0, opened: 0 }

  constructor(options: Partial<LiveOptions> = {}) {
    this.options = { ...liveOptionsFromEnv(), ...options }
    // The options are read each time: tests (and nothing else) change them on a running hub.
    this.#streams = new StreamHub({ maxPerKey: () => this.options.maxPerClient, maxTotal: () => this.options.maxConnections, heartbeatMs: () => this.options.pingMs })
  }

  #ring(datasetId: string): Ring {
    let r = this.#rings.get(datasetId)
    if (!r) this.#rings.set(datasetId, (r = { items: [], start: 0, droppedUpTo: 0 }))
    return r
  }

  /** Does anyone listen to this dataset (streams or long polls)? */
  listening(datasetId: string): boolean {
    if (this.#subs.has(datasetId)) return true
    for (const w of this.#waiters) if (w.datasetId === datasetId) return true
    return false
  }

  /** Remember the store state a published record corresponds to (so the poller does not report it again). */
  mark(datasetId: string, gen: number, contentVersion: number) {
    const r = this.#ring(datasetId)
    r.gen = gen
    r.contentVersion = contentVersion
  }

  publish(input: Omit<LiveRecord, 'seq' | 'id' | 'at'>): LiveRecord {
    const seq = ++this.#seq
    const rec: LiveRecord = { ...input, seq, id: `${this.boot}-${seq}`, at: new Date().toISOString() }
    const ring = this.#ring(rec.datasetId)
    ring.items.push(rec)
    while (ring.items.length > this.options.bufferSize) ring.droppedUpTo = ring.items.shift()!.seq
    this.stats.published++
    const subs = this.#subs.get(rec.datasetId)
    if (subs) for (const s of subs) { try { s.push(rec) } catch { /* a broken subscriber never affects others */ } }
    for (const w of [...this.#waiters]) if (w.datasetId === rec.datasetId) w.wake()
    return rec
  }

  /** TES-434: the presence of a document changed (src/live/presence.ts); never buffered, never replayed. */
  presence(datasetId: string, documentId: string, entries: (mine: string | undefined) => unknown[], sessions: ReadonlySet<string> = new Set()) {
    const subs = this.#subs.get(datasetId)
    if (subs) for (const s of subs) { if (s.presence) try { s.presence(documentId, entries, sessions) } catch { /* a broken subscriber never affects others */ } }
  }

  /** The newest event id of a dataset (or a fresh cursor when nothing happened yet). */
  head(datasetId: string): string {
    const items = this.#rings.get(datasetId)?.items
    return `${this.boot}-${items?.length ? items[items.length - 1].seq : this.#seq}`
  }

  /** Records after `lastEventId` for a resuming client. */
  since(datasetId: string, lastEventId: string | null | undefined): ResumeResult {
    if (!lastEventId) return { kind: 'none' }
    const m = /^([a-z0-9]+)-(\d+)$/.exec(lastEventId.trim())
    if (!m) return { kind: 'restart', reason: 'invalid_event_id' }
    if (m[1] !== this.boot) return { kind: 'restart', reason: 'server_restarted' }
    const seq = Number(m[2])
    if (seq > this.#seq) return { kind: 'restart', reason: 'invalid_event_id' }
    const ring = this.#rings.get(datasetId)
    if (!ring) return { kind: 'none' }
    if (seq < ring.droppedUpTo) return { kind: 'restart', reason: 'history_too_old' }
    const records = ring.items.filter((r) => r.seq > seq)
    return records.length ? { kind: 'replay', records } : { kind: 'none' }
  }

  /**
   * Reserve a connection slot; returns null when a cap is reached. TES-598: anonymous readers (keys `ip:…`, see
   * liveCapKey) share at most ANONYMOUS_SHARE of the instance pool, so members and tokens always keep slots for their
   * streams and presence when many networks hold public streams.
   */
  admit(key: string): { release: () => void } | null {
    const anonymous = key.startsWith('ip:')
    const slot = anonymous && this.#anonymous >= anonymousCap(this.options.maxConnections) ? null : this.#streams.admit(key)
    if (!slot) { this.stats.rejected++; return null }
    this.stats.opened++
    if (!anonymous) return slot
    this.#anonymous++
    let done = false
    return { release: () => { if (done) return; done = true; this.#anonymous--; slot.release() } }
  }

  subscribe(s: LiveSubscriber): () => void {
    if (!this.listening(s.datasetId)) this.#rebase(s.datasetId)
    let set = this.#subs.get(s.datasetId)
    if (!set) this.#subs.set(s.datasetId, (set = new Set()))
    set.add(s)
    this.#where.set(s.datasetId, { projectId: s.projectId, dataset: s.dataset })
    const leave = this.#streams.subscribe(s)
    this.#startPoll()
    return () => {
      leave()
      const cur = this.#subs.get(s.datasetId)
      if (!cur) return
      cur.delete(s)
      if (!cur.size) this.#subs.delete(s.datasetId)
      this.#stopPollIfIdle()
    }
  }

  /** Resolve on the next record of a dataset, or after `ms` (MCP wait_for_changes). */
  wait(where: { datasetId: string; projectId: string; dataset: string }, ms: number, signal?: AbortSignal): Promise<void> {
    const datasetId = where.datasetId
    if (!this.listening(datasetId)) this.#rebase(datasetId)
    this.#where.set(datasetId, { projectId: where.projectId, dataset: where.dataset })
    return new Promise((resolve) => {
      const w = { datasetId, wake: () => done() }
      const timer = setTimeout(() => done(), ms)
      const done = () => { clearTimeout(timer); this.#waiters.delete(w); this.#stopPollIfIdle(); signal?.removeEventListener('abort', done); resolve() }
      this.#waiters.add(w)
      signal?.addEventListener('abort', done)
      this.#startPoll()
    })
  }

  connections() { return { ...this.#streams.slots(), anonymous: this.#anonymous, datasets: this.#subs.size } }

  /** End every stream (server shutdown). */
  close(reason = 'shutdown') {
    this.#streams.close(reason)
    this.#subs.clear()
    for (const w of [...this.#waiters]) w.wake()
    if (this.#poll) { clearInterval(this.#poll); this.#poll = null }
  }

  /** First listener of a dataset: the poller takes a fresh baseline instead of comparing with an old one. */
  #rebase(datasetId: string) {
    const r = this.#rings.get(datasetId)
    if (r) { r.gen = undefined; r.contentVersion = undefined }
  }

  #startPoll() {
    if (this.#poll || !this.probe) return
    this.#poll = setInterval(() => this.#check(), this.options.pollMs)
    this.#poll.unref?.()
  }
  #stopPollIfIdle() {
    if (this.#poll && !this.#subs.size && !this.#waiters.size) { clearInterval(this.#poll); this.#poll = null }
  }

  /** Datasets with listeners: publish a coarse record when the store changed without a commit event. */
  #check() {
    const ids = new Set<string>([...this.#subs.keys(), ...[...this.#waiters].map((w) => w.datasetId)])
    for (const id of ids) {
      const ring = this.#ring(id)
      const where = this.#where.get(id)
      if (!where) continue
      let p
      try { p = this.probe?.(where) } catch { p = null }
      if (!p) continue
      const first = ring.gen === undefined
      const changed = p.gen !== ring.gen
      const publicChange = p.contentVersion !== ring.contentVersion
      ring.gen = p.gen
      ring.contentVersion = p.contentVersion
      if (!first && changed) this.publish({ projectId: where.projectId, datasetId: id, dataset: where.dataset, changes: [], coarse: { publicChange } })
    }
  }
}
