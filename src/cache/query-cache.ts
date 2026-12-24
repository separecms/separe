// TES-195: in-process query result cache. A bounded LRU (entries and bytes) of serialized query results.
//
// Keys start with the id of the DatasetView the query ran on. Views are replaced whenever the dataset changes (the
// store generation bumps on every commit and every bulk change) and they are already specific to the
// perspective and the principal's read scope (full, public, or a custom role's type scope; see
// ContentService.viewFor). So an entry can only ever be served to a principal that would evaluate the query on the
// very same data, and it can never outlive a content change. Entries of an older generation are dropped eagerly the
// first time the dataset is seen at a newer one. A TTL bounds everything else (time-dependent queries get a short one).
//
// TES-601 (review): results stored for anonymous callers (and principals that read through the public view) live in
// their own segment, with its own LRU and at most a quarter of the entries and bytes. They only ever push out each
// other, never a result stored for a token or a session, and nothing moves between the segments: unique anonymous
// queries (cheap to send, never asked again) can only churn that quarter. An anonymous result over an eighth of the
// segment's bytes is not stored. Results for tokens and sessions keep the whole cache as before (LRU over every entry,
// so they can push anonymous results out); an anonymous result that finds no room in its own segment is not stored.
import { createHash } from 'node:crypto'
import { env, processEnvironment, type Environment } from '../config.ts'

export interface QueryCacheOptions {
  enabled: boolean
  maxEntries: number
  maxBytes: number
  /** Default time to live (ms). */
  ttlMs: number
  /** TTL for queries whose result depends on the clock (now(), separe::visible without a date). */
  timeTtlMs: number
  /** Results larger than this are not cached. */
  maxEntryBytes: number
}

/**
 * Instance defaults. SEPARE_QUERY_CACHE_MAX_MB is the memory the cache may use; 0 turns it off for every project. A
 * project turns its own cache off or shortens the lifetime in `settings.cache` (query, ttl).
 */
export function queryCacheOptionsFromEnv(e: Environment = processEnvironment()): QueryCacheOptions {
  const maxBytes = Math.max(0, env.num('SEPARE_QUERY_CACHE_MAX_MB', e)) * 1024 * 1024
  return {
    enabled: maxBytes > 0,
    maxEntries: 2000,
    maxBytes,
    ttlMs: 300_000,
    timeTtlMs: 1000,
    maxEntryBytes: maxBytes / 4,
  }
}

/** What a cache hit (or a fresh evaluation) gives the HTTP layer. */
export interface QueryPayload {
  /** JSON of the result. */
  resultJson: string
  /** JSON of the cache tags. */
  tagsJson: string
  cacheTags: string[]
  /** Strong validator: hash of query, result and cache tags (stable across restarts and generations). */
  etag: string
  /** Evaluation time of the computation that produced this payload. */
  ms: number
  /** Characters the caller keeps with the payload (the response of a GraphQL operation), counted as part of the entry. */
  kept?: number
}

type Segment = 'anonymous' | 'trusted'
interface Entry extends QueryPayload { project: string; dataset: string; expires: number; bytes: number; segment: Segment }

interface QueryCacheStats {
  hits: number; misses: number; bypasses: number; stores: number; evictions: number; expirations: number; invalidations: number; tooLarge: number
}
const zero = (): QueryCacheStats => ({ hits: 0, misses: 0, bypasses: 0, stores: 0, evictions: 0, expirations: 0, invalidations: 0, tooLarge: 0 })

export function etagOf(query: string, resultJson: string, tagsJson: string): string {
  return `"${createHash('sha256').update(query).update('\0').update(resultJson).update('\0').update(tagsJson).digest('base64url').slice(0, 27)}"`
}

/** One segment: its keys in LRU order (oldest first) and its bytes. */
interface Part { keys: Set<string>; bytes: number }

export class QueryCache {
  options: QueryCacheOptions
  #map = new Map<string, Entry>()
  #parts: Record<Segment, Part> = { anonymous: { keys: new Set(), bytes: 0 }, trusted: { keys: new Set(), bytes: 0 } }
  #datasets = new Map<string, { gen: number; keys: Set<string> }>()
  #bytes = 0
  #stats = zero()
  #projects = new Map<string, QueryCacheStats>()
  /** Injected clock (tests). */
  now: () => number = () => Date.now()

  constructor(options: Partial<QueryCacheOptions> = {}) {
    this.options = { ...queryCacheOptionsFromEnv(), ...options }
  }

  /** TES-601: what a segment may hold: a quarter of the cache for anonymous results, the whole cache for the others. */
  limits(segment: Segment): { entries: number; bytes: number; entryBytes: number } {
    const o = this.options
    if (segment === 'trusted') return { entries: o.maxEntries, bytes: o.maxBytes, entryBytes: o.maxEntryBytes }
    const bytes = Math.floor(o.maxBytes / 4)
    return { entries: Math.max(1, Math.floor(o.maxEntries / 4)), bytes, entryBytes: Math.min(o.maxEntryBytes, Math.floor(bytes / 8)) }
  }

  #count(project: string, k: keyof QueryCacheStats, n = 1) {
    this.#stats[k] += n
    let p = this.#projects.get(project)
    if (!p) this.#projects.set(project, (p = zero()))
    p[k] += n
  }

  /** Drop entries of older generations the first time a dataset is seen at a new one. */
  #sync(project: string, dataset: string, gen: number) {
    const d = this.#datasets.get(dataset)
    if (!d) { this.#datasets.set(dataset, { gen, keys: new Set() }); return }
    if (d.gen === gen) return
    if (d.keys.size) {
      this.#count(project, 'invalidations', d.keys.size)
      for (const k of d.keys) this.#drop(k)
    }
    d.gen = gen
    d.keys = new Set()
  }

  #drop(key: string) {
    const e = this.#map.get(key)
    if (!e) return
    this.#map.delete(key)
    const part = this.#parts[e.segment]
    part.keys.delete(key)
    part.bytes -= e.bytes
    this.#bytes -= e.bytes
    this.#datasets.get(e.dataset)?.keys.delete(key)
  }

  get(key: string, project: string, dataset: string, gen: number): QueryPayload | undefined {
    this.#sync(project, dataset, gen)
    const e = this.#map.get(key)
    if (!e) { this.#count(project, 'misses'); return undefined }
    if (e.expires <= this.now()) { this.#drop(key); this.#count(project, 'expirations'); this.#count(project, 'misses'); return undefined }
    // LRU: move to the end, in the whole cache and in its segment.
    this.#map.delete(key)
    this.#map.set(key, e)
    const keys = this.#parts[e.segment].keys
    keys.delete(key)
    keys.add(key)
    this.#count(project, 'hits')
    return e
  }

  /** Count a lookup that was not cacheable (cache off for the project, error, …). */
  bypass(project: string) { this.#count(project, 'bypasses') }

  /** Store a payload: the same object that a later hit returns, so a caller can keep something with it. `anonymous` (TES-601): stored for an anonymous caller, in the anonymous segment. */
  set(key: string, project: string, dataset: string, gen: number, payload: QueryPayload, ttlMs: number, anonymous = false): boolean {
    const o = this.options
    const segment: Segment = anonymous ? 'anonymous' : 'trusted'
    const limit = this.limits(segment)
    const bytes = 2 * (key.length + payload.resultJson.length + payload.tagsJson.length + (payload.kept ?? 0)) + 200
    if (bytes > limit.entryBytes || bytes > limit.bytes || o.maxEntries === 0 || ttlMs <= 0) { this.#count(project, 'tooLarge'); return false }
    this.#sync(project, dataset, gen)
    this.#drop(key)
    const part = this.#parts[segment]
    this.#map.set(key, Object.assign(payload, { project, dataset, expires: this.now() + ttlMs, bytes, segment }))
    part.keys.add(key)
    part.bytes += bytes
    this.#datasets.get(dataset)!.keys.add(key)
    this.#bytes += bytes
    this.#count(project, 'stores')
    // An anonymous result pushes out the oldest anonymous ones (itself last), never another; any other result pushes
    // out the oldest of all.
    const over = () => this.#map.size > o.maxEntries || this.#bytes > o.maxBytes
    while (anonymous ? part.keys.size > 0 && (part.keys.size > limit.entries || part.bytes > limit.bytes || over()) : over()) {
      const oldest = (anonymous ? part.keys.values() : this.#map.keys()).next().value as string
      const victim = this.#map.get(oldest)!
      this.#drop(oldest)
      this.#count(victim.project, 'evictions')
    }
    return this.#map.has(key)
  }

  /** Drop every entry of a project (or one dataset id of it). Returns how many were dropped. */
  invalidate(project: string, dataset?: string): number {
    let n = 0
    for (const [k, e] of this.#map) if (e.project === project && (!dataset || e.dataset === dataset)) { this.#drop(k); n++ }
    if (n) this.#count(project, 'invalidations', n)
    return n
  }

  clear() {
    this.#map.clear(); this.#datasets.clear(); this.#bytes = 0
    for (const p of Object.values(this.#parts)) { p.keys.clear(); p.bytes = 0 }
  }

  /** Totals, or one project's counters plus its share of entries and bytes; `anonymous`: the anonymous segment's part. */
  stats(project?: string) {
    if (!project) {
      const a = this.#parts.anonymous
      return { ...this.#stats, entries: this.#map.size, bytes: this.#bytes, anonymous: { entries: a.keys.size, bytes: a.bytes }, hitRatio: ratio(this.#stats) }
    }
    let entries = 0, bytes = 0, anonEntries = 0, anonBytes = 0
    for (const e of this.#map.values()) if (e.project === project) { entries++; bytes += e.bytes; if (e.segment === 'anonymous') { anonEntries++; anonBytes += e.bytes } }
    const s = this.#projects.get(project) ?? zero()
    return { ...s, entries, bytes, anonymous: { entries: anonEntries, bytes: anonBytes }, hitRatio: ratio(s) }
  }
}

const ratio = (s: QueryCacheStats) => (s.hits + s.misses ? Math.round((s.hits / (s.hits + s.misses)) * 1000) / 1000 : null)
