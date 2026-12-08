// 0.98: a memo for computed public responses (the sitemap, feeds). The caller names every input of a value in its key
// (`stampKey()`: the content version, the settings stamps, the request), so an entry never needs invalidating: a
// change makes a new key and the old entry ages out. Bounded by entries and by approximate bytes (least recently used
// goes first), single-flight (concurrent misses of one key share one computation), no dependencies.
//
//   const memo = new ComputedCache<Result>({ maxEntries: 64, maxBytes: 64 * MB, sizeOf: (r) => r.bytes })
//   const key = stampKey('sitemap', project.id, ds.id, app.admin.contentVersion(ds.id), routingStamp(settings), …)
//   const result = await memo.get(key, () => computeSitemap(…))
//
// A computation that throws is not kept: every caller waiting for it gets the error, and the next call tries again.
// One memo per App and per use (build it where the routes are registered), so tests and apps in one process never
// share entries.
import { createHash } from 'node:crypto'

export interface ComputedCacheOptions<T> {
  /** At most this many values are kept. */
  maxEntries: number
  /** At most this many bytes (the sum of `sizeOf`) are kept. */
  maxBytes: number
  /** The approximate memory of a value in bytes. */
  sizeOf: (value: T) => number
  /** A value larger than this is returned but not kept (default: half of `maxBytes`). */
  maxEntryBytes?: number
  /** Milliseconds a value is kept at most (default: until it is evicted). For values that depend on the clock. */
  ttlMs?: number
}

export interface ComputedCacheStats {
  entries: number
  bytes: number
  /** Served from a kept value. */
  hits: number
  /** Computed. */
  misses: number
  /** Joined a computation already running for the same key. */
  joins: number
  evictions: number
  /** Computed, but too large to keep. */
  tooLarge: number
}

interface Entry<T> { value: T; bytes: number; expires: number }

/** A key from the inputs of a value: a short hash of their JSON. Order matters; `undefined` reads as `null`. */
export function stampKey(...parts: unknown[]): string {
  return createHash('sha1').update(JSON.stringify(parts, (_k, v) => (v === undefined ? null : v))).digest('base64url')
}

export class ComputedCache<T> {
  readonly options: Required<Omit<ComputedCacheOptions<T>, 'ttlMs'>> & { ttlMs: number | null }
  #entries = new Map<string, Entry<T>>()
  #pending = new Map<string, Promise<T>>()
  #bytes = 0
  #stats = { hits: 0, misses: 0, joins: 0, evictions: 0, tooLarge: 0 }

  constructor(opts: ComputedCacheOptions<T>) {
    this.options = { ...opts, maxEntryBytes: opts.maxEntryBytes ?? opts.maxBytes / 2, ttlMs: opts.ttlMs ?? null }
  }

  /**
   * The value of `key`: a kept one, the computation already running for the key, or a new run of `compute` (kept
   * when it succeeds and fits).
   */
  get(key: string, compute: () => T | Promise<T>): Promise<T> {
    const hit = this.#entries.get(key)
    if (hit && hit.expires > Date.now()) {
      this.#entries.delete(key) // most recently used last
      this.#entries.set(key, hit)
      this.#stats.hits++
      return Promise.resolve(hit.value)
    }
    if (hit) this.#drop(key, hit)
    const running = this.#pending.get(key)
    if (running) { this.#stats.joins++; return running }
    this.#stats.misses++
    // Started in a microtask, so the pending entry is set before `compute` runs (a synchronous throw included).
    const p: Promise<T> = Promise.resolve().then(compute).then((value) => { this.#keep(key, value); return value })
      .finally(() => { if (this.#pending.get(key) === p) this.#pending.delete(key) })
    this.#pending.set(key, p)
    return p
  }

  /** The kept value of `key`, without computing or changing the order. */
  peek(key: string): T | undefined {
    const e = this.#entries.get(key)
    return e && e.expires > Date.now() ? e.value : undefined
  }

  delete(key: string): boolean {
    const e = this.#entries.get(key)
    if (e) this.#drop(key, e)
    return !!e
  }

  clear(): void {
    this.#entries.clear()
    this.#bytes = 0
  }

  stats(): ComputedCacheStats {
    return { entries: this.#entries.size, bytes: this.#bytes, ...this.#stats }
  }

  #keep(key: string, value: T) {
    const bytes = Math.max(0, Math.ceil(this.options.sizeOf(value)))
    if (bytes > this.options.maxEntryBytes || bytes > this.options.maxBytes) { this.#stats.tooLarge++; return }
    const old = this.#entries.get(key)
    if (old) this.#drop(key, old)
    this.#entries.set(key, { value, bytes, expires: this.options.ttlMs === null ? Infinity : Date.now() + this.options.ttlMs })
    this.#bytes += bytes
    for (const [k, e] of this.#entries) {
      if (this.#entries.size <= this.options.maxEntries && this.#bytes <= this.options.maxBytes) break
      this.#drop(k, e)
      this.#stats.evictions++
    }
  }

  #drop(key: string, e: Entry<T>) {
    this.#entries.delete(key)
    this.#bytes -= e.bytes
  }
}
