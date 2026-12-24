// WS-N (TES-250): analytics service per App: the collector (middleware + observers) and the store behind the API.
import type { Hono } from 'hono'
import type { App } from '../server/context.ts'
import { toolCallObservers } from '../mcp/registry.ts'
import { Collector, noteTypes, tagMiddleware } from './collector.ts'
import { instanceAnalytics } from './settings.ts'
import { SqliteEngine } from './sqlite/engine.ts'
import { PostgresEngine } from './postgres/engine.ts'
import { analyticsPlace } from './target.ts'
import { firewall } from '../firewall/index.ts'
import { moduleEnabled } from '../modules.ts'

const services = new WeakMap<App, Collector>()

export function analytics(app: App): Collector {
  let s = services.get(app)
  if (!s) services.set(app, (s = new Collector(app, instanceAnalytics(), (o) => {
    const place = analyticsPlace(app.config)
    return place.engine === 'postgres' ? new PostgresEngine(o, place) : new SqliteEngine(o)
  })))
  return s
}

const installed = new WeakSet<App>()
/**
 * Mount the recording middleware (call before any other middleware: it must be the outermost one, see the N/W
 * contract) and attach the query and MCP observers. The `analytics` module (src/modules.ts) decides per request whether anything is recorded.
 */
export function installAnalytics(app: App, http: Hono<any>) {
  const c = analytics(app)
  // TES-517 (B14): the request log keeps its retention while nothing records (module off, analytics disabled): this job
  // is not tied to the module.
  app.jobs.every('analytics-retention', { intervalMs: 3600_000, firstMs: 120_000, run: () => c.compactIdle() })
  if (c.opts.enabled) http.use('*', c.middleware())
  // TES-361: request tags are validated whether or not analytics records (Sanity's rule; 400 invalid_tag).
  http.use('*', tagMiddleware())
  if (!c.opts.enabled) return
  c.startJobs() // TES-679: compaction, alerts and the content snapshot, as jobs of the analytics module
  // Postgres: the first contact at the start makes the tables, and the status is true before the first request. The server does not wait for it.
  if (c.engine instanceof PostgresEngine && moduleEnabled(app, 'analytics')) void c.engine.probe()
  if (installed.has(app)) return
  installed.add(app)
  app.content.queryObserver = c.onQuery
  // TES-361: the document types a request wrote (drafts, publishes, deletes of existing documents).
  app.content.listen({ name: 'analytics', drafts: true, inTransaction: false, run: (_ctx, w) => {
    if (c.closed) return
    noteTypes(null, w.upserts.map((d) => d._type))
    if (w.previous) noteTypes(null, [...w.previous.values()].map((d) => d?._type))
  } })
  toolCallObservers.push((e) => { if (!c.closed) c.onToolCall(e) })
  // W contract: aggregated counters from the website helper (withSepareFirewall); monitor-mode hits count as "log".
  firewall(app).onSiteReport((r) => {
    if (!c.closed) c.firewallReport(r.projectId, r.counters.map((x) => ({ action: x.monitor ? 'log' : x.action, rule: x.ruleId, n: x.count })), 'website')
  })
}
