// TES-522: the chart layout of a view: how many documents (or the sum of a number field) per value of a field, read-only.
// The numbers are the server's (the rows answer's `chart`, over every matching document, with the view's filters and
// the search).
// TES-863: one ranked list of the groups, sized to its data: each group's label, a bar in the theme's colour, its number
// and its share of the documents (a sum: its document count). Every group is a link (Tab, Enter) to the list filtered
// to it, in the view the person came from (else a table or a list view): the field's first-level Filter entry
// ("Categories is any of News"), "Not set" for "No value", a month as the Date filter. A line chart (a measure over
// time) draws the shared chart component above the same list. A field with several values per document (categories,
// tags) counts a document in each of its groups, and the header says so.
import { useMemo } from 'react'
import { Link } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { Line, LineChart, CartesianGrid, XAxis, YAxis, LabelList } from 'recharts'
import { ChartColumn } from 'lucide-react'
import { ChartContainer, ChartTooltip, ChartTooltipContent, type ChartConfig } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { EmptyState, ErrorState } from '@/components/app/common'
import { cn } from '@/lib/utils'
import { unitOf } from '@/lib/schema'
import { writeContentList } from '@/lib/content-screens'
import { dateFieldOptions, formatDateFilter } from '@/lib/datefilter'
import type { ViewChartData } from '@/lib/types'
import { fieldById } from './fields'
import { entryOf, groupValue, writeEntry, type FilterItem } from './fieldFilters'
import { LayoutBar, type LayoutViewProps } from './layoutParts'

const nf = new Intl.NumberFormat('en', { maximumFractionDigits: 2 })
const compact = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })
const pct = new Intl.NumberFormat('en', { style: 'percent', maximumFractionDigits: 0 })
const MONTH = /^\d{4}-\d{2}$/

/** The last day of a 'YYYY-MM' month, and the first day of the next. */
const monthEnd = (m: string) => { const [y, mo] = m.split('-').map(Number); return `${m}-${String(new Date(Date.UTC(y, mo, 0)).getUTCDate()).padStart(2, '0')}` }
const nextMonth = (m: string) => { const [y, mo] = m.split('-').map(Number); return mo === 12 ? `${y + 1}-01-01` : `${y}-${String(mo + 1).padStart(2, '0')}-01` }

export function ChartView({ s, b, label }: LayoutViewProps) {
  const { first, rowsQ } = b
  const [params] = useSearchParams()
  const chart = first?.chart as ViewChartData | undefined
  const byField = chart ? fieldById(s.fields, chart.by) : null
  const by = byField?.label ?? s.draft?.chart?.by ?? ''
  const sumLabel = chart?.sum ? fieldById(s.fields, chart.sum).label : null
  const sum = chart?.measure === 'sum' && !!sumLabel
  const measure = sum ? `Sum of ${sumLabel}` : 'Documents'
  const unit = unitOf(s.typeDef)
  const units = (n: number) => `${n.toLocaleString()} ${unit}${n === 1 ? '' : 's'}`
  const data = useMemo(() => (chart?.buckets ?? []).map((x, i) => ({ key: `b${i}`, label: x.label, value: sum ? x.sum ?? 0 : x.count, count: x.count, raw: x.value })), [chart, sum])
  const config: ChartConfig = { value: { label: measure, color: 'var(--primary)' } }
  const line = chart?.type === 'line'
  const name = `${measure} by ${by}: ${label}`
  const max = Math.max(1, ...data.map((d) => d.value))
  const total = sum ? data.reduce((n, d) => n + d.value, 0) : chart?.total ?? 0
  // A document in two groups counts in both: the groups add up to more than the documents.
  const multi = !!chart && chart.buckets.reduce((n, x) => n + x.count, 0) > chart.total

  // TES-863: where a group leads: the list in the view the person came from, filtered to the group.
  const entry = byField ? entryOf(byField) : null
  const target = s.listView()
  const hrefOf = (raw: unknown): string | null => {
    if (!target || !byField) return null
    const base = (s.draft?.filter ?? []) as FilterItem[]
    let next = new URLSearchParams(params)
    next.set('view', target.id)
    const dateField = byField.field?.type === 'date' || byField.field?.type === 'datetime' || byField.id === '_createdAt' || byField.id === '_updatedAt'
    if (dateField) {
      if (typeof raw !== 'string' || !MONTH.test(raw)) return null
      // A date the list's Date filter offers (published, updated, created, last edited) goes there; another date field
      // becomes two filter rows (on or after the 1st, before the next month).
      if (dateFieldOptions([s.typeDef]).some((o) => o.field === byField.id)) {
        next = writeContentList(next, { filter: base.length ? base as never : null, sort: null, date: formatDateFilter({ field: byField.id, preset: 'custom', from: `${raw}-01`, to: monthEnd(raw) }) })
      } else {
        next = writeContentList(next, { filter: [...base, { field: byField.id, op: '>=', value: `${raw}-01` }, { field: byField.id, op: '<', value: nextMonth(raw) }] as never, sort: null })
      }
      return `?${next}`
    }
    const v = entry ? groupValue(entry, raw) : null
    if (!entry || v === null) return null
    next = writeContentList(next, { filter: writeEntry(base, entry, { in: [v], not: [] }) as never, sort: null })
    return `?${next}`
  }

  return (
    <div className="min-h-0 flex-1 overflow-y-auto" data-testid="view-chart" data-type={chart?.type ?? s.draft?.chart?.type ?? 'bar'}>
      {rowsQ.isLoading ? (
        <div className="max-w-3xl space-y-3 p-4" aria-busy="true" data-testid="view-chart-loading">
          <Skeleton className="h-5 w-56" />
          {Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-7" style={{ width: `${90 - i * 15}%` }} />)}
        </div>
      ) : rowsQ.error && !chart ? (
        <ErrorState className="m-4" error={rowsQ.error} onRetry={() => rowsQ.refetch()} />
      ) : !chart ? (
        <EmptyState icon={ChartColumn} className="my-8" title="This chart cannot be drawn">Pick a field to group by in the view's settings.</EmptyState>
      ) : chart.total === 0 ? (
        <EmptyState icon={ChartColumn} className="my-8" title="No documents to count" data-testid="view-chart-empty">No {unit} matches this view.</EmptyState>
      ) : (
        <div className={cn('max-w-3xl', rowsQ.isPlaceholderData && 'opacity-60 transition-opacity')}>
          <LayoutBar className="py-3 sm:px-5">
            <div className="flex w-full flex-wrap items-end justify-between gap-x-6 gap-y-1">
              <div className="min-w-0 space-y-0.5" data-testid="view-chart-summary">
                <h3 className="text-sm font-medium">{measure} by {by}</h3>
                <p className="text-xs text-muted-foreground">
                  {chart.buckets.length} {chart.buckets.length === 1 ? 'group' : 'groups'}{target ? ` · pick one to list its ${unit}s` : ''}
                  {multi && <span data-testid="view-chart-multi">. A {unit} in two {by.toLowerCase()} counts in both.</span>}
                </p>
              </div>
              <p className="shrink-0 text-right" data-testid="view-chart-total">
                <span className="text-2xl font-semibold tabular-nums">{sum ? nf.format(total) : chart.total.toLocaleString()}</span>
                <span className="ml-1.5 text-xs text-muted-foreground">{sum ? `${sumLabel?.toLowerCase()} · ${units(chart.total)}` : `${unit}${chart.total === 1 ? '' : 's'}`}</span>
              </p>
            </div>
          </LayoutBar>
          {line && (
            <div className="px-3 pb-2 sm:px-4">
              <ChartContainer config={config} className="aspect-auto h-56 w-full" role="img" aria-label={name} data-testid="view-chart-canvas">
                <LineChart data={data} margin={{ top: 20, right: 16, left: 0, bottom: 0 }} accessibilityLayer>
                  <CartesianGrid vertical={false} strokeOpacity={0.5} />
                  <XAxis dataKey="label" tickLine={false} axisLine={false} tickMargin={8} minTickGap={16} />
                  <YAxis tickLine={false} axisLine={false} width={40} tickFormatter={(v) => compact.format(Number(v))} allowDecimals={sum} />
                  <ChartTooltip content={<ChartTooltipContent indicator="line" />} />
                  <Line dataKey="value" type="monotone" stroke="var(--color-value)" strokeWidth={2} dot={{ r: 3 }} activeDot={{ r: 5 }} isAnimationActive={false}>
                    {data.length <= 24 && <LabelList dataKey="value" position="top" offset={8} className="fill-muted-foreground text-[11px]" formatter={(v: unknown) => compact.format(Number(v))} />}
                  </Line>
                </LineChart>
              </ChartContainer>
            </div>
          )}
          <div className="grid grid-cols-[minmax(0,14rem)_minmax(4rem,1fr)_4rem_4.5rem] gap-3 px-4 pb-1 text-[11px] font-medium text-muted-foreground sm:px-5" aria-hidden>
            <span className="truncate">{by}</span><span /><span className="text-right">{sum ? sumLabel : 'Count'}</span><span className="text-right">{sum ? unit[0].toUpperCase() + unit.slice(1) + 's' : 'Share'}</span>
          </div>
          <ol className="space-y-0.5 px-2 pb-4 sm:px-3" aria-label={name} data-testid={line ? 'view-chart-table' : 'view-chart-canvas'}>
            {data.map((d) => {
              const href = hrefOf(d.raw)
              const share = sum ? (total ? d.value / total : 0) : chart.total ? d.count / chart.total : 0
              const row = (
                <>
                  <span className={cn('truncate', d.raw === null && 'text-muted-foreground')} title={d.label}>{d.label}</span>
                  <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden>
                    <span className="block h-full rounded-full bg-primary transition-[width]" style={{ width: `${d.value ? Math.max(2, (d.value / max) * 100) : 0}%` }} />
                  </span>
                  <span className="text-right font-medium tabular-nums">{sum ? nf.format(d.value) : d.count.toLocaleString()}</span>
                  <span className="text-right text-xs text-muted-foreground tabular-nums">{sum ? units(d.count) : pct.format(share)}</span>
                </>
              )
              const words = `${d.label}: ${sum ? `${nf.format(d.value)}, ${units(d.count)}` : `${units(d.count)}, ${pct.format(share)}`}`
              const cls = 'grid grid-cols-[minmax(0,14rem)_minmax(4rem,1fr)_4rem_4.5rem] items-center gap-3 rounded-md px-2 py-1.5 text-sm'
              return (
                <li key={d.key} data-testid="view-chart-row" data-value={d.raw === null ? '' : String(d.raw)}>
                  {href
                    ? <Link to={href} className={cn(cls, 'outline-none hover:bg-accent/60 focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50')} aria-label={`${words}. Show these ${unit}s`} data-testid="view-chart-link">{row}</Link>
                    : <div className={cls} aria-label={words}>{row}</div>}
                </li>
              )
            })}
          </ol>
          {chart.other ? <p className="px-4 pb-4 text-xs text-muted-foreground">{chart.other} smaller groups are counted in “Other”.</p> : null}
        </div>
      )}
    </div>
  )
}
