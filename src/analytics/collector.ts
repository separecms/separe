// WS-N (TES-251): request recording. The middleware keeps one small object per request in memory; a timer flushes the
// buffer about once per second (and on shutdown) into analytics.db in one transaction. Everything that costs more than
// a property write (settings lookups, sampling, IP truncation/hashing, query fingerprints, rollup aggregation) happens
// at flush time, off the request path. Nested in-process requests (MCP management tools) are not counted twice.
import { loggingLimits, logSizeChosen } from '../activity/limits.ts' // TES-485
import { maintenanceInProgress, writePause } from '../store/maintenance/pause.ts' // TES-460
import { performance } from 'node:perf_hooks'
import type { Context, MiddlewareHandler } from 'hono'
import type { App } from '../server/context.ts'
import type { Ctx, QueryObservation } from '../content/service.ts'
import type { ToolCallEvent } from '../mcp/registry.ts'
import { clientIp, currentRequest, requestContext, requestHost } from '../identity/request.ts'
import { internalPrincipal } from '../mcp/dispatch.ts'
import { effectiveAnalytics, instanceAnalytics, type EffectiveAnalytics, type InstanceAnalytics } from './settings.ts'
import { privateIp } from '../lib/ip-privacy.ts'
import { fingerprint } from './fingerprint.ts'
import { SEP, emptyRollup, newBatch, type Batch, type CubeAgg, type Rollup } from './batch.ts'
import { then, type AnalyticsEngine, type Awaitable, type EngineOptions, type HourNames, type Known, type KnownRequest } from './engine.ts' // TES-994
import type { LogState, ReadInput, ReadName, ReadOutput } from './reads.ts'
import type { Approx } from './filters.ts'
import { instanceId } from './target.ts'
import { SqliteEngine } from './sqlite/engine.ts'
import type { AnalyticsStore } from './sqlite/store.ts'
import { BUCKETS, bucketOf, type Hist } from './hist.ts'
import { Alerts } from './alerts.ts'
import { moduleEnabled } from '../modules.ts' // 0.17 (WS-C)
import { SepareError } from '../lib/errors.ts'
import { redactPath, redactQuery, redactText, refererOrigin } from '../lib/redact.ts' // TES-357, TES-679
import { MAX_TYPES, joinTypes, normalizeClient, originOf, queryTypes, sourceOf, tagOf, uaClient } from './dims.ts' // TES-361
import { isProbePath, isStrayPath } from '../firewall/classify.ts' // TES-764: scanner traffic
import { OTHER, ACTOR_KINDS as KINDS, ROUTE_GROUPS as GROUPS } from './filters.ts' // TES-362
import { LiveHub } from './live.ts' // TES-363
import { snapshotContent } from './explore.ts' // TES-363: the daily content snapshot for usage
import { MediaCells, MediaResolver } from './media-record.ts' // TES-983

/** W contract: the firewall's decision for a request, set with c.set('firewall', …). */
export interface FirewallDecision { action: 'allow' | 'block' | 'rate_limit' | 'log'; ruleId?: string; reason?: string }

interface Rec {
  owner: Collector; ts: number; t0: number; method: string; route: string; project: string | null; dataset: string | null; status: number; ms: number; bytes: number | null
  cache: string | null; principal: string; actor: string | null; actorLabel: string | null; tool: string | null; fw: FirewallDecision | null
  ip: string | null; ua: string | null
  /** First query of the request (text, params, error); the fingerprint is computed at flush time. */
  query: string | null; params: Record<string, unknown> | null; queryBytes: number; error: string | null
  /** TES-357: request id; for raw-log candidates the path, raw query string, Referer and request size (redacted at flush). */
  rid: string | null; path: string; qs: string | null; ref: string | null; reqBytes: number | null
  /** TES-357: the error the response reports (set by the HTTP error handler), and timing phases as [name, start, ms, …] (ms from t0). */
  err: ErrorNote | null; ph: (string | number)[] | null
  /** TES-361 (0.32): request tag, client, origin, source and the document types it touched; internal = a plugin's or automation's dispatch. */
  tag: string | null; client: string | null; origin: string | null; source: string; types: string[] | null; internal: boolean
}
export type { Rec as RecordedRequest }
/** TES-357: what the HTTP error handler knows about a failed request. */
export interface ErrorNote { code: string; message: string; hint?: string; details?: unknown; stack?: string; errorId?: string }
/** Request counters for one minute × project × dataset × caller kind × method × route (aggregated on the request path). */
interface Cell {
  minute: number; project: string; dataset: string; principal: string; method: string; route: string
  /** TES-362: the dimensions of the filterable rollups ('' = none). */
  status: number; source: string; origin: string; client: string; tag: string; cache: string; fw: string; tool: string; caller: string; types: string
  n: number; s2: number; s3: number; s4: number; s5: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; nm: number
  fwBlock: number; fwLimit: number; fwLog: number; hist: number[]
}
/** Query counters for one minute × project × dataset × caller × query text (hour and minute tables are filled at flush). */
interface QCell {
  minute: number; project: string; dataset: string; callerKind: string; caller: string; callerLabel: string | null
  n: number; msSum: number; msMax: number; bytes: number; hit: number; miss: number; bypass: number; errors: number; hist: number[]; first: number; last: number; params: Record<string, unknown> | null
  /** TES-358: failures by error code (null until the first one). */
  fails: Map<string, { n: number; status: number | null; message: string | null; hint: string | null; last: number }> | null
}
interface McpNote { ts: number; e: ToolCallEvent }
interface FwNote { ts: number; project: string; source: string; action: string; rule: string; n: number }

/** Route groups (rollup dimension and filter). */
export const ROUTE_GROUPS = GROUPS
export const PRINCIPAL_KINDS = KINDS
/** TES-362: distinct values of origin, client, tag, caller and types kept per project and hour; later new values are "(other)". */
export const DIM_CAP = 200

export function groupOf(route: string): string {
  if (route === '/mcp' || route.startsWith('/mcp/')) return 'mcp'
  if (route.startsWith('/p/')) {
    if (route.includes('/data/query/') || route.includes('/data/graphql/')) return 'query'
    if (route.includes('/data/mutate/') || route.includes('/data/actions/') || route.includes('/agent/action/')) return 'mutations'
    if (route.includes('/data/') || route.includes('/taxonomies/') || route.includes('/agent/')) return 'documents'
    if (route.includes('/assets/')) return 'assets'
    if (route.includes('/forms/')) return 'forms'
    if (route.includes('/routes/') || route.includes('/structure/') || route.endsWith('/sites') || route.includes('/i18n/')) return 'routing'
    if (route.endsWith('/schema.json') || route.endsWith('/llms.txt')) return 'schema'
    return 'other'
  }
  if (/^\/(images|files|thumbs|media)\//.test(route)) return 'assets'
  if (route.startsWith('/v1/auth') || route.startsWith('/oauth') || route.startsWith('/.well-known')) return 'auth'
  if (/^\/v1\/projects\/[^/]+\/schema/.test(route)) return 'schema'
  if (route.startsWith('/v1/')) return 'admin'
  return 'other'
}

/** Requests that are never recorded: health probes, the Studio's static files, and analytics' own reads (the live log would record itself). */
function skipped(method: string, path: string): boolean {
  if (path === '/healthz' || path === '/favicon.ico') return true
  if ((method === 'GET' || method === 'HEAD') && (path === '/admin' || path.startsWith('/admin/'))) return true
  if (path.startsWith('/v1/instance/analytics')) return true
  return path.startsWith('/v1/projects/') && /^\/v1\/projects\/[^/]+\/analytics(\/|$)/.test(path)
}

/** A Referer that is a Studio page (its origin is checked against the CMS's own separately). */
const STUDIO_REFERER = /^https?:\/\/[^/?#]+\/admin(?:[/?#]|$)/
/** A log this far over its size limit is trimmed before the next retention run, at most this often. */
const OVER_LIMIT = 1.05, OVER_LIMIT_MS = 30_000
const PROJECT_IN_PATH = /^\/(?:p|v1\/projects|images|files|thumbs)\/([^/]+)/

export class Collector {
  readonly app: App
  readonly opts: InstanceAnalytics
  // Everything below is reset by flush(). Request counters are aggregated as requests finish, so the buffer holds a
  // few hundred small cells instead of one object per request (no old-generation garbage at high request rates).
  #cells = new Map<string, Cell[]>()
  #overflow = new Map<string, Cell>()
  #overflowCells: Cell[] = []
  #cellCount = 0
  #qcells = new Map<string, Map<string, QCell>>()
  #raw: Rec[] = []
  #rawPerProject = new Map<string | null, number>()
  #mcp: McpNote[] = []
  #fw: FwNote[] = []
  #timer: NodeJS.Timeout | null = null
  /** TES-994: the database behind the analytics; nothing outside this class asks it directly. */
  readonly engine: AnalyticsEngine
  #flushing: Promise<void> | null = null
  #lastFlush = Date.now()
  #warned = false
  /** TES-679: the stop functions of the recording jobs (startJobs); empty while nothing records. */
  #jobs: (() => void)[] = []
  /** Requests not counted because the buffers were full. */
  dropped = 0
  closed = false
  /** WS-A (TES-253): alert rules, evaluated after flushes (at most every opts.alertMs), never on the request path. */
  readonly alerts: Alerts
  /** TES-362: caller labels seen since the last flush (key project, caller). */
  #labels = new Map<string, { kind: string; label: string | null; last: number }>()
  /** TES-362: distinct capped values per project and hour (origin, client, tag, caller, types). */
  #caps = new Map<string, HourNames>()
  /** TES-363: the live request stream (SSE subscribers of …/analytics/live). */
  readonly live: LiveHub = new LiveHub(this)
  /** TES-983: requests of the media library's files. */
  #media = new MediaCells()
  #mediaResolver: MediaResolver

  constructor(app: App, opts = instanceAnalytics(), engine: (o: EngineOptions) => AnalyticsEngine = (o) => new SqliteEngine(o)) {
    this.app = app
    this.opts = opts
    this.engine = engine({ dataDir: app.config.dataDir, minuteDays: opts.minuteDays, minuteStatsHours: opts.minuteStatsHours, paused: () => this.#paused(), instance: () => instanceId(app.admin.settings) })
    this.alerts = new Alerts(this)
    this.#mediaResolver = new MediaResolver(app)
  }

  /** The SQLite store itself: the generated demo history, tests and the benchmark. The server uses `read` and the methods below. */
  store(): AnalyticsStore {
    if (!(this.engine instanceof SqliteEngine)) throw new Error(`Analytics are kept in ${this.engine.name}, not in a SQLite file`)
    return this.engine.store()
  }

  /**
   * TES-994: ask for a read of the contract (./reads.ts). The answer includes every request counted before the call. What a
   * filter could not do is added to `approx`.
   */
  async read<K extends ReadName>(name: K, input: ReadInput<K>, approx?: Approx): Promise<ReadOutput<K>> {
    if (this.closed) throw new SepareError(503, 'analytics_unavailable', 'Analytics is closed', { hint: 'The server is shutting down' })
    await this.flush()
    return this.engine.read(name, input, approx)
  }

  /**
   * TES-679: the periodic work of a recording server, as jobs of the `analytics` module in `app.jobs` (skipped while
   * the module is off for the server, and while maintenance holds analytics.db). Each job works only once the store
   * is open: a server that never recorded creates no file. installAnalytics starts them; close() stops them.
   *   analytics-compaction  every 10 minutes: retention of every table, then the day and month roll-ups
   *   analytics-alerts      every alertMs: flush, then evaluate the alert rules (quiet periods have no flushes)
   *   analytics-snapshot    every hour: today's content snapshot of each project (usage); a no-op once taken
   */
  startJobs() {
    this.stopJobs()
    const jobs = this.app.jobs
    const open = () => !this.closed && this.engine.active()
    this.#jobs = [
      jobs.every('analytics-compaction', { intervalMs: 10 * 60_000, firstMs: 30_000, module: 'analytics', run: () => (open() ? this.compact() : undefined) }),
      jobs.every('analytics-alerts', { intervalMs: this.opts.alertMs, module: 'analytics', run: async () => { if (open()) { await this.flush(); this.alerts.maybeEvaluate() } } }),
      jobs.every('analytics-snapshot', { intervalMs: 3600_000, firstMs: 60_000, module: 'analytics', run: () => (open() ? snapshotContent(this) : undefined) }),
    ]
  }

  stopJobs() {
    for (const stop of this.#jobs) stop()
    this.#jobs = []
  }

  // ---------------------------------------------------------------------------------------------- request path
  middleware(): MiddlewareHandler {
    return async (c, next) => {
      const method = c.req.method
      const path = c.req.path
      // In-process dispatches (MCP management tools) belong to the outer request and are not counted twice.
      // TES-361: dispatches outside any request (plugins' and automations' jobs) are recorded, as source "plugin".
      const internal = !!internalPrincipal(c.env)
      if (this.closed || (internal && requestContext.getStore()) || skipped(method, path) || !moduleEnabled(this.app, 'analytics')) return next() // 0.17: module off
      const rec: Rec = { owner: this, ts: Date.now(), t0: performance.now(), method, route: '', project: null, dataset: null, status: 0, ms: 0, bytes: null, cache: null,
        principal: 'anonymous', actor: null, actorLabel: null, tool: null, fw: null, ip: null, ua: null, query: null, params: null, queryBytes: 0, error: null,
        rid: (c.get('requestId') as string | undefined) ?? null, path, qs: null, ref: null, reqBytes: null, err: null, ph: null,
        tag: null, client: null, origin: null, source: 'other', types: null, internal }
      // The record travels with the request context of the identity middleware (requestContext), so the query and
      // MCP observers find it without another AsyncLocalStorage.
      c.set('analytics', rec)
      try {
        await next()
      } finally {
        try { this.#finish(c, rec, path) } catch { /* analytics never breaks a response */ }
      }
    }
  }

  #finish(c: Context<any>, rec: Rec, path: string) {
    rec.ms = performance.now() - rec.t0
    const res = c.res
    const status = (rec.status = res?.status ?? 500)
    const fw = (c.get as (k: string) => unknown)('firewall') as FirewallDecision | undefined
    if (fw && fw.action !== 'allow') rec.fw = fw
    // A route template ending in * means a middleware answered (or nothing matched): name why instead.
    let route = c.req.routePath || '*'
    if (route.endsWith('*')) route = rec.fw && status >= 400 ? '(firewall)' : status === 404 ? '(unmatched)' : status >= 400 || route === '*' ? '(rejected)' : route
    rec.route = route
    if (rec.query !== null && route.includes('/data/query/')) rec.bytes = rec.queryBytes // query responses: the result JSON is the body
    else { const len = res?.headers.get('content-length'); rec.bytes = len ? Number(len) : null }
    if (!rec.project) rec.project = (c.req.param('pid') as string | undefined) ?? PROJECT_IN_PATH.exec(path)?.[1] ?? null
    if (!rec.dataset) rec.dataset = (c.req.param('dataset') as string | undefined) ?? null
    const p = c.get('principal')
    if (p) {
      if (p.kind === 'user') { rec.principal = 'user'; rec.actor = p.user.id; rec.actorLabel = p.user.email }
      else if (p.kind === 'token') {
        rec.principal = path === '/mcp' || p.token.mcpServer ? 'agent' : 'token'; rec.actor = p.token.id; rec.actorLabel = p.token.label
        rec.project ??= p.token.projectId
      } else if (p.kind === 'personal') { rec.principal = 'agent'; rec.actor = p.credential.id; rec.actorLabel = p.credential.label ?? p.user.email }
      else if (p.kind === 'organization') { rec.principal = path === '/mcp' ? 'agent' : 'token'; rec.actor = p.token.id; rec.actorLabel = p.token.label } // 0.18 (WS-O1)
      else if (p.kind === 'instance') { rec.principal = path === '/mcp' ? 'agent' : 'token'; rec.actor = p.token.id; rec.actorLabel = p.token.label } // TES-475
    }
    if (rec.project && !moduleEnabled(this.app, 'analytics', rec.project)) return // 0.17: the module is off for this project
    // TES-361: client, origin and source (header reads and two small caches; the tag was set by the tag middleware).
    const ua = c.req.header('user-agent') ?? null
    rec.client = normalizeClient(c.req.header('x-separe-client')) ?? rec.client ?? this.#uaClient(ua)
    const origin = c.req.header('origin') ?? null
    const ref = origin ? null : c.req.header('referer') ?? null
    rec.origin = origin || ref ? this.#origin(origin, ref) : null
    rec.source = sourceOf({ path, client: rec.client, origin: rec.origin, selfOrigin: rec.origin !== null && this.#self(rec.origin, requestHost(c) ?? undefined), internal: rec.internal, ua,
      tag: rec.tag, studioReferer: ref !== null && STUDIO_REFERER.test(ref), probe: isProbePath(path), anonymous: rec.principal === 'anonymous', stray: route === '(unmatched)' && isStrayPath(path) })
    this.#count(rec)
    this.#media.note(c, path, rec)
    if (this.live.size) this.live.note(rec)
    // Raw log candidates: at most maxLogRate per project per flush window; sampling and privacy apply at flush.
    const n = this.#rawPerProject.get(rec.project) ?? 0
    if (n < this.opts.maxLogRate) {
      this.#rawPerProject.set(rec.project, n + 1)
      rec.ip = clientIp(c)
      rec.ua = ua
      // TES-357: the rest of the always-on fields, read only for rows that may be logged; redacted at flush.
      const url = c.req.url
      const q = url.indexOf('?')
      rec.qs = q >= 0 ? url.slice(q + 1) : null
      rec.ref = c.req.header('referer') ?? null
      const len = c.req.header('content-length')
      rec.reqBytes = len ? Number(len) || null : null
      this.#raw.push(rec)
    }
    this.#schedule()
  }

  // TES-361: small caches for the per-request dimensions (User-Agent families and origins repeat).
  #uaCache = new Map<string, string | null>()
  #originCache = new Map<string, string | null>()
  #uaClient(ua: string | null): string | null {
    if (!ua) return null
    let v = this.#uaCache.get(ua)
    if (v === undefined) { if (this.#uaCache.size >= 1000) this.#uaCache.clear(); this.#uaCache.set(ua, (v = uaClient(ua))) }
    return v
  }
  #origin(origin: string | null, referer: string | null): string | null {
    const k = origin ?? referer!
    let v = this.#originCache.get(k)
    if (v === undefined) { if (this.#originCache.size >= 1000) this.#originCache.clear(); this.#originCache.set(k, (v = originOf(origin, referer))) }
    return v
  }
  #publicOrigin: string | null = null
  /** The CMS's own origin (the Studio): SEPARE_PUBLIC_URL or the request's Host. */
  #self(origin: string, host: string | undefined): boolean {
    this.#publicOrigin ??= (() => { try { return new URL(this.app.config.publicUrl).origin } catch { return '' } })()
    if (origin === this.#publicOrigin) return true
    const i = origin.indexOf('//')
    return !!host && origin.slice(i + 2).toLowerCase() === host.toLowerCase()
  }

  #count(r: Rec) {
    const minute = Math.floor(r.ts / 60000) * 60
    const project = r.project ?? '', dataset = r.dataset ?? ''
    const status = r.status, source = r.source, origin = r.origin ?? '', client = r.client ?? '', tag = r.tag ?? '', cache = r.cache ?? '', fw = r.fw?.action ?? '', tool = r.tool ?? '', caller = r.actor ?? ''
    const types = r.types ? joinTypes(r.types) : ''
    // Cells are grouped by route template (an interned string from the router); the few cells of one route are
    // scanned instead of building a composite string key per request.
    let list = this.#cells.get(r.route)
    if (!list) this.#cells.set(r.route, (list = []))
    let x: Cell | undefined
    for (let i = 0; i < list.length; i++) {
      const c = list[i]
      if (c.minute === minute && c.status === status && c.principal === r.principal && c.method === r.method && c.project === project && c.dataset === dataset && c.source === source && c.tag === tag
        && c.origin === origin && c.client === client && c.cache === cache && c.caller === caller && c.tool === tool && c.fw === fw && c.types === types) { x = c; break }
    }
    let overflowKey: string | null = null
    if (!x && list.length >= 32) {
      // Many combinations on one route (e.g. a scanner rotating project ids, many tags): keyed lookup instead of a long scan.
      overflowKey = `${minute}|${project}|${dataset}|${r.principal}|${r.method}|${r.route}|${status}|${source}|${origin}|${client}|${tag}|${cache}|${fw}|${tool}|${caller}|${types}`
      x = this.#overflow.get(overflowKey)
    }
    if (!x) {
      if (++this.#cellCount > this.opts.maxBuffer) { this.dropped++; return } // a flood of distinct routes/projects
      x = { minute, project, dataset, principal: r.principal, method: r.method, route: r.route, status, source, origin, client, tag, cache, fw, tool, caller, types,
        n: 0, s2: 0, s3: 0, s4: 0, s5: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, nm: 0, fwBlock: 0, fwLimit: 0, fwLog: 0, hist: new Array(BUCKETS + 1).fill(0) }
      if (overflowKey) { this.#overflow.set(overflowKey, x); this.#overflowCells.push(x) } else list.push(x)
      if (caller && r.actorLabel) this.#labels.set(project + SEP + caller, { kind: r.principal, label: r.actorLabel, last: r.ts })
    }
    const st = r.status, ms = r.ms
    x.n++
    if (st < 300) x.s2++; else if (st < 400) { x.s3++; if (st === 304) x.nm++ } else if (st < 500) x.s4++; else x.s5++
    x.msSum += ms
    if (ms > x.msMax) x.msMax = ms
    if (r.bytes) x.bytes += r.bytes
    if (r.cache === 'hit') x.hit++; else if (r.cache === 'miss') x.miss++
    x.hist[bucketOf(ms)]++
    if (r.fw) {
      if (r.fw.action === 'block') x.fwBlock++; else if (r.fw.action === 'rate_limit') x.fwLimit++; else if (r.fw.action === 'log') x.fwLog++
      this.#fw.push({ ts: r.ts, project: r.project ?? '', source: 'cms', action: r.fw.action, rule: r.fw.ruleId ?? '', n: 1 })
    }
  }

  #schedule() {
    if (this.#timer || this.closed) return
    this.#timer = setTimeout(() => this.flush(), this.opts.flushMs)
    this.#timer.unref()
  }

  /** ContentService.queryObserver: one evaluated query of the current request. */
  onQuery = (ctx: Ctx, e: QueryObservation) => {
    const rec = currentRequest().analytics as Rec | undefined
    if (!rec || rec.owner !== this) return
    const a = ctx.access
    const pr = a.principal
    const now = Date.now()
    if (rec.query === null) {
      rec.query = e.query; rec.params = e.params; rec.queryBytes = e.bytes; rec.error = e.error ?? null
      rec.project ??= ctx.project.id
      rec.dataset ??= ctx.ds.name
      rec.cache = e.status === 'HIT' ? 'hit' : e.status === 'MISS' ? 'miss' : e.status === 'BYPASS' ? 'bypass' : null
      // TES-357: the first query's phases for the timing waterfall (marks: start, parsed, evaluated, end).
      const m = e.marks
      if (m && m.length >= 2) {
        const ph = (rec.ph ??= [])
        ph.push('query.parse', m[0] - rec.t0, m[1] - m[0])
        if (e.status === 'HIT') ph.push('query.cache', m[1] - rec.t0, m[m.length - 1] - m[1])
        else if (m.length >= 4) ph.push('query.evaluate', m[1] - rec.t0, m[2] - m[1], 'query.serialize', m[2] - rec.t0, m[3] - m[2])
      }
    }
    // TES-361: the document types the query filters on (parsed once per distinct query text).
    if ((rec.types?.length ?? 0) < MAX_TYPES) addTypes(rec, queryTypes(e.query, e.params))
    const kind = pr.kind === 'anonymous' ? 'anonymous' : pr.kind === 'user' ? 'user' : (pr.kind === 'token' && pr.via === 'mcp') || rec.route === '/mcp' ? 'agent' : 'token'
    const caller = pr.kind === 'anonymous' ? 'anonymous' : a.author
    let byQuery = this.#qcells.get(e.query)
    if (!byQuery) {
      if (this.#qcells.size >= 5000) { this.dropped++; return }
      this.#qcells.set(e.query, (byQuery = new Map()))
    }
    const minute = Math.floor(now / 60000) * 60
    const key = `${minute}|${ctx.project.id}|${ctx.ds.name}|${kind}|${caller}`
    let q = byQuery.get(key)
    if (!q) {
      q = { minute, project: ctx.project.id, dataset: ctx.ds.name, callerKind: kind, caller, callerLabel: pr.kind === 'user' ? pr.user.email : pr.kind === 'token' ? pr.token.label : null,
        n: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, bypass: 0, errors: 0, hist: new Array(BUCKETS + 1).fill(0), first: now, last: now, params: null, fails: null }
      byQuery.set(key, q)
    }
    q.n++; q.msSum += e.ms; if (e.ms > q.msMax) q.msMax = e.ms; q.bytes += e.bytes; q.last = now; q.params = e.params
    if (e.status === 'HIT') q.hit++; else if (e.status === 'MISS') q.miss++; else if (e.status === 'BYPASS') q.bypass++
    else {
      q.errors++
      const code = e.error ?? 'error'
      const fails = (q.fails ??= new Map())
      const x = fails.get(code)
      if (x) { x.n++; x.last = now; if (e.failure) { x.status = e.failure.status; x.message = e.failure.message.slice(0, 500); x.hint = e.failure.hint?.slice(0, 500) ?? null } }
      else if (fails.size < 20) fails.set(code, { n: 1, last: now, status: e.failure?.status ?? null, message: e.failure?.message.slice(0, 500) ?? null, hint: e.failure?.hint?.slice(0, 500) ?? null })
    }
    q.hist[bucketOf(e.ms)]++
  }

  /** MCP tools/call observer (calls inside one of this App's HTTP requests). */
  onToolCall = (e: ToolCallEvent) => {
    const rec = currentRequest().analytics as Rec | undefined
    if (!rec || rec.owner !== this) return // another App's call (observers are process-wide), or a call outside an HTTP request
    rec.tool ??= e.tool
    if (e.projectId) rec.project ??= e.projectId
    if (this.#mcp.length < this.opts.maxBuffer) this.#mcp.push({ ts: Date.now(), e })
    this.#schedule()
  }

  /**
   * W contract: aggregated firewall counters reported by the website helper (`source: website`) or by the CMS
   * firewall for decisions that never reach a request record. Counts land in the hourly firewall table.
   */
  firewallReport(projectId: string, entries: { action: string; rule?: string | null; n: number; ts?: number }[], source: 'website' | 'cms' = 'website') {
    for (const e of entries.slice(0, 1000)) {
      if (!(e.n > 0)) continue
      this.#fw.push({ ts: e.ts ?? Date.now(), project: projectId, source, action: String(e.action).slice(0, 32), rule: String(e.rule ?? '').slice(0, 120), n: Math.min(1e9, Math.floor(e.n)) })
    }
    this.#schedule()
  }

  // ---------------------------------------------------------------------------------------------- flush
  #settings = new Map<string, { at: number; s: EffectiveAnalytics | null }>()
  /** Effective settings of a project (cached for a few seconds); null when the project does not exist. */
  settingsFor(pid: string): EffectiveAnalytics | null {
    const now = Date.now()
    const hit = this.#settings.get(pid)
    if (hit && now - hit.at < 5000) return hit.s
    const p = pid ? this.app.admin.project(pid) : undefined
    const s = p ? effectiveAnalytics(p.settings.analytics, loggingLimits(this.app.admin.db)) : null
    this.#settings.set(pid, { at: now, s })
    if (this.#settings.size > 1000) this.#settings.clear()
    return s
  }
  /** Is anything of a project stored? Not while its analytics are being erased, so nothing from before survives the erase. */
  #records(pid: string): boolean { return !this.engine.erasing(pid) && !!this.settingsFor(pid)?.enabled }
  /** Forget cached settings (after a settings change). */
  invalidate(pid?: string) { if (pid) this.#settings.delete(pid); else this.#settings.clear() }

  /** Write what is buffered. Done when it returns, or when the promise resolves on an engine that is not in this process. */
  flush(): Awaitable<void> {
    // One at a time: a flush that waits for the database takes what came meanwhile afterwards.
    if (this.#flushing) return this.#flushing.then(() => this.flush())
    const done = this.#flush()
    if (done instanceof Promise) return (this.#flushing = done.finally(() => { this.#flushing = null }))
  }

  #flush(): Awaitable<void> {
    if (this.#timer) { clearTimeout(this.#timer); this.#timer = null }
    // TES-460: heavy maintenance of analytics.db holds its write lock: keep the buffer (its caps still apply) and try later.
    if (!this.closed && !this.#closing && this.#paused()) { this.#schedule(); return }
    const cells = this.#cells, qcells = this.#qcells, raw = this.#raw, mcp = this.#mcp, fw = this.#fw, labels = this.#labels
    const overflow = this.#overflowCells
    this.#cells = new Map(); this.#overflow = new Map(); this.#overflowCells = []; this.#cellCount = 0; this.#qcells = new Map(); this.#raw = []; this.#rawPerProject = new Map(); this.#mcp = []; this.#fw = []
    this.#labels = new Map()
    const media = this.#media.take()
    if (!cells.size && !qcells.size && !mcp.length && !fw.length) return
    const now = Date.now()
    const seconds = Math.max(1, (now - this.#lastFlush) / 1000)
    this.#lastFlush = now
    const failed = (e: unknown) => { if (!this.#warned) { this.#warned = true; console.error('[separe] analytics flush failed (further errors are not logged):', (e as Error).message) } }
    try {
      if (overflow.length) cells.set('\u0000overflow', overflow)
      const need = this.#unknown(cells, raw, media)
      const done = then(this.engine.known(need), (known) => {
        this.#learn(need, known)
        const batch = this.#aggregate(cells, qcells, raw, mcp, fw, known.secret, seconds)
        for (const [k, l] of labels) { const pid = k.split(SEP)[0]; if (!pid || this.#records(pid)) batch.labels!.set(k, l) }
        // Its own guard: a dataset that cannot be read costs its media numbers, not the whole batch.
        if (media.length) try { batch.media = this.#mediaResolver.resolve(media, (pid) => this.#records(pid)) } catch { this.dropped += media.length }
        return then(this.engine.write(batch), () => {
          if (this.live.size && batch.raw.length) this.live.publish(batch.raw.filter((r) => r.id !== undefined)) // TES-363: rows carry their ids now; without one they wait for the database
          this.alerts.maybeEvaluate(now)
          this.#checkLogSize(now)
        })
      })
      return done instanceof Promise ? done.catch(failed) : done
    } catch (e) { failed(e) }
  }

  /** The project a counted request belongs to: unknown project ids are instance traffic (a scanner cannot create projects here). */
  #owner(pid: string | null): string { return pid && this.settingsFor(pid) ? pid : '' }
  /** The hours and days of a flush whose names this process has not seen, and whether addresses are hashed. */
  #unknown(cells: Map<string, Cell[]>, raw: Rec[], media: Parameters<MediaResolver['resolve']>[0]): KnownRequest {
    const hours = new Map<string, KnownRequest['hours'][number]>()
    for (const list of cells.values()) for (const x of list) {
      const project = this.#owner(x.project || null), hour = Math.floor(x.minute / 3600) * 3600, k = project + SEP + hour
      if (!this.#caps.has(k) && !hours.has(k)) hours.set(k, { project, hour })
    }
    const secret = [...new Set(raw.map((r) => this.#owner(r.project)))].some((pid) => this.#ipMode(pid) === 'hash')
    return { hours: [...hours.values()], days: this.#mediaResolver.unknown(media, (pid) => this.#records(pid)), secret }
  }
  #learn(need: KnownRequest, known: Known) {
    if (this.#caps.size > 2000) this.#caps.clear()
    need.hours.forEach(({ project, hour }, i) => {
      for (const key of this.#caps.keys()) if (Number(key.split(SEP)[1]) < hour - 3600) this.#caps.delete(key)
      this.#caps.set(project + SEP + hour, known.hours[i])
    })
    this.#mediaResolver.learn(need.days, known.days)
  }
  /** TES-823: addresses as the client details policy of the project (or the instance) says, the activity log's mode. */
  #ipMode(pid: string) { return this.app.activity?.ipMode?.(pid || null) ?? 'truncate' }

  #aggregate(cells: Map<string, Cell[]>, qcells: Map<string, Map<string, QCell>>, raw: Rec[], mcp: McpNote[], fw: FwNote[], secret: string | null, seconds: number): Batch {
    const b = newBatch()
    const instance = effectiveAnalytics(null)
    const resolve = (pid: string | null): { pid: string; s: EffectiveAnalytics } | null => {
      if (!pid) return { pid: '', s: instance }
      const s = this.settingsFor(pid)
      if (!s) return { pid: '', s: instance } // unknown project ids are instance traffic (a scanner cannot create projects here)
      return this.#records(pid) ? { pid, s } : null
    }
    const groups = new Map<string, string>()
    const grpOf = (route: string) => { let g = groups.get(route); if (!g) groups.set(route, (g = groupOf(route))); return g }
    for (const x of [...cells.values()].flat()) {
      const t = resolve(x.project || null)
      if (!t) continue
      const grp = grpOf(x.route)
      const hour = Math.floor(x.minute / 3600) * 3600
      for (const [map, bucket] of [[b.minute, x.minute], [b.hour, hour]] as const) {
        const k = t.pid + SEP + bucket + SEP + x.dataset + SEP + grp + SEP + x.principal
        let r = map.get(k)
        if (!r) map.set(k, (r = emptyRollup()))
        mergeCell(r, x)
      }
      // TES-362: the filterable rollups, with the capped dimensions bounded per project and hour.
      const caps = this.#capsFor(t.pid, hour)
      const dk = SEP + x.dataset + SEP + grp + SEP + x.principal + SEP + x.source + SEP + capped(caps.origin, x.origin) + SEP + capped(caps.client, x.client) + SEP + capped(caps.tag, x.tag)
        + SEP + x.method + SEP + x.route + SEP + x.status + SEP + x.cache + SEP + x.fw + SEP + x.tool + SEP + capped(caps.caller, x.caller) + SEP + capped(caps.types, x.types)
      for (const [map, bucket] of [[b.dimHour!, hour], [b.dimMinute!, x.minute]] as const) {
        const k = t.pid + SEP + bucket + dk
        let d = map.get(k)
        if (!d) map.set(k, (d = { n: 0, msSum: 0, msMax: 0, bytes: 0, hist: new Map() }))
        mergeCube(d, x)
      }
      // WS-A (TES-255): the same route statistics per hour and per minute (short ranges).
      for (const [map, bucket] of [[b.route, hour], [b.routeMinute, x.minute]] as const) {
        const rk = t.pid + SEP + bucket + SEP + x.dataset + SEP + x.method + SEP + x.route + SEP + grp
        let ra = map.get(rk)
        if (!ra) map.set(rk, (ra = { n: 0, s4: 0, s5: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, hist: new Map() }))
        ra.n += x.n; ra.s4 += x.s4; ra.s5 += x.s5; ra.msSum += x.msSum; if (x.msMax > ra.msMax) ra.msMax = x.msMax; ra.bytes += x.bytes; ra.hit += x.hit; ra.miss += x.miss
        addArray(ra.hist, x.hist)
      }
    }
    for (const f of fw) {
      const t = resolve(f.project || null)
      if (!t) continue
      const k = t.pid + SEP + Math.floor(f.ts / 3600000) * 3600 + SEP + f.source + SEP + f.action + SEP + f.rule
      b.firewall.set(k, (b.firewall.get(k) ?? 0) + f.n)
    }
    // Raw log: sampled, capped per project and second; never bodies, headers or secrets.
    const cap = Math.max(1, Math.round(this.opts.maxLogRate * seconds))
    const logged = new Map<string, number>()
    const day = new Date().toISOString().slice(0, 10)
    for (const r of raw) {
      const t = resolve(r.project)
      if (!t) continue
      const { pid, s } = t
      const n = logged.get(pid) ?? 0
      if ((n >= cap || (s.sampleRate < 1 && Math.random() >= s.sampleRate))) continue
      // TES-485: what the project keeps in the raw log (rollups above counted the request either way).
      if (!s.logReads && (r.method === 'GET' || r.method === 'HEAD' || r.method === 'OPTIONS' || grpOf(r.route) === 'query')) continue
      if (!s.logAgents && (r.principal === 'agent' || r.source === 'mcp')) continue
      logged.set(pid, n + 1)
      b.raw.push({
        ts: r.ts, project: pid, dataset: r.dataset, method: r.method, route: r.route, grp: grpOf(r.route), status: r.status, ms: r.ms, bytes: r.bytes, cache: r.cache,
        principal: r.principal, actor: r.actor, actorLabel: r.actorLabel, tool: r.tool, fwAction: r.fw?.action ?? null, fwRule: r.fw?.ruleId ?? null,
        ip: privateIp(r.ip, this.#ipMode(pid), secret, day), ua: r.ua ? r.ua.slice(0, 200) : null, fp: r.query !== null ? fingerprint(r.query).id : null,
        params: s.logParams && r.params && Object.keys(r.params).length ? JSON.stringify(r.params).slice(0, 2000) : null, error: r.err?.code ?? r.error,
        ...alwaysOn(r),
        tag: r.tag, client: r.client, origin: r.origin, source: r.source, types: r.types ? joinTypes(r.types) : null, // TES-361
      })
    }
    for (const [text, byKey] of qcells) {
      const f = fingerprint(text)
      for (const q of byKey.values()) {
        const t = resolve(q.project)
        if (!t || !t.pid) continue
        const { pid, s } = t
        for (const [map, bucket] of [[b.query, Math.floor(q.minute / 3600) * 3600], [b.queryMinute, q.minute]] as const) {
          const k = pid + SEP + bucket + SEP + q.dataset + SEP + f.id
          let a = map.get(k)
          if (!a) map.set(k, (a = { n: 0, msSum: 0, msMax: 0, bytes: 0, hit: 0, miss: 0, bypass: 0, errors: 0, hist: new Map() }))
          a.n += q.n; a.msSum += q.msSum; if (q.msMax > a.msMax) a.msMax = q.msMax; a.bytes += q.bytes; a.hit += q.hit; a.miss += q.miss; a.bypass += q.bypass; a.errors += q.errors
          addArray(a.hist, q.hist)
        }
        const mk = pid + SEP + f.id
        const m = b.queryMeta.get(mk)
        const params = s.logParams && q.params && Object.keys(q.params).length ? JSON.stringify(q.params).slice(0, 2000) : null
        if (!m) b.queryMeta.set(mk, { text: f.text, sample: text.slice(0, 4000), params, first: q.first, last: q.last })
        else { m.last = Math.max(m.last, q.last); m.first = Math.min(m.first, q.first); if (params) m.params = params }
        const ck = pid + SEP + f.id + SEP + q.callerKind + ':' + q.caller
        const c = b.callers.get(ck)
        if (!c) b.callers.set(ck, { kind: q.callerKind, label: q.callerLabel, n: q.n, msSum: q.msSum, last: q.last })
        else { c.n += q.n; c.msSum += q.msSum; c.last = Math.max(c.last, q.last) }
        // TES-358: callers and errors per hour, for a query's detail page in any range.
        const hk = pid + SEP + Math.floor(q.minute / 3600) * 3600 + SEP + q.dataset + SEP + f.id
        addCallerHour(b, hk + SEP + q.callerKind + ':' + q.caller, q.callerKind, q.callerLabel, q.n, q.msSum, q.errors)
        for (const [code, x] of q.fails ?? []) addQueryError(b, hk + SEP + code, x.status, x.message, x.hint, x.n, x.last)
      }
    }
    for (const { ts, e } of mcp) {
      const t = resolve(e.projectId)
      if (!t) continue
      const hour = Math.floor(ts / 3600000) * 3600
      const k = t.pid + SEP + hour + SEP + e.tool + SEP + e.credential.kind + ':' + e.credential.id + SEP + e.outcome
      const a = b.mcp.get(k)
      const label = e.credential.client ? `${e.credential.client} · ${e.credential.label}` : e.credential.label
      if (!a) b.mcp.set(k, { credKind: e.credential.kind, label, n: 1, msSum: e.ms })
      else { a.n++; a.msSum += e.ms }
    }
    return b
  }

  /** TES-362: the capped values of one project hour (#learn has them from the database after a restart). */
  #capsFor(pid: string, hour: number): HourNames {
    const k = pid + SEP + hour
    let c = this.#caps.get(k)
    if (!c) this.#caps.set(k, (c = { origin: new Set(), client: new Set(), tag: new Set(), caller: new Set(), types: new Set() }))
    return c
  }

  // ---------------------------------------------------------------------------------------------- maintenance (TES-994)
  #sizeChecked = 0

  /**
   * TES-517 (B14): personal data never outlives its limit. While nothing records (the module off, analytics disabled,
   * a restart since), the numbers of an earlier time are still compacted by the hourly retention job (not tied to
   * the module); nothing else starts.
   */
  async compactIdle(): Promise<void> {
    if (this.closed) return
    if (this.engine.active() && this.#jobs.length && moduleEnabled(this.app, 'analytics')) return // recording: analytics-compaction compacts
    if (await this.engine.exists()) await this.compact()
  }

  /**
   * One retention run: every table, the size limit of the request log, then the day and month rows. Resolves when it has
   * caught up (or the server stopped; the next run goes on). A second call while one runs gets the same run.
   */
  async compact(): Promise<void> {
    if (this.closed || this.#paused()) return
    const db = this.app.admin.db, limits = loggingLimits(db)
    await this.engine.retain({
      now: Date.now(), minuteDays: this.opts.minuteDays, minuteStatsHours: this.opts.minuteStatsHours, hourDays: this.opts.hourDays, log: this.logLimit(),
      // TES-925: a project in the trash keeps its analytics (a restore finds them), with its own limit for raw requests.
      requestDays: (pid) => { const p = pid === '' ? null : this.app.admin.storedProject(pid); return pid === '' ? 7 : p ? effectiveAnalytics(p.settings.analytics, limits).retentionDays : null },
    })
    if (!this.closed) await this.#noteLogLimit()
  }

  /**
   * Erase a project's analytics. Resolves to true when all of it is gone, false when the server stopped first (the next
   * start goes on with it). Requests of the project that arrive meanwhile are not recorded.
   */
  async erase(pid: string): Promise<boolean> {
    if (this.engine.erasing(pid)) return this.engine.erase(pid)
    const pause = this.#paused() ? writePause(this.app) : null
    if (pause) throw maintenanceInProgress(pause)
    await this.flush() // what is counted already is erased too
    const done = this.engine.erase(pid)
    this.#caps.clear()
    return done
  }
  /** Is an erase of the project not finished? */
  erasing(pid: string): boolean { return this.engine.erasing(pid) }

  /**
   * What the request log takes and how far back it is complete, of a project (or of all): `keptDays` is its retention.
   * `limitedBy` is size when the limit of the server removed requests that the retention would have kept.
   */
  async logReach(project: string | null, keptDays: number | null) {
    const log = await this.read('log', { project })
    const kept = keptDays === null ? null : Date.now() - keptDays * 86400_000
    const bySize = log.cutBySize !== null && log.cutBySize >= (kept ?? 0)
    const since = bySize ? log.cutBySize! + 1 : kept
    return { bytes: log.bytes, since, completeSince: since === null ? null : new Date(since).toISOString(), limitedBy: bySize ? 'size' as const : 'retention' as const, deletesFrom: log.limitFrom }
  }

  /** The size limit of the request log, and whether an admin chose it. */
  logLimit(): { maxBytes: number; chosen: boolean } {
    const db = this.app.admin.db
    return { maxBytes: loggingLimits(db).analytics.maxLogGb * 1024 ** 3, chosen: logSizeChosen(db) }
  }
  /** After a flush: a log well over its limit does not wait for the next retention run. */
  #checkLogSize(now: number) {
    if (!this.#jobs.length || now - this.#sizeChecked < OVER_LIMIT_MS) return
    this.#sizeChecked = now
    const { maxBytes, chosen } = this.logLimit()
    void this.engine.read('log', { project: null }).then((log) => {
      if (log.serverBytes > maxBytes * OVER_LIMIT && (chosen || now >= (log.limitFrom ?? 0))) return this.compact()
    }).catch(() => { /* the next retention run looks again */ })
  }
  /** An upgraded server whose log is above the default limit says so once, before the first rows go. */
  #warnedOfLog = false
  async #noteLogLimit() {
    const { maxBytes, chosen } = this.logLimit()
    if (chosen || this.#warnedOfLog) return
    let log: LogState
    try { log = await this.engine.read('log', { project: null }) } catch { return }
    if (log.limitFrom === null || Date.now() >= log.limitFrom || log.serverBytes <= maxBytes) return
    this.#warnedOfLog = true
    const gb = (n: number) => `${Math.round(n / 1024 ** 3 * 10) / 10} GB`
    console.warn(`[separe] The analytics request log takes about ${gb(log.serverBytes)}; the limit is ${gb(maxBytes)}. From ${new Date(log.limitFrom).toISOString()} on, the oldest requests are deleted (charts and counts stay). To keep more, raise the limit in Server admin › Activity › Limits`)
  }

  #closing = false
  #paused(): boolean { try { return writePause(this.app)?.database === 'analytics' } catch { return false } }
  /** TES-460: heavy maintenance holds analytics.db: writers keep their data and try later. */
  writesPaused(): boolean { return this.#paused() }

  /** Flush what is buffered and close the database (server shutdown). */
  close(): Awaitable<void> {
    let last: Awaitable<void> = undefined
    // TES-460: during heavy maintenance of analytics.db the last buffer is not written (it would wait for the lock).
    if (this.#paused()) { if (this.#cellCount || this.#raw.length) console.error(`[separe] analytics: ${this.#cellCount + this.#raw.length} buffered entries were not written at shutdown (analytics.db was locked by maintenance)`) }
    else { this.#closing = true; last = this.flush() }
    this.closed = true
    this.live.close() // TES-363: ends every live stream (nothing keeps the process alive)
    this.stopJobs()
    return then(last, () => this.engine.close())
  }

  /** In-memory state, for the settings page and tests. */
  status() { return { cells: this.#cellCount, rawBuffered: this.#raw.length, dropped: this.dropped, engine: this.engine.name, health: this.engine.health(), flushMs: this.opts.flushMs, maxLogRate: this.opts.maxLogRate } }
}

/** TES-362: a capped dimension value: kept while the hour has fewer than DIM_CAP distinct values, else "(other)". */
function capped(set: Set<string>, v: string): string {
  if (v === '' || set.has(v)) return v
  if (set.size < DIM_CAP) { set.add(v); return v }
  return OTHER
}
function mergeCube(d: CubeAgg, x: Cell) {
  d.n += x.n; d.msSum += x.msSum; if (x.msMax > d.msMax) d.msMax = x.msMax; d.bytes += x.bytes
  addArray(d.hist, x.hist)
}

function mergeCell(r: Rollup, x: Cell) {
  r.n += x.n; r.s2 += x.s2; r.s3 += x.s3; r.s4 += x.s4; r.s5 += x.s5; r.msSum += x.msSum; if (x.msMax > r.msMax) r.msMax = x.msMax
  r.bytes += x.bytes; r.hit += x.hit; r.miss += x.miss; r.nm += x.nm; r.fwBlock += x.fwBlock; r.fwLimit += x.fwLimit; r.fwLog += x.fwLog
  addArray(r.hist, x.hist)
}
/** TES-358: add runs of one caller to a query's hourly caller row (key: project, hour, dataset, fingerprint, caller). */
export function addCallerHour(b: Batch, key: string, kind: string, label: string | null, n: number, msSum: number, errors: number) {
  const m = (b.callerHour ??= new Map())
  const c = m.get(key)
  if (!c) m.set(key, { kind, label, n, msSum, errors })
  else { c.n += n; c.msSum += msSum; c.errors += errors; c.label ??= label }
}
/** TES-358: add failures of one error code to a query's hourly error row (key: project, hour, dataset, fingerprint, code). */
export function addQueryError(b: Batch, key: string, status: number | null, message: string | null, hint: string | null, n: number, last: number) {
  const m = (b.queryErrors ??= new Map())
  const e = m.get(key)
  if (!e) m.set(key, { status, message, hint, n, last })
  else { e.n += n; if (last >= e.last) { e.last = last; e.status = status ?? e.status; e.message = message ?? e.message; e.hint = hint ?? e.hint } }
}

function addArray(h: Hist, counts: number[]) { for (let i = 0; i < counts.length; i++) if (counts[i]) h.set(i, (h.get(i) ?? 0) + counts[i]) }


// ------------------------------------------------------------------------------------------------ TES-357
/** The analytics record of a request, if it is being recorded. */
const recOf = (c: Context<any>): Rec | undefined => (c.get as (k: string) => unknown)('analytics') as Rec | undefined

/** Record a timing phase of the current request (e.g. `auth`), from `start` (performance.now()) until now. */
export function phase(c: Context<any>, name: string, start: number, end = performance.now()) {
  const rec = recOf(c)
  if (rec) (rec.ph ??= []).push(name, start - rec.t0, end - start)
}

/** TES-361: document types the current request read or wrote (document reads by id, commits). At most MAX_TYPES. */
export function noteTypes(c: Context<any> | null, types: Iterable<unknown>) {
  const rec = c ? recOf(c) : (currentRequest().analytics as Rec | undefined)
  if (rec && (rec.types?.length ?? 0) < MAX_TYPES) addTypes(rec, types)
}
function addTypes(rec: Rec, types: Iterable<unknown>) {
  for (const t of types) {
    if (typeof t !== 'string' || !t || t.length > 80) continue
    const list = (rec.types ??= [])
    if (!list.includes(t)) { list.push(t); if (list.length >= MAX_TYPES) return }
  }
}

/** TES-361: MCP clients by credential (clientInfo of `initialize`; the endpoint is stateless, so later calls look it up). */
const mcpClients = new Map<string, string>()
/** Record the MCP client of the current /mcp request: from `initialize` (remembered per credential) or remembered. */
export function noteMcpClient(c: Context<any>, credential: string, rpc: unknown) {
  const first = Array.isArray(rpc) ? rpc[0] : rpc
  // The client's name: from initialize (the handshake revisions), or from any 2026-07-28 request's _meta (TES-726).
  const info = first && typeof first === 'object' ? (first as any).method === 'initialize' ? (first as any).params?.clientInfo : (first as any).params?._meta?.['io.modelcontextprotocol/clientInfo'] ?? null : null
  if (info && typeof info.name === 'string') {
    const v = normalizeClient(`${info.name}${typeof info.version === 'string' ? '/' + info.version : ''}`)
    if (v) { if (mcpClients.size >= 5000) mcpClients.clear(); mcpClients.set(credential, v) }
  }
  const rec = recOf(c)
  const known = mcpClients.get(credential)
  if (rec && known) rec.client = known
}

/**
 * Validate the request tag (`?tag=` or X-Separe-Tag; 400 invalid_tag) and record it. Requests that are never recorded
 * are left alone: on analytics reads `tag` is a filter (tag=website.*).
 */
export function tagMiddleware(): MiddlewareHandler {
  return async (c, next) => {
    if (skipped(c.req.method, c.req.path)) return next()
    const url = c.req.url
    const tag = tagOf(url.includes('tag=') ? c.req.query('tag') : undefined, c.req.header('x-separe-tag'))
    if (tag) { const rec = recOf(c); if (rec) rec.tag = tag }
    return next()
  }
}

/** Record the error a response reports (the HTTP error handler calls this). */
export function noteError(c: Context<any>, e: ErrorNote) {
  const rec = recOf(c)
  if (rec) rec.err = e
}

const cut = (s: string | null | undefined, n: number) => (s ? (s.length > n ? s.slice(0, n) + '…' : s) : null)
const round2 = (v: number) => Math.round(v * 100) / 100

/** TES-357: the always-on fields of a logged request, redacted (computed at flush, off the request path). */
function alwaysOn(r: Rec) {
  let timing: string | null = null
  if (r.ph?.length) {
    const out: { name: string; start: number; ms: number }[] = []
    for (let i = 0; i + 2 < r.ph.length; i += 3) out.push({ name: r.ph[i] as string, start: round2(Math.max(0, r.ph[i + 1] as number)), ms: round2(Math.max(0, r.ph[i + 2] as number)) })
    timing = JSON.stringify(out)
  }
  const e = r.err
  let details: string | null = null
  if (e?.details !== undefined) { try { details = cut(redactText(JSON.stringify(e.details)), 4000) } catch { details = null } }
  return {
    rid: r.rid, path: redactPath(r.route, r.path), qs: r.qs ? redactQuery(r.qs) : null, referer: refererOrigin(r.ref), reqBytes: r.reqBytes,
    errMessage: e ? cut(redactText(e.message), 1000) : null, errHint: e?.hint ? cut(e.hint, 1000) : null, errDetails: details,
    errStack: e?.stack && r.status >= 500 ? cut(redactText(e.stack), 8000) : null, errorId: e?.errorId ?? null, timing,
  }
}
