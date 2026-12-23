// 0.32 (TES-362): the filter bar every analytics tab shares. Period (presets, or a custom from/to with times) in a
// chosen time zone, a comparison period, dimension filters as chips (values suggested from the facets of the current
// filters, include or exclude, several values are OR), a text search, "Clear all", refresh and the export menu. All
// of it lives in the URL (shared.tsx useFilters), so a view can be bookmarked and sent to someone.
// 0.34 (TES-365): the period picker, chips, value editor, search and export menu are the shared filter-bar core
// (components/app/filter-bar), which Activity uses too; this file binds them to the analytics filters.
import { useMemo } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { Eye, EyeOff, RefreshCw } from 'lucide-react'
import { analyticsKeys, COMPARE_LABEL, DIM, DIMS, dimValueLabel, fmtMsRange, HIDDEN_SOURCES, hiddenSources, RANGES, SOURCE_HINT, SOURCE_LABEL, type AnalyticsFilters, type CompareMode, type Dim, type DimFilter } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import {
  AddFilter as CoreAddFilter, ExportMenu as CoreExportMenu, FilterChip as CoreFilterChip, PeriodPicker, SearchInput, TextChip, TimeZonePicker, type DimSource, type FilterDimDef,
} from '@/components/app/filter-bar'
import { cn } from '@/lib/utils'
import { browserZone } from '@/lib/time'
import { SavedFilters } from '@/components/app/filter-bar/SavedFilters'
import { useAnalyticsSource } from './source'
import { hiddenLabel, queryWithout, useFilters, type ExportSpec } from './shared'

/**
 * TES-766: the request log's duration as a filter of the Filter menu: presets and a custom range; the chip reads
 * "Duration ≥ 500 ms". The URL and the API keep it as ms=500.. (and not.ms=…).
 */
export const MS_PRESETS = [{ value: '100..', label: '≥ 100 ms' }, { value: '500..', label: '≥ 500 ms' }, { value: '1000..', label: '≥ 1 s' }]
const DURATION: FilterDimDef = { id: 'ms', label: 'Duration', hint: 'How long the server took to answer (the request log only)', range: { unit: 'ms', presets: MS_PRESETS, format: fmtMsRange } }
const REQUEST_LOG_DIMS = [DURATION]
const NONE: FilterDimDef[] = []
const split = (v: string | null) => (v ? v.split(',').filter(Boolean) : [])

export function FilterBar({ exportSpec, periodNote, requestLog, searchFor, className }: {
  exportSpec: ExportSpec | null
  /** TES-820: the period does not apply here (Usage counts calendar months, Live shows what arrives): the bar shows only
   *  the time zone, with this note, instead of the period and comparison pickers. */
  periodNote?: string
  /** The request log (Requests, not grouped): its own dimensions (duration) join the Filter menu. */
  requestLog?: boolean
  /** What the search looks at when that is not the requests (TES-983: the files of Media). */
  searchFor?: { placeholder: string; label: string }
  className?: string
}) {
  const src = useAnalyticsSource()
  const { f, params, set, setDim, clearAll } = useFilters()
  // TES-485: saved filters keep the URL's filter parameters (dimensions, search, period, comparison, shown sources).
  const saveable = useMemo(() => {
    const keys = new Set<string>([...DIMS.flatMap((d) => [d.id, `not.${d.id}`]), 'q', 'range', 'from', 'to', 'tz', 'compare', ...HIDDEN_SOURCES])
    return Object.fromEntries([...params.entries()].filter(([k, v]) => keys.has(k) && v !== ''))
  }, [params])
  const applySaved = (q: Record<string, string>) => clearAll({ range: null, from: null, to: null, compare: null, ...Object.fromEntries(HIDDEN_SOURCES.map((h) => [h, null])), ...q })
  const qc = useQueryClient()
  const fetching = useIsFetching({ queryKey: analyticsKeys.all(src.key) })
  const chips = DIMS.filter((d) => f.dims[d.id] && (!d.instanceOnly || src.instance))
  const ms: DimFilter | null = requestLog && (params.get('ms') || params.get('not.ms')) ? { in: split(params.get('ms')), not: split(params.get('not.ms')) } : null
  const setMs = (v: DimFilter | null) => set({ ms: v?.in.length ? v.in.join(',') : null, 'not.ms': v?.not.length ? v.not.join(',') : null })
  const any = chips.length > 0 || !!f.q || !!ms
  return (
    <div role="group" aria-label="Filters" className={cn('space-y-2', className)} data-testid="analytics-filters">
      <div className="flex flex-wrap items-center gap-2">
        {periodNote ? (
          <div className="flex min-w-0 items-center gap-2" data-testid="analytics-zone-only">
            <div className="w-56 min-w-0"><TimeZonePicker value={f.tz} onChange={(z) => set({ tz: z === browserZone() ? null : z })} /></div>
            <span className="hidden text-xs text-muted-foreground xl:inline">{periodNote}</span>
          </div>
        ) : <><DateRangePicker f={f} /><CompareSelect f={f} /></>}
        <SearchBox {...searchFor} />
        <AddFilter extra={requestLog ? REQUEST_LOG_DIMS : NONE} extraValue={(d) => (d === 'ms' ? ms ?? undefined : undefined)} onExtra={(_, v) => setMs(v)} />
        <HiddenSources f={f} onChange={(h, show) => set({ [h]: show ? 'show' : null })} />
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
          {ms && <DurationChip value={ms} onChange={setMs} />}
          {f.q && <TextChip q={f.q} onClear={() => set({ q: null })} />}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => clearAll(ms ? { ms: null, 'not.ms': null } : undefined)}>Clear all</Button>
        </div>
      )}
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ hidden sources
/**
 * 0.32 (owner): the Studio's own requests (editors clicking around) are hidden by default; TES-764: so is scanner
 * traffic (probes for .env, .git/, *.php and 404s of addresses Separe never serves), which kept the Errors view full of
 * noise. Every view is about websites, apps and agents. The menu shows either again (`studio=show`, `scanner=show` in
 * the URL); a source filter that names one wins.
 */
function HiddenSources({ f, onChange }: { f: AnalyticsFilters; onChange: (source: string, show: boolean) => void }) {
  const hidden = hiddenSources(f)
  const named = new Set(f.dims.source?.in ?? [])
  const offered = HIDDEN_SOURCES.filter((h) => !named.has(h))
  if (!offered.length) return null
  const label = hidden.length ? `${hiddenLabel(hidden)} hidden` : 'All sources shown'
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button variant="outline" size="sm" data-testid="hidden-sources" aria-label={`${label}. Choose which sources to show`}
          className={cn('gap-1.5', hidden.length > 0 && 'border-dashed text-muted-foreground')}>
          {hidden.length ? <EyeOff /> : <Eye />}<span className="max-w-[14rem] truncate">{label}</span>
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-[min(20rem,calc(100vw-2rem))]">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Left out of every view until you show them</DropdownMenuLabel>
        <DropdownMenuSeparator />
        {offered.map((h) => (
          <DropdownMenuCheckboxItem key={h} checked={!hidden.includes(h)} onCheckedChange={(c) => onChange(h, !!c)} onSelect={(e) => e.preventDefault()} data-testid={`show-${h}`} className="items-start">
            <span className="min-w-0"><span className="block">Show {SOURCE_LABEL[h].toLowerCase()}</span><span className="block text-xs text-muted-foreground">{SOURCE_HINT[h]}</span></span>
          </DropdownMenuCheckboxItem>
        ))}
        {hidden.includes('scanner') && <><DropdownMenuSeparator /><p className="px-2 py-1.5 text-xs text-muted-foreground">Scanner 404s are not in Errors while scanners are hidden.</p></>}
      </DropdownMenuContent>
    </DropdownMenu>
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
function SearchBox({ placeholder = 'Path, route, tag, error…', label = 'Search requests' }: { placeholder?: string; label?: string }) {
  const { f, set } = useFilters()
  return <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder={placeholder} label={label} />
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

/** "Filter +" over the analytics dimensions, plus `extra` dimensions the page keeps itself (the request log's duration). */
function AddFilter({ extra = NONE, extraValue, onExtra }: { extra?: FilterDimDef[]; extraValue?: (dim: string) => DimFilter | undefined; onExtra?: (dim: string, v: DimFilter | null) => void }) {
  const base = useDimSource()
  const { f, setDim } = useFilters()
  const source = useMemo(() => (extra.length ? { ...base, dims: [...base.dims, ...extra] } : base), [base, extra])
  const isExtra = (d: string) => extra.some((x) => x.id === d)
  return <CoreAddFilter source={source} value={(d) => (isExtra(d) ? extraValue?.(d) : f.dims[d as Dim])} onApply={(d, v) => (isExtra(d) ? onExtra?.(d, v) : setDim(d as Dim, v))} />
}

function DurationChip({ value, onChange }: { value: DimFilter; onChange: (v: DimFilter | null) => void }) {
  const source = useDimSource()
  return <CoreFilterChip source={source} def={DURATION} value={value} onChange={onChange} />
}

// ------------------------------------------------------------------------------------------------ export
export function ExportMenu({ spec }: { spec: ExportSpec | null }) {
  const src = useAnalyticsSource()
  return <CoreExportMenu label={spec?.label ?? null} formats={spec?.formats} href={(fmt) => src.api.exportUrl(spec!.view, fmt, spec!.query)} />
}
