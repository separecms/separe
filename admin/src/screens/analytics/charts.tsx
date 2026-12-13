// WS-N: time charts on the shadcn chart component (recharts). One axis per chart, thin marks, recessive grid,
// a legend for two or more series, a crosshair tooltip with the bucket time.
import { Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, XAxis, YAxis } from 'recharts'
import { ChartContainer, ChartLegend, ChartLegendContent, ChartTooltip, ChartTooltipContent } from '@/components/ui/chart'
import { cn } from '@/lib/utils'
import { dayOf, fmtTime } from '@/lib/analytics'
import { cfg } from './shared'

export interface Series { key: string; label: string; color: { light: string; dark: string }; /** a comparison series: a dashed line */ dashed?: boolean }

export function TimeChart({ data, interval, kind, series, yFormat, axisFormat, timeFormat, height = 220, stacked, className, label, onSelect }: {
  data: Record<string, unknown>[]; interval: number; kind: 'bar' | 'line' | 'area'; series: Series[]; yFormat?: (v: number) => string; axisFormat?: (v: number) => string; height?: number; stacked?: boolean; className?: string
  /** RR: custom time labels (axis: long = false; tooltip: long = true), e.g. months; every bucket is a tick. */
  timeFormat?: (t: number, long: boolean) => string
  /** Accessible name of the chart (the panel title). */
  label: string
  /** TES-766: a click on a time bucket (its start, epoch ms), e.g. to open that bucket's requests. */
  onSelect?: (t: number) => void
}) {
  const config = cfg(Object.fromEntries(series.map((s) => [s.key, { label: s.label, color: s.color }])))
  // Axis labels: dates when the chart spans more than two days, times otherwise.
  const span = data.length > 1 ? Number(data[data.length - 1].t) - Number(data[0].t) : 0
  const xLabel = (t: number) => (timeFormat ? timeFormat(t, false) : span > 2 * 86400_000 ? fmtTime(t, Math.max(86400, interval >= 28 * 86400 ? interval : 86400)) : fmtTime(t, Math.min(interval, 3600)))
  // Multi-day charts get one tick per calendar day (the first bucket of each day).
  const dayTicks = timeFormat || interval >= 86400 ? undefined : span > 2 * 86400_000 ? data.map((d) => Number(d.t)).filter((t, i, all) => i === 0 || dayOf(t) !== dayOf(all[i - 1])) : undefined
  const x = <XAxis dataKey="t" tickLine={false} axisLine={false} tickMargin={8} minTickGap={24} ticks={dayTicks} tickFormatter={(t) => xLabel(Number(t))} />
  // TES-820: the axis takes the width of its longest label ("$0.0035" was cut to "0.0035").
  const y = <YAxis tickLine={false} axisLine={false} width="auto" tickMargin={4} tickFormatter={(v) => (axisFormat ? axisFormat(Number(v)) : compact(Number(v)))} allowDecimals={false} />
  const grid = <CartesianGrid vertical={false} strokeDasharray="0" strokeOpacity={0.6} />
  const tooltip = <ChartTooltip cursor={kind === 'bar' ? { fillOpacity: 0.4 } : true} content={<ChartTooltipContent indicator={kind === 'bar' ? 'dot' : 'line'}
    labelFormatter={(_, p) => (timeFormat ? timeFormat(Number(p?.[0]?.payload?.t), true) : fmtTime(Number(p?.[0]?.payload?.t), interval, true))}
    formatter={(value, name) => (
      <div className="flex w-full items-center justify-between gap-3">
        <span className="flex items-center gap-1.5 text-muted-foreground"><span className="size-2 rounded-[2px]" style={{ background: `var(--color-${String(name)})` }} />{config[String(name)]?.label}</span>
        <span className="font-mono font-medium tabular-nums text-foreground">{value == null ? '–' : yFormat ? yFormat(Number(value)) : Number(value).toLocaleString('en')}</span>
      </div>
    )} />} />
  const legend = series.length > 1 ? <ChartLegend content={<ChartLegendContent className="flex-wrap gap-x-4 gap-y-1" />} /> : null
  const select = onSelect ? (s: { activeTooltipIndex?: unknown }) => { const t = Number(data[Number(s?.activeTooltipIndex)]?.t); if (Number.isFinite(t)) onSelect(t) } : undefined
  const common = { data, margin: { top: 4, right: 4, left: 0, bottom: 0 }, accessibilityLayer: true, onClick: select }
  return (
    <ChartContainer config={config} className={cn('aspect-auto w-full', onSelect && 'cursor-pointer', className)} style={{ height }} role="img" aria-label={label}>
      {kind === 'bar' ? (
        <BarChart {...common} barCategoryGap={data.length > 60 ? 1 : 2}>
          {grid}{x}{y}{tooltip}{legend}
          {series.map((s, i) => <Bar key={s.key} dataKey={s.key} stackId={stacked ? 'a' : undefined} fill={`var(--color-${s.key})`} radius={stacked && i < series.length - 1 ? 0 : [3, 3, 0, 0]} isAnimationActive={false} />)}
        </BarChart>
      ) : kind === 'area' ? (
        <AreaChart {...common}>
          {grid}{x}{y}{tooltip}{legend}
          {series.map((s) => <Area key={s.key} dataKey={s.key} type="monotone" stackId={stacked ? 'a' : undefined} stroke={`var(--color-${s.key})`} strokeWidth={2} fill={`var(--color-${s.key})`} fillOpacity={0.15} connectNulls isAnimationActive={false} />)}
        </AreaChart>
      ) : (
        <LineChart {...common}>
          {grid}{x}{y}{tooltip}{legend}
          {series.map((s) => <Line key={s.key} dataKey={s.key} type="monotone" stroke={`var(--color-${s.key})`} strokeWidth={s.dashed ? 1.5 : 2} strokeDasharray={s.dashed ? '4 3' : undefined} strokeOpacity={s.dashed ? 0.7 : 1} dot={false} activeDot={{ r: 4 }} connectNulls isAnimationActive={false} />)}
        </LineChart>
      )}
    </ChartContainer>
  )
}

const cf = new Intl.NumberFormat('en', { notation: 'compact', maximumFractionDigits: 1 })

/** A tiny line for a KPI or the live view: the last values, newest right; no axes (the number beside it says the value). */
export function Sparkline({ values, color = 'var(--color-chart-1, #2a78d6)', height = 28, width = 120, label, fill = true }: { values: (number | null)[]; color?: string; height?: number; width?: number; label: string; fill?: boolean }) {
  const v = values.map((x) => x ?? 0)
  const max = Math.max(1e-9, ...v)
  const n = Math.max(2, v.length)
  const pts = v.map((x, i) => [(i / (n - 1)) * width, height - 2 - (x / max) * (height - 4)] as const)
  const line = pts.map(([x, y], i) => `${i ? 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`).join(' ')
  return (
    <svg viewBox={`0 0 ${width} ${height}`} preserveAspectRatio="none" className="block h-7 w-full" role="img" aria-label={label}>
      {v.length > 1 && fill && <path d={`${line} L${pts[pts.length - 1][0].toFixed(1)},${height} L0,${height} Z`} fill={color} fillOpacity={0.12} />}
      {v.length > 1 && <path d={line} fill="none" stroke={color} strokeWidth={1.5} vectorEffect="non-scaling-stroke" />}
    </svg>
  )
}
const compact = (v: number) => cf.format(v)

/** Short axis labels for durations: 0, 40ms, 1.2s. */
export const msAxis = (v: number) => (v >= 1000 ? `${Math.round(v / 100) / 10}s` : `${Math.round(v)}ms`)
