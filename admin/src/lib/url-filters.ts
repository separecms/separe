// TES-767: filters that live in the URL, for any list of dimensions: a period (a preset or from/to, in a time zone),
// dimension filters with exclusion (?result=password&not.country=DE: the server's one filter grammar, src/lib/filters.ts),
// and a text search. Security › Sign-ins and Live traffic read their filters with it; Analytics and Activity keep their
// own hooks (lib/analytics-filters.ts, screens/activity/source.tsx) for the parameters only they have (comparison,
// Studio traffic, archives).
import { useCallback, useMemo } from 'react'
import { useSearchParams } from 'react-router'
import { browserTz, type ApiQuery, type DimFilter } from './analytics-filters'

export interface UrlFilters<D extends string> {
  /** A preset, or null for a custom from/to. */
  range: string | null
  from?: string
  to?: string
  tz: string
  dims: Partial<Record<D, DimFilter>>
  q?: string
}

export interface UrlFilterSpec<D extends string> {
  dims: readonly D[]
  /** The preset ids the page offers. */
  ranges: readonly { id: string }[]
  defaultRange: string
  /** Parameters that are not filters (paging, view options): changing them keeps the page. */
  viewParams?: ReadonlySet<string>
}

const split = (v: string | null) => (v ? v.split(',').map((x) => x.trim()).filter((x, i, a) => x !== '' && a.indexOf(x) === i) : [])

export function readUrlFilters<D extends string>(params: URLSearchParams, spec: UrlFilterSpec<D>): UrlFilters<D> {
  const r = params.get('range')
  const from = params.get('from') || undefined, to = params.get('to') || undefined
  const range = spec.ranges.some((x) => x.id === r) ? r : from ? null : spec.defaultRange
  const dims: UrlFilters<D>['dims'] = {}
  for (const d of spec.dims) {
    const inc = split(params.get(d)), exc = split(params.get(`not.${d}`))
    if (inc.length || exc.length) dims[d] = { in: inc, not: exc }
  }
  return { range, from: range ? undefined : from, to: range ? undefined : to, tz: params.get('tz') || browserTz, dims, q: params.get('q') || undefined }
}

/** The API parameters of the filters (the server reads the same names). */
export function urlFilterQuery<D extends string>(f: UrlFilters<D>): ApiQuery {
  const out: ApiQuery = f.range ? { range: f.range } : { from: f.from, to: f.to }
  out.tz = f.tz
  for (const [d, v] of Object.entries(f.dims) as [D, DimFilter][]) {
    if (v.in.length) out[d] = v.in.join(',')
    if (v.not.length) out[`not.${d}`] = v.not.join(',')
  }
  if (f.q) out.q = f.q
  return out
}

/** The filters of the page's URL and their setters. Any filter change returns the list to page 1. */
export function useUrlFilters<D extends string>(spec: UrlFilterSpec<D>) {
  const [params, setParams] = useSearchParams()
  const f = useMemo(() => readUrlFilters(params, spec), [params, spec])
  const query = useMemo(() => urlFilterQuery(f), [f])
  const set = useCallback((patch: Record<string, string | undefined | null>) => setParams((p) => {
    const n = new URLSearchParams(p)
    for (const [k, v] of Object.entries(patch)) { if (v) n.set(k, v); else n.delete(k) }
    if (n.get('range') === spec.defaultRange) n.delete('range')
    if (Object.keys(patch).some((k) => k !== 'page' && !spec.viewParams?.has(k))) n.delete('page')
    return n
  }, { replace: true }), [setParams, spec])
  const setDim = useCallback((dim: D, v: DimFilter | null) => set({ [dim]: v?.in.length ? v.in.join(',') : null, [`not.${dim}`]: v?.not.length ? v.not.join(',') : null }), [set])
  /** Click to show only this value; Alt-click to leave it out. */
  const drill = useCallback((dim: D, value: string, exclude = false) => {
    const cur = f.dims[dim] ?? { in: [], not: [] }
    setDim(dim, exclude ? { in: cur.in.filter((x) => x !== value), not: [...new Set([...cur.not, value])] } : { in: [value], not: cur.not.filter((x) => x !== value) })
  }, [f, setDim])
  const clearAll = useCallback((extra: Record<string, string | null> = {}) => set({ ...Object.fromEntries(spec.dims.flatMap((d) => [[d, null], [`not.${d}`, null]])), q: null, ...extra }), [set, spec])
  return { f, query, params, set, setDim, drill, clearAll }
}
export type UrlFiltersApi<D extends string> = ReturnType<typeof useUrlFilters<D>>
