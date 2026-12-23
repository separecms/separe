// TES-767: the filter bar of Sign-ins and Live traffic: the shared filter-bar core (components/app/filter-bar: period,
// search, Filter +, chips with include and exclude, export) bound to the security filters in the URL. Suggestions come
// from GET …/facets with the other filters applied.
import { useMemo, type ReactNode } from 'react'
import { useIsFetching, useQueries, useQueryClient } from '@tanstack/react-query'
import { RefreshCw } from 'lucide-react'
import { api } from '@/lib/api'
import { AddFilter, ExportMenu, FilterChip, PeriodPicker, SearchInput, TextChip, type DimSource } from '@/components/app/filter-bar'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { SECURITY_DIM, SECURITY_RANGES, securityApi, securityDims, securityKeys, securityValueLabel, type SecurityDim } from '@/lib/security'
import { useSecurityUi } from './parts'

function useDimSource(): DimSource {
  const { screen, filters } = useSecurityUi()
  const { query, f } = filters
  // A user filter holds an id (an alert's link); its chip shows the address.
  const ids = [...(f.dims.user?.in ?? []), ...(f.dims.user?.not ?? [])]
  const users = useQueries({ queries: ids.map((id) => ({ queryKey: securityKeys.of('user', id), queryFn: () => api<{ user: { email: string } }>(`/v1/instance/users/${encodeURIComponent(id)}`), retry: false, staleTime: 60_000 })) })
  const names = ids.map((_, i) => users[i]?.data?.user.email ?? '').join('\n')
  return useMemo<DimSource>(() => ({
    dims: securityDims(screen),
    facets: (dim) => {
      const sq = { ...query }
      delete sq[dim]; delete sq[`not.${dim}`]
      return { queryKey: securityKeys.of(screen, 'facets', dim, sq), queryFn: () => securityApi.facets(screen, dim, sq) }
    },
    label: (dim, v) => (dim === 'user' && names.split('\n')[ids.indexOf(v)]) || securityValueLabel(dim, v),
  }), [screen, query, names]) // eslint-disable-line react-hooks/exhaustive-deps
}

export function SecurityFilterBar({ exportLabel, live, children }: { exportLabel: string | null; /** live lists have no period */ live?: boolean; children?: ReactNode }) {
  const { screen, filters } = useSecurityUi()
  const { f, query, set, setDim, clearAll } = filters
  const source = useDimSource()
  const qc = useQueryClient()
  const fetching = useIsFetching({ queryKey: securityKeys.all })
  const chips = (Object.keys(f.dims) as SecurityDim[]).filter((d) => SECURITY_DIM[d])
  const any = chips.length > 0 || !!f.q
  return (
    <div role="group" aria-label="Filters" className="space-y-2" data-testid="security-filters">
      <div className="flex flex-wrap items-center gap-2">
        {!live && <PeriodPicker value={f} ranges={SECURITY_RANGES} onChange={(patch) => set(patch)} />}
        <SearchInput value={f.q} onChange={(q) => set({ q })} placeholder={screen === 'sign-ins' ? 'Address, account, user agent…' : 'Path, address, user agent…'} label="Search events" />
        <AddFilter source={source} value={(d) => f.dims[d as SecurityDim]} onApply={(d, v) => setDim(d as SecurityDim, v)} />
        {children}
        <div className="flex items-center gap-2 sm:ml-auto">
          <Button variant="ghost" size="sm" onClick={() => qc.invalidateQueries({ queryKey: securityKeys.all })} disabled={fetching > 0} aria-label="Refresh" title="Refresh">
            <RefreshCw className={cn(fetching > 0 && 'animate-spin')} /><span className="hidden lg:inline">Refresh</span>
          </Button>
          <ExportMenu label={exportLabel} href={(fmt) => securityApi.exportUrl(screen, fmt, query)} />
        </div>
      </div>
      {any && (
        <div className="flex flex-wrap items-center gap-1.5" aria-label="Active filters" role="list">
          {chips.map((d) => <FilterChip key={d} source={source} def={SECURITY_DIM[d]} value={f.dims[d]!} onChange={(v) => setDim(d, v)} />)}
          {f.q && <TextChip q={f.q} onClear={() => set({ q: null })} />}
          <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={() => clearAll()}>Clear all</Button>
        </div>
      )}
    </div>
  )
}
