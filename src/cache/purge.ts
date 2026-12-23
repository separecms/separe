// TES-197: optional CDN purge on publish. After a commit that changes public content, the tags of the affected
// responses are purged at the project's CDN (settings.cache.purge): a generic webhook, Cloudflare or Fastly.
// Purges are batched per dataset for a short moment, sent in the background and retried; they never block or fail
// a write. The in-process query cache does not need this (it follows the dataset generation).
import type { PurgeSettings } from './settings.ts'
import { resolveSecret } from './settings.ts'
import { datasetTag, docTag, typeTag, untypedTag, inProject } from './tags.ts'
import { outboundRequest } from '../lib/outbound.ts'
import { sleep } from '../lib/sleep.ts'

interface PurgeStats { sent: number; failed: number; lastAt: string | null; lastStatus: number | null; lastError: string | null; lastTags: string[] }

interface Pending { projectId: string; dataset: string; settings: PurgeSettings; tags: Set<string>; docs: Map<string, string>; timer: ReturnType<typeof setTimeout> }

export class CdnPurger {
  /** Debounce window (ms) that collects the commits of a burst into one purge. */
  delayMs = 250
  /** How long after a file turned private the second purge goes out (purgeAndAgain). */
  againMs = 10_000
  retries = [1000, 4000, 10000]
  /** Sends one request. WS-S: through outboundRequest() (private-address guard on connect, time and size limits). */
  send: (url: string, init: { method: string; headers: Record<string, string>; body: string }) => Promise<{ status: number; text: string }>
  constructor(opts: { allowPrivate?: boolean } = {}) {
    this.send = async (url, init) => {
      const r = await outboundRequest(url, { ...init, timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate: !!opts.allowPrivate })
      return { status: r.status, text: r.body.toString('utf8') }
    }
  }
  #pending = new Map<string, Pending>()
  #stats = new Map<string, PurgeStats>()
  #inflight = new Set<Promise<void>>()

  /** Tags to purge for these changed documents; all of them in the project's namespace (`separe:<projectId>:…`, R-07). */
  static tagsFor(settings: PurgeSettings, projectId: string, dataset: string, docs: { _id: string; _type: string }[]): string[] {
    if ((settings.scope ?? 'dataset') === 'dataset') return [datasetTag(projectId, dataset)]
    const tags = new Set<string>([untypedTag(projectId)])
    for (const d of docs) { tags.add(typeTag(projectId, d._type)); tags.add(docTag(projectId, d._id)) }
    return [...tags]
  }

  schedule(projectId: string, dataset: string, settings: PurgeSettings, docs: { _id: string; _type: string }[]) {
    const key = `${projectId}\0${dataset}`
    let p = this.#pending.get(key)
    if (!p) {
      p = { projectId, dataset, settings, tags: new Set(), docs: new Map(), timer: setTimeout(() => this.#flush(key), this.delayMs) }
      p.timer.unref?.()
      this.#pending.set(key, p)
    }
    p.settings = settings
    for (const t of CdnPurger.tagsFor(settings, projectId, dataset, docs)) p.tags.add(t)
    for (const d of docs) p.docs.set(d._id, d._type)
  }

  /**
   * Purge now (manual invalidation): resolves when the request finished (or failed). Tags outside the project's
   * namespace are dropped (R-07: a project never purges another project's answers on a shared CDN zone).
   */
  async purgeNow(projectId: string, dataset: string, settings: PurgeSettings, tags?: string[]): Promise<PurgeStats> {
    const own = (tags ?? [datasetTag(projectId, dataset)]).filter((t) => inProject(projectId, t))
    if (own.length) await this.#send(projectId, dataset, settings, own, [], 0)
    return this.stats(projectId)
  }

  /**
   * TES-982: purge now and once more a moment later. An answer that was on its way when a file turned private can reach
   * the CDN after the first purge, which would then keep it.
   */
  purgeAndAgain(projectId: string, dataset: string, settings: PurgeSettings, tags: string[]): void {
    void this.purgeNow(projectId, dataset, settings, tags)
    setTimeout(() => void this.purgeNow(projectId, dataset, settings, tags), this.againMs).unref()
  }

  #flush(key: string) {
    const p = this.#pending.get(key)
    if (!p) return
    this.#pending.delete(key)
    const run = this.#send(p.projectId, p.dataset, p.settings, [...p.tags], [...p.docs].map(([_id, _type]) => ({ _id, _type })), 0)
    this.#inflight.add(run)
    void run.finally(() => this.#inflight.delete(run))
  }

  /** Tests: send everything pending and wait for in-flight requests. */
  async drain() {
    for (const k of [...this.#pending.keys()]) { clearTimeout(this.#pending.get(k)!.timer); this.#flush(k) }
    while (this.#inflight.size) await Promise.allSettled([...this.#inflight])
  }

  stats(projectId: string): PurgeStats {
    return { ...(this.#stats.get(projectId) ?? { sent: 0, failed: 0, lastAt: null, lastStatus: null, lastError: null, lastTags: [] }) }
  }

  totals() {
    let sent = 0, failed = 0
    for (const s of this.#stats.values()) { sent += s.sent; failed += s.failed }
    return { sent, failed, pending: this.#pending.size }
  }

  async #send(projectId: string, dataset: string, s: PurgeSettings, tags: string[], docs: { _id: string; _type: string }[], attempt: number): Promise<void> {
    const st = this.#stats.get(projectId) ?? { sent: 0, failed: 0, lastAt: null, lastStatus: null, lastError: null, lastTags: [] }
    this.#stats.set(projectId, st)
    st.lastAt = new Date().toISOString()
    st.lastTags = tags.slice(0, 20)
    try {
      for (const req of requestsFor(s, projectId, dataset, tags, docs)) {
        const res = await this.send(req.url, { method: 'POST', headers: req.headers, body: req.body })
        st.lastStatus = res.status
        if (res.status < 200 || res.status >= 300) throw new Error(`HTTP ${res.status}: ${res.text.slice(0, 200)}`)
      }
      st.sent++
      st.lastError = null
    } catch (e) {
      st.lastError = (e as Error).message
      const wait = this.retries[attempt]
      if (wait === undefined) { st.failed++; console.error(`[separe] CDN purge failed for ${projectId}/${dataset}: ${st.lastError}`); return }
      await sleep(wait, { unref: true })
      return this.#send(projectId, dataset, s, tags, docs, attempt + 1)
    }
  }
}

interface PurgeRequest { url: string; headers: Record<string, string>; body: string }

/** The HTTP requests a purge turns into (exported for tests and docs). */
export function requestsFor(s: PurgeSettings, projectId: string, dataset: string, tags: string[], docs: { _id: string; _type: string }[]): PurgeRequest[] {
  const token = resolveSecret(s.apiToken)
  if (s.provider === 'cloudflare') {
    if (!token) throw new Error(`purge token ${s.apiToken} is not set in the environment`)
    const out: PurgeRequest[] = []
    for (let i = 0; i < tags.length; i += 30) {
      out.push({ url: `https://api.cloudflare.com/client/v4/zones/${encodeURIComponent(s.zoneId!)}/purge_cache`,
        headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify({ tags: tags.slice(i, i + 30) }) })
    }
    return out
  }
  if (s.provider === 'fastly') {
    if (!token) throw new Error(`purge token ${s.apiToken} is not set in the environment`)
    const out: PurgeRequest[] = []
    for (let i = 0; i < tags.length; i += 256) {
      out.push({ url: `https://api.fastly.com/service/${encodeURIComponent(s.serviceId!)}/purge`,
        headers: { 'fastly-key': token, 'surrogate-key': tags.slice(i, i + 256).join(' '), accept: 'application/json' }, body: '' })
    }
    return out
  }
  const headers: Record<string, string> = { 'content-type': 'application/json', 'user-agent': 'Separe-Purge/1' }
  for (const [k, v] of Object.entries(s.headers ?? {})) { const r = resolveSecret(v); if (r !== undefined) headers[k.toLowerCase()] = r }
  if (token) headers.authorization ??= `Bearer ${token}`
  return [{ url: s.url!, headers, body: JSON.stringify({ event: 'purge', projectId, dataset, tags, surrogateKeys: tags, documents: docs, at: new Date().toISOString() }) }]
}
