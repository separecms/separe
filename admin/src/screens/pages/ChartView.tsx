// TES-522: the chart layout of a view: how many documents (or the sum of a number field) per value of a field, as bars or
// a line, read-only. The numbers are the server's (the rows answer's `chart`, over every matching document, with the
// view's filters and the search); the chart is the analytics screens' own: the shadcn chart component on recharts, in
// this layout's chunk. Many groups, or a narrow pane, draw horizontal bars. The table under the chart has the exact
// numbers (the screen reader and keyboard path).
import { useMemo } from 'react'
import { Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { ChartColumn } from 'lucide-react'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { fieldById } from './fields'
import { LayoutBar, useWidth, type LayoutViewProps } from './layoutParts'

const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

export function ChartView({ s, b, label }: LayoutViewProps) {
  const [ref, width] = useWidth<HTMLDivElement>()
  const narrow = width > 0 && width < 640
  const { first, rowsQ } = b
  const chart = first?.chart
  const by = chart ? fieldById(s.fields, chart.by).label : s.draft?.chart?.by ?? ''
  const sumLabel = chart?.sum ? fieldById(s.fields, chart.sum).label : null
  const measure = chart?.measure === 'sum' && sumLabel ? `Sum of ${sumLabel}` : 'Documents'
  const data = useMemo(() => (chart?.buckets ?? []).map((x, i) => ({ key: `b${i}`, label: x.label, value: chart?.measure === 'sum' ? x.sum ?? 0 : x.count, count: x.count })), [chart])
  const config: ChartConfig = { value: { label: measure, theme: { light: '#2b3fd8', dark: '#afc0ff' } } }
  const line = chart?.type === 'line'
  const horizontal = !line && (narrow || data.length > 10)
  const height = horizontal ? Math.max(200, data.length * 30 + 40) : narrow ? 240 : 320
  const name = `${measure} by ${by}: ${label}`

  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-y-auto" data-testid="view-chart" data-type={chart?.type ?? s.draft?.chart?.type ?? 'bar'}>
      {rowsQ.isLoading ? (
        <div className="space-y-3 p-4" aria-busy="true" data-testid="view-chart-loading"><Skeleton className="h-5 w-48" /><Skeleton className="h-72 w-full" /></div>
      ) : !chart ? (
        <EmptyState icon={ChartColumn} className="my-8" title="This chart cannot be drawn">Pick a field to group by in the view's settings.</EmptyState>
      ) : chart.total === 0 ? (
        <EmptyState icon={ChartColumn} className="my-8" title="Nothing to chart" data-testid="view-chart-empty">No document matches this view.</EmptyState>
      ) : (
        <>
          <LayoutBar>
            <p className="text-sm text-muted-foreground" data-testid="view-chart-summary">
              <span className="font-medium text-foreground">{measure}</span> by <span className="font-medium text-foreground">{by}</span> · {chart.total.toLocaleString()} document{chart.total === 1 ? '' : 's'}
            </p>
          </LayoutBar>
          <div className={cn('px-3 sm:px-4', rowsQ.isPlaceholderData && 'opacity-60 transition-opacity')}>
            <ChartContainer config={config} className="aspect-auto w-full" style={{ height }} role="img" aria-label={name} data-testid="view-chart-canvas">
              {line ? (
                <LineChart data={data} margin={{ top: 8, right: 12, left: 0, bottom: 0 }} accessibilityLayer>
                  <CartesianGrid vertical={false} strokeOpacity={0.6} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
                  <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={(v) => compact.format(Number(v))} allowDecimals={chart.measure === 'sum'} />
                  <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
                  <Line dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} isAnimationActive={false} />
                </LineChart>
              ) : horizontal ? (
                <BarChart data={data} layout="vertical" margin={{ top: 4, right: 16, left: 0, bottom: 0 }} accessibilityLayer>
                  <CartesianGrid horizontal={false} strokeOpacity={0.6} />
                  <XAxis type="number" tickLine={false} axisLine={false} tickFormatter={(v) => compact.format(Number(v))} allowDecimals={chart.measure === 'sum'} />
                  <YAxis type="category" dataKey="label" tickLine={false} axisLine={false} width={narrow ? 96 : 160} tickFormatter={(v: string) => (v.length > (narrow ? 14 : 24) ? `${v.slice(0, narrow ? 13 : 23)}…` : v)} />
                  <ChartTooltip cursor={{ fillOpacity: 0.4 }} content={<ChartTooltipContent indicator="dot" />} />
                  <Bar dataKey="value" fill="var(--color-value)" radius={[0, 3, 3, 0]} maxBarSize={28} isAnimationActive={false} />
                </BarChart>
              ) : (
                <BarChart data={data} margin={{ top: 8, right: 8, left: 0, bottom: 0 }} accessibilityLayer>
                  <CartesianGrid vertical={false} strokeOpacity={0.6} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} interval={0} tickFormatter={(v: string) => (v.length > 14 ? `${v.slice(0, 13)}…` : v)} />
                  <YAxis tickLine={false} axisLine={false} width={48} tickFormatter={(v) => compact.format(Number(v))} allowDecimals={chart.measure === 'sum'} />
                  <ChartTooltip cursor={{ fillOpacity: 0.4 }} content={<ChartTooltipContent indicator="dot" />} />
                  <Bar dataKey="value" fill="var(--color-value)" radius={[3, 3, 0, 0]} maxBarSize={72} isAnimationActive={false} />
                </BarChart>
              )}
            </ChartContainer>
          </div>
          <div className="mx-3 my-4 overflow-x-auto rounded-lg border sm:mx-4">
            <table className="w-full text-sm" data-testid="view-chart-table">
              <caption className="sr-only">{name}</caption>
              <thead className="bg-muted/40 text-xs text-muted-foreground">
                <tr><th scope="col" className="px-3 py-2 text-left font-medium">{by}</th><th scope="col" className="px-3 py-2 text-right font-medium">Documents</th>{chart.measure === 'sum' && <th scope="col" className="px-3 py-2 text-right font-medium">{measure}</th>}</tr>
              </thead>
              <tbody className="divide-y">
                {chart.buckets.map((x, i) => (
                  <tr key={i} data-testid="view-chart-row">
                    <th scope="row" className={cn('max-w-0 truncate px-3 py-1.5 text-left font-normal', x.value === null && 'text-muted-foreground')}>{x.label}</th>
                    <td className="px-3 py-1.5 text-right tabular-nums">{x.count.toLocaleString()}</td>
                    {chart.measure === 'sum' && <td className="px-3 py-1.5 text-right tabular-nums">{nf.format(x.sum ?? 0)}</td>}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}
