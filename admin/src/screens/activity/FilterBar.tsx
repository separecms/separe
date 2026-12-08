// 0.34 (TES-365): the Activity filter bar, the 0.32 analytics filter bar's core bound to the activity filters: period
// with a time zone, text search, dimension chips (include or exclude, values suggested from the facets of the other
// filters), clear all, the view switch, live, refresh and export. All of it lives in the URL.
import { useMemo, type ReactNode } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { ACT_DIM, ACT_DIMS, ACTIVITY_RANGES, actValueLabel, activityKeys, dimsFor, type ActDim } from '@/lib/activity'
import { SavedFilters } from '@/components/app/filter-bar/SavedFilters'
import { AddFilter, ExportMenu, FilterChip, PeriodPicker, SearchInput, TextChip, type DimSource } from '@/components/app/filter-bar'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { useActivityFilters, useActivitySource } from './source'

/** The activity dimensions as a filter-bar source. */
export function useActivityDimSource(): DimSource {
  const src = useActivitySource()
  const { query } = useActivityFilters()
  return useMemo<DimSource>(() => ({
    dims: dimsFor(src.scope),
    facets: (dim) => {
      const sq = { ...query }
      delete sq[dim]; delete sq[`not.${dim}`]
      return { queryKey: activityKeys.of(src.key, 'facets', { dim, sq }), queryFn: () => src.api.facets(dim, sq, 50) }
    },
    known: (dim) => (dim === 'dataset' ? src.datasets : []),
    label: (dim, v) => (dim === 'project' ? src.projectName?.(v) ?? v : actValueLabel(dim, v)),
  }), [src, query])
}

/** TES-485: the saved-filter scope of an activity page (project:<id>, organization:<id> or instance). */
const savedScope = (scope: string, key: string) => (scope === 'instance' ? 'instance' : scope === 'organization' ? `organization:${key.replace(/^org:/, '')}` : `project:${key}`)
/** The filters worth saving: dimensions, text and period (not an archived month). */
const savedQuery = (q: Record<string, unknown>) => Object.fromEntries(Object.entries(q).filter(([k, v]) => k !== 'archive' && v !== undefined && v !== null && v !== '').map(([k, v]) => [k, String(v)]))
/** Every filter parameter cleared, so a saved filter replaces what is set. */
const cleared = () => ({ ...Object.fromEntries(ACT_DIMS.flatMap((d) => [[d.id, null], [`not.${d.id}`, null]])), q: null, range: null, from: null, to: null } as Record<string, string | null>)

export function ActivityFilterBar({ actions, className }: { actions?: ReactNode; className?: string }) {
  const src = useActivitySource()
  const { f, query, set, setDim, clearAll } = useActivityFilters()
  const qc = useQueryClient()
  const fetching = useIsFetching({ queryKey: activityKeys.all(src.key) })
  const source = useActivityDimSource()
  const chips = source.dims.filter((d) => f.dims[d.id as ActDim])
  const any = chips.length > 0 || !!f.q
  return (
    <div role="group" aria-label="Filters" className={cn('space-y-2', className)} data-testid="activity-filters">
      <div className="flex flex-wrap items-center gap-2">
        {!f.archive && <PeriodPicker value={f} ranges={ACTIVITY_RANGES} onChange={(patch) => set(patch)} />}
        <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder="Summary, document, actor…" label="Search activity" />
        <AddFilter source={source} value={(d) => f.dims[d as ActDim]} onApply={(d, v) => setDim(d as ActDim, v)} />
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          {actions}
          {!f.archive && <SavedFilters kind="activity" scope={savedScope(src.scope, src.key)} current={savedQuery(query)} onApply={(q) => set({ ...cleared(), ...q })} />}
          <Button variant="ghost" size="sm" onClick={() => qc.invalidateQueries({ queryKey: activityKeys.all(src.key) })} disabled={fetching > 0} aria-label="Refresh" title="Refresh">
            <RefreshCw className={cn(fetching > 0 && 'animate-spin')} /><span className="hidden lg:inline">Refresh</span>
          </Button>
          <ExportMenu label={f.archive ? `Archived events of ${f.archive}` : 'Activity'} href={(fmt) => src.api.exportUrl(fmt, query)} />
        </div>
      </div>
      {any && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters" role="list">
          {chips.map((d) => <FilterChip key={d.id} source={source} def={ACT_DIM[d.id as ActDim]} value={f.dims[d.id as ActDim]!} onChange={(v) => setDim(d.id as ActDim, v)} />)}
          {f.q && <TextChip q={f.q} onClear={() => set({ q: null })} />}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => clearAll()}>Clear all</Button>
        </div>
      )}
    </div>
  )
}
