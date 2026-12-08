// TES-295: live content and a tag-based query cache, without React or Next.
import type { SepareClient, LiveChangeEvent, QueryParams, QueryOptions, TypedQuery, SepareQueries } from './index.js'

export interface StartLiveOptions {
  client: SepareClient
  /** Also report draft changes (needs `token` with content:read). */
  includeDrafts?: boolean
  token?: string
  /** Replaces the `separe:<projectId>` part of the tags (default: tags as Separe sends them, `separe:<projectId>:…` for the client's project). */
  tagPrefix?: string
  /**
   * Called with the tags of each burst of changes, e.g. `(tags) => cache.invalidate(tags)`. TES-283: `proof.events` are
   * the signed events behind the tags; pass them on when the tags travel to a public endpoint (`revalidateSepareTags`).
   */
  revalidate?: (tags: string[], proof: { events: LiveEventProof[] }) => unknown
  /** Called after `revalidate`, e.g. to reload the page. */
  refresh?: () => void
  onChange?: (event: LiveChangeEvent) => void
  onError?: (error: unknown) => void
  /** Merge changes arriving within this many ms (default 150). */
  debounceMs?: number
  /** Request tag for analytics (default `live`). */
  tag?: string
}

/** Listen to the live content API: `revalidate(tags)` then `refresh()` per burst of changes. Returns `stop()`. */
export declare function startLive(options: StartLiveOptions): () => void

/** TES-283: the signed fields of a live event (`sig` is set when the project has a preview secret). */
export type LiveEventProof =
  | { type: 'change'; id: string; at: string; scope?: 'dataset'; tags: string[]; sig: string }
  | { type: 'restart'; lastEventId: string; at: string; tags: string[]; sig: string }
/** TES-283: the proof fields of a signed change or restart event. */
export declare function proofOf(event: { type: 'change' | 'restart'; sig?: string; [k: string]: unknown }): LiveEventProof

/**
 * Cache tags for a live event (`separe:<projectId>:type:<type>`, `…:doc:<id>`, `…:untyped`, `…:routes`; the dataset tag
 * is left out). A dataset-wide change or a `restart` gives the root tag `separe:<projectId>` (everything). With
 * `tagPrefix`, the `separe:<projectId>` part is replaced by it.
 */
export declare function liveTagsFor(event: LiveChangeEvent | { type: string; [key: string]: unknown }, tagPrefix?: string): string[]

export interface QueryCacheOptions {
  /** Maximum number of cached queries (least recently used are dropped first). Default 500. */
  max?: number
  /** Optional lifetime in seconds. Default: none (entries live until invalidated). */
  maxAge?: number
  /**
   * Replaces the `separe:<projectId>` part of the query API's `cacheTags`, and is then the tag that drops everything.
   * Default: none (tags as Separe sends them; any root tag `separe:<projectId>` drops everything).
   */
  tagPrefix?: string
}

export interface QueryCache {
  /** The cached result of `key`, or the result of `load()` stored under the tags it returns. */
  get<T>(key: string, load: () => Promise<{ result: T; tags: string[] }>): Promise<T>
  /**
   * `client.fetch(query, params, options)` through the cache, tagged with the response's `cacheTags` plus
   * `options.tags`. Meant for published reads: never pass a token here, and do not cache draft reads.
   */
  fetch<Q extends TypedQuery>(client: SepareClient, query: Q, params?: QueryParams, options?: Omit<QueryOptions, 'filterResponse'> & { tags?: string[] }): Promise<SepareQueries[Q]>
  fetch<R = any>(client: SepareClient, query: string, params?: QueryParams, options?: Omit<QueryOptions, 'filterResponse'> & { tags?: string[] }): Promise<R>
  /** Drop every entry that carries one of `tags` (a root tag `separe:<projectId>`, or `tagPrefix`, drops everything) and queries still in flight. Returns how many. */
  invalidate(tags: string[] | string): number
  /** Drop everything. Returns how many. */
  clear(): number
  readonly size: number
}

export declare function createQueryCache(options?: QueryCacheOptions): QueryCache
