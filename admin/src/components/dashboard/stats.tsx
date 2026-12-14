// TES-817 (K4): the small figures of dashboard widgets, shared by the built-in widgets and plugins (`@separecms/studio`
// exports StatTile, StatGrid, Sparkline and BarList): a stat tile (a value, a label, the change against the period
// before with a tone that knows whether up is good, bad or neither, an optional sparkline), a row of tiles, a
// sparkline and a bar list. Plain SVG and CSS: no chart library, so they stay in the dashboard's chunk.
import type { ReactNode } from 'react'
import { Link } from 'react-router'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'

/** Is a rise good (more clicks), bad (more errors) or neither (more requests)? */
export type Trend = 'good' | 'bad' | 'neutral'

/** A change as a fraction (0.12 is +12 %); under half a percent reads as no change. */
export function ChangeBadge({ change, up = 'good', className }: { change: number | null | undefined; up?: Trend; className?: string }) {
  if (change == null || !Number.isFinite(change) || Math.abs(change) < 0.005) return null
  const rising = change > 0
  const tone = up === 'neutral' ? 'text-muted-foreground'
    : rising === (up === 'good') ? 'text-emerald-700 dark:text-emerald-400' : 'text-red-700 dark:text-red-400'
  const pct = Math.round(change * 1000) / 10
  return <span className={cn('text-xs font-normal tabular-nums', tone, className)} data-change={rising ? 'up' : 'down'}>{rising ? '+' : ''}{pct}%</span>
}

/** A line of values, scaled to its own range; decorative unless given a label. */
export function Sparkline({ values, label, className }: { values: number[]; label?: string; className?: string }) {
  if (values.length < 2) return null
  const max = Math.max(...values), min = Math.min(0, ...values)
  const span = max - min || 1
  const points = values.map((v, i) => `${(i / (values.length - 1)) * 100},${22 - ((v - min) / span) * 20}`).join(' ')
  return (
    <svg viewBox="0 0 100 24" preserveAspectRatio="none" className={cn('h-6 w-full text-primary', className)} {...(label ? { role: 'img', 'aria-label': label } : { 'aria-hidden': true })} data-testid="sparkline">
      <polyline points={`0,24 ${points} 100,24`} fill="currentColor" fillOpacity={0.08} stroke="none" />
      <polyline points={points} fill="none" stroke="currentColor" strokeWidth={1.5} vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  )
}

/**
 * One figure: its label, its value (a skeleton while `value` is undefined), the change against the period before and
 * an optional sparkline. A link makes the whole tile open its screen.
 */
export function StatTile({ label, value, change, up = 'good', hint, series, to, className, testId }: {
  label: ReactNode; value: ReactNode | undefined; change?: number | null; up?: Trend
  /** A short line under the value. */ hint?: ReactNode
  /** Values over the period for a sparkline. */ series?: number[]
  to?: string; className?: string; testId?: string
}) {
  const body = (
    <>
      <dt className="truncate text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex flex-wrap items-baseline gap-x-2 text-lg font-semibold tabular-nums">
        {value === undefined ? <Skeleton className="h-6 w-14" /> : value}
        <ChangeBadge change={change} up={up} />
      </dd>
      {hint && <dd className="truncate text-xs text-muted-foreground">{hint}</dd>}
      {series && series.length > 1 && <dd className="mt-1"><Sparkline values={series} /></dd>}
    </>
  )
  const cls = cn('block min-w-0 px-4 py-3 sm:px-5', className)
  return to
    ? <div className="min-w-0" data-testid={testId}><Link to={to} className={cn(cls, 'h-full hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none')}><dl>{body}</dl></Link></div>
    : <dl className={cls} data-testid={testId}>{body}</dl>
}

/**
 * Tiles side by side with hairline dividers, as many columns as fit (at most `columns`), wrapping on narrow cards. The
 * dividers are each tile's right and bottom border, clipped at the grid's edge, so a short last row leaves no grey gap.
 */
export function StatGrid({ children, columns = 3, className }: { children: ReactNode; columns?: 1 | 2 | 3 | 4 | 6; className?: string }) {
  const cols = { 1: '', 2: '@xs:grid-cols-2', 3: '@xs:grid-cols-2 @md:grid-cols-3', 4: '@xs:grid-cols-2 @lg:grid-cols-4', 6: '@xs:grid-cols-2 @md:grid-cols-3 @3xl:grid-cols-6' }[columns]
  return (
    <div className="@container overflow-hidden">
      <div className={cn('-mr-px -mb-px grid grid-cols-1 [&>*]:border-r [&>*]:border-b [&>*]:border-border', cols, className)}>{children}</div>
    </div>
  )
}

/** Labelled bars against the largest value, with the value at the end; an optional link per row. */
export function BarList({ items, format = (n) => n.toLocaleString(), className, testId }: {
  items: { label: ReactNode; value: number; to?: string; key?: string }[]
  format?: (n: number) => ReactNode; className?: string; testId?: string
}) {
  const max = Math.max(1, ...items.map((i) => i.value))
  return (
    <ul className={cn('space-y-1.5', className)} data-testid={testId}>
      {items.map((b, i) => {
        const row = (
          <>
            <span className="truncate">{b.label}</span>
            <span className="h-2.5 overflow-hidden rounded-full bg-muted" aria-hidden><span className="block h-full rounded-full bg-primary" style={{ width: `${Math.max(2, (b.value / max) * 100)}%` }} /></span>
            <span className="text-muted-foreground tabular-nums">{format(b.value)}</span>
          </>
        )
        const cls = 'grid grid-cols-[minmax(0,8rem)_1fr_auto] items-center gap-2 text-sm'
        return <li key={b.key ?? i}>{b.to ? <Link to={b.to} className={cn(cls, 'rounded hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none')}>{row}</Link> : <div className={cls}>{row}</div>}</li>
      })}
    </ul>
  )
}
