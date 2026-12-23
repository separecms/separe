// TES-707: make the image sizes websites ask for before the first visitor does (docs/guides/images-and-media.md
// § Sizes before the first visitor).
//
// What is made: for each image, the widths of the ladder (IMAGE_WIDTHS of separe/image, from 256 px) up to the image's
// own width and settings.media.warm.maxWidth, plus the image's own width (requests wider than the image share it,
// see canonicalTransform), as AVIF and WebP (what `auto=format` serves), with the parameters the responsive helpers
// send (`w`, `auto=format`, fit max, quality 75), with and without the crop of the image field. Plus the optimized
// rendition of the plain URL. In a "presets only" project: each preset instead of the ladder.
// What the site declares on top (settings.media.warm): `qualities`, the other `quality` values its images use (Next.js
// `images.qualities`), and `aspectRatios` ("16:9"), the shapes it asks for with width, height and fit=crop
// (`urlFor(image).width(1600).height(900).fit('crop')` given to next/image): the ladder again with `h` scaled and the
// `rect` that the SDK cuts around the hotspot. Anything else (other parameters, `srcset()` with a height, exact widths) is made on
// request; it cannot be known before a visitor asks.
//
// When: after an upload (a new image asset) and after a document that uses images is published, in the running server
// (start() in src/main.ts), unless settings.media.warm.enabled is false. The work waits for a pause in writes: it is
// planned once no write was committed for WARM_QUIET_MS, at most WARM_MAX_WAIT_MS after the first image came in, so a
// run of publishes (an editor's bulk action, an agent, an import with notify) is not slowed by the sizes of its images.
// TES-818: an import, a restore or a promotion (quiet writes) warms its dataset's published images when it finishes
// (afterBulk): at once in the running server, else (a CLI process that ends) handed over to the server's next start.
// `POST /p/:pid/v1/assets/:dataset/warm` and MCP call_api warm explicitly (a document, assets, or everything published
// in a dataset).
//
// How: as background transforms (src/media/media.ts transformInBackground): behind every visitor, never in the last
// free slot, at most `maxBackground` sizes pending, and only while the transform cache is below 80 % of
// SEPARE_IMAGE_CACHE_MB. Pending work lives in memory; the running server also keeps a small journal of the images
// whose sizes are not all made yet (`warm-pending.json` next to the image cache, written at most once a second and on
// shutdown). On start it plans those images again: what is in the cache is skipped, the rest is queued. A crash loses
// at most the last second; those sizes are made on request, or by the next warm.
//
// Private files (form uploads, files of private documents) are never warmed: their variants are never cached. Assets
// of private datasets are warmed into the same cache as their requests are; the image route still checks every
// request (signature or session), so a warmed size is no more reachable than one a reader asked for.
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/types.ts'
import type { PreparedWrite } from '../store/types.ts'
import type { CommitEvent } from '../content/outbox.ts'
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { SepareError, badRequest } from '../lib/errors.ts'
import { systemCtx } from '../dataops/core.ts'
import { assertCan } from '../auth/permissions.ts'
import { isPrivateLibraryFile } from '../content/visibility.ts'
import { seesPrivate } from './visibility.ts'
import { IMAGE_WIDTHS, computeRect } from '../../sdk/image.js'
import { blobLocalPath, canonicalTransform, parseTransform, transformInBackground, variantMissing, type BackgroundResult, type TransformParams } from './media.ts'
import { deliveryTransform, isAnimated } from './optimize.ts'
import { deliverySettings, warmSettings, type MediaSettings } from './settings.ts'
import { imagePresets, resolveImageQuery, transformSettings } from './presets.ts'

/** The smallest ladder width made ahead: smaller ones are icons, quick to make on request. */
export const WARM_MIN_WIDTH = 256
/** The quality the responsive helpers ask for (the server's default `q`). */
const HELPER_QUALITY = 75
/** `auto=format` answers: AVIF for browsers that take it, else WebP. WebP first: it is the quick answer for AVIF requests too (delivery.ts). */
const ACCEPTS = ['image/webp', 'image/avif,image/webp'] as const
/** Most assets one explicit request may name, and most image references read from one document. */
const MAX_ASSET_IDS = 1000
const MAX_REFS_PER_DOC = 500
/** Skipped images listed in a report (the count covers them all). */
const MAX_SKIPPED_LISTED = 100

/** Images in the restart journal (more are still warmed, but a restart may not finish them). */
const MAX_JOURNAL = 5000
/** How long after start the journal of the previous process is planned again (behind the start's own work). */
const RESUME_DELAY_MS = 5_000
/** Images of an upload or a publish are planned once no write was committed for this long … */
export const WARM_QUIET_MS = 2_000
/** … and at the latest this long after the first of them came in, however busy the writers are. */
export const WARM_MAX_WAIT_MS = 30_000

/** One image to warm: an asset id and, when the field sets them, its crop and hotspot (fractions, as stored on image fields). */
export interface WarmItem { assetId: string; crop?: Record<string, unknown>; hotspot?: Record<string, unknown> }
/** The crop and hotspot an image is shown with (an image field's own, or the asset's default). */
export interface Focus { crop?: Record<string, unknown>; hotspot?: Record<string, unknown> }
type Rect = [number, number, number, number]
export type WarmSkipReason = 'not_found' | 'not_an_image' | 'private' | 'svg' | 'animated' | 'missing_file'
export interface WarmReport {
  dryRun: boolean
  dataset: string
  /** Images that get sizes. */
  images: number
  /** Sizes planned for them. */
  sizes: number
  /** Of those, already in the cache (or being made). */
  cached: number
  /** Dry run: sizes that would be made. */
  toMake?: number
  /** Not a dry run: sizes queued now, already queued, dropped (queue full) or skipped (cache above its share). */
  queued?: number
  pending?: number
  dropped?: number
  cacheFull?: number
  /** With wait: sizes made before the answer. */
  made?: number
  skipped: { id: string; reason: WarmSkipReason }[]
  skippedCount: number
}

const ID = /^image-([a-f0-9]{40})-(\d+)x(\d+)-([a-z0-9]+)$/

/** Parts of a library image id, or null. The file and blob key come from the id, never from a field of the document. */
function imageOfId(id: string): { file: string; width: number; height: number; ext: string } | null {
  const m = ID.exec(id)
  return m ? { file: `${m[1]}-${m[2]}x${m[3]}.${m[4]}`, width: Number(m[2]), height: Number(m[3]), ext: m[4] } : null
}

/** The source rectangle separe/image requests (computeRect), or undefined when it is the whole image (no `rect` in the URL). */
function sdkRect(width: number, height: number, focus: Focus | undefined, box?: [number, number]): Rect | undefined {
  const num = (o: Record<string, unknown> | undefined, k: string, d: number) => (o && typeof o[k] === 'number' && Number.isFinite(o[k]) ? o[k] as number : d)
  const c = focus?.crop && typeof focus.crop === 'object' ? focus.crop : undefined
  const h = focus?.hotspot && typeof focus.hotspot === 'object' ? focus.hotspot : undefined
  const r = computeRect({
    asset: { width, height },
    crop: { top: num(c, 'top', 0), bottom: num(c, 'bottom', 0), left: num(c, 'left', 0), right: num(c, 'right', 0) },
    hotspot: { x: num(h, 'x', 0.5), y: num(h, 'y', 0.5), width: num(h, 'width', 1), height: num(h, 'height', 1) },
  }, box?.[0], box?.[1])
  if (!(r.width >= 1 && r.height >= 1)) return undefined
  if (r.left === 0 && r.top === 0 && r.width === width && r.height === height) return undefined
  return [r.left, r.top, r.width, r.height]
}

/** `rect` of an image field's crop (as separe/image computes it for a URL with a width only), or undefined when it is the whole image. */
export function cropRect(width: number, height: number, crop: Record<string, unknown> | undefined): Rect | undefined {
  return crop && typeof crop === 'object' ? sdkRect(width, height, { crop }) : undefined
}

/** `rect` of a URL with width and height of this aspect ratio (`[16, 9]`): the window around the hotspot, inside the crop. */
export function aspectRect(width: number, height: number, ratio: [number, number], focus?: Focus): Rect | undefined {
  return sdkRect(width, height, focus, ratio)
}

/** "16:9" → [16, 9]. */
const ratioOf = (s: string): [number, number] => s.split(':').map(Number) as [number, number]

/**
 * The sizes websites ask for of one image (see the top of this file), each the canonical form the image route caches
 * it under. `focus` is the crop and hotspot of an image field (or the asset's default); without it, the plain image.
 */
export function warmVariants(image: { width: number; height: number; ext: string }, media: MediaSettings | undefined | null, focus?: Focus): TransformParams[] {
  const out = new Map<string, TransformParams>()
  const add = (p: TransformParams) => {
    const c = canonicalTransform(p, image.width, image.height)
    out.set(JSON.stringify(c), c)
  }
  const delivery = deliverySettings(media)
  if (delivery.optimize && !focus) for (const accept of ACCEPTS) out.set(`rendition:${accept}`, deliveryTransform(delivery, accept))
  if (transformSettings(media).mode === 'presets') {
    // Public requests may ask for presets only: make each preset at its own size.
    for (const name of Object.keys(imagePresets(media))) {
      if (focus) break
      for (const accept of ACCEPTS) {
        const p = parseTransform(resolveImageQuery(new URLSearchParams({ preset: name }), media, { free: false }), accept)
        if (p) add(p)
      }
    }
    return [...out.values()]
  }
  const ws = warmSettings(media)
  // The loader's widths: the ladder up to the width of the area the URL starts from, and that width itself (every wider
  // request uses it), never above maxWidth.
  const widthsFor = (areaW: number) => {
    const top = Math.min(areaW, ws.maxWidth)
    const widths = IMAGE_WIDTHS.filter((w) => w >= WARM_MIN_WIDTH && w <= top)
    if (areaW <= top && !widths.includes(areaW)) widths.push(areaW)
    return widths
  }
  const qualities = [HELPER_QUALITY, ...ws.qualities.filter((q) => q !== HELPER_QUALITY)]
  const rect = cropRect(image.width, image.height, focus?.crop)
  // Width, height and fit=crop (the Next.js guide's URLs): the loader keeps the URL's rect and fit, and scales h with
  // the ladder width (h/w of the URL is the ratio).
  const shapes = ws.aspectRatios.map(ratioOf).map(([rw, rh]) => ({ rw, rh, rect: aspectRect(image.width, image.height, [rw, rh], focus) }))
  for (const accept of ACCEPTS) {
    const fm = accept.includes('avif') ? 'avif' : 'webp'
    for (const q of qualities) {
      for (const w of widthsFor(rect ? rect[2] : image.width)) add({ w, h: undefined, fit: 'max', fm, q, rect, blur: undefined, dpr: 1 })
      for (const s of shapes) {
        for (const w of widthsFor(s.rect ? s.rect[2] : image.width)) add({ w, h: Math.max(1, Math.round((s.rh / s.rw) * w)), fit: 'crop', fm, q, rect: s.rect, blur: undefined, dpr: 1 })
      }
    }
  }
  return [...out.values()]
}

/** Image references in a document: image fields (`{ asset: { _ref }, crop }`) and plain references to image assets. */
export function imageRefs(doc: unknown, limit = MAX_REFS_PER_DOC): WarmItem[] {
  const out: WarmItem[] = []
  const seen = new Set<string>()
  const push = (item: WarmItem) => {
    const k = `${item.assetId}:${JSON.stringify(item.crop ?? null)}:${JSON.stringify(item.hotspot ?? null)}`
    if (!seen.has(k) && out.length < limit) { seen.add(k); out.push(item) }
  }
  const walk = (v: unknown, depth: number) => {
    if (depth > 40 || out.length >= limit || !v || typeof v !== 'object') return
    if (Array.isArray(v)) { for (const x of v) walk(x, depth + 1); return }
    const o = v as Record<string, unknown>
    const asset = o.asset as Record<string, unknown> | undefined
    if (asset && typeof asset === 'object' && typeof asset._ref === 'string' && asset._ref.startsWith('image-')) {
      push({ assetId: asset._ref, ...(o.crop && typeof o.crop === 'object' ? { crop: o.crop as Record<string, unknown> } : {}), ...(o.hotspot && typeof o.hotspot === 'object' ? { hotspot: o.hotspot as Record<string, unknown> } : {}) })
    } else if (typeof o._ref === 'string' && o._ref.startsWith('image-')) push({ assetId: o._ref })
    for (const [k, x] of Object.entries(o)) if (k !== 'asset' && x && typeof x === 'object') walk(x, depth + 1)
  }
  walk(doc, 0)
  return out
}

/** One image of the restart journal: its project, dataset and the items it was asked for with. */
interface JournalEntry { p: string; d: string; items: WarmItem[]; open: number }

class ImageWarm {
  app: App
  #stop: (() => void) | null = null
  /** The journal (only the running server keeps one, from start()): images whose queued sizes are not all made. */
  #journal: Map<string, JournalEntry> | null = null
  #flushTimer: ReturnType<typeof setTimeout> | null = null
  #resumeTimer: ReturnType<typeof setTimeout> | null = null
  /** Images of uploads and publishes that wait for a pause in writes, per dataset (with the context of the last write). */
  #waiting = new Map<string, { ctx: Ctx; items: Map<string, WarmItem> }>()
  #waitingSince = 0
  #waitingTimer: ReturnType<typeof setTimeout> | null = null
  #quietMs = WARM_QUIET_MS
  constructor(app: App) { this.app = app }

  /** Where the journal lives: next to the image cache it describes (one per host, like the cache). */
  get journalPath(): string { return join(dirname(this.app.cacheDir), 'warm-pending.json') }

  /**
   * Warm on upload and publish, and keep the restart journal (the running server; tests call it themselves). The
   * journal a previous process left is planned again after RESUME_DELAY_MS. `journal: false` (`separe seed`, which
   * waits for its sizes) neither keeps nor reads one: the journal belongs to the server. `quietMs`: how long writes
   * must pause before the images of uploads and publishes are planned (0: at once, for tests).
   */
  start(opts: { journal?: boolean; quietMs?: number } = {}) {
    if (this.#stop) return
    this.#quietMs = opts.quietMs ?? WARM_QUIET_MS
    this.#stop = this.app.content.listen({ name: 'image-warm', drafts: true, inTransaction: false, run: (ctx, w, events) => this.#onCommit(ctx, w, events) })
    if (opts.journal === false) return
    this.#journal = new Map()
    this.#resumeTimer = setTimeout(() => { this.#resumeTimer = null; this.resume().catch((e) => console.warn(`[separe] resuming image warm-up failed: ${(e as Error).message}`)) }, RESUME_DELAY_MS)
    this.#resumeTimer.unref?.()
  }
  /** Stop warming on writes; the journal is written now, so the next start finishes what is still queued. */
  stop() {
    this.#stop?.(); this.#stop = null
    if (this.#resumeTimer) { clearTimeout(this.#resumeTimer); this.#resumeTimer = null }
    if (this.#waitingTimer) { clearTimeout(this.#waitingTimer); this.#waitingTimer = null }
    const waiting = [...this.#waiting.values()]
    this.#waiting.clear()
    const journal = !!this.#journal
    if (this.#journal) { this.#flush(); this.#journal = null }
    // Images that still waited for a pause go to the journal, so the next start makes their sizes.
    if (journal) for (const w of waiting) { try { this.handOver(w.ctx, [...w.items.values()]) } catch (e) { console.warn(`[separe] could not write the image warm-up journal: ${(e as Error).message}`) } }
  }

  /** Plan the images that wait for a pause in writes now (the timer's work; tests call it instead of waiting). */
  planWaiting() {
    if (this.#waitingTimer) { clearTimeout(this.#waitingTimer); this.#waitingTimer = null }
    const waiting = [...this.#waiting.values()]
    this.#waiting.clear()
    this.#waitingSince = 0
    for (const w of waiting) this.warm(w.ctx, [...w.items.values()], {}).catch((e) => console.warn(`[separe] warming image sizes failed: ${(e as Error).message}`))
  }
  /** (Re)start the wait: WARM_QUIET_MS from now, never past WARM_MAX_WAIT_MS after the first waiting image. */
  #wait() {
    if (this.#waitingTimer) clearTimeout(this.#waitingTimer)
    const left = Math.max(0, this.#waitingSince + WARM_MAX_WAIT_MS - Date.now())
    this.#waitingTimer = setTimeout(() => { this.#waitingTimer = null; this.planWaiting() }, Math.min(this.#quietMs, left))
    this.#waitingTimer.unref?.()
  }

  /**
   * Plan the images of the journal again (a restart): each one's sizes that are not in the cache are queued, behind
   * visitors as always. Images of deleted projects or datasets, or of projects that turned warming off, are dropped.
   * Returns how many images were planned.
   */
  async resume(): Promise<number> {
    let saved: unknown
    try { saved = JSON.parse(readFileSync(this.journalPath, 'utf8')) } catch { return 0 }
    const entries = Array.isArray((saved as { images?: unknown })?.images) ? (saved as { images: unknown[] }).images : []
    const byDataset = new Map<string, { p: string; d: string; items: WarmItem[] }>()
    for (const e of entries) {
      const x = e as Partial<JournalEntry>
      if (typeof x.p !== 'string' || typeof x.d !== 'string' || !Array.isArray(x.items)) continue
      const items = x.items.filter((i): i is WarmItem => !!i && typeof (i as WarmItem).assetId === 'string')
      const k = `${x.p}\u0000${x.d}`
      const group = byDataset.get(k) ?? { p: x.p, d: x.d, items: [] }
      group.items.push(...items)
      byDataset.set(k, group)
    }
    let planned = 0
    for (const g of byDataset.values()) {
      const project = this.app.admin.project(g.p)
      const ds = project && this.app.admin.dataset(project.id, g.d)
      if (!project || !ds || !warmSettings(project.settings.media).enabled) continue
      const r = await this.warm(systemCtx(this.app, project, ds), g.items, {})
      planned += r.images
    }
    this.#schedule() // what was planned is journaled again; what was made or dropped is gone from the file
    return planned
  }

  /**
   * TES-818: after an import, a restore or a promotion, the published images of the dataset: planned now in the
   * running server (start() was called), else handed over to the server's next start. Never throws: the content is
   * written already, and the sizes are made on request otherwise.
   */
  afterBulk(ctx: Ctx): void {
    try {
      if (!warmSettings(ctx.project.settings.media).enabled) return
      const items = this.publishedImages(ctx)
      if (!items.length) return
      if (this.#stop) this.warm(ctx, items, {}).catch((e) => console.warn(`[separe] warming image sizes failed: ${(e as Error).message}`))
      else this.handOver(ctx, items)
    } catch (e) { console.warn(`[separe] warming image sizes failed: ${(e as Error).message}`) }
  }

  /**
   * Leave `items` to the server: add them to the journal it plans on its next start, without making anything in this
   * process (`separe seed`, whose process ends before a background queue would drain). A server running meanwhile
   * keeps its own journal and may write over this one; those sizes are then made on request.
   */
  handOver(ctx: Ctx, items: WarmItem[]): number {
    if (!items.length) return 0
    const path = this.journalPath
    let images: Omit<JournalEntry, 'open'>[] = []
    try { const saved = JSON.parse(readFileSync(path, 'utf8')); if (Array.isArray(saved?.images)) images = saved.images } catch { /* none yet */ }
    const byAsset = new Map<string, WarmItem[]>()
    for (const item of items) {
      const list = byAsset.get(item.assetId) ?? []
      if (!list.some((x) => JSON.stringify(x) === JSON.stringify(item))) list.push(item)
      byAsset.set(item.assetId, list)
    }
    for (const [, list] of byAsset) {
      if (images.length >= MAX_JOURNAL) break
      images.push({ p: ctx.project.id, d: ctx.ds.name, items: list })
    }
    mkdirSync(dirname(path), { recursive: true })
    writeFileSync(`${path}.tmp`, JSON.stringify({ images }) + '\n')
    renameSync(`${path}.tmp`, path)
    return byAsset.size
  }

  /** Journal `item`s of one image until `done` settles (every size queued for them was made or skipped). */
  #note(ctx: Ctx, assetId: string, items: WarmItem[], done: Promise<unknown>) {
    const journal = this.#journal
    if (!journal) return
    const key = `${ctx.project.id}\u0000${ctx.ds.name}\u0000${assetId}`
    let entry = journal.get(key)
    if (!entry) {
      if (journal.size >= MAX_JOURNAL) return
      journal.set(key, (entry = { p: ctx.project.id, d: ctx.ds.name, items: [], open: 0 }))
    }
    for (const item of items) {
      const k = JSON.stringify(item)
      if (!entry.items.some((x) => JSON.stringify(x) === k)) entry.items.push(item)
    }
    entry.open++
    const e = entry
    const settle = () => {
      if (--e.open > 0 || journal.get(key) !== e) return
      journal.delete(key)
      this.#schedule()
    }
    done.then(settle, settle)
    this.#schedule()
  }
  /** Write the journal within a second (one write for a burst of changes). */
  #schedule() {
    if (!this.#journal || this.#flushTimer) return
    this.#flushTimer = setTimeout(() => { this.#flushTimer = null; this.#flush() }, 1000)
    this.#flushTimer.unref?.()
  }
  #flush() {
    if (this.#flushTimer) { clearTimeout(this.#flushTimer); this.#flushTimer = null }
    const journal = this.#journal
    if (!journal) return
    const path = this.journalPath
    try {
      if (!journal.size) { if (existsSync(path)) writeFileSync(path, '{"images":[]}\n'); return }
      mkdirSync(dirname(path), { recursive: true })
      const images = [...journal.values()].map(({ p, d, items }) => ({ p, d, items }))
      writeFileSync(`${path}.tmp`, JSON.stringify({ images }) + '\n')
      renameSync(`${path}.tmp`, path)
    } catch (e) {
      console.warn(`[separe] could not write the image warm-up journal: ${(e as Error).message}`)
    }
  }

  #onCommit(ctx: Ctx, w: PreparedWrite, events: CommitEvent[]) {
    if (this.#waiting.size) this.#wait() // any write is activity: the waiting images stay behind it
    if (!warmSettings(ctx.project.settings.media).enabled) return
    const items: WarmItem[] = []
    // A new library image (an upload, a URL import, a replace); a metadata edit of an existing one starts nothing.
    for (const d of w.upserts) {
      if (d._type === 'separe.imageAsset' && ID.test(d._id) && d.private !== true && !w.previous?.get(d._id)) items.push({ assetId: d._id })
    }
    for (const e of events) if (e.op === 'published' && !String(e.doc._type).startsWith('separe.')) items.push(...imageRefs(e.doc))
    if (!items.length) return
    if (this.#quietMs <= 0) { this.warm(ctx, items, {}).catch((e) => console.warn(`[separe] warming image sizes failed: ${(e as Error).message}`)); return }
    const key = `${ctx.project.id}\u0000${ctx.ds.name}`
    const entry = this.#waiting.get(key) ?? { ctx, items: new Map<string, WarmItem>() }
    entry.ctx = ctx
    for (const item of items) entry.items.set(JSON.stringify(item), item)
    this.#waiting.set(key, entry)
    if (!this.#waitingSince) this.#waitingSince = Date.now()
    this.#wait()
  }

  /**
   * Plan (dryRun) or queue the sizes of `items` in `ctx`'s dataset. Missing, private, SVG and animated images are
   * skipped with a reason. `wait`: resolve once every queued size was made (or skipped). `formats`: only the sizes in
   * these formats (`separe seed` makes the WebP ones and leaves the AVIF ones to the server, see handOver).
   */
  async warm(ctx: Ctx, items: WarmItem[], opts: { dryRun?: boolean; wait?: boolean; formats?: ('avif' | 'webp')[] }): Promise<WarmReport> {
    const media = ctx.project.settings.media
    const raw = this.app.store.load(ctx.ds)
    const report: WarmReport = { dryRun: !!opts.dryRun, dataset: ctx.ds.name, images: 0, sizes: 0, cached: 0, skipped: [], skippedCount: 0 }
    if (opts.dryRun) report.toMake = 0
    else Object.assign(report, { queued: 0, pending: 0, dropped: 0, cacheFull: 0 })
    const skip = (id: string, reason: WarmSkipReason) => {
      report.skippedCount++
      if (report.skipped.length < MAX_SKIPPED_LISTED && !report.skipped.some((s) => s.id === id)) report.skipped.push({ id, reason })
    }
    const maxCacheBytes = this.app.config.imageCacheMb * 1024 * 1024
    const waits: Promise<boolean>[] = []
    const counted = new Set<string>()
    const plans = new Map<string, { focuses: (Focus | undefined)[]; items: WarmItem[] }>()
    for (const item of items) {
      const img = imageOfId(item.assetId)
      if (!img) { skip(item.assetId, item.assetId.startsWith('private-') ? 'private' : item.assetId.startsWith('image-') ? 'not_found' : 'not_an_image'); continue }
      const doc = raw.get(item.assetId)
      if (!doc || (isPrivateLibraryFile(doc) && !seesPrivate(ctx))) { skip(item.assetId, 'not_found'); continue } // TES-982: the answer does not tell which private files exist
      if (doc.private === true) { skip(item.assetId, 'private'); continue }
      if (img.ext === 'svg') { skip(item.assetId, 'svg'); continue }
      const plan = plans.get(item.assetId) ?? { focuses: [], items: [] }
      plans.set(item.assetId, plan)
      plan.items.push(item)
      // The plain sizes always; an image field's crop and hotspot (or the asset's defaults, which a dereferenced asset
      // uses) as well.
      const own = item.crop || item.hotspot
      const crop = own ? item.crop : doc.crop && typeof doc.crop === 'object' ? doc.crop as Record<string, unknown> : undefined
      const hotspot = own ? item.hotspot : doc.hotspot && typeof doc.hotspot === 'object' ? doc.hotspot as Record<string, unknown> : undefined
      const focus: Focus | undefined = crop || hotspot ? { ...(crop ? { crop } : {}), ...(hotspot ? { hotspot } : {}) } : undefined
      for (const f of [undefined, focus]) {
        if (!plan.focuses.some((x) => JSON.stringify(x) === JSON.stringify(f))) plan.focuses.push(f)
      }
    }
    for (const [assetId, plan] of plans) {
      const img = imageOfId(assetId)!
      const path = await blobLocalPath(this.app.blobs, this.app.blobKey(ctx.project.id, `images/${img.file}`))
      if (!path) { skip(assetId, 'missing_file'); continue }
      if (await isAnimated(path, img.ext)) { skip(assetId, 'animated'); continue }
      report.images++
      const open: Promise<boolean>[] = []
      for (const focus of plan.focuses) {
        for (const p of warmVariants(img, media, focus)) {
          if (opts.formats && !opts.formats.includes(p.fm as 'avif' | 'webp')) continue
          const key = `${path}:${JSON.stringify(p)}`
          if (counted.has(key)) continue
          counted.add(key)
          report.sizes++
          if (opts.dryRun) {
            if (variantMissing(path, img.ext, p, this.app.cacheDir)) report.toMake!++
            else report.cached++
            continue
          }
          const r = transformInBackground(path, img.ext, p, this.app.cacheDir, { maxCacheBytes })
          tally(report, r.result)
          if (r.result === 'queued' || r.result === 'pending') open.push(r.done)
        }
      }
      if (open.length) {
        if (opts.wait) waits.push(...open)
        this.#note(ctx, assetId, plan.items, Promise.all(open))
      }
    }
    if (opts.wait) report.made = (await Promise.all(waits)).filter(Boolean).length
    return report
  }

  /** The images of every published document of `ctx`'s dataset that `ctx` can read (with each field's crop and hotspot). */
  publishedImages(ctx: Ctx): WarmItem[] {
    const items: WarmItem[] = []
    for (const d of this.app.content.viewFor(ctx, 'published').all()) if (!String(d._type).startsWith('separe.')) items.push(...imageRefs(d))
    return items
  }

  /**
   * The explicit warm (route, MCP, CLI): `documentId` (its images, published version first, else the draft),
   * `assetIds`, or `all` (the images of every published document of the dataset the caller can read). Needs
   * assets:write on the dataset: it spends server time, which read tokens (often public) must not.
   */
  async request(ctx: Ctx, body: unknown): Promise<WarmReport> {
    if (ctx.access.principal.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Send a token or sign in to warm image sizes')
    assertCan(ctx.access, 'assets:write', ctx.ds.name)
    const b = (body && typeof body === 'object' && !Array.isArray(body) ? body : {}) as Record<string, unknown>
    const chosen = ['documentId', 'assetIds', 'all'].filter((k) => b[k] !== undefined && b[k] !== false)
    if (chosen.length !== 1) {
      throw new SepareError(400, 'invalid_warm_request', chosen.length ? `Pass one of documentId, assetIds or all (got ${chosen.join(', ')})` : 'Say which images to warm: documentId, assetIds or all', {
        details: { given: chosen }, hint: 'documentId: the images of one document; assetIds: up to 1000 image asset ids; all: true for the images of every published document in the dataset. Add dryRun: true to count the sizes first',
      })
    }
    if (b.dryRun !== undefined && typeof b.dryRun !== 'boolean') throw badRequest('dryRun must be true or false')
    if (b.wait !== undefined && typeof b.wait !== 'boolean') throw badRequest('wait must be true or false')
    let items: WarmItem[]
    if (b.documentId !== undefined) {
      if (typeof b.documentId !== 'string' || !b.documentId) throw badRequest('documentId must be a document id')
      const id = b.documentId.replace(/^drafts\./, '')
      const view = this.app.content.viewFor(ctx, 'raw')
      const doc = view.byId(id) ?? view.byId(`drafts.${id}`)
      if (!doc) throw new SepareError(404, 'not_found', `Document ${id} not found`, { hint: 'Pass the id of a document in this dataset that you can read' })
      items = imageRefs(doc)
    } else if (b.assetIds !== undefined) {
      if (!Array.isArray(b.assetIds) || !b.assetIds.length || b.assetIds.some((x) => typeof x !== 'string')) throw badRequest('assetIds must be a non-empty array of image asset ids')
      if (b.assetIds.length > MAX_ASSET_IDS) throw new SepareError(400, 'invalid_warm_request', `At most ${MAX_ASSET_IDS} asset ids per request`, { details: { count: b.assetIds.length, max: MAX_ASSET_IDS }, hint: 'Send them in several requests, or use all: true for the dataset' })
      items = [...new Set(b.assetIds as string[])].map((assetId) => ({ assetId }))
    } else {
      if (b.all !== true) throw badRequest('all must be true')
      items = this.publishedImages(ctx)
    }
    return this.warm(ctx, items, { dryRun: b.dryRun === true, wait: b.wait === true })
  }
}

function tally(r: WarmReport, result: BackgroundResult) {
  if (result === 'cached') r.cached++
  else if (result === 'queued') r.queued!++
  else if (result === 'pending') r.pending!++
  else if (result === 'dropped') r.dropped!++
  else r.cacheFull!++
}

const services = new WeakMap<App, ImageWarm>()
/** The warm service of an app. */
export function imageWarm(app: App): ImageWarm {
  let s = services.get(app)
  if (!s) services.set(app, (s = new ImageWarm(app)))
  return s
}

