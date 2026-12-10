// TES-517 (0.70): Analytics › Requests grouped by a dimension (it absorbed the Explore, Endpoints, Sources and Agents
// tabs). Totals, requests over time by the largest groups and a server-paged, sortable table of every group with
// errors, latency, data and cache hits, each against the comparison period. A row opens the request log of that
// group. The export holds exactly this table. GET …/analytics/explore (MCP query_analytics,
// which also takes two dimensions, other metrics and a bucket size).
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Layers } from 'lucide-react'
import { analyticsKeys, DIM, fmtMetric, METRIC, type Dim, type ExploreRow, type MetricId } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { ApproximateNote, C, Delta, PALETTE, Panel, relChange, SOURCE_COLOR, useExport, useFilters, useTabLink } from './shared'
import { TimeChart } from './charts'
import type { Series } from './charts'

const CHART_SERIES = 8
/** What every group shows; the chart draws the first. TES-766: p50, p95 and the slowest request, each sortable. */
const METRICS: MetricId[] = ['requests', 'errors', 'errorRate', 'p50', 'p95', 'maxMs', 'bytes', 'cacheHitRatio']
const LATENCY: string[] = ['p50', 'p95', 'maxMs']
const CHART: MetricId = 'requests'

/** Chart and table of the requests grouped by one dimension. */
export function GroupedRequests({ by }: { by: Dim }) {
  const src = useAnalyticsSource()
  const { query, f, clearAll } = useFilters()
  const link = useTabLink()
  const groupBy = useMemo(() => [by], [by])
  const metrics = METRICS, chart = CHART, compare = !!f.compare
  const plural = (DIM[by].plural ?? DIM[by].label).toLowerCase()
  const t = useTableState({ defaultSort: 'requests', defaultPageSize: 25 })
  const args = { ...query, groupBy, metrics, seriesLimit: CHART_SERIES, ...t.query }
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'explore', args), queryFn: () => src.api.explore(args), placeholderData: (prev) => prev, retry: false })
  useExport({ view: 'explore', query: { ...query, groupBy: by, metrics: metrics.join(','), sort: t.sort, order: t.order }, label: `Requests by ${DIM[by].label.toLowerCase()}` })
  const d = q.data
  const { data, series, more } = useMemo(() => {
    if (!d) return { data: [], series: [] as Series[], more: 0 }
    const keys = d.seriesKeys
    const s: Series[] = keys.map((k, i) => ({
      key: `g${i}`, label: k.other ? 'Other' : labelOf(by, k.group[by] ?? '', src.projectName),
      color: k.other ? C.slate : by === 'source' ? SOURCE_COLOR[k.key] ?? PALETTE[i % PALETTE.length] : PALETTE[i % PALETTE.length],
    }))
    const rows = d.points.map((p) => {
      const o: Record<string, unknown> = { t: p.t }
      keys.forEach((k, j) => { o[`g${j}`] = p.values[k.key]?.[chart] ?? 0 })
      return o
    })
    return { data: rows, series: s, more: d.seriesKeys.some((k) => k.other) ? d.table.total : 0 }
  }, [d, chart, by, src.projectName])
  const filtered = Object.keys(f.dims).length > 0 || !!f.q
  const cols: Column<ExploreRow>[] = [
    ...groupBy.map((g, i): Column<ExploreRow> => ({
      id: `g_${g}`, header: DIM[g].label, sortable: false, primary: i === 0,
      cell: (r) => <span className={cn('block max-w-[20rem] min-w-0 truncate', DIM[g].mono && 'font-mono text-xs', !r.group[g] && 'text-muted-foreground')} title={r.group[g] || undefined}>{r.group[g] ? r.labels?.[g] ?? labelOf(g, r.group[g], src.projectName) : '(none)'}</span>,
    })),
    ...metrics.map((m, i): Column<ExploreRow> => ({
      id: m, header: METRIC[m].short, title: METRIC[m].hint, align: 'right', sortable: true, showFrom: m === 'requests' || m === 'p95' ? undefined : m === 'errors' || m === 'maxMs' ? 'sm' : i >= 6 ? 'xl' : 'md',
      cell: (r) => (
        <span className="inline-flex flex-col items-end">
          <span className={cn('tabular-nums', i === 0 && 'font-medium')}>{fmtMetric(m, r[m])}</span>
          {compare && r.compare && <CompareCell m={m} cur={r[m]} prev={r.compare[m]} />}
        </span>
      ),
    })),
  ]
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return (
    <div className="space-y-4" data-testid="requests-grouped" data-group={by}>
      <ApproximateNote items={d?.approximate} />
      {d?.totals && <Totals metrics={metrics} totals={d.totals} prev={compare ? d.compareTotals : undefined} />}
      <Panel title={`Requests by ${DIM[by].label.toLowerCase()}`}
        description={more ? `The ${CHART_SERIES} largest ${plural} and the rest as Other; the table has all ${more}.` : compare ? 'The comparison is in the table.' : undefined}>
        {!d ? <Skeleton className="h-[260px]" /> : !d.points.length ? <p className="py-16 text-center text-sm text-muted-foreground">No data in this period.</p>
          : <TimeChart label={`Requests by ${DIM[by].label.toLowerCase()}`} data={data} interval={d.interval} kind="bar" stacked height={260} series={series}
              yFormat={(v) => fmtMetric(chart, v)} axisFormat={(v) => fmtMetric(chart, v)} />}
      </Panel>
      <DataTable label={`Requests by ${DIM[by].label.toLowerCase()}`} columns={cols} rows={d?.table.items} total={d?.table.total} rowKey={(r) => r.key} state={t}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} itemLabel={plural} pageKeys
        rowHref={(r) => link('requests', { groupBy: null, live: null, ...(r.group[by] && r.group[by] !== '(other)' ? { [by]: r.group[by], [`not.${by}`]: null } : {}),
          // Sorted by latency: the group's slowest requests first.
          ...(LATENCY.includes(t.sort ?? '') ? { sort: 'ms', order: 'desc' } : { sort: null, order: null }) })}
        rowLabel={(r) => `${r.group[by] ? r.labels?.[by] ?? labelOf(by, r.group[by], src.projectName) : '(none)'}: ${fmtMetric('requests', r.requests)} requests`}
        rowProps={(r) => ({ 'data-group-value': r.group[by] ?? '' })}
        empty={<EmptyState icon={Layers} title={filtered ? 'Nothing matches these filters' : 'No requests in this period'} action={filtered ? <Button size="sm" variant="outline" onClick={() => clearAll()}>Clear filters</Button> : undefined}>Pick another period or group.</EmptyState>}
        footer={LATENCY.includes(t.sort ?? '') ? 'A row opens the requests of that group, slowest first.' : 'A row opens the requests of that group.'} />
    </div>
  )
}

function labelOf(dim: Dim, value: string, projectName?: (id: string) => string | null): string {
  if (dim === 'project') return value === '' ? 'Instance traffic' : projectName?.(value) ?? value
  return DIM[dim].values?.find((v) => v.value === value)?.label ?? (value === '' ? '(none)' : value)
}

function CompareCell({ m, cur, prev }: { m: MetricId; cur: number | null | undefined; prev: number | null | undefined }) {
  const c = relChange(cur, prev)
  return (
    <span className="text-[11px] text-muted-foreground tabular-nums" title={`Before: ${fmtMetric(m, prev)}`}>
      {c == null ? (prev == null || prev === 0 ? (cur ? 'new' : '') : `was ${fmtMetric(m, prev)}`) : <Delta change={c} trend={METRIC[m].better === 'up' ? 'up-good' : METRIC[m].better === 'down' ? 'up-bad' : 'neutral'} />}
    </span>
  )
}

function Totals({ metrics, totals, prev }: { metrics: MetricId[]; totals: Partial<Record<MetricId, number | null>>; prev?: Partial<Record<MetricId, number | null>> }) {
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4 2xl:grid-cols-8" aria-label="Totals">
      {metrics.map((m) => {
        const c = prev ? relChange(totals[m], prev[m]) : null
        return (
          <div key={m} className="min-w-0 rounded-xl border bg-card px-3 py-2">
            <dt className="truncate text-xs text-muted-foreground" title={METRIC[m].hint}>{METRIC[m].label}</dt>
            <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold tabular-nums">{fmtMetric(m, totals[m])}
              {c != null && <span className="text-xs font-normal"><Delta change={c} trend={METRIC[m].better === 'up' ? 'up-good' : METRIC[m].better === 'down' ? 'up-bad' : 'neutral'} /></span>}</dd>
          </div>
        )
      })}
    </dl>
  )
}
