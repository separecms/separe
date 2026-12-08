// 0.18 (TES-323): `ctx.cache`, a small in-memory cache per plugin and project (computed llms.txt, audits, provider
// lookups). Entries expire after their TTL and, unless set with `keepOnPublish`, when anything is published in the
// project, so cached answers never outlive the content they were computed from. Tags (`doc:<id>`, `type:<type>`, or
// the plugin's own) invalidate a subset. It lives in the server process: a restart empties it, which is fine for a cache.

export interface CacheSetOptions {
  /** Seconds until the entry expires (default 300, at most 86 400). */
  ttl?: number
  /** Labels for invalidate({ tag }); `doc:<id>` and `type:<type>` entries are also dropped when that document or type is published. */
  tags?: string[]
  /** Keep the entry when content is published (only the TTL and explicit invalidation remove it). */
  keepOnPublish?: boolean
}

interface Entry { value: string; expires: number; tags: string[]; keep: boolean; size: number }

const DEFAULT_TTL = 300
const MAX_TTL = 86_400
const MAX_VALUE_BYTES = 256 * 1024
const MAX_ENTRIES = 500
const MAX_BYTES = 8 * 1024 * 1024

export class PluginCache {
  #buckets = new Map<string, Map<string, Entry>>()
  #bytes = new Map<string, number>()
  now = () => Date.now()

  #bucket(projectId: string, plugin: string, create: boolean) {
    const k = `${projectId}\u0000${plugin}`
    let b = this.#buckets.get(k)
    if (!b && create) this.#buckets.set(k, (b = new Map()))
    return { b, k }
  }

  get(projectId: string, plugin: string, key: string): unknown {
    const { b, k } = this.#bucket(projectId, plugin, false)
    const e = b?.get(key)
    if (!e) return undefined
    if (e.expires <= this.now()) { this.#drop(k, b!, key); return undefined }
    b!.delete(key); b!.set(key, e) // LRU: most recently used last
    return JSON.parse(e.value)
  }

  set(projectId: string, plugin: string, key: string, value: unknown, opts: CacheSetOptions = {}) {
    if (typeof key !== 'string' || !key || key.length > 200) throw new TypeError('ctx.cache keys must be 1-200 characters')
    if (value === undefined) { this.delete(projectId, plugin, key); return }
    const json = JSON.stringify(value)
    const size = Buffer.byteLength(json)
    if (size > MAX_VALUE_BYTES) throw new RangeError(`ctx.cache values are limited to ${MAX_VALUE_BYTES / 1024} KB`)
    const ttl = typeof opts.ttl === 'number' && opts.ttl > 0 ? Math.min(opts.ttl, MAX_TTL) : DEFAULT_TTL
    const tags = Array.isArray(opts.tags) ? opts.tags.filter((t) => typeof t === 'string' && t).slice(0, 50) : []
    const { b, k } = this.#bucket(projectId, plugin, true)
    if (b!.has(key)) this.#drop(k, b!, key)
    b!.set(key, { value: json, expires: this.now() + ttl * 1000, tags, keep: opts.keepOnPublish === true, size })
    this.#bytes.set(k, (this.#bytes.get(k) ?? 0) + size)
    // Evict the least recently used entries beyond the per-plugin budget.
    while (b!.size > MAX_ENTRIES || (this.#bytes.get(k) ?? 0) > MAX_BYTES) this.#drop(k, b!, b!.keys().next().value as string)
  }

  delete(projectId: string, plugin: string, key: string) {
    const { b, k } = this.#bucket(projectId, plugin, false)
    if (b?.has(key)) this.#drop(k, b, key)
  }

  /** Drop entries of one plugin: all of them, or those with `tag`. Returns how many. */
  invalidate(projectId: string, plugin: string, opts: { tag?: string } = {}): number {
    const { b, k } = this.#bucket(projectId, plugin, false)
    if (!b) return 0
    let n = 0
    for (const [key, e] of [...b]) if (!opts.tag || e.tags.includes(opts.tag)) { this.#drop(k, b, key); n++ }
    return n
  }

  /**
   * Content was published in a project: drop every entry not marked keepOnPublish. Entries marked keepOnPublish but
   * tagged with a published document (`doc:<id>`) or type (`type:<type>`) are dropped too.
   */
  published(projectId: string, docs: { _id: string; _type: string }[]) {
    const tags = new Set(docs.flatMap((d) => [`doc:${d._id}`, `type:${d._type}`]))
    for (const [k, b] of this.#buckets) {
      if (!k.startsWith(`${projectId}\u0000`)) continue
      for (const [key, e] of [...b]) if (!e.keep || e.tags.some((t) => tags.has(t))) this.#drop(k, b, key)
    }
  }

  /** Every entry of a plugin, in every project (the plugin was reconfigured or turned off). */
  clearPlugin(plugin: string, projectId?: string) {
    for (const [k, b] of this.#buckets) {
      const [pid, name] = k.split('\u0000')
      if (name === plugin && (!projectId || pid === projectId)) { b.clear(); this.#bytes.delete(k); this.#buckets.delete(k) }
    }
  }

  stats(projectId: string, plugin: string) {
    const { b, k } = this.#bucket(projectId, plugin, false)
    return { entries: b?.size ?? 0, bytes: this.#bytes.get(k) ?? 0 }
  }

  #drop(k: string, b: Map<string, Entry>, key: string) {
    const e = b.get(key)
    if (!e) return
    b.delete(key)
    this.#bytes.set(k, Math.max(0, (this.#bytes.get(k) ?? 0) - e.size))
  }
}
