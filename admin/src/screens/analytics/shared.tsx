// WS-N: building blocks shared by the analytics tabs: filters in the URL, KPI tiles, ranked bars, chart palette.
// 0.32 (TES-362): one filter state for every tab (period, time zone, comparison, dimension filters with exclusion,
// search), click-to-filter values, source badges and the "approximate" note.
import { createContext, useCallback, useContext, useEffect, useMemo, type MouseEvent, type ReactNode } from 'react'
import { useLocation, type To } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { Notice } from '@/components/app/Notice'
import { ArrowDownRight, ArrowUpRight, Minus } from 'lucide-react'
import type { ChartConfig } from '@/components/ui/chart'
import { Skeleton } from '@/components/ui/skeleton'
import { cn } from '@/lib/utils'
import { DEFAULT_RANGE, DIM, DIMS, VIEW_PARAMS, dimValueLabel, filterQuery, readFilters, hiddenSources, SOURCE_HINT, SOURCE_LABEL, type AnalyticsFilters, type Approximate, type ApiQuery, type Dim, type DimFilter, type ExportFormat, type ExportView, type RangeKey } from '@/lib/analytics'
import { useOptionalAnalyticsSource } from './source'

/** Keys a filter change resets (every table's page). */
const isPageKey = (k: string) => k === 'page' || k.endsWith('.page')

/**
 * The analytics filters, from and to the URL (?range=7d&source=website&not.status=2xx…), so every view can be shared
 * and reloaded and every tab sees the same filters. Changing a filter returns every table to page 1.
 */
export function useFilters() {
  const [params, setParams] = useSearchParams()
  const src = useOptionalAnalyticsSource()
  const f = useMemo(() => readFilters(params), [params])
  const query = useMemo<ApiQuery>(() => filterQuery(f, { instance: !!src?.instance }), [f, src?.instance])
  /** The same filters without the default hidden sources (one request's page opens whatever its source). */
  const queryWithHidden = useMemo<ApiQuery>(() => filterQuery(f, { instance: !!src?.instance, withHidden: true }), [f, src?.instance])
  const set = useCallback((patch: Record<string, string | undefined | null>) => setParams((p) => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) }
    if (n.get('range') === DEFAULT_RANGE) n.delete('range')
    if (Object.keys(patch).some((k) => !VIEW_PARAMS.has(k) && !isPageKey(k))) for (const k of [...n.keys()]) if (isPageKey(k)) n.delete(k)
    return n
  }, { replace: true }), [setParams])
  const setDim = useCallback((dim: Dim, v: DimFilter | null) => set({ [dim]: v?.in.length ? v.in.join(',') : null, [`not.${dim}`]: v?.not.length ? v.not.join(',') : null }), [set])
  /** Drill-down: narrow to one value (or exclude it). */
  const drill = useCallback((dim: Dim, value: string, exclude = false) => {
    const cur = f.dims[dim] ?? { in: [], not: [] }
    setDim(dim, exclude ? { in: cur.in.filter((x) => x !== value), not: [...new Set([...cur.not, value])] } : { in: [value], not: cur.not.filter((x) => x !== value) })
  }, [f, setDim])
  const setRange = useCallback((r: { range: RangeKey } | { from: string; to: string }) => set('range' in r ? { range: r.range, from: null, to: null } : { range: null, from: r.from, to: r.to }), [set])
  /** Remove every dimension filter and the search (plus `extra`, in the same URL change: two changes in one tick would lose the first). */
  const clearAll = useCallback((extra: Record<string, string | null> = {}) => set({ ...Object.fromEntries([...DIMS.flatMap((d) => [[d.id, null], [`not.${d.id}`, null]]), ['q', null]]), ...extra }), [set])
  return { f, query, queryWithHidden, params, set, setDim, drill, setRange, clearAll }
}
export type FiltersApi = ReturnType<typeof useFilters>

/**
 * Links to another tab (or one item of it) that keep the filters, drop this tab's paging and view options, and add
 * `params` (null removes one): drill-downs such as "requests of this endpoint".
 */
export function useTabLink() {
  const src = useOptionalAnalyticsSource()
  const loc = useLocation()
  return useCallback((tab: string, params: Record<string, string | null> = {}, item?: string): To => {
    const qs = new URLSearchParams(loc.search)
    for (const k of [...qs.keys()]) if (VIEW_PARAMS.has(k) || isPageKey(k) || /\.(sort|order|pageSize)$/.test(k)) qs.delete(k)
    for (const [k, v] of Object.entries(params)) { if (v === null) qs.delete(k); else qs.set(k, v) }
    return { pathname: src ? src.path(tab, item) : tab, search: qs.toString() ? `?${qs}` : '' }
  }, [src, loc.search])
}

/** The filters without one dimension (suggestions for that dimension show its other values). */
export const queryWithout = (q: ApiQuery, dim: Dim): ApiQuery => {
  const out = { ...q }
  delete out[dim]
  delete out[`not.${dim}`]
  return out
}

// ------------------------------------------------------------------------------------------------ export
export interface ExportSpec { view: ExportView; query: ApiQuery; /** what the file holds, for the menu */ label: string; formats?: ExportFormat[] }
const ExportCtx = createContext<((s: ExportSpec | null) => void) | null>(null)
export const ExportProvider = ExportCtx.Provider
/** A tab says what its export holds: exactly its view with the current filters. */
export function useExport(spec: ExportSpec | null) {
  const setSpec = useContext(ExportCtx)
  const key = JSON.stringify(spec)
  useEffect(() => { setSpec?.(spec); return () => setSpec?.(null) }, [key]) // eslint-disable-line react-hooks/exhaustive-deps
}

// ------------------------------------------------------------------------------------------------ drill-down
/**
 * A dimension value that filters on click (Alt-click excludes it): every value in a table or a ranked list is one,
 * so you can narrow from what you see.
 */
export function DrillValue({ dim, value, children, className, mono }: { dim: Dim; value: string; children?: ReactNode; className?: string; mono?: boolean }) {
  const { drill } = useFilters()
  const label = dimValueLabel(dim, value)
  const onClick = (e: MouseEvent) => { e.preventDefault(); e.stopPropagation(); drill(dim, value, e.altKey) }
  return (
    <button type="button" onClick={onClick} title={`Filter to ${DIM[dim]?.label.toLowerCase()} ${label} (Alt-click to exclude)`}
      className={cn('max-w-full min-w-0 truncate rounded-sm text-left underline-offset-4 decoration-muted-foreground/50 hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', (mono ?? DIM[dim]?.mono) && 'font-mono text-xs', className)}>
      {children ?? (value === '' ? <span className="text-muted-foreground">(none)</span> : label)}
    </button>
  )
}

const SOURCE_CLS: Record<string, string> = {
  studio: 'bg-violet-500/10 text-violet-700 dark:text-violet-300 border-violet-500/30', website: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30',
  server: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30', mcp: 'bg-amber-500/10 text-amber-800 dark:text-amber-300 border-amber-500/30',
  cli: 'bg-slate-500/10 text-slate-700 dark:text-slate-300 border-slate-500/30', plugin: 'bg-pink-500/10 text-pink-700 dark:text-pink-300 border-pink-500/30',
  scanner: 'bg-red-500/10 text-red-700 dark:text-red-300 border-red-500/30',
}
/** The request's source as a small badge (clickable to filter when `drill`). */
export function SourceBadge({ source, drill }: { source: string | null | undefined; drill?: boolean }) {
  if (!source) return <span className="text-muted-foreground">–</span>
  const badge = <span className={cn('inline-flex h-5 items-center rounded border px-1.5 text-[11px] font-medium whitespace-nowrap', SOURCE_CLS[source] ?? 'border-border bg-muted text-muted-foreground')} title={SOURCE_HINT[source]}>{SOURCE_LABEL[source] ?? source}</span>
  return drill ? <DrillValue dim="source" value={source} className="no-underline hover:no-underline">{badge}</DrillValue> : badge
}

/** A reason names a time as the API writes it (ISO, UTC); a person reads it in their own zone. */
const localTimes = (s: string) => s.replace(/\d{4}-\d\d-\d\dT[\d:.]+Z/g, (t) => new Date(t).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }))

/** Filters the server could apply to only part of the range: never silently ignored. */
export function ApproximateNote({ items }: { items?: Approximate[] | null }) {
  const { f } = useFilters()
  // TES-730: the Studio (and TES-764 scanners) are hidden by default, and a view that can apply that only through the
  // request log said so in amber on every visit. The default's caveat is a quiet line; a filter the person chose keeps the notice.
  const hidden = hiddenSources(f)
  const byDefault = (a: Approximate) => a.filter === 'source' && hidden.length > 0 && !f.dims.source?.in.length && !f.dims.source?.not.length
  const chosen = (items ?? []).filter((a) => !byDefault(a))
  const quiet = (items ?? []).filter(byDefault)
  if (!chosen.length && !quiet.length) return null
  return (
    <>
      {chosen.length > 0 && (
        <Notice size="sm" title={chosen.every((a) => a.filter === 'range') ? 'Only part of this period is covered' : 'Some filters apply to only part of this period'} data-testid="approximate-note">
          <ul>{chosen.map((a) => <li key={a.filter + a.reason}>{a.filter !== 'range' && <><span className="font-mono">{a.filter}</span>: </>}{localTimes(a.reason)}</li>)}</ul>
        </Notice>
      )}
      {quiet.map((a) => <p key={a.reason} className="text-xs text-muted-foreground" data-testid="approximate-default">{hiddenLabel(hidden)} hidden: {a.reason}.</p>)}
    </>
  )
}

// Reference palette (dataviz skill): categorical slots and fixed status colors, each with a light and a dark step.
export const C = {
  blue: { light: '#2a78d6', dark: '#3987e5' },
  orange: { light: '#eb6834', dark: '#d95926' },
  aqua: { light: '#1baf7a', dark: '#199e70' },
  violet: { light: '#6250d6', dark: '#9085e9' },
  pink: { light: '#c2408f', dark: '#d65ba4' },
  olive: { light: '#7d8b1f', dark: '#a3b23a' },
  slate: { light: '#64748b', dark: '#94a3b8' },
  teal: { light: '#0e7f8c', dark: '#22a6b5' },
  warning: { light: '#fab219', dark: '#fab219' },
  serious: { light: '#ec835a', dark: '#ec835a' },
  critical: { light: '#d03b3b', dark: '#d03b3b' },
}
/** Categorical series colors in order (for groups: sources, origins, …). */
export const PALETTE = [C.blue, C.orange, C.aqua, C.violet, C.pink, C.olive, C.teal, C.slate]
/** Sources always get the same color. */
export const SOURCE_COLOR: Record<string, { light: string; dark: string }> = { studio: C.violet, website: C.blue, server: C.aqua, mcp: C.orange, cli: C.slate, plugin: C.pink, scanner: C.critical, other: C.olive }
/** "Studio", "Scanners", "Studio and scanners": the default-hidden sources as one phrase. */
export const hiddenLabel = (list: readonly string[]) => list.map((s, i) => { const l = SOURCE_LABEL[s] ?? s; return i ? l.toLowerCase() : l }).join(' and ')
export const cfg = (c: Record<string, { label: string; color: { light: string; dark: string } }>): ChartConfig =>
  Object.fromEntries(Object.entries(c).map(([k, v]) => [k, { label: v.label, theme: v.color }]))

export type Trend = 'up-good' | 'up-bad' | 'neutral'
export function Kpi({ label, value, sub, change, trend = 'neutral', loading, icon, changeTitle, onClick, className }: {
  label: string; value: ReactNode; sub?: ReactNode; change?: number | null; trend?: Trend; loading?: boolean; icon?: ReactNode
  /** What the change compares with (tooltip). */ changeTitle?: string
  onClick?: () => void; className?: string
}) {
  const body = (
    <>
      <div className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">{icon}<span className="truncate">{label}</span></div>
      {loading ? <Skeleton className="mt-2 h-7 w-20" /> : <div className="mt-1 truncate text-xl font-semibold tracking-tight tabular-nums sm:text-2xl">{value}</div>}
      <div className="mt-1 flex min-h-4 flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
        {!loading && change != null && <Delta change={change} trend={trend} title={changeTitle} />}
        {!loading && sub}
      </div>
    </>
  )
  const cls = cn('min-w-0 rounded-xl border bg-card p-3 text-left sm:p-4', className)
  return onClick ? <button type="button" onClick={onClick} className={cn(cls, 'hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none')}>{body}</button> : <div className={cls}>{body}</div>
}

export function Delta({ change, trend, title = 'Compared with the previous period of the same length' }: { change: number; trend: Trend; title?: string }) {
  const flat = Math.abs(change) < 0.005
  const good = flat || trend === 'neutral' ? null : (change > 0) === (trend === 'up-good')
  const Icon = flat ? Minus : change > 0 ? ArrowUpRight : ArrowDownRight
  return (
    <span className={cn('inline-flex items-center gap-0.5 font-medium tabular-nums', good === true && 'text-emerald-700 dark:text-emerald-400', good === false && 'text-red-700 dark:text-red-400')} title={title}>
      <Icon className="size-3.5" aria-hidden />{flat ? 'no change' : `${change > 0 ? '+' : ''}${Math.abs(change) >= 10 ? Math.round(change * 100) : Math.round(change * 1000) / 10}%`}
      <span className="sr-only"> {title.toLowerCase()}</span>
    </span>
  )
}
/** Relative change between two values (null when either is missing or the base is 0). */
export const relChange = (cur: number | null | undefined, prev: number | null | undefined) => (cur == null || prev == null || prev === 0 ? null : (cur - prev) / prev)

/** Ranked horizontal bars (one series, one color): label, bar, value. */
export function RankedBars({ rows, max, onSelect, label }: { rows: { key: string; label: ReactNode; value: number; display: ReactNode; extra?: ReactNode; title?: string }[]; max?: number; onSelect?: (key: string, e: MouseEvent) => void; label?: string }) {
  const top = max ?? Math.max(1, ...rows.map((r) => r.value))
  return (
    <ul className="space-y-2.5" aria-label={label}>
      {rows.map((r) => {
        const body = (
          <>
            <div className="flex items-baseline justify-between gap-3 text-sm">
              <span className="min-w-0 truncate">{r.label}</span>
              <span className="shrink-0 tabular-nums text-muted-foreground">{r.display}{r.extra}</span>
            </div>
            <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-muted" aria-hidden>
              <div className="h-full rounded-full bg-[#2a78d6] dark:bg-[#3987e5]" style={{ width: `${Math.max(1, (r.value / top) * 100)}%` }} />
            </div>
          </>
        )
        return (
          <li key={r.key}>
            {onSelect ? <button type="button" title={r.title} onClick={(e) => onSelect(r.key, e)} className="block w-full rounded-md text-left outline-offset-2 hover:opacity-80 focus-visible:outline-2 focus-visible:outline-ring">{body}</button> : body}
          </li>
        )
      })}
    </ul>
  )
}

export function Panel({ title, description, actions, children, className, id }: { title: ReactNode; description?: ReactNode; actions?: ReactNode; children: ReactNode; className?: string; id?: string }) {
  return (
    <section id={id} className={cn('min-w-0 rounded-xl border bg-card', className)}>
      <header className="flex flex-wrap items-start justify-between gap-2 px-4 pt-4">
        <div className="min-w-0">
          <h2 className="text-sm font-semibold">{title}</h2>
          {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
        </div>
        {actions}
      </header>
      <div className="p-4">{children}</div>
    </section>
  )
}

export function ListSkeleton({ rows = 4 }: { rows?: number }) {
  return <div className="space-y-3" aria-busy="true">{Array.from({ length: rows }, (_, i) => <Skeleton key={i} className="h-6" />)}</div>
}

export const METHOD_CLS: Record<string, string> = {
  GET: 'text-sky-700 dark:text-sky-400', POST: 'text-emerald-700 dark:text-emerald-400', PUT: 'text-amber-700 dark:text-amber-400',
  PATCH: 'text-violet-700 dark:text-violet-400', DELETE: 'text-red-700 dark:text-red-400',
}
export function StatusCode({ status }: { status: number }) {
  const cls = status >= 500 ? 'border-red-500/40 bg-red-500/10 text-red-700 dark:text-red-400' : status >= 400 ? 'border-amber-500/40 bg-amber-500/10 text-amber-800 dark:text-amber-300'
    : status >= 300 ? 'border-sky-500/30 bg-sky-500/10 text-sky-700 dark:text-sky-400' : 'border-emerald-500/30 bg-emerald-500/10 text-emerald-700 dark:text-emerald-400'
  return <span className={cn('inline-flex h-5 items-center rounded border px-1.5 font-mono text-[11px] font-medium tabular-nums', cls)}>{status}</span>
}
/** Latency colored by how slow it is. */
export function Ms({ ms, className }: { ms: number | null | undefined; className?: string }) {
  return <span className={cn('font-mono text-xs tabular-nums', ms != null && ms >= 500 ? 'text-red-700 dark:text-red-400' : ms != null && ms >= 100 ? 'text-amber-800 dark:text-amber-300' : '', className)}>{ms == null ? '–' : ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`}</span>
}
export type { AnalyticsFilters }
