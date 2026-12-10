// 0.32 (TES-363): Analytics › Usage, like Sanity's project usage page. Requests per calendar month (in the chosen time
// zone) by source, month over month, the cached share, data sent and MCP calls; and the content per dataset
// (documents, assets and asset storage, from a daily snapshot). GET …/analytics/usage (MCP get_analytics_usage).
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { CalendarRange, Database, HardDriveDownload, Bot, Zap } from 'lucide-react'
import { analyticsKeys, type ApiQuery, fmtBytes, fmtCount, fmtExact, fmtMonth, fmtPct, SOURCE_LABEL, SOURCES, type UsageDataset, type UsageMonth } from '@/lib/analytics'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { DataTable, pageRows, useTableState, type Column } from '@/components/app/data-table'
import { ago, fullDate } from '@/lib/time'
import { useAnalyticsSource } from './source'
import { ApproximateNote, C, Delta, Kpi, Panel, relChange, SOURCE_COLOR, useExport, useFilters } from './shared'
import { TimeChart } from './charts'

const SPANS = [['3', '3 months'], ['6', '6 months'], ['13', '13 months']] as const
const monthT = (key: string) => { const [y, m] = key.split('-').map(Number); return Date.UTC(y, (m || 1) - 1, 1) }

export function UsageTab() {
  const src = useAnalyticsSource()
  // Usage counts every source (the chart shows the Studio's share), so the default hidden sources are not sent: it would
  // only bring a "filter not applied" note on every visit. A source filter someone picked is sent, and noted.
  const { queryWithHidden: query, params, set } = useFilters()
  const months = SPANS.some(([k]) => k === params.get('months')) ? params.get('months')! : '13'
  // Calendar months: the period filter does not apply; the time zone and the other dimension filters do.
  const args = useMemo(() => { const q: ApiQuery = { ...query, months }; delete q.range; delete q.from; delete q.to; delete q.compare; return q }, [query, months])
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'usage', args), queryFn: () => src.api.usage(args), placeholderData: (prev) => prev, retry: false })
  const mt = useTableState({ key: 'months.', defaultSort: 'month', defaultPageSize: 25 })
  const dt = useTableState({ key: 'datasets.', defaultSort: 'documents', defaultPageSize: 25 })
  useExport({ view: 'usage', query: args, label: 'Monthly usage' })
  const d = q.data
  const list = d?.months ?? []
  const cur = list[list.length - 1], prev = list[list.length - 2]
  const sources = SOURCES.filter((s) => list.some((m) => (m.bySource[s] ?? 0) > 0))
  // Requests without a recorded source (months before 0.32): their own grey part of the bar, so totals stay right.
  const unsourced = (m: UsageMonth) => Math.max(0, m.requests - SOURCES.reduce((a, s) => a + (m.bySource[s] ?? 0), 0))
  const anyUnsourced = list.some((m) => unsourced(m) > 0)
  const chartData = list.map((m) => ({ t: monthT(m.month), ...Object.fromEntries(sources.map((s) => [s, m.bySource[s] ?? 0])), ...(anyUnsourced ? { unsourced: unsourced(m) } : {}) }))
  const chartSeries = [...sources.map((s) => ({ key: s, label: SOURCE_LABEL[s] ?? s, color: SOURCE_COLOR[s] })), ...(anyUnsourced ? [{ key: 'unsourced', label: 'Source not recorded', color: C.slate }] : [])]
  const withPrev = list.map((m, i) => ({ ...m, change: i > 0 ? relChange(m.requests, list[i - 1].requests) : null }))
  const monthsPage = pageRows(withPrev, mt, (m, k) => (k === 'month' ? m.month : k === 'change' ? m.change : k.startsWith('src.') ? m.bySource[k.slice(4)] ?? 0 : (m as unknown as Record<string, unknown>)[k]))
  const dsPage = pageRows(d?.datasets, dt, (x, k) => (x as unknown as Record<string, unknown>)[k])
  const monthCols: Column<UsageMonth & { change: number | null }>[] = [
    { id: 'month', header: 'Month', sortable: true, cell: (m) => <span className="font-medium whitespace-nowrap">{fmtMonth(m.month, true)}{m === cur && <span className="ml-1.5 text-xs font-normal text-muted-foreground">so far</span>}</span> },
    { id: 'requests', header: 'Requests', align: 'right', sortable: true, cell: (m) => <span className="font-medium tabular-nums" title={fmtExact(m.requests)}>{fmtCount(m.requests)}</span> },
    { id: 'change', header: 'vs month before', align: 'right', sortable: true, showFrom: 'md', cell: (m) => (m.change == null ? <span className="text-muted-foreground">–</span> : <Delta change={m.change} trend="neutral" title="Compared with the month before" />) },
    ...sources.map((s): Column<UsageMonth & { change: number | null }> => ({ id: `src.${s}`, header: SOURCE_LABEL[s] ?? s, align: 'right', sortable: true, showFrom: '3xl', cell: (m) => <span className="tabular-nums text-muted-foreground">{fmtCount(m.bySource[s] ?? 0)}</span> })),
    { id: 'cachedShare', header: 'Cached', align: 'right', sortable: true, showFrom: 'lg', title: 'Share of query requests answered from the cache', cell: (m) => <span className="tabular-nums">{fmtPct(m.cachedShare, 0)}</span> },
    { id: 'bytes', header: 'Data out', align: 'right', sortable: true, showFrom: 'sm', cell: (m) => <span className="tabular-nums">{fmtBytes(m.bytes)}</span> },
    { id: 'mcpCalls', header: 'MCP calls', align: 'right', sortable: true, showFrom: 'xl', cell: (m) => <span className="tabular-nums">{fmtCount(m.mcpCalls)}</span> },
  ]
  const dsCols: Column<UsageDataset>[] = [
    { id: 'dataset', header: 'Dataset', sortable: true, firstOrder: 'asc', cell: (x) => <span className="font-mono text-xs">{x.dataset}</span> },
    { id: 'documents', header: 'Documents', align: 'right', sortable: true, cell: (x) => <span className="tabular-nums">{fmtExact(x.documents)}</span> },
    { id: 'assets', header: 'Assets', align: 'right', sortable: true, cell: (x) => <span className="tabular-nums">{fmtExact(x.assets)}</span> },
    { id: 'assetBytes', header: 'Asset storage', align: 'right', sortable: true, showFrom: 'sm', cell: (x) => <span className="tabular-nums">{fmtBytes(x.assetBytes)}</span> },
  ]
  if (q.error) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  return (
    <div className="space-y-5">
      <ApproximateNote items={d?.approximate} />
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-sm text-muted-foreground">Calendar months in your time zone. The current month counts so far.</p>
        <ToggleGroup type="single" variant="outline" size="sm" value={months} onValueChange={(v) => v && set({ months: v === '13' ? null : v })} aria-label="Months">
          {SPANS.map(([k, l]) => <ToggleGroupItem key={k} value={k} className="px-2.5 text-xs">{l}</ToggleGroupItem>)}
        </ToggleGroup>
      </div>
      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <Kpi loading={!d} icon={<Zap className="size-3.5" />} label={cur ? `Requests in ${fmtMonth(cur.month)}` : 'Requests this month'} value={fmtCount(cur?.requests ?? 0)} change={cur && prev ? relChange(cur.requests, prev.requests) : null} changeTitle="Compared with the whole month before" sub={prev && <span>{fmtCount(prev.requests)} in {fmtMonth(prev.month)}</span>} />
        <Kpi loading={!d} icon={<HardDriveDownload className="size-3.5" />} label="Data out" value={fmtBytes(cur?.bytes ?? 0)} change={cur && prev ? relChange(cur.bytes, prev.bytes) : null} changeTitle="Compared with the whole month before" />
        <Kpi loading={!d} icon={<Bot className="size-3.5" />} label="MCP calls" value={fmtCount(cur?.mcpCalls ?? 0)} change={cur && prev ? relChange(cur.mcpCalls, prev.mcpCalls) : null} changeTitle="Compared with the whole month before" />
        <Kpi loading={!d} icon={<Database className="size-3.5" />} label="Documents" value={fmtCount(d?.datasets.reduce((a, x) => a + (x.documents ?? 0), 0))} sub={d && <span>{fmtCount(d.datasets.reduce((a, x) => a + (x.assets ?? 0), 0))} assets · {fmtBytes(d.datasets.reduce((a, x) => a + (x.assetBytes ?? 0), 0))}</span>} />
      </div>
      <Panel title="Requests per month" description="By source">
        {!d ? <Skeleton className="h-[240px]" /> : !list.length ? <EmptyState icon={CalendarRange} title="No usage recorded yet">Months appear here as requests are recorded.</EmptyState> : (
          <TimeChart label="Requests per month" data={chartData} interval={30 * 86400} kind="bar" stacked height={240} timeFormat={(t, long) => fmtMonth(new Date(t).toISOString().slice(0, 7), long)}
            series={chartSeries} />
        )}
      </Panel>
      <section className="min-w-0 space-y-2" aria-labelledby="usage-months">
        <h2 id="usage-months" className="text-sm font-semibold">Month by month</h2>
        <DataTable label="Usage per month" columns={monthCols} rows={monthsPage.rows} total={monthsPage.total} rowKey={(m) => m.month} state={mt} loading={!d} itemLabel="months" maxHeight={null} hidePager={(monthsPage.total ?? 0) <= mt.pageSize}
          empty={<p className="px-4 py-8 text-center text-sm text-muted-foreground">No months recorded yet.</p>} />
      </section>
      <section className="min-w-0 space-y-2" aria-labelledby="usage-content">
        <h2 id="usage-content" className="text-sm font-semibold">Content per dataset {d?.snapshotAt && <span className="font-normal text-muted-foreground" title={fullDate(d.snapshotAt)}>· counted {ago(d.snapshotAt)}</span>}</h2>
        <DataTable label="Content per dataset" columns={dsCols} rows={dsPage.rows} total={dsPage.total} rowKey={(x) => x.dataset} state={dt} loading={!d} itemLabel="datasets" maxHeight={null} hidePager={(dsPage.total ?? 0) <= dt.pageSize}
          empty={<p className="px-4 py-8 text-center text-sm text-muted-foreground">No snapshot yet: the server counts documents and assets once a day.</p>} />
      </section>
    </div>
  )
}
