// WS-M caching: wiring into the app (CDN purge on publish) and the stats shown to admins and agents.
import type { App } from '../server/context.ts'
import type { Project } from '../store/types.ts'
import { CdnPurger } from './purge.ts'
import { allowPrivateNetwork } from '../lib/outbound.ts'
import { httpCachePolicy } from './settings.ts'
import { assetCacheTag, datasetTag } from './http.ts'
import { privacyOf, isPrivateDoc, isPrivateLibraryFile } from '../content/visibility.ts'

const purgers = new WeakMap<App, CdnPurger>()
/** The app's CDN purger (created on first use). */
export function purger(app: App): CdnPurger {
  let p = purgers.get(app)
  if (!p) purgers.set(app, (p = new CdnPurger({ allowPrivate: allowPrivateNetwork(app.config.publicUrl) }))) // same policy as webhooks
  return p
}

/**
 * Purge the CDN after commits that change what anonymous readers see: published, unpublished or deleted
 * documents of a public dataset, private documents excluded (unless they were public before the write). A commit
 * listener of published changes: it runs after the listeners of every write.
 */
export function installCacheHooks(app: App) {
  app.content.listen({ name: 'cdn-purge', drafts: false, inTransaction: false, run: (ctx, _write, events) => {
    const settings = ctx.project.settings.cache?.purge
    if (!settings || ctx.ds.visibility !== 'public' || !events.length) return
    const priv = privacyOf(app.schemas.get(ctx.project.id))
    // TES-455: a document that just became private was public before: its cached pages must go too.
    const docs = events.filter((e) => !isPrivateDoc(e.doc, priv) || (e.before && !isPrivateDoc(e.before, priv))).map((e) => ({ _id: e.doc._id, _type: e.doc._type }))
    if (docs.length) purger(app).schedule(ctx.project.id, ctx.ds.name, settings, docs)
  } })
  // TES-982: a file that turned private leaves the CDN at once, every size and format of it, and cached answers that
  // name it go with it. A file that turned public only refreshes the answers. Also after a restore, an import or a
  // promotion nobody else is told about (`quiet`): the copies at the edge would outlive the change by a year.
  app.content.listen({ name: 'cdn-purge-files', drafts: true, quiet: true, inTransaction: false, run: (ctx, write) => {
    const settings = ctx.project.settings.cache?.purge
    if (!settings || ctx.ds.visibility !== 'public') return
    const tags = new Set<string>()
    let closed = false
    for (const d of write.upserts) {
      const before = write.previous?.get(d._id)
      if (!before || isPrivateLibraryFile(before) === isPrivateLibraryFile(d)) continue
      tags.add(datasetTag(ctx.project.id, ctx.ds.name))
      if (isPrivateLibraryFile(d) && typeof d.assetId === 'string') { closed = true; tags.add(assetCacheTag(ctx.project.id, d.assetId)) }
    }
    if (closed) purger(app).purgeAndAgain(ctx.project.id, ctx.ds.name, settings, [...tags])
    else if (tags.size) void purger(app).purgeNow(ctx.project.id, ctx.ds.name, settings, [...tags])
  } })
}

/** Cache state of a project for admins (HTTP) and agents (MCP call_api GET …/cache). Secrets are never included. */
export function cacheStatus(app: App, project: Project) {
  const qc = app.content.queryCache
  const s = project.settings.cache ?? {}
  const purge = s.purge
  return {
    queryCache: {
      enabled: qc.options.enabled && s.query !== false,
      ttlSeconds: Math.min(s.ttl ?? Infinity, qc.options.ttlMs / 1000),
      timeDependentTtlSeconds: qc.options.timeTtlMs / 1000,
      project: qc.stats(project.id),
      instance: { maxEntries: qc.options.maxEntries, maxBytes: qc.options.maxBytes, ...qc.stats() },
    },
    http: { public: httpCachePolicy(project.settings), private: 'private, no-store' },
    purge: purge
      ? { provider: purge.provider, scope: purge.scope ?? 'dataset', target: purge.provider === 'generic' ? purge.url : purge.provider === 'cloudflare' ? `zone ${purge.zoneId}` : `service ${purge.serviceId}`, ...purger(app).stats(project.id) }
      : null,
    tags: app.admin.datasets(project.id).filter((d) => d.visibility === 'public').map((d) => datasetTag(project.id, d.name)),
  }
}

/** Drop a project's in-process entries (optionally one dataset) and optionally purge the CDN for its public datasets. */
export async function invalidateProject(app: App, project: Project, opts: { dataset?: string; purgeCdn?: boolean } = {}) {
  const datasets = app.admin.datasets(project.id).filter((d) => !opts.dataset || d.name === opts.dataset)
  let dropped = 0
  for (const d of datasets) dropped += app.content.queryCache.invalidate(project.id, d.id)
  const purged: string[] = []
  const settings = project.settings.cache?.purge
  if (opts.purgeCdn && settings) {
    for (const d of datasets.filter((x) => x.visibility === 'public')) {
      await purger(app).purgeNow(project.id, d.name, settings)
      purged.push(datasetTag(project.id, d.name))
    }
  }
  return { dropped, purged, purge: settings ? purger(app).stats(project.id) : null }
}
