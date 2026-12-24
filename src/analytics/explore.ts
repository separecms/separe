// TES-362/363 (0.32, M1): Explore (metrics by any dimensions over time), facets (top values of a dimension), usage
// (monthly requests and a daily content snapshot, like Sanity's project Usage page). Reads only, from the filterable
// rollups (dim_hour, dim_minute), the 0.31 rollups and content_daily. Routes: src/server/routes/analytics.ts.
import { STATUS_CODES } from 'node:http'
import { SepareError, badRequest } from '../lib/errors.ts'
import type { App } from '../server/context.ts'
import type { Collector } from './collector.ts'
import { merge, type Hist } from './hist.ts'
import { metricsOf, ratio, type ReportStore, type CubeDim, type CubeRow, type Filter, type Metrics, type Totals } from './store.ts'
import { FILTER_DIMS, NONE, OTHER, rangeOut, alignOffset, compareOf, dayKey, filtersOut, monthKey, pageOut, startOfMonth, type FilterDim, type Paging } from './filters.ts'
import { noteCubeCoverage, type View } from './report.ts'

export const METRICS = ['requests', 'errors', 'errorRate', 's4', 's5', 'avgMs', 'p50', 'p95', 'p99', 'maxMs', 'bytes', 'cacheHitRatio', 'notModified', 'blocked', 'rateLimited'] as const
export type MetricName = typeof METRICS[number]
const DEFAULT_METRICS: MetricName[] = ['requests', 'errors', 'errorRate', 'p50', 'p95', 'bytes', 'cacheHitRatio']

/** Dimensions Explore and facets can group by, and their columns in the filterable rollups. */
const GROUP_COLS: Partial<Record<FilterDim, CubeDim | 'project'>> = {
  project: 'project', dataset: 'dataset', group: 'grp', actorKind: 'principal', actor: 'caller', source: 'source', origin: 'origin', client: 'client', tag: 'tag', method: 'method', route: 'route',
  status: 'status', type: 'types', tool: 'tool', cache: 'cache', firewall: 'fw',
}
export const GROUP_DIMS = Object.keys(GROUP_COLS) as FilterDim[]
const FW_NAME: Record<string, string> = { '': 'allowed', block: 'blocked', rate_limit: 'limited', log: 'logged' }

export function parseMetrics(v: string | undefined): MetricName[] {
  if (!v) return DEFAULT_METRICS
  const list = v.split(',').map((s) => s.trim()).filter(Boolean)
  for (const m of list) if (!(METRICS as readonly string[]).includes(m)) throw badRequest(`Unknown metric "${m}"`, { metric: m }, `Metrics: ${METRICS.join(', ')}`)
  return list as MetricName[]
}
export function parseGroupBy(v: string | undefined, instance: boolean): FilterDim[] {
  if (!v) return []
  const list = v.split(',').map((s) => s.trim()).filter(Boolean)
  if (list.length > 2) throw badRequest('groupBy takes at most two dimensions', { groupBy: v }, 'Group by one dimension (groupBy=source) or two (groupBy=source,tag)')
  for (const d of list) {
    if (!GROUP_COLS[d as FilterDim]) throw new SepareError(400, 'bad_request', `Cannot group by "${d}"`, { details: { groupBy: d }, hint: `Group by ${GROUP_DIMS.filter((x) => instance || x !== 'project').join(', ')}` })
    if (d === 'project' && !instance) throw badRequest('groupBy=project is only available on the instance analytics', undefined, 'Project analytics always cover one project')
  }
  return list as FilterDim[]
}

/** A group's value as the API names it ('' → "(none)", firewall actions by their filter names). */
function valueOut(dim: FilterDim, v: unknown): string {
  if (dim === 'firewall') return FW_NAME[String(v)] ?? String(v)
  if (dim === 'project') return v === '' ? '-' : String(v)
  return v === '' || v === null || v === undefined ? NONE : String(v)
}
const pickMetrics = (m: Metrics, ms: MetricName[]) => Object.fromEntries(ms.map((k) => [k, m[k]])) as Partial<Metrics>

/** Display names of the values of the small, fixed dimensions. */
const NAMES: Partial<Record<FilterDim, Record<string, string>>> = {
  source: { studio: 'Studio', website: 'Website', server: 'Server (SDK and scripts)', mcp: 'MCP (agents)', cli: 'CLI', plugin: 'Plugins and automations', scanner: 'Scanners and probes', other: 'Other' },
  actorKind: { anonymous: 'Anonymous', token: 'API token', agent: 'Agent (MCP)', user: 'Studio user' },
  group: { query: 'Queries', documents: 'Documents', mutations: 'Writes', assets: 'Assets', mcp: 'MCP', forms: 'Forms', routing: 'Routing', schema: 'Schema', admin: 'Management API', auth: 'Sign-in', other: 'Other' },
  cache: { hit: 'Cache hit', miss: 'Cache miss', bypass: 'Not cached' },
  firewall: { allowed: 'Allowed', blocked: 'Blocked', limited: 'Rate limited', logged: 'Logged' },
}
const NONE_NAMES: Partial<Record<FilterDim, string>> = { tag: 'Untagged', origin: 'No origin', client: 'Unknown client', type: 'No document type', cache: 'No cache lookup', tool: 'No tool', dataset: 'No dataset' }

/** A display label for every group value: actor names, humanized fixed values, otherwise the value itself (project ids: the server names them, projectLabel). */
async function labeler(v: View, dims: FilterDim[], rows: CubeRow[]) {
  const actors = dims.includes('actor') ? await v.store.actorLabels(v.f.project, [...new Set(rows.map((x) => String(x.key.caller)).filter(Boolean))]) : null
  return (dim: FilterDim, raw: unknown): string => {
    const value = valueOut(dim, raw)
    if (value === OTHER) return 'Other values'
    if (dim === 'project') return value
    if (dim === 'actor') return raw === '' ? 'Anonymous' : actors?.get(String(raw))?.label ?? String(raw)
    if (value === NONE) return NONE_NAMES[dim] ?? 'None'
    if (dim === 'status') { const s = STATUS_CODES[Number(value)]; return s ? `${value} ${s}` : value }
    return NAMES[dim]?.[value] ?? value
  }
}

/**
 * Explore: metrics over time and as a table, grouped by up to two dimensions, with the same filters as every view.
 * Series cover the `seriesLimit` largest groups (the rest is "(other)"); the table pages every group.
 */
export async function exploreNumbers(v: View, o: { metrics: MetricName[]; groupBy: FilterDim[]; paging: Paging; seriesLimit: number }) {
  const store = v.store
  const r = v.r
  noteCubeCoverage(v)
  const table = store.cubeTable(r, r.step, v.opts.minuteStatsHours)
  const step = Math.max(r.step, table === 'dim_hour' ? 3600 : 60)
  const off = alignOffset(r, step)
  const cols = o.groupBy.map((d) => GROUP_COLS[d]!) as CubeDim[]
  const totalsOut = pickMetrics(totalsMetrics(await store.cubeTotals(v.f, r, table)), o.metrics)
  const keyOf = (k: Record<string, unknown>) => o.groupBy.map((d) => valueOut(d, k[GROUP_COLS[d]!])).join(' · ')
  const groupOut = (k: Record<string, unknown>) => Object.fromEntries(o.groupBy.map((d) => [d, valueOut(d, k[GROUP_COLS[d]!])]))

  let rows: CubeRow[] = []
  if (cols.length) rows = await store.cubeGroup(v.f, r, table, cols)
  const label = await labeler(v, o.groupBy, rows)
  const items = rows.map((x) => ({ key: keyOf(x.key), group: groupOut(x.key), labels: Object.fromEntries(o.groupBy.map((d) => [d, label(d, x.key[GROUP_COLS[d]!])])), ...pickMetrics(x.metrics, o.metrics), _m: x.metrics }))
  const sortKey = o.paging.sort
  const dir = o.paging.order === 'asc' ? 1 : -1
  items.sort((a, b) => {
    const x = sortKey === 'key' ? a.key : (a._m as any)[sortKey], y = sortKey === 'key' ? b.key : (b._m as any)[sortKey]
    if (x === null && y === null) return 0
    if (x === null) return 1
    if (y === null) return -1
    return (typeof x === 'string' ? x.localeCompare(y) : x - y) * dir || b._m.requests - a._m.requests
  })
  const page = items.slice(o.paging.offset, o.paging.offset + o.paging.pageSize).map(({ _m, ...x }) => x)

  // Series: one per top group (and "(other)"), or one for everything.
  const pointsOf = (seriesRows: { t: number; hist: Hist; raw: any }[]) => {
    const by = new Map<number, { hist: Hist; raw: any }>()
    for (const x of seriesRows) {
      let a = by.get(x.t)
      if (!a) by.set(x.t, (a = { hist: new Map(), raw: {} }))
      for (const [k, n] of Object.entries(x.raw)) if (typeof n === 'number') a.raw[k] = k === 'ms_max' ? Math.max(a.raw[k] ?? 0, n) : (a.raw[k] ?? 0) + n
      merge(a.hist, x.hist)
    }
    const out = []
    for (let t = Math.floor((r.from / 1000 + off) / step) * step - off; t < r.to / 1000; t += step) {
      const a = by.get(t)
      out.push({ t: t * 1000, ...pickMetrics(metricsOf(a?.raw ?? {}, a?.hist ?? new Map()), o.metrics) })
    }
    return out
  }
  let series: { key: string; group: Record<string, string>; points: unknown[] }[]
  if (!cols.length) {
    series = [{ key: 'all', group: {}, points: (await store.cubeSeries(v.f, r, table, step, off)).map((p) => ({ t: p.t, ...pickMetrics({ ...p, maxMs: null } as unknown as Metrics, o.metrics) })) }]
  } else {
    const top = new Set(rows.slice(0, o.seriesLimit).map((x) => keyOf(x.key)))
    const raw = await seriesRowsRaw(v, table, cols, step, off)
    const groups = new Map<string, { group: Record<string, string>; rows: { t: number; hist: Hist; raw: any }[] }>()
    for (const x of raw) {
      const k = keyOf(x.key)
      const key = top.has(k) ? k : '(other)'
      let g = groups.get(key)
      if (!g) groups.set(key, (g = { group: key === '(other)' ? {} : groupOut(x.key), rows: [] }))
      g.rows.push({ t: x.t, hist: x.hist, raw: x.raw })
    }
    series = [...groups].map(([key, g]) => ({ key, group: g.group, points: pointsOf(g.rows) }))
      .sort((a, b) => (a.key === '(other)' ? 1 : b.key === '(other)' ? -1 : [...top].indexOf(a.key) - [...top].indexOf(b.key)))
  }

  // Compare: the same table and totals for the compare period.
  let compare: Record<string, unknown> | null = null
  const cr = compareOf(r)
  if (cr) {
    const ct = store.cubeTable(cr, cr.step, v.opts.minuteStatsHours)
    const cstep = Math.max(cr.step, ct === 'dim_hour' ? 3600 : 60)
    const ctot = await store.cubeTotals(v.f, cr, ct)
    const crows = cols.length ? await store.cubeGroup(v.f, cr, ct, cols) : []
    compare = {
      range: rangeOut(cr),
      totals: pickMetrics(totalsMetrics(ctot), o.metrics),
      points: (await store.cubeSeries(v.f, cr, ct, cstep, alignOffset(cr, cstep))).map((p) => ({ t: p.t, ...pickMetrics(p as unknown as Metrics, o.metrics) })),
      groups: Object.fromEntries(crows.map((x) => [keyOf(x.key), pickMetrics(x.metrics, o.metrics)])),
    }
  }
  return {
    filters: filtersOut(v.f.dims ?? {}), range: rangeOut(r, { resolution: table === 'dim_minute' ? 'minute' : 'hour', interval: step }), resolution: table === 'dim_minute' ? 'minute' : 'hour',
    approximate: v.approx.list, metrics: o.metrics, groupBy: o.groupBy, totals: totalsOut, series,
    table: { items: page, ...pageOut(o.paging, items.length) },
    compare,
  }
}

async function seriesRowsRaw(v: View, table: 'dim_minute' | 'dim_hour', cols: CubeDim[], step: number, off: number) {
  return (await v.store.cubeGroupSeries(v.f, v.r, table, cols, step, off)).map((x) => ({ t: Number(x.key.t), key: x.key, hist: x.hist, raw: x.raw }))
}
/** Totals (the overview shape) as metrics. */
const totalsMetrics = (t: Totals): Metrics => ({ requests: t.requests, errors: t.s4 + t.s5, errorRate: t.requests ? t.errorRate : null, s4: t.s4, s5: t.s5, avgMs: t.avgMs, p50: t.p50, p95: t.p95, p99: t.p99,
  maxMs: t.maxMs, bytes: t.bytes, cacheHitRatio: t.cacheHitRatio, notModified: t.notModified, blocked: t.blocked, rateLimited: t.rateLimited })

/** Facets: the top values of one dimension in the filtered range (the dimension's own filter is left out). */
export async function facetNumbers(v: View, dim: FilterDim, limit: number) {
  const col = GROUP_COLS[dim]!
  const store = v.store
  const own = v.f.dims?.[dim]
  noteCubeCoverage(v)
  const table = store.cubeTable(v.r, v.r.step, v.opts.minuteStatsHours)
  const rows = await store.cubeGroup(v.f, v.r, table, [col] as CubeDim[], { skipDim: dim })
  const label = await labeler(v, [dim], rows)
  const total = rows.reduce((a, x) => a + x.metrics.requests, 0)
  const items = rows.slice(0, limit).map((x) => ({ value: valueOut(dim, x.key[col]), label: label(dim, x.key[col]), count: x.metrics.requests, share: ratio(x.metrics.requests, total), errors: x.metrics.errors, p95: x.metrics.p95 }))
  return {
    dim, filters: filtersOut(v.f.dims ?? {}), range: rangeOut(v.r, { resolution: table === 'dim_minute' ? 'minute' : 'hour' }), resolution: table === 'dim_minute' ? 'minute' : 'hour',
    approximate: v.approx.list, excluded: own ? dim : null, items, total: rows.length, requests: total,
  }
}

/** Is there a facet of this dimension for the reader? */
export function checkFacet(f: Filter, dim: FilterDim) {
  if (!GROUP_COLS[dim]) throw new SepareError(400, 'bad_request', `No facets for "${dim}"`, { details: { dim }, hint: `Facets exist for ${GROUP_DIMS.join(', ')}` })
  if (dim === 'project' && f.project !== null) throw badRequest('Facets of project are only available on the instance analytics')
}

/** The name of a project in a group or facet. */
export const projectLabel = (app: App, value: string): string => (value === '-' ? 'Instance' : value === OTHER ? 'Other values' : app.admin.storedProject(value)?.name ?? value)

// ------------------------------------------------------------------------------------------------ usage (TES-363)
/** Count documents, assets and asset bytes per dataset of a project (one content snapshot). */
export function contentSnapshot(app: App, projectId: string) {
  const out: { dataset: string; documents: number; assets: number; assetBytes: number }[] = []
  for (const ds of app.admin.datasets(projectId)) {
    let documents = 0, assets = 0, assetBytes = 0
    try {
      for (const d of app.store.load(ds).values()) {
        const t = (d as { _type?: unknown })._type
        if (typeof t === 'string' && t.startsWith('separe.') && t.endsWith('Asset')) { assets++; const s = (d as { size?: unknown }).size; if (typeof s === 'number' && Number.isFinite(s)) assetBytes += s }
        else documents++
      }
    } catch { /* a dataset that cannot be loaded counts as empty */ }
    out.push({ dataset: ds.name, documents, assets, assetBytes })
  }
  return out
}

/** Take today's content snapshot of each project that has none yet (the daily job; also before a usage read). */
export async function snapshotContent(c: Collector, projectIds?: string[], now = Date.now()): Promise<void> {
  if (c.writesPaused()) return // TES-460: heavy maintenance holds analytics.db; today's snapshot is taken later
  const day = dayKey(now, 'UTC')
  const ids = projectIds ?? c.app.admin.listProjects().map((p) => p.id)
  for (const pid of ids) {
    try { if (!(await c.engine.read('hasContentDay', { project: pid, day }))) await c.engine.setContentDay(pid, day, contentSnapshot(c.app, pid), now) } catch { /* a project that disappeared */ }
  }
}

/**
 * Usage per month (like Sanity's project Usage page): requests (all, and by source), the cached share (query cache
 * hits and 304s), bytes out and MCP calls; plus documents, assets and asset bytes per dataset from the daily snapshot.
 */
export async function usage(c: Collector, f: Filter, months: number, tz: string, now = Date.now()) {
  if (!Number.isInteger(months) || months < 1 || months > 25) throw badRequest('months must be 1 to 25', { months }, 'Pass months=13 for a year and the current month')
  await snapshotContent(c, f.project === null ? undefined : f.project ? [f.project] : [], now)
  return c.read('usage', { f, months, tz, now })
}

export async function usageNumbers(store: ReportStore, { f, months, tz, now }: { f: Filter; months: number; tz: string; now: number }) {
  const starts: number[] = [startOfMonth(now, tz)]
  for (let i = 1; i < months; i++) starts.unshift(startOfMonth(starts[0] - 1, tz))
  const range = { from: starts[0], to: now }
  const idx = (ms: number) => { let lo = 0, hi = starts.length - 1; while (lo < hi) { const mid = (lo + hi + 1) >> 1; if (starts[mid] <= ms) lo = mid; else hi = mid - 1 } return lo }
  const out = starts.map((s, i) => ({
    month: monthKey(s, tz), from: new Date(s).toISOString(), to: new Date(i + 1 < starts.length ? starts[i + 1] : now).toISOString(), current: i === starts.length - 1,
    requests: 0, bySource: {} as Record<string, number>, cached: 0, cachedShare: null as number | null, bytes: 0, mcpCalls: 0,
    content: [] as { dataset: string; documents: number; assets: number; assetBytes: number; day: string }[],
  }))
  // Totals from the 0.31 rollups (they cover every month); sources from the filterable rollups.
  const legacy: Filter = { project: f.project, scope: f.scope, dataset: f.dataset, group: f.group, actorKind: f.actorKind }
  for (const x of await store.usageLegacyRows(legacy, range)) { const m = out[idx(x.h * 1000)]; m.requests += x.n; m.bytes += x.bytes; m.cached += x.cached }
  for (const x of await store.usageRows(legacy, range)) { const m = out[idx(x.h * 1000)]; m.bySource[x.source || 'other'] = (m.bySource[x.source || 'other'] ?? 0) + x.n }
  if (!f.scope) for (const x of await store.usageMcpRows(legacy, range)) out[idx(x.h * 1000)].mcpCalls += x.n
  for (const m of out) m.cachedShare = ratio(m.cached, m.requests)
  // Content: the last snapshot of each month, per dataset (summed over projects on the instance).
  const days = await store.contentDays(f.project, dayKey(starts[0], 'UTC'))
  const lastDay = new Map<string, string>()
  for (const d of days) { const k = `${idx(Date.parse(d.day + 'T12:00:00Z'))}|${d.project}`; if ((lastDay.get(k) ?? '') < d.day) lastDay.set(k, d.day) }
  const content = new Map<string, Map<string, { documents: number; assets: number; assetBytes: number; day: string }>>()
  for (const d of days) {
    const i = idx(Date.parse(d.day + 'T12:00:00Z'))
    if (lastDay.get(`${i}|${d.project}`) !== d.day) continue
    if (f.scope && !f.scope.includes(d.dataset)) continue
    if (f.dataset && d.dataset !== f.dataset) continue
    const byDs = content.get(String(i)) ?? new Map()
    content.set(String(i), byDs)
    const key = f.project === null ? `${d.project}/${d.dataset}` : d.dataset
    const x = byDs.get(key) ?? { documents: 0, assets: 0, assetBytes: 0, day: d.day }
    x.documents += d.documents; x.assets += d.assets; x.assetBytes += d.asset_bytes
    byDs.set(key, x)
  }
  out.forEach((m, i) => { m.content = [...(content.get(String(i)) ?? new Map())].map(([dataset, x]) => ({ dataset, ...x })).sort((a, b) => a.dataset.localeCompare(b.dataset)) })
  const latest = out[out.length - 1].content
  return {
    range: { from: new Date(starts[0]).toISOString(), to: new Date(now).toISOString(), tz, months },
    items: out, months: out,
    current: { requests: out[out.length - 1].requests, documents: latest.reduce((a, x) => a + x.documents, 0), assets: latest.reduce((a, x) => a + x.assets, 0), assetBytes: latest.reduce((a, x) => a + x.assetBytes, 0), datasets: latest },
  }
}

export const isFilterDim = (d: string): d is FilterDim => (FILTER_DIMS as readonly string[]).includes(d)
