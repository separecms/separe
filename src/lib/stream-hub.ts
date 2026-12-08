// TES-517 (B6): the one in-memory hub behind every live stream (content changes, analytics, activity). It keeps the
// open subscribers, the connection caps (per reader and in all) and one heartbeat timer that runs only while someone
// is subscribed. What a subscriber is told is the owner's business: a hub subclass (or owner) publishes to
// `subscribers()` however it likes.

export interface HubSubscriber {
  /** Called on every heartbeat: re-check the reader and send a ping (src/server/sse.ts builds it). */
  beat?(): void
  /** End the stream: the hub is closing (server shutdown). */
  close(reason: string): void
}

export interface StreamHubOptions {
  /** Open streams per reader key. */
  maxPerKey: () => number
  /** Open streams in all (default: no cap). */
  maxTotal?: () => number
  /** Heartbeat period; read when the timer starts, and again when a subscriber joins (tests shorten it). */
  heartbeatMs: () => number
  /** The first subscriber joined / the last one left (timers that only run while someone watches). */
  onFirst?: () => void
  onIdle?: () => void
}

export class StreamHub<S extends HubSubscriber = HubSubscriber> {
  #subs = new Set<S>()
  #perKey = new Map<string, number>()
  #total = 0
  #beat: NodeJS.Timeout | null = null
  #beatMs = 0
  #o: StreamHubOptions

  constructor(o: StreamHubOptions) { this.#o = o }

  /** Open subscriptions. */
  get size(): number { return this.#subs.size }
  subscribers(): S[] { return [...this.#subs] }
  /** Reserved slots (streams and long polls) and the readers holding them. */
  slots() { return { open: this.#total, clients: this.#perKey.size } }

  /** Reserve a connection slot for a reader; null when a cap is reached. `release` is safe to call twice. */
  admit(key: string): { release(): void } | null {
    const n = this.#perKey.get(key) ?? 0
    if (n >= this.#o.maxPerKey() || this.#total >= (this.#o.maxTotal?.() ?? Infinity)) return null
    this.#perKey.set(key, n + 1)
    this.#total++
    let done = false
    return {
      release: () => {
        if (done) return
        done = true
        this.#total--
        const left = (this.#perKey.get(key) ?? 1) - 1
        if (left > 0) this.#perKey.set(key, left)
        else this.#perKey.delete(key)
      },
    }
  }

  subscribe(s: S): () => void {
    const first = !this.#subs.size
    this.#subs.add(s)
    if (first) this.#o.onFirst?.()
    this.#startBeat()
    return () => {
      if (!this.#subs.delete(s)) return
      if (!this.#subs.size) { this.#stopBeat(); this.#o.onIdle?.() }
    }
  }

  /** One heartbeat now (the timer calls it; tests too). A subscriber that throws never affects the others. */
  heartbeat() {
    for (const s of [...this.#subs]) { try { s.beat?.() } catch { /* its own stream ends on the next write */ } }
  }

  /** End every stream (server shutdown). */
  close(reason = 'shutdown') {
    for (const s of [...this.#subs]) { try { s.close(reason) } catch { /* ignore */ } }
    const had = this.#subs.size > 0
    this.#subs.clear()
    this.#stopBeat()
    if (had) this.#o.onIdle?.()
  }

  #startBeat() {
    const ms = this.#o.heartbeatMs()
    if (this.#beat && this.#beatMs === ms) return
    this.#stopBeat()
    this.#beatMs = ms
    this.#beat = setInterval(() => this.heartbeat(), ms)
    this.#beat.unref()
  }
  #stopBeat() { if (this.#beat) { clearInterval(this.#beat); this.#beat = null } }
}
