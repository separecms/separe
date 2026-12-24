// WS-M (TES-198): cache status, invalidation and instance metrics.
//   GET  /v1/instance/metrics                        instance admins, or Authorization: Bearer $SEPARE_METRICS_TOKEN (JSON or ?format=prometheus)
//   GET  /v1/projects/:pid/cache            project admins: query cache counters, effective HTTP policy, CDN purge status
//   POST /v1/projects/:pid/cache/invalidate project admins: { dataset?, purgeCdn? }
import type { App } from '../context.ts'
import { env } from '../../config.ts'
import { SepareError } from '../../lib/errors.ts'
import { safeEqual } from '../../auth/crypto.ts'
import { VERSION } from '../../version.ts'
import { transformPoolStats } from '../../media/media.ts'
import { cacheStatus, invalidateProject, purger } from '../../cache/index.ts'
import type { Http, Helpers } from './shared.ts'
import { analyticsStatus } from '../../store/backends.ts'
import { readCache } from '../../store/read-cache.ts' // WS-X
import type { PgDatabase } from '../../store/postgres/db.ts'

/** True when the request carries the metrics token (checked before API token resolution in http.ts). */
export function isMetricsToken(authorization: string | undefined): boolean {
  const t = env.secret('SEPARE_METRICS_TOKEN')
  return !!t && !!authorization?.startsWith('Bearer ') && safeEqual(authorization.slice(7).trim(), t)
}

export function registerCache(http: Http, app: App, h: Helpers) {
  const { access, need, body } = h
  const started = Date.now()

  http.get('/v1/instance/metrics', (c) => {
    if (!isMetricsToken(c.req.header('authorization'))) {
      const p = c.get('principal')
      if (p.kind === 'anonymous') throw new SepareError(401, 'unauthorized', 'Metrics need an instance admin session, an ops instance token or Authorization: Bearer <SEPARE_METRICS_TOKEN>')
      h.instanceOps(c) // TES-475: the instance admin or an `ops` instance token
    }
    const mem = process.memoryUsage()
    const cpu = process.cpuUsage()
    const q = app.content.queryCache.stats()
    const m = {
      version: VERSION, uptimeSeconds: Math.round((Date.now() - started) / 1000),
      process: { rss: mem.rss, heapUsed: mem.heapUsed, heapTotal: mem.heapTotal, external: mem.external, cpuUserMicros: cpu.user, cpuSystemMicros: cpu.system },
      queryCache: { enabled: app.content.queryCache.options.enabled, maxEntries: app.content.queryCache.options.maxEntries, maxBytes: app.content.queryCache.options.maxBytes, ...q },
      imageTransforms: transformPoolStats(),
      cdnPurge: purger(app).totals(),
      // WS-X: the database behind hosted mode and the admin read cache (src/store/read-cache.ts). On Postgres every
      // round trip blocks the event loop: roundTrips and waitMs are the numbers to watch with a remote database.
      database: databaseMetrics(app),
      analytics: analyticsMetrics(app),
    }
    c.header('Cache-Control', 'no-store')
    if (c.req.query('format') !== 'prometheus') return c.json(m)
    const lines: string[] = []
    const g = (name: string, help: string, v: number | null, type = 'gauge') => { lines.push(`# HELP separe_${name} ${help}`, `# TYPE separe_${name} ${type}`, `separe_${name} ${v ?? 0}`) }
    g('uptime_seconds', 'Seconds since the server started', m.uptimeSeconds)
    g('process_rss_bytes', 'Resident set size', mem.rss)
    g('process_heap_used_bytes', 'V8 heap in use', mem.heapUsed)
    g('process_cpu_seconds_total', 'User + system CPU time', (cpu.user + cpu.system) / 1e6, 'counter')
    g('query_cache_entries', 'Query cache entries', q.entries)
    g('query_cache_bytes', 'Approximate query cache size', q.bytes)
    for (const k of ['hits', 'misses', 'bypasses', 'stores', 'evictions', 'expirations', 'invalidations', 'tooLarge'] as const) g(`query_cache_${k.replace(/[A-Z]/g, (x) => `_${x.toLowerCase()}`)}_total`, `Query cache ${k}`, q[k], 'counter')
    g('image_transforms_active', 'Image transforms running', m.imageTransforms.active)
    g('image_transforms_waiting', 'Image transforms waiting for a slot', m.imageTransforms.waiting)
    g('image_transform_fallbacks_total', 'Image requests answered with a fallback (the original or the optimized rendition) because their variant was not ready in time', m.imageTransforms.fallbacks, 'counter')
    g('image_transform_interim_total', 'AVIF requests answered with WebP while their AVIF was made in the background', m.imageTransforms.interim, 'counter') // TES-707
    g('image_transforms_background_pending', 'Image sizes waiting to be made ahead of visitors', m.imageTransforms.background.pending)
    g('image_transforms_background_made_total', 'Image sizes made ahead of visitors', m.imageTransforms.background.made, 'counter')
    g('image_transforms_background_dropped_total', 'Image sizes not queued ahead because the background queue was full', m.imageTransforms.background.dropped, 'counter')
    g('image_transforms_background_skipped_total', 'Image sizes not made ahead because the transform cache was above its share for background work', m.imageTransforms.background.skipped, 'counter')
    g('cdn_purges_sent_total', 'CDN purges sent', m.cdnPurge.sent, 'counter')
    g('cdn_purges_failed_total', 'CDN purges that failed after retries', m.cdnPurge.failed, 'counter')
    const d = m.database
    g('read_cache_hits_total', 'Admin read cache hits (projects, tokens, sessions, settings)', d.readCache.hits, 'counter')
    g('read_cache_misses_total', 'Admin read cache misses', d.readCache.misses, 'counter')
    if (d.postgres) {
      g('database_round_trips_total', 'Postgres round trips the event loop waited for', d.postgres.roundTrips, 'counter')
      g('database_statements_total', 'Postgres statements sent (batched and deferred included)', d.postgres.statements, 'counter')
      g('database_deferred_statements_total', 'Postgres write-behind statements', d.postgres.deferred, 'counter')
      g('database_wait_seconds_total', 'Time the event loop waited for Postgres', d.postgres.waitMs / 1000, 'counter')
    }
    g('analytics_available', 'Whether the analytics database answers (1 or 0)', Number(m.analytics.available))
    g('analytics_waiting_requests', 'Counted requests that are not stored yet', m.analytics.waiting.requests)
    g('analytics_lost_requests_total', 'Requests missing in the analytics because there was no memory left to keep them', m.analytics.lost.requests, 'counter')
    g('analytics_lost_log_rows_total', 'Rows missing in the request log because there was no memory left to keep them', m.analytics.lost.logRows, 'counter')
    return c.text(lines.join('\n') + '\n', 200, { 'content-type': 'text/plain; version=0.0.4' })
  })

  http.get('/v1/projects/:pid/cache', (c) => {
    const a = access(c, c.req.param('pid'))
    need(a, 'admin')
    c.header('Cache-Control', 'no-store')
    return c.json(cacheStatus(app, app.project(a.projectId)))
  })

  http.post('/v1/projects/:pid/cache/invalidate', { whileReadOnly: true }, async (c) => {
    const a = access(c, c.req.param('pid'))
    const b = await body<{ dataset?: string; purgeCdn?: boolean }>(c)
    need(a, 'admin', b.dataset) // TES-450: checked per dataset, should admin ever be limited to datasets (it is project-wide today)
    const project = app.project(a.projectId)
    if (b.dataset) app.dataset(project, b.dataset) // 404 with the list of datasets
    const r = await invalidateProject(app, project, { dataset: b.dataset, purgeCdn: !!b.purgeCdn })
    app.activity.record({ action: 'cache.invalidated', projectId: project.id, dataset: b.dataset ?? null, actor: a, target: { type: 'project', id: project.id }, details: { ...(b.dataset ? { dataset: b.dataset } : { all: true }), purgeCdn: !!b.purgeCdn } })
    return c.json(r)
  })
}

/** TES-995: is the analytics database there, and what is missing (no address: a scraper reads this). */
function analyticsMetrics(app: App) {
  const { kind, available, waiting, lost } = analyticsStatus(app)
  return { kind, available, waiting, lost }
}

/** WS-X: database counters for /v1/instance/metrics. */
function databaseMetrics(app: App) {
  const rc = readCache(app.admin.db)
  const pg = app.database === 'postgres' ? (app.admin.db as unknown as PgDatabase).stats : null
  return {
    kind: app.database,
    readCache: { entries: rc.size, hits: rc.hits, misses: rc.misses },
    postgres: pg ? { roundTrips: pg.roundTrips, statements: pg.statements, batches: pg.batches, deferred: pg.deferred, waitMs: Math.round(pg.ms) } : null,
  }
}
