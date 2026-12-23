// TES-549, TES-892: AI tags for new images. While settings.media.aiTags.onUpload is "suggest" or "apply", every image
// uploaded to the library waits as a row of asset_ai_tags; a background job asks the project's AI what the image shows
// (the agent action describeImage with paths ["tags"], src/agent/actions.ts) and keeps the tags as a suggestion
// (`suggestedTags` in the library) or adds them to the image.
//
// The job acts as the uploader: with their access as it is when it runs, never more than it was at the upload (RunAs of
// src/plugins/jobs.ts), so ai:use, the project's AI budget and the AI log apply. A credential that cannot be resolved
// later (organization and instance tokens) gets no automatic tags. Never sent: private files, and images of a private
// dataset unless settings.ai.privateMedia allows it.
//
// A suggestion is only shown to people and agents who may read the library: it is not a field of the asset document,
// which a public dataset serves to anyone. Adding a suggested tag to the image takes it out of the suggestion.
import type { DatabaseSync } from 'node:sqlite'
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { PreparedWrite } from '../store/types.ts'
import { SepareError } from '../lib/errors.ts'
import { newId, nowIso } from '../lib/ids.ts'
import { DurableQueue } from '../lib/queue.ts'
import { stmt } from '../store/sqlite/db.ts'
import { notInTrash } from '../store/live-projects.ts'
import { accessOfRunAs, runAsOf, type RunAs } from '../plugins/jobs.ts'
import { mediaMaySend } from '../ai/media-privacy.ts'
import { assertWritable } from '../content/archive.ts'
import { activeFreeze } from '../content/freeze.ts'
import { moduleEnabled } from '../modules.ts'
import { agents } from '../agent/index.ts'
import { aiTagSettings } from './settings.ts'

const DAY = 86_400_000
const BACKOFF_MS = [60_000, 600_000]
const LEASE_MS = 5 * 60_000
const TICK_MS = 5_000
const BATCH = 10
const WAIT_MS = 10 * 60_000

interface Row { id: string; project_id: string; dataset_id: string; asset_id: string; tags: string; run_as: string | null; attempts: number }

const lower = (list: unknown): string[] => (Array.isArray(list) ? list.filter((t): t is string => typeof t === 'string').map((t) => t.toLowerCase()) : [])

class AiTags {
  readonly queue: DurableQueue
  #app: App
  constructor(app: App) {
    this.#app = app
    this.queue = new DurableQueue(() => this.#db, { table: 'asset_ai_tags', waiting: "status = 'waiting'", backoffMs: BACKOFF_MS, leaseMs: LEASE_MS,
      live: (a) => notInTrash(`${a}project_id`), finished: { where: "status = 'done' AND tags = '[]'", at: 'tagged_at' } })
    app.content.listen({ name: 'ai-tags', drafts: true, inTransaction: false, run: (ctx, w) => this.#onCommit(ctx, w) })
  }
  get #db(): DatabaseSync { return this.#app.admin.db }

  /** The tags suggested for the images of a dataset, by asset id. */
  suggestions(datasetId: string): Map<string, string[]> {
    const rows = stmt(this.#db, "SELECT asset_id, tags FROM asset_ai_tags WHERE dataset_id = ? AND status = 'done' AND tags <> '[]'").all(datasetId) as unknown as Row[]
    return new Map(rows.map((r) => [r.asset_id, JSON.parse(r.tags) as string[]]))
  }

  /** Take tags out of an image's suggestion (all of them without `tags`); returns what is left. */
  dismiss(datasetId: string, assetId: string, tags?: string[]): string[] {
    const cur = this.suggestions(datasetId).get(assetId) ?? []
    const gone = tags && new Set(lower(tags))
    const left = gone ? cur.filter((t) => !gone.has(t.toLowerCase())) : []
    if (left.length !== cur.length) stmt(this.#db, 'UPDATE asset_ai_tags SET tags = ? WHERE dataset_id = ? AND asset_id = ?').run(JSON.stringify(left), datasetId, assetId)
    return left
  }

  #onCommit(ctx: Ctx, w: PreparedWrite) {
    for (const id of w.deletes) if (id.startsWith('image-')) stmt(this.#db, 'DELETE FROM asset_ai_tags WHERE dataset_id = ? AND asset_id = ?').run(ctx.ds.id, id)
    const images = w.upserts.filter((d) => d._type === 'separe.imageAsset')
    if (!images.length) return
    for (const d of images) {
      const before = w.previous?.get(d._id)
      if (before && JSON.stringify(before.tags) !== JSON.stringify(d.tags)) this.dismiss(ctx.ds.id, d._id, lower(d.tags))
    }
    if (aiTagSettings(ctx.project.settings.media).onUpload === 'off' || !moduleEnabled(this.#app, 'ai', ctx.project.id)) return
    // New library images; not the ones AI made, which say what they show in their prompt.
    const fresh = images.filter((d) => !w.previous?.get(d._id) && d.private !== true && mediaMaySend(this.#app, ctx.project.id, ctx.ds, d) && d.mimeType !== 'image/svg+xml' && (d.source as { name?: unknown } | null | undefined)?.name !== 'ai')
    if (!fresh.length) return
    let runAs: RunAs
    try { runAs = runAsOf(this.#app, ctx.access, { permission: 'assets:write', dataset: ctx.ds.name }) } catch { return } // a credential that cannot act later
    const now = nowIso()
    for (const d of fresh) {
      stmt(this.#db, `INSERT INTO asset_ai_tags (id, project_id, dataset_id, asset_id, status, tags, run_as, next_attempt_at, created_at) VALUES (?, ?, ?, ?, 'waiting', '[]', ?, ?, ?)
        ON CONFLICT (dataset_id, asset_id) DO NOTHING`).run(newId('ait'), ctx.project.id, ctx.ds.id, d._id, JSON.stringify(runAs), now, now)
    }
  }

  /** One pass of the background job: the due images, one after the other. */
  async run(nowMs = Date.now()): Promise<{ tagged: number }> {
    let tagged = 0
    this.queue.prune(new Date(nowMs - 2 * DAY).toISOString()) // the day's count needs them until then
    for (const r of this.queue.dueRows<Row>(nowMs, { limit: BATCH })) {
      if (!this.queue.claim(r.id, nowMs)) continue
      try { if (await this.#tag(r, nowMs)) tagged++ } catch (e) { this.#failed(r, e, nowMs) }
    }
    return { tagged }
  }

  async #tag(r: Row, nowMs: number): Promise<boolean> {
    const app = this.#app
    const project = app.project(r.project_id)
    const ds = app.admin.datasets(project.id).find((d) => d.id === r.dataset_id)
    const s = aiTagSettings(project.settings.media)
    if (!ds || !app.store.load(ds).has(r.asset_id) || s.onUpload === 'off') { this.#drop(r); return false } // gone, or switched off since
    // An archived project and a frozen dataset are read-only: the image waits.
    try { assertWritable(app.admin, project.id) } catch { this.#later(r, nowMs + WAIT_MS); return false }
    if (activeFreeze(ds)) { this.#later(r, nowMs + WAIT_MS); return false }
    const day = new Date(nowMs).toISOString().slice(0, 10)
    const today = Number((stmt(this.#db, 'SELECT COUNT(*) AS n FROM asset_ai_tags WHERE project_id = ? AND tagged_at >= ?').get(project.id, day) as { n: number }).n)
    if (s.perDay && today >= s.perDay) { this.#later(r, Date.parse(day) + DAY + 60_000); return false } // the rest waits for the next UTC day
    const access = await accessOfRunAs(app, JSON.parse(r.run_as ?? 'null') as RunAs, project.id)
    if (!access) { this.#drop(r); return false } // revoked, expired or removed
    const ctx: Ctx = { project, ds, access }
    const svc = agents(app)
    svc.takeJobSlot(project.id, 'media')
    const result = await svc.actions.run(ctx, { action: 'describeImage', assetId: r.asset_id, paths: ['tags'], dryRun: true }, { via: 'media' })
    const tags = result.suggestion?.tags ?? []
    const now = app.store.load(ds).get(r.asset_id)
    if (!now) { this.#drop(r); return false }
    const apply = s.onUpload === 'apply' && tags.length > 0
    if (apply) app.content.mutate(ctx, [{ patch: { id: r.asset_id, set: { tags: [...((now.tags as string[] | undefined) ?? []), ...tags] } } }] as never)
    stmt(this.#db, "UPDATE asset_ai_tags SET status = 'done', tags = ?, model = ?, tagged_at = ?, run_as = NULL, next_attempt_at = NULL, lease_until = NULL WHERE id = ?")
      .run(JSON.stringify(apply ? [] : tags), result.model, new Date(nowMs).toISOString(), r.id)
    return true
  }

  #drop(r: Row) { stmt(this.#db, 'DELETE FROM asset_ai_tags WHERE id = ?').run(r.id) }
  #later(r: Row, atMs: number, attempts = r.attempts) {
    stmt(this.#db, 'UPDATE asset_ai_tags SET next_attempt_at = ?, attempts = ?, lease_until = NULL WHERE id = ?').run(new Date(atMs).toISOString(), attempts, r.id)
  }
  /** The AI log has the reason of a refused or failed call; an image without tags is not an error of the upload. */
  #failed(r: Row, e: unknown, nowMs: number) {
    const defer = (e as { defer?: unknown }).defer
    if (typeof defer === 'number') { this.#later(r, nowMs + defer); return } // the project's rate of background AI calls
    const f = this.queue.failure(r.attempts, nowMs, e instanceof SepareError && e.status < 500 && e.status !== 429)
    if (f.gaveUp) this.#drop(r)
    else this.#later(r, Date.parse(f.nextAttemptAt!), f.attempts)
  }

  start(): void { this.#app.jobs.every('ai-tags', { intervalMs: TICK_MS, firstMs: TICK_MS, run: () => this.run() }) }
}
export type { AiTags }

const services = new WeakMap<App, AiTags>()
export function aiTags(app: App): AiTags {
  let s = services.get(app)
  if (!s) services.set(app, (s = new AiTags(app)))
  return s
}
