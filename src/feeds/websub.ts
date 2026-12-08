// 0.99 (TES-557): WebSub (W3C Recommendation, https://www.w3.org/TR/websub/) for the feeds module. With a hub URL in
// the feed settings, every feed carries rel="hub" (JSON Feed: `hubs`), and each publish, unpublish or delete of a
// document in a feed tells the hub: `POST <hub>` with `hub.mode=publish&hub.url=<feed URL>`, one request per affected
// feed and format (the feed's self URL is the WebSub topic). The pings are collected per project for a moment
// (debounced), sent in the background through the outbound address check (src/lib/outbound.ts) and never block or fail
// a write. A failure is recorded in the activity log (`feeds.websub_failed`) and in the stats Settings › Feeds shows.
import type { App } from '../server/context.ts'
import { outboundRequest, allowPrivateNetwork } from '../lib/outbound.ts'
import { moduleEnabled } from '../modules.ts'
import { feedSettingsOf, type FeedFormat } from './config.ts'
import { feeds } from './service.ts'
import { customTopics } from './custom.ts'

export interface WebSubStats { sent: number; failed: number; lastAt: string | null; lastStatus: number | null; lastError: string | null; lastTopics: string[] }

interface Pending { hub: string; topics: Set<string>; timer: ReturnType<typeof setTimeout> }

/** At most this many topics per burst (a bulk publish of a large site pings every feed once, up to this). */
const MAX_TOPICS = 200

export class WebSubPinger {
  /** Debounce window (ms) that collects a burst of publishes into one round of pings. */
  delayMs = 2000
  app: App
  send: (hub: string, topic: string) => Promise<{ status: number }>
  #pending = new Map<string, Pending>()
  #stats = new Map<string, WebSubStats>()
  #inflight = new Set<Promise<void>>()

  constructor(app: App) {
    this.app = app
    const allowPrivate = allowPrivateNetwork(app.config.publicUrl) // the policy of webhooks and the CDN purge
    this.send = async (hub, topic) => {
      const r = await outboundRequest(hub, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', 'user-agent': 'Separe-WebSub' },
        body: new URLSearchParams({ 'hub.mode': 'publish', 'hub.url': topic }).toString(), timeoutMs: 10_000, maxBytes: 64 * 1024, allowPrivate })
      return { status: r.status }
    }
  }

  schedule(projectId: string, hub: string, topics: string[]) {
    if (!topics.length) return
    let p = this.#pending.get(projectId)
    if (p && p.hub !== hub) { clearTimeout(p.timer); this.#flush(projectId) ; p = undefined }
    if (!p) {
      p = { hub, topics: new Set(), timer: setTimeout(() => this.#flush(projectId), this.delayMs) }
      p.timer.unref?.()
      this.#pending.set(projectId, p)
    }
    for (const t of topics) if (p.topics.size < MAX_TOPICS) p.topics.add(t)
  }

  #flush(projectId: string) {
    const p = this.#pending.get(projectId)
    if (!p) return
    this.#pending.delete(projectId)
    if (!moduleEnabled(this.app, 'feeds', projectId)) return // turned off meanwhile: no pings
    const run = this.#sendAll(projectId, p.hub, [...p.topics])
    this.#inflight.add(run)
    void run.finally(() => this.#inflight.delete(run))
  }

  async #sendAll(projectId: string, hub: string, topics: string[]) {
    const s = this.#statsOf(projectId)
    let failure: { status: number | null; error: string } | null = null
    for (const topic of topics) {
      try {
        const r = await this.send(hub, topic)
        s.lastStatus = r.status
        if (r.status >= 200 && r.status < 300) { s.sent++; continue }
        s.failed++
        failure ??= { status: r.status, error: `The hub answered ${r.status}` }
      } catch (e) {
        s.failed++
        s.lastStatus = null
        failure ??= { status: null, error: (e as Error).message?.slice(0, 300) || 'Request failed' }
      }
    }
    s.lastAt = new Date().toISOString()
    s.lastTopics = topics.slice(0, 20)
    s.lastError = failure?.error ?? null
    if (failure) {
      try {
        this.app.activity.record({ action: 'feeds.websub_failed', projectId, actor: { kind: 'system', id: null, label: 'WebSub' }, target: { type: 'project', id: projectId },
          outcome: 'failed', details: { hub, status: failure.status, error: failure.error, topics: topics.length } })
      } catch (e) { console.error('[separe] websub: could not record the failure', e) }
    }
  }

  #statsOf(projectId: string): WebSubStats {
    let s = this.#stats.get(projectId)
    if (!s) this.#stats.set(projectId, (s = { sent: 0, failed: 0, lastAt: null, lastStatus: null, lastError: null, lastTopics: [] }))
    return s
  }

  stats(projectId: string): WebSubStats { return { ...this.#statsOf(projectId) } }

  /** Tests: send everything pending now and wait for the requests. */
  async drain() {
    for (const [k, p] of [...this.#pending]) { clearTimeout(p.timer); this.#flush(k) }
    while (this.#inflight.size) await Promise.allSettled([...this.#inflight])
  }
}

const pingers = new WeakMap<App, WebSubPinger>()
/** The app's WebSub pinger (created on first use). */
export function websub(app: App): WebSubPinger {
  let p = pingers.get(app)
  if (!p) pingers.set(app, (p = new WebSubPinger(app)))
  return p
}

const FORMATS: FeedFormat[] = ['rss', 'atom', 'json']

/**
 * After every commit that publishes, unpublishes or deletes documents of a public dataset: the topics (feed self URLs)
 * of the feeds that list them, before and after the change, pinged at the project's hub. Nothing runs while the module
 * is off or no hub is set.
 */
export function installFeedHooks(app: App) {
  app.content.listen({ name: 'feeds-websub', drafts: false, inTransaction: false, run: (ctx, _write, events) => {
    if (!events.length || ctx.ds.visibility !== 'public') return
    const hub = feedSettingsOf(ctx.project.settings).hub
    if (!hub || !moduleEnabled(app, 'feeds', ctx.project.id)) return
    const docs = events.flatMap((e) => [e.doc, e.before].filter((d): d is NonNullable<typeof d> => !!d))
    const { project, ds } = ctx
    // After the commit: the route index and the catalog see the new state (the change's own URL included).
    setImmediate(() => {
      void (async () => {
        const topics = new Set<string>()
        const svc = feeds(app)
        for (const site of (project.settings.sites?.length ? project.settings.sites.map((s) => s.id) : [''])) {
          const { catalog, index } = await svc.catalog({ project: app.project(project.id), ds, site })
          const formats = FORMATS.filter((f) => catalog.config.formats.includes(f))
          for (const d of docs) for (const f of svc.affected(catalog, index, d as never, app.schemas.get(project.id))) for (const fmt of formats) topics.add(catalog.selfUrl(f, fmt))
          for (const t of await customTopics(app, { project: app.project(project.id), ds, site }, docs)) topics.add(t) // 0.100 (TES-656): custom feeds are topics too
        }
        websub(app).schedule(project.id, hub, [...topics])
      })().catch((e) => console.error('[separe] websub: could not collect the feeds of a change', e))
    })
  } })
}
