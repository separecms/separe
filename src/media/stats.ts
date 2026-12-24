// RR: storage overview of the media library (GET /p/:pid/v1/assets/:dataset/stats, MCP get_media_stats, the Studio's
// Media › Storage view). Aggregates the asset documents already in memory; nothing is stored or scheduled.
//
//   totals, byKind     files and bytes of the dataset, by library kind (src/media/kinds.ts)
//   growth             files and bytes added per upload month (UTC), plus the running total; current files only
//   largest            the biggest files, with usage and whether upload optimization could still shrink them
//   unused, missingAlt the library's "Not used anywhere" and "Missing alt text" filters, as counts
//   unusedPublic       the unused files anyone can open by their address, with the biggest of them; null in a private dataset
//   project            every dataset of the project the caller may read; blobs are shared, so each file counts once
//   quota              the organization's storage quota (only when one is set, for principals who can upload)
//   transformCache     the instance-wide transform cache (instance admins only)
import type { App } from '../server/context.ts'
import type { Ctx } from '../content/service.ts'
import { can } from '../auth/permissions.ts'
import { SepareError } from '../lib/errors.ts'
import type { Obj } from '../lib/json.ts'
import type { Doc } from '../query/index.ts'
import { ASSET_TYPES } from '../schema/builtins.ts'
import { ASSET_KINDS, kindOf, type AssetKind } from './kinds.ts'
import { mediaLibrary, missingAlt } from './library.ts'
import { transformCache } from './media.ts'
import { storageBytes } from '../organizations/usage.ts'
import { isPrivateLibraryFile } from '../content/visibility.ts' // TES-982
import { seesPrivate } from './visibility.ts'

export interface Bucket { count: number; bytes: number }
interface GrowthMonth { month: string; count: number; bytes: number; totalCount: number; totalBytes: number }
export interface LargestFile {
  _id: string; _type: string; title: string | null; originalFilename: string | null; kind: AssetKind; mimeType: string; extension: string | null
  size: number; dimensions: { width: number; height: number } | null; usageCount: number; optimizable: boolean; url: string; thumbnail: string | null; createdAt: string
}
interface MediaStatsQuery { months: number; largest: number }

const STATS_LIMITS = { months: [1, 60], largest: [1, 100] } as const
/** How many of the unused public files the overview names; the library lists them all (?usage=unused&visibility=public). */
const UNUSED_SHOWN = 10
const DEFAULTS: MediaStatsQuery = { months: 12, largest: 20 }

/** `months` and `largest` from a query string or MCP arguments (400 bad_request outside the allowed ranges). */
export function parseStatsQuery(src: Record<string, unknown>): MediaStatsQuery {
  const out = { ...DEFAULTS }
  for (const key of ['months', 'largest'] as const) {
    const v = src[key]
    if (v === undefined || v === null || v === '') continue
    const n = Number(v)
    const [min, max] = STATS_LIMITS[key]
    if (!Number.isInteger(n) || n < min || n > max) {
      throw new SepareError(400, 'bad_request', `${key} must be a whole number from ${min} to ${max}`, { details: { [key]: v }, hint: `Leave ${key} out for the default (${DEFAULTS[key]}), or pass ${min}–${max}` })
    }
    out[key] = n
  }
  return out
}

const isLibraryAsset = (d: Doc | undefined): d is Doc => !!d && ASSET_TYPES.has(d._type) && d.private !== true
const sizeOf = (d: Doc) => (typeof d.size === 'number' && Number.isFinite(d.size) ? d.size : 0)
const emptyKinds = (): Record<AssetKind, Bucket> => Object.fromEntries(ASSET_KINDS.map((k) => [k, { count: 0, bytes: 0 }])) as Record<AssetKind, Bucket>
const add = (b: Bucket, bytes: number) => { b.count++; b.bytes += bytes }

/** "2026-11" for a timestamp (UTC). */
const monthKey = (t: number) => new Date(t).toISOString().slice(0, 7)

/** The last `n` months up to the current one (UTC), oldest first. */
export function lastMonths(n: number, now = new Date()): string[] {
  const out: string[] = []
  for (let i = n - 1; i >= 0; i--) out.push(monthKey(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1)))
  return out
}

export function mediaStats(app: App, ctx: Ctx, q: MediaStatsQuery = DEFAULTS, now = new Date()) {
  const lib = mediaLibrary(app)
  lib.needRead(ctx)
  const assets = lib.assets(ctx)
  const env = { defaultLocale: ctx.project.settings.i18n.defaultLanguage, fallbacks: ctx.project.settings.i18n.fallbacks }

  const totals: Bucket = { count: 0, bytes: 0 }
  const byKind = emptyKinds()
  const unused: Bucket = { count: 0, bytes: 0 }
  const unusedPublic: Doc[] = []
  const alt = { count: 0, images: 0 }
  const months = lastMonths(q.months, now)
  const growth = new Map(months.map((m) => [m, { count: 0, bytes: 0 }]))
  const before: Bucket = { count: 0, bytes: 0 }
  const usage = new Map<string, number>()

  for (const d of assets) {
    const bytes = sizeOf(d)
    add(totals, bytes)
    add(byKind[kindOf(String(d.mimeType ?? ''))], bytes)
    const used = lib.usageCount(ctx, d._id)
    usage.set(d._id, used)
    if (used === 0) { add(unused, bytes); if (!isPrivateLibraryFile(d)) unusedPublic.push(d) }
    if (d._type === 'separe.imageAsset') { alt.images++; if (missingAlt(d as Obj, env)) alt.count++ }
    const t = Date.parse(String(d._createdAt))
    if (!Number.isNaN(t)) {
      const m = growth.get(monthKey(t))
      if (m) add(m, bytes)
      else if (monthKey(t) < months[0]) add(before, bytes)
    }
  }

  let runCount = before.count, runBytes = before.bytes
  const series: GrowthMonth[] = months.map((month) => {
    const g = growth.get(month)!
    runCount += g.count; runBytes += g.bytes
    return { month, count: g.count, bytes: g.bytes, totalCount: runCount, totalBytes: runBytes }
  })

  const biggest = (docs: Doc[], n: number): LargestFile[] => [...docs].sort((a, b) => sizeOf(b) - sizeOf(a) || a._id.localeCompare(b._id)).slice(0, n).map((d) => {
    const meta = (d.metadata ?? {}) as Obj
    const dims = meta.dimensions as { width?: number; height?: number } | undefined
    return {
      _id: d._id, _type: d._type, title: typeof d.title === 'string' && d.title ? d.title : null,
      originalFilename: typeof d.originalFilename === 'string' ? d.originalFilename : null,
      kind: kindOf(String(d.mimeType ?? '')), mimeType: String(d.mimeType ?? ''), extension: typeof d.extension === 'string' ? d.extension : null,
      size: sizeOf(d), dimensions: dims?.width && dims.height ? { width: dims.width, height: dims.height } : null,
      usageCount: usage.get(d._id) ?? 0,
      // QQ's optimization block: "notOptimized" = stored before resize on upload existed and above today's limit.
      optimizable: d._type === 'separe.imageAsset' && lib.optimization(ctx, d).upload?.state === 'notOptimized',
      url: String(d.url ?? ''), thumbnail: typeof (meta.thumbnail as Obj | undefined)?.url === 'string' ? String((meta.thumbnail as Obj).url) : null,
      createdAt: String(d._createdAt ?? ''),
    }
  })

  const out: Obj = {
    dataset: ctx.ds.name,
    generatedAt: now.toISOString(),
    totals, byKind,
    growth: { months: q.months, series },
    largest: biggest(assets, q.largest),
    unused,
    unusedPublic: ctx.ds.visibility === 'private' ? null : { count: unusedPublic.length, bytes: unusedPublic.reduce((n, d) => n + sizeOf(d), 0), files: biggest(unusedPublic, UNUSED_SHOWN) },
    missingAlt: alt,
    project: projectStats(app, ctx),
    quota: quotaOf(app, ctx),
  }
  const cache = transformCacheStats(app, ctx)
  if (cache) out.transformCache = cache
  return out
}

/** Every dataset of the project the caller may read; each file (by content hash) counts once in the project totals. */
function projectStats(app: App, ctx: Ctx) {
  const datasets: { name: string; count: number; bytes: number }[] = []
  const byKind = emptyKinds()
  const total: Bucket = { count: 0, bytes: 0 }
  const seen = new Set<string>()
  for (const ds of app.admin.datasets(ctx.project.id)) {
    if (!can(ctx.access, 'content:read', ds.name)) continue
    const row = { name: ds.name, count: 0, bytes: 0 }
    let docs: Iterable<Doc>
    try { docs = app.store.load(ds).values() } catch { continue }
    for (const d of docs) {
      if (!isLibraryAsset(d) || (isPrivateLibraryFile(d) && !seesPrivate(ctx))) continue // TES-982
      const bytes = sizeOf(d)
      add(row, bytes)
      const key = String(d.assetId ?? d._id)
      if (seen.has(key)) continue
      seen.add(key)
      add(total, bytes)
      add(byKind[kindOf(String(d.mimeType ?? ''))], bytes)
    }
    datasets.push(row)
  }
  return { ...total, byKind, datasets }
}

/** The organization's storage quota, when one is set; for principals who upload (they meet it as 409 quota_exceeded). */
function quotaOf(app: App, ctx: Ctx): { limit: number; used: number } | null {
  if (!can(ctx.access, 'assets:write', ctx.ds.name)) return null
  const orgId = ctx.project.organizationId
  if (!orgId) return null
  const limit = app.identity.orgs.get(orgId)?.quotas.storageBytes
  if (limit === undefined || limit === null) return null
  return { limit, used: storageBytes(app, orgId) }
}

/** The transform cache is shared by every project on the instance: only instance admins see it. */
function transformCacheStats(app: App, ctx: Ctx): { bytes: number; files: number; maxBytes: number } | null {
  const p = ctx.access.principal
  if (p.kind !== 'user' || !p.user.isInstanceAdmin) return null
  return transformCache(app.cacheDir, app.config.imageCacheMb * 1024 * 1024).stats()
}
