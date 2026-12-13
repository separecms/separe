// WS-N: overview. 0.32 (TES-362): for operators, developers and admins at once. Health first (requests, error rate,
// p95, throughput, cache hits, firing alerts, each against the comparison period), then requests over time by source,
// errors and latency, the top endpoints, origins, clients, tags and document types (a click filters every view), the
// latest errors, and the busiest and slowest queries.
import type { MouseEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { AlertTriangle, ArrowRight, BarChart3, BellRing, CircleAlert, Gauge, Info, OctagonAlert, ShieldBan, Timer, Zap, Activity } from 'lucide-react'
import {
  analyticsKeys, COMPARE_LABEL, dimValueLabel, fmtBytes, fmtCount, fmtMs, fmtPct, fmtRate, SOURCE_LABEL,
  type Dim, type Facet, type Insight, type QuerySlim, type RequestRow,
} from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { AlertsSummary } from './alerts'
import { ApproximateNote, C, DrillValue, Kpi, ListSkeleton, Panel, RankedBars, SOURCE_COLOR, useExport, useFilters, useTabLink, METHOD_CLS, PALETTE, queryWithout } from './shared'
import { TimeChart, msAxis } from './charts'
import { requestColumns } from './Requests'

type Go = (tab: string, params?: Record<string, string>) => void
const TOP = 8

/** The firewall line under Firing alerts: blocked and rate-limited requests counted apart. */
const firewallLine = (blocked: number, limited: number) => {
  const parts = [blocked ? `${fmtCount(blocked)} blocked` : '', limited ? `${fmtCount(limited)} rate-limited` : ''].filter(Boolean)
  return parts.length ? `${parts.join(' · ')} by the firewall` : 'see Alerts'
}

export function OverviewTab({ go, alertsPath }: { go: Go; /** The project's alert settings; none on the instance page. */ alertsPath?: string }) {
  const src = useAnalyticsSource()
  const navigate = useNavigate()
  const { f, query, drill, clearAll, setRange } = useFilters()
  const link = useTabLink()
  const api = src.api
  const ov = useQuery({ queryKey: analyticsKeys.of(src.key, 'overview', query), queryFn: () => api.overview(query), refetchInterval: 60_000, placeholderData: (prev) => prev })
  const ts = useQuery({ queryKey: analyticsKeys.of(src.key, 'timeseries', query), queryFn: () => api.timeseries(query), refetchInterval: 60_000, placeholderData: (prev) => prev })
  const bySource = useQuery({
    queryKey: analyticsKeys.of(src.key, 'explore', { ...query, groupBy: ['source'], metrics: ['requests'] }),
    queryFn: () => api.explore({ ...query, groupBy: ['source'], metrics: ['requests'], pageSize: 10 }), refetchInterval: 60_000, placeholderData: (prev) => prev, retry: false,
  })
  const errQuery = f.dims.status ? query : { ...query, status: '4xx,5xx' }
  const errors = useQuery({ queryKey: analyticsKeys.of(src.key, 'requests', { ...errQuery, pageSize: TOP, sort: 'time' }), queryFn: () => api.requests({ ...errQuery, page: 1, pageSize: TOP, sort: 'time', order: 'desc' }), refetchInterval: 60_000, placeholderData: (prev) => prev })
  useExport({ view: 'timeseries', query, label: 'Requests over time' })
  if (ov.error) return <ErrorState error={ov.error} onRetry={() => ov.refetch()} />
  const o = ov.data
  const loading = !o
  const t = o?.totals
  const filtered = Object.keys(f.dims).length > 0 || !!f.q
  const alerts = o?.alerts && (o.alerts.firing.length > 0 || o.alerts.recent.length > 0) ? o.alerts : null
  if (o && !t!.requests && !o.previous.requests && !filtered && !alerts) return (
    <EmptyState icon={BarChart3} title="No requests in this period" variant="card"
      action={f.range !== '30d' ? <Button variant="outline" size="sm" onClick={() => setRange({ range: '30d' })}>Show the last 30 days</Button> : undefined}>
      {src.instance ? 'Requests to this server show up here within a few seconds: every project\'s API, sign-in, MCP and the management API.'
        : o.settings.enabled ? 'Requests to this project\'s API show up here within a few seconds: website queries, image requests, Studio and agent calls.' : 'Analytics is turned off for this project. Turn it on under Analytics › Settings.'}
    </EmptyState>
  )
  const seconds = o ? Math.max(1, (Date.parse(o.range.to) - Date.parse(o.range.from)) / 1000) : 1
  const cmpTitle = `Compared with ${f.compare === 'yearAgo' ? 'the same period a year ago' : 'the previous period of the same length'}`
  const firing = o?.alerts?.firing.length ?? 0

  // Requests over time by source (explore). TES-367: no fallback chart by status; without grouped statistics (traffic
  // older than the 0.32 rollups, or the explore view failing) the panel says so.
  const points = ts.data?.points ?? []
  const interval = ts.data?.range.interval ?? 900
  const ex = bySource.data
  const sourceSeries = ex?.seriesKeys.length ? ex.seriesKeys.map((s, i) => ({ key: `s_${s.key || 'none'}`, label: SOURCE_LABEL[s.key] ?? (s.key || '(none)'), color: SOURCE_COLOR[s.key] ?? PALETTE[i % PALETTE.length], raw: s.key })) : null
  const sourceData = sourceSeries ? ex!.points.map((p) => Object.fromEntries([['t', p.t], ...sourceSeries.map((s) => [s.key, p.values[s.raw]?.requests ?? 0])])) : null
  const cmpPoints = ts.data?.compare?.points
  // TES-766: the slow requests (the slow threshold, slowest first) of the whole period, or of one clicked time bucket.
  const slowMs = o?.settings.slowQueryMs
  const slowLink = (t0?: number) => link('requests', { ms: `${slowMs}..`, 'not.ms': null, sort: 'ms', order: 'desc', groupBy: null, live: null,
    ...(t0 !== undefined ? { range: null, from: new Date(t0).toISOString(), to: new Date(t0 + interval * 1000).toISOString() } : {}) })
  const series = points.map((x, i) => ({
    t: x.t, ok: x.s2 + x.s3, s4: x.s4, s5: x.s5, p50: x.p50, p95: x.p95, p99: x.p99, rate: x.requests ? Math.round(((x.s4 + x.s5) / x.requests) * 1000) / 10 : null,
    ...(cmpPoints?.[i] ? { p95c: cmpPoints[i].p95 } : {}),
  }))

  return (
    <div className="space-y-5">
      <ApproximateNote items={[...(o?.approximate ?? []), ...(bySource.data?.approximate ?? []).filter((a) => !o?.approximate?.some((x) => x.filter === a.filter))]} />
      {alerts && <AlertsSummary firing={alerts.firing} recent={alerts.recent} instance={src.instance} rulesPath={alertsPath} />}
      {!!o?.insights.length && <Insights items={o.insights} go={go} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-6" aria-label="Health">
        <Kpi loading={loading} icon={<Zap className="size-3.5" />} label="Requests" value={fmtCount(t?.requests)} change={o?.change.requests} changeTitle={cmpTitle}
          sub={o && <span>{fmtCount(o.previous.requests)} before</span>} />
        <Kpi loading={loading} icon={<CircleAlert className="size-3.5" />} label="Error rate" value={fmtPct(t?.errorRate)} change={o?.change.errorRate} trend="up-bad" changeTitle={cmpTitle}
          sub={t && <span>{fmtCount(t.s5)} 5xx · {fmtCount(t.s4)} 4xx</span>} onClick={() => go('requests', { status: '4xx,5xx' })} />
        <Kpi loading={loading} icon={<Timer className="size-3.5" />} label="p95 latency" value={fmtMs(t?.p95)} change={o?.change.p95} trend="up-bad" changeTitle={cmpTitle} sub={t && <span>p50 {fmtMs(t.p50)}</span>} />
        <Kpi loading={loading} icon={<Activity className="size-3.5" />} label="Throughput" value={t ? fmtRate(t.requests / seconds) : '–'} sub={t && <span>{fmtCount(Math.round((t.requests / seconds) * 60))}/min average</span>} />
        <Kpi loading={loading} icon={<Gauge className="size-3.5" />} label="Query cache hits" value={fmtPct(t?.cacheHitRatio, 0)} sub={t && <span>{fmtBytes(t.bytes)} sent</span>} />
        <Kpi loading={loading} icon={<BellRing className="size-3.5" />} label="Firing alerts" value={o ? String(firing) : '–'} onClick={alertsPath ? () => navigate(alertsPath) : undefined}
          className={cn(firing > 0 && 'border-red-500/40 bg-red-500/5')} sub={o && <span>{firewallLine(t!.blocked, t!.rateLimited)}</span>} />
      </div>
      {f.compare && <p className="-mt-2 text-xs text-muted-foreground">Changes compare with: {COMPARE_LABEL[f.compare].toLowerCase()}.</p>}

      <div className="grid gap-4 xl:grid-cols-3">
        <Panel title="Requests by source" description="Studio, websites, servers and SDKs, agents (MCP), the CLI and plugins" className="xl:col-span-2">
          {!sourceData && bySource.isLoading ? <Skeleton className="h-[240px]" /> : sourceSeries && sourceData
            ? <TimeChart label="Requests over time" data={sourceData} interval={ex!.interval} kind="bar" stacked height={240} series={sourceSeries} />
            : <NoGroupedData error={bySource.error} onRetry={() => bySource.refetch()} />}
        </Panel>
        <Panel title="Errors" description="4xx and 5xx responses">
          {ts.isLoading ? <Skeleton className="h-[240px]" /> : <TimeChart label="Errors over time" data={series} interval={interval} kind="bar" stacked height={240}
            series={[{ key: 's4', label: '4xx', color: C.warning }, { key: 's5', label: '5xx', color: C.critical }]} />}
        </Panel>
      </div>
      <Panel title="Latency" description={`${cmpPoints ? 'p50, p95 and p99; the dashed line is p95 in the comparison period' : 'p50, p95 and p99 of the response time'}. Click a point for its slow requests.`}
        actions={slowMs !== undefined && <Button variant="ghost" size="xs" asChild><Link to={slowLink()} data-testid="latency-slow-requests">Slow requests<ArrowRight /></Link></Button>}>
        {ts.isLoading ? <Skeleton className="h-[200px]" /> : <TimeChart label="Latency percentiles over time" data={series} interval={interval} kind="line" height={200} yFormat={(v) => fmtMs(v)} axisFormat={msAxis}
          onSelect={slowMs !== undefined ? (t0) => navigate(slowLink(t0)) : undefined}
          series={[{ key: 'p50', label: 'p50', color: C.aqua }, { key: 'p95', label: 'p95', color: C.orange }, { key: 'p99', label: 'p99', color: C.violet }, ...(cmpPoints ? [{ key: 'p95c', label: 'p95 before', color: C.slate, dashed: true }] : [])]} />}
      </Panel>

      {src.instance && (
        <Panel title="By project" description="Requests per project; click to narrow every view to one project">
          {loading ? <ListSkeleton /> : !o.projects?.length ? <p className="text-sm text-muted-foreground">No requests.</p> : (
            <RankedBars onSelect={(k, e) => drill('project', k || '-', e.altKey)}
              rows={o.projects.slice(0, 12).map((x) => ({ key: x.key, label: x.key ? <span>{x.name ?? x.key} <span className="font-mono text-xs text-muted-foreground">{x.key}</span></span> : <span className="text-muted-foreground">Instance (sign-in, project lists, unknown ids)</span>,
                value: x.requests, display: fmtCount(x.requests), extra: <span className="ml-2 text-xs">p95 {fmtMs(x.p95)}{x.errors ? ` · ${fmtPct(x.errors / x.requests)} err` : ''}</span> }))} />
          )}
        </Panel>
      )}

      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
        <Panel title="Top endpoints" actions={<Button variant="ghost" size="xs" onClick={() => go('requests', { groupBy: 'route' })}>All endpoints<ArrowRight /></Button>}>
          {loading ? <ListSkeleton /> : !o.routes.top.length ? <p className="text-sm text-muted-foreground">No requests.</p> : (
            <ul className="divide-y text-sm" aria-label="Top endpoints">
              {o.routes.top.slice(0, TOP).map((r) => (
                <li key={r.method + r.route} className="flex min-w-0 items-center gap-2 py-1.5">
                  <span className={cn('w-11 shrink-0 font-mono text-xs font-semibold', METHOD_CLS[r.method])}>{r.method}</span>
                  <DrillValue dim="route" value={r.route} className="min-w-0 flex-1" />
                  <span className="hidden shrink-0 text-xs text-muted-foreground tabular-nums sm:inline">p95 {fmtMs(r.p95)}</span>
                  <span className="w-12 shrink-0 text-right font-medium tabular-nums">{fmtCount(r.requests)}</span>
                </li>
              ))}
            </ul>
          )}
        </Panel>
        <FacetPanel dim="origin" title="Top origins" description="Sites the browser requests came from" go={go} />
        <FacetPanel dim="client" title="Top clients" description="SDKs, MCP clients, browsers and tools" go={go} />
        <FacetPanel dim="tag" title="Top tags" description="Request tags: which page or screen asked" go={go} />
        <FacetPanel dim="type" title="Top document types" description="Types the queries read and the writes touched" go={go} />
        <QueryList title="Slowest queries" description="By p95, at least 3 runs" items={o?.queries.slowest} loading={loading} metric={(q) => fmtMs(q.p95)} go={go} warnMs={o?.settings.slowQueryMs} />
      </div>

      <section className="min-w-0 space-y-2" aria-labelledby="recent-errors">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 id="recent-errors" className="text-sm font-semibold">Recent errors</h2>
          <Button variant="ghost" size="xs" asChild><Link to={link('requests', f.dims.status ? {} : { status: '4xx,5xx' })}>All errors<ArrowRight /></Link></Button>
        </div>
        <DataTable label="Recent errors" columns={recentCols(src)} rows={errors.data?.items} rowKey={(r) => String(r.id)} loading={errors.isLoading} error={errors.error} onRetry={() => errors.refetch()} dense maxHeight={null}
          rowHref={(r) => link('requests', {}, String(r.id))} rowLabel={(r) => `${r.method} ${r.path ?? r.route}, status ${r.status}`}
          empty={<p className="px-4 py-8 text-center text-sm text-muted-foreground">No errors in this period{filtered ? ' with these filters' : ''}.</p>} />
      </section>

      <div className="grid gap-4 lg:grid-cols-2">
        <QueryList title="Most frequent queries" items={o?.queries.top} loading={loading} metric={(q) => `${fmtCount(q.count)}×`} go={go} />
        <FirewallPanel blocked={t?.blocked} limited={t?.rateLimited} website={o?.firewall.website.blocked} rules={o?.firewall.topRules} loading={loading} />
      </div>
      {filtered && <p className="text-xs text-muted-foreground">Filtered view. <button type="button" className="underline underline-offset-4" onClick={() => clearAll()}>Clear all filters</button></p>}
    </div>
  )
}

/** The "Requests by source" panel without grouped statistics: why, and what still shows the traffic. */
function NoGroupedData({ error, onRetry }: { error: unknown; onRetry: () => void }) {
  if (error) return <ErrorState className="h-[240px] justify-center py-0" title="Requests by source could not be loaded" description="The totals above and the errors and latency charts still cover the period." error={error} onRetry={onRetry} />
  return (
    <EmptyState icon={BarChart3} variant="card" role="status" className="h-[240px] py-0" title={error ? 'Requests by source could not be loaded' : 'No requests grouped by source in this period'}
      action={!!error && <Button variant="outline" size="xs" onClick={onRetry}>Try again</Button>}>
      {error ? 'The totals above and the errors and latency charts still cover the period.'
        : 'Grouped statistics start with the upgrade to 0.32; older traffic is in the totals, the errors and latency charts and the request log.'}
    </EmptyState>
  )
}

function recentCols(src: ReturnType<typeof useAnalyticsSource>): Column<RequestRow>[] {
  const all = requestColumns({ instance: src.instance, projectName: src.projectName, withDate: true })
  const pick = ['time', 'status', 'path', 'source', 'ms']
  const cols = all.filter((c) => pick.includes(c.id))
  cols.splice(3, 0, { id: 'error', header: 'Error', showFrom: 'md', cell: (r) => <code className="block max-w-56 truncate font-mono text-xs text-red-700 dark:text-red-400" title={r.errorMessage ?? undefined}>{r.error ?? '–'}</code> })
  return cols
}

/** Top values of a dimension (facets of the current filters); a click filters, Alt-click excludes. */
function FacetPanel({ dim, title, description, go }: { dim: Dim; title: string; description: string; go: Go }) {
  const src = useAnalyticsSource()
  const { query, drill } = useFilters()
  const sq = queryWithout(query, dim)
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'facets', { dim, sq, limit: TOP }), queryFn: () => src.api.facets(dim, sq, TOP), refetchInterval: 60_000, placeholderData: (prev) => prev, retry: false })
  const rows: Facet[] = q.data ?? []
  const total = rows.reduce((a, r) => a + r.count, 0)
  return (
    <Panel title={title} description={description} actions={<Button variant="ghost" size="xs" onClick={() => go('requests', { groupBy: dim })}>Details<ArrowRight /></Button>}>
      {q.isLoading ? <ListSkeleton /> : q.isError ? <p className="text-sm text-muted-foreground">Not available on this server yet.</p> : !rows.length ? <p className="text-sm text-muted-foreground">Nothing recorded in this period.</p> : (
        <RankedBars label={title} onSelect={(k, e: MouseEvent) => drill(dim, k, e.altKey)}
          rows={rows.map((r) => ({ key: r.value, title: `Filter to ${r.value || '(none)'} (Alt-click to exclude)`, label: <span className={cn(dim !== 'source' && 'font-mono text-xs')}>{r.value === '' ? <span className="text-muted-foreground">(none)</span> : r.label ?? dimValueLabel(dim, r.value)}</span>,
            value: r.count, display: fmtCount(r.count), extra: total ? <span className="ml-2 inline-block w-9 text-right text-xs">{fmtPct(r.count / total, 0)}</span> : null }))} />
      )}
    </Panel>
  )
}

function FirewallPanel({ blocked, limited, website, rules, loading }: { blocked?: number; limited?: number; website?: number; rules?: { rule: string; action: string; source: string; count: number }[]; loading: boolean }) {
  const src = useAnalyticsSource()
  const any = (blocked ?? 0) + (limited ?? 0) + (website ?? 0) > 0
  return (
    <Panel title="Firewall" description={any ? 'Requests blocked or rate-limited in this period' : 'Nothing blocked in this period'}
      actions={src.firewallPath ? <Button variant="ghost" size="xs" asChild><Link to={src.firewallPath}>Firewall settings<ArrowRight /></Link></Button> : undefined}>
      {loading ? <ListSkeleton rows={2} /> : (
        <div className="space-y-3">
          <dl className="grid grid-cols-3 gap-2 text-center">
            {([['Blocked', blocked, 'text-red-700 dark:text-red-400'], ['Rate-limited', limited, 'text-amber-800 dark:text-amber-300'], ['At the website', website, '']] as const).map(([l, v, cls]) => (
              <div key={l} className="rounded-lg bg-muted/50 px-1 py-2"><dd className={cn('text-base font-semibold tabular-nums', !!v && cls)}>{fmtCount(v ?? 0)}</dd><dt className="text-[11px] text-muted-foreground">{l}</dt></div>
            ))}
          </dl>
          {!!rules?.length && (
            <ul className="flex flex-wrap gap-1.5 text-xs">
              {rules.slice(0, 6).map((r) => (
                <li key={r.source + r.action + r.rule} className="rounded-md border px-2 py-0.5 text-muted-foreground"><ShieldBan className="mr-1 inline size-3" />
                  <span className="font-mono text-foreground">{r.rule}</span> · {r.action.replace('_', ' ')} · {r.source === 'website' ? 'website' : 'CMS'} · <span className="tabular-nums">{fmtCount(r.count)}</span>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </Panel>
  )
}

const LEVEL = {
  critical: { icon: OctagonAlert, cls: 'border-red-500/40 bg-red-500/5', ic: 'text-red-600 dark:text-red-400', label: 'Critical' },
  warning: { icon: AlertTriangle, cls: 'border-amber-500/40 bg-amber-500/5', ic: 'text-amber-600 dark:text-amber-400', label: 'Warning' },
  info: { icon: Info, cls: 'border-sky-500/30 bg-sky-500/5', ic: 'text-sky-600 dark:text-sky-400', label: 'Note' },
}
function Insights({ items, go }: { items: Insight[]; go: Go }) {
  return (
    <ul className="grid gap-2 md:grid-cols-2" aria-label="Insights">
      {items.map((i, n) => {
        const l = LEVEL[i.level]
        return (
          <li key={i.code + n} className={cn('flex items-start gap-3 rounded-xl border p-3 text-sm', l.cls)}>
            <l.icon className={cn('mt-0.5 size-4 shrink-0', l.ic)} aria-label={l.label} />
            <div className="min-w-0 flex-1 space-y-0.5">
              <p className="font-medium break-words">{i.message}</p>
              {i.hint && <p className="text-muted-foreground">{i.hint}</p>}
            </div>
            {i.link && <Button variant="ghost" size="xs" className="shrink-0" onClick={() => go(i.link!.tab, i.link!.params)}>View<ArrowRight /></Button>}
          </li>
        )
      })}
    </ul>
  )
}

function QueryList({ title, description, items, loading, metric, go, warnMs }: { title: string; description?: string; items?: QuerySlim[]; loading: boolean; metric: (q: QuerySlim) => string; go: Go; warnMs?: number }) {
  return (
    <Panel title={title} description={description} actions={<Button variant="ghost" size="xs" onClick={() => go('queries')}>All queries<ArrowRight /></Button>}>
      {loading ? <ListSkeleton /> : !items?.length ? <p className="text-sm text-muted-foreground">No GROQ queries in this period.</p> : (
        <ul className="divide-y">
          {items.slice(0, TOP).map((q) => (
            <li key={q.fingerprint}>
              <button type="button" onClick={() => go('queries', { fingerprint: q.fingerprint })} className="flex w-full min-w-0 items-center gap-3 rounded-md py-1.5 text-left hover:bg-muted/50 focus-visible:outline-2 focus-visible:outline-ring">
                <code className="min-w-0 flex-1 truncate font-mono text-xs" title={q.text}>{q.text}</code>
                {!!q.errors && <span className="shrink-0 text-xs text-red-700 dark:text-red-400">{q.errors} err</span>}
                <span className={cn('shrink-0 text-sm font-medium tabular-nums', warnMs && (q.p95 ?? 0) >= warnMs && 'text-amber-800 dark:text-amber-300')}>{metric(q)}</span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </Panel>
  )
}
