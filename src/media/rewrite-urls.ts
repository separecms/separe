// H (0.15): rewrite the stored `url` of asset documents after SEPARE_MEDIA_URL (or SEPARE_PUBLIC_URL) changed.
// Asset documents keep an absolute URL, as Sanity's do (`https://cdn.sanity.io/images/…`); it is computed at upload from
// the media base. After a move to a CDN host the stored URLs still name the old origin (which keeps serving them), so
// this recomputes `url` (and a PDF/video preview's `metadata.thumbnail.url`) from `path` and writes the changed
// documents through systemCommit (history, caches, live events and webhooks stay consistent). Private assets
// (`url: null`, served through signed URLs) are left alone.
// HTTP: POST /v1/projects/:pid/media/rewrite-urls · MCP: call_api · CLI: separe api POST media/rewrite-urls.
import type { App } from '../server/context.ts'
import type { Doc } from '../query/index.ts'
import type { Project } from '../store/types.ts'
import type { Ctx } from '../content/service.ts'
import { systemCommit } from '../content/service.ts'
import { isAssetDoc, systemAccess } from '../dataops/core.ts'
import { SepareError } from '../lib/errors.ts'
import { isObj, type Obj } from '../lib/json.ts'

interface RewriteChange { id: string; from: string | null; to: string; thumbnail?: { from: string; to: string } }
interface RewriteDatasetReport { dataset: string; assets: number; changed: number; documents: RewriteChange[]; truncated: boolean }
export interface RewriteReport {
  dryRun: boolean
  projectId: string
  /** The origin asset URLs now use (SEPARE_MEDIA_URL, else SEPARE_PUBLIC_URL). */
  mediaBase: string
  /** Asset documents that were (or, in a dry run, would be) rewritten, over all datasets. */
  changed: number
  datasets: RewriteDatasetReport[]
  /** Set when nothing can change: an archived project. */
  skipped?: string
}

const LIST_LIMIT = 50
const BATCH = 500

/** The URL a public asset document should carry on this instance, or null when it has none (private, unknown path). */
function expectedUrl(app: App, ctx: Ctx, d: Doc): string | null {
  if (d.private === true || typeof d.path !== 'string') return null
  const m = /^(images|files)\/([^/]+)$/.exec(d.path)
  return m ? app.assetUrl(ctx, m[2], m[1] as 'images' | 'files') : null
}

/** A preview image URL (`<origin>/thumbs/<pid>/<ds>/<sha1>.webp?v=…`) moved to the current media base; null when unchanged. */
function movedThumbnail(app: App, ctx: Ctx, url: unknown): string | null {
  if (typeof url !== 'string') return null
  let u: URL
  try { u = new URL(url) } catch { return null }
  const m = /^\/thumbs\/[^/]+\/[^/]+\/([a-f0-9]{40}\.webp)$/.exec(u.pathname)
  if (!m) return null
  const next = `${app.assetUrl(ctx, m[1], 'thumbs')}${u.search}`
  return next === url ? null : next
}

/**
 * Recompute the asset URLs of `project` (all datasets, or `datasets`). Idempotent: a second run changes nothing.
 * Callers authorize first (project admin); this runs with the system's access.
 */
export function rewriteAssetUrls(app: App, project: Project, opts: { dryRun?: boolean; datasets?: string[]; author?: string } = {}): RewriteReport {
  const dryRun = opts.dryRun === true
  const report: RewriteReport = { dryRun, projectId: project.id, mediaBase: app.mediaBase, changed: 0, datasets: [] }
  const all = app.admin.datasets(project.id)
  const names = opts.datasets?.length ? opts.datasets : all.map((d) => d.name)
  for (const name of names) {
    if (!all.some((d) => d.name === name)) throw new SepareError(404, 'not_found', `Dataset "${name}" not found`, { hint: `Datasets: ${all.map((d) => d.name).join(', ')}` })
  }
  if (!dryRun && app.admin.isArchived(project.id)) return { ...report, skipped: 'The project is archived (read-only); unarchive it first' }
  for (const ds of all.filter((d) => names.includes(d.name))) {
    const ctx: Ctx = { project, ds, access: systemAccess(project.id, opts.author ?? 'system') }
    const out: RewriteDatasetReport = { dataset: ds.name, assets: 0, changed: 0, documents: [], truncated: false }
    const upserts: Doc[] = []
    for (const d of app.store.load(ds).values()) {
      if (!isAssetDoc(d)) continue
      out.assets++
      const url = expectedUrl(app, ctx, d)
      const meta = isObj(d.metadata) ? (d.metadata as Obj) : undefined
      const thumb = isObj(meta?.thumbnail) ? (meta!.thumbnail as Obj) : undefined
      const thumbTo = d.private === true ? null : movedThumbnail(app, ctx, thumb?.url)
      const urlChanged = url !== null && d.url !== url
      if (!urlChanged && !thumbTo) continue
      out.changed++
      if (out.documents.length < LIST_LIMIT) {
        out.documents.push({ id: d._id, from: typeof d.url === 'string' ? d.url : null, to: url ?? String(d.url), ...(thumbTo ? { thumbnail: { from: String(thumb!.url), to: thumbTo } } : {}) })
      } else out.truncated = true
      upserts.push({ ...d, ...(urlChanged ? { url } : {}), ...(thumbTo ? { metadata: { ...meta, thumbnail: { ...thumb, url: thumbTo } } } : {}) } as Doc)
    }
    if (!dryRun) for (let i = 0; i < upserts.length; i += BATCH) systemCommit(app.content, ctx, { upserts: upserts.slice(i, i + BATCH), kind: 'edit' })
    report.changed += out.changed
    report.datasets.push(out)
  }
  return report
}
