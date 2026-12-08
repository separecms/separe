// 0.32 (TES-362): the filter bar every analytics tab shares. Period (presets, or a custom from/to with times) in a
// chosen time zone, a comparison period, dimension filters as chips (values suggested from the facets of the current
// filters, include or exclude, several values are OR), a text search, "Clear all", refresh and the export menu. All
// of it lives in the URL (shared.tsx useFilters), so a view can be bookmarked and sent to someone.
// 0.34 (TES-365): the period picker, chips, value editor, search and export menu are the shared filter-bar core
// (components/app/filter-bar), which Activity uses too; this file binds them to the analytics filters.
import { useMemo } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, RefreshCw } from 'lucide-react'
import { analyticsKeys, COMPARE_LABEL, DIM, DIMS, dimValueLabel, RANGES, studioHidden, type AnalyticsFilters, type CompareMode, type Dim, type DimFilter } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AddFilter as CoreAddFilter, ExportMenu as CoreExportMenu, FilterChip as CoreFilterChip, PeriodPicker, SearchInput, TextChip, type DimSource,
} from '@/components/app/filter-bar'
import { cn } from '@/lib/utils'
import { SavedFilters } from '@/components/app/filter-bar/SavedFilters'
import { useAnalyticsSource } from './source'
import { queryWithout, useFilters, type ExportSpec } from './shared'

export function FilterBar({ exportSpec, periodNote, className }: {
  exportSpec: ExportSpec | null
  /** Shown instead of the period picker's effect, e.g. on Usage (calendar months). */
  periodNote?: string
  className?: string
}) {
  const src = useAnalyticsSource()
  const { f, params, set, setDim, clearAll } = useFilters()
  // TES-485: saved filters keep the URL's filter parameters (dimensions, search, period, comparison, Studio traffic).
  const saveable = useMemo(() => {
    const keys = new Set([...DIMS.flatMap((d) => [d.id, `not.${d.id}`]), 'q', 'range', 'from', 'to', 'tz', 'compare', 'studio'])
    return Object.fromEntries([...params.entries()].filter(([k, v]) => keys.has(k) && v !== ''))
  }, [params])
  const applySaved = (q: Record<string, string>) => clearAll({ range: null, from: null, to: null, compare: null, studio: null, ...q })
  const qc = useQueryClient()
  const fetching = useIsFetching({ queryKey: analyticsKeys.all(src.key) })
  const chips = DIMS.filter((d) => f.dims[d.id] && (!d.instanceOnly || src.instance))
  const any = chips.length > 0 || !!f.q
  return (
    <div role="group" aria-label="Filters" className={cn('space-y-2', className)} data-testid="analytics-filters">
      <div className="flex flex-wrap items-center gap-2">
        <DateRangePicker f={f} note={periodNote} />
        <CompareSelect f={f} />
        <SearchBox />
        <AddFilter />
        <StudioToggle hidden={studioHidden(f)} explicit={!!f.dims.source?.in.includes('studio')} onChange={(hide) => set({ studio: hide ? null : 'show' })} />
        <div className="flex items-center gap-2 sm:ml-auto">
          <SavedFilters kind="analytics" scope={src.instance ? 'instance' : `project:${src.key}`} current={saveable} onApply={applySaved} />
          <Button variant="ghost" size="sm" onClick={() => qc.invalidateQueries({ queryKey: analyticsKeys.all(src.key) })} disabled={fetching > 0} aria-label="Refresh" title="Refresh">
            <RefreshCw className={cn(fetching > 0 && 'animate-spin')} /><span className="hidden lg:inline">Refresh</span>
          </Button>
          <ExportMenu spec={exportSpec} />
        </div>
      </div>
      {any && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters" role="list">
          {chips.map((d) => <FilterChip key={d.id} dim={d.id} value={f.dims[d.id]!} onChange={(v) => setDim(d.id, v)} />)}
          {f.q && <TextChip q={f.q} onClear={() => set({ q: null })} />}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => clearAll()}>Clear all</Button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ Studio traffic
/**
 * 0.32 (owner): the Studio's own requests (editors clicking around) are hidden by default, so every view is about
 * websites, apps and agents. One click shows them; `studio=show` keeps it in the URL. A `source=studio` filter wins.
 */
function StudioToggle({ hidden, explicit, onChange }: { hidden: boolean; explicit: boolean; onChange: (hide: boolean) => void }) {
  if (explicit) return null
  return (
    <Button variant="outline" size="sm" aria-pressed={hidden} data-testid="studio-toggle" onClick={() => onChange(!hidden)}
      title={hidden ? "The Studio's own requests are left out. Show them" : "Showing the Studio's own requests. Hide them"}
      className={cn('gap-1.5', hidden && 'border-dashed text-muted-foreground')}>
      {hidden ? <EyeOff /> : <Eye />}{hidden ? 'Studio hidden' : 'Studio shown'}
    </Button>
  )
}

// ------------------------------------------------------------------------------------------------ period
export function DateRangePicker({ f, note }: { f: AnalyticsFilters; note?: string }) {
  const { set } = useFilters()
  return <PeriodPicker value={f} ranges={RANGES} note={note} onChange={(patch) => set(patch)} />
}

function CompareSelect({ f }: { f: AnalyticsFilters }) {
  const { set } = useFilters()
  return (
    <Select value={f.compare ?? 'off'} onValueChange={(v) => set({ compare: v === 'off' ? null : v })}>
      <SelectTrigger size="sm" className={cn('w-auto gap-1.5', f.compare && 'border-primary/40 bg-primary/5')} aria-label="Compare with">
        <span className="text-muted-foreground">vs</span><SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="off">No comparison</SelectItem>
        {(Object.keys(COMPARE_LABEL) as CompareMode[]).map((k) => <SelectItem key={k} value={k}>{COMPARE_LABEL[k]}</SelectItem>)}
      </SelectContent>
    </Select>
  )
}

// ------------------------------------------------------------------------------------------------ search
function SearchBox() {
  const { f, set } = useFilters()
  return <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder="Path, route, tag, error…" label="Search requests" />
}

// ------------------------------------------------------------------------------------------------ dimension filters
/** The analytics dimensions as a filter-bar source: suggestions from the analytics facets of the other filters. */
function useDimSource(): DimSource {
  const src = useAnalyticsSource()
  const { query } = useFilters()
  return useMemo<DimSource>(() => ({
    dims: DIMS.filter((d) => !d.instanceOnly || src.instance),
    facets: (dim) => {
      const sq = queryWithout(query, dim as Dim)
      return { queryKey: analyticsKeys.of(src.key, 'facets', { dim, sq }), queryFn: () => src.api.facets(dim, sq, 50) }
    },
    known: (dim) => (dim === 'dataset' && src.datasets.length ? src.datasets : []),
    label: (dim, v) => (dim === 'project' ? (v === '-' ? 'Instance traffic' : src.projectName?.(v) ?? v) : dimValueLabel(dim as Dim, v)),
  }), [src, query])
}

function FilterChip({ dim, value, onChange }: { dim: Dim; value: DimFilter; onChange: (v: DimFilter | null) => void }) {
  const source = useDimSource()
  return <CoreFilterChip source={source} def={DIM[dim]} value={value} onChange={onChange} />
}

function AddFilter() {
  const source = useDimSource()
  const { f, setDim } = useFilters()
  return <CoreAddFilter source={source} value={(d) => f.dims[d as Dim]} onApply={(d, v) => setDim(d as Dim, v)} />
}

// ------------------------------------------------------------------------------------------------ export
export function ExportMenu({ spec }: { spec: ExportSpec | null }) {
  const src = useAnalyticsSource()
  return <CoreExportMenu label={spec?.label ?? null} formats={spec?.formats} href={(fmt) => src.api.exportUrl(spec!.view, fmt, spec!.query)} />
}
