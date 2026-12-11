// 0.34 (TES-365): the Activity filter bar, the 0.32 analytics filter bar's core bound to the activity filters: period
// with a time zone, text search, dimension chips (include or exclude, values suggested from the facets of the other
// filters), clear all, the view switch, live, refresh and export. All of it lives in the URL. TES-779: laid out by the
// one list header of every list screen.
import { useMemo, type ReactNode } from 'react'
import { useIsFetching, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { ACT_DIMS, ACTIVITY_RANGES, actValueLabel, activityKeys, dimsFor, type ActDim } from '@/lib/activity'
import { SavedFilters } from '@/components/app/filter-bar/SavedFilters'
import { ExportMenu, PeriodPicker, type DimSource } from '@/components/app/filter-bar'
import { ListHeader, type Density, type ListViewApi } from '@/components/app/list-header'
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

/**
 * TES-779: the activity's list header (components/app/list-header): the period first, the search, Filter with the
 * dimension chips, Display (the density; the timeline is always newest first), live, saved filters, refresh, export and
 * the list's menu with Copy link to this view.
 */
export function ActivityFilterBar({ actions, density, className }: { actions?: ReactNode; density?: { value: Density; onChange: (d: Density) => void }; className?: string }) {
  const src = useActivitySource()
  const { f, query, set, setDim, clearAll } = useActivityFilters()
  const qc = useQueryClient()
  const fetching = useIsFetching({ queryKey: activityKeys.all(src.key) })
  const source = useActivityDimSource()
  const view: ListViewApi = useMemo(() => ({ q: f.q ?? '', dims: f.dims, setQ: (q) => set({ q }), setDim: (d, v) => setDim(d as ActDim, v), clearAll }), [f, set, setDim, clearAll])
  return (
    <ListHeader id="activity" className={className} view={view} source={source} search={{ placeholder: 'Summary, document, actor…', label: 'Search activity' }} density={density}
      leading={!f.archive && <PeriodPicker value={f} ranges={ACTIVITY_RANGES} onChange={(patch) => set(patch)} />}
      actions={<>
        {actions}
        {!f.archive && <SavedFilters kind="activity" scope={savedScope(src.scope, src.key)} current={savedQuery(query)} onApply={(q) => set({ ...cleared(), ...q })} />}
        <Button variant="ghost" size="sm" onClick={() => qc.invalidateQueries({ queryKey: activityKeys.all(src.key) })} disabled={fetching > 0} aria-label="Refresh" title="Refresh">
          <RefreshCw className={cn(fetching > 0 && 'animate-spin')} /><span className="hidden lg:inline">Refresh</span>
        </Button>
        <ExportMenu label={f.archive ? `Archived events of ${f.archive}` : 'Activity'} href={(fmt) => src.api.exportUrl(fmt, query)} />
      </>} />
  )
}
