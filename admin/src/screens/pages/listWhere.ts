// C14 (TES-517): what a one-type document list adds to its view's rows (screens/pages/api.ts ListWhere): the search,
// a structure pane's filter, the site, language, visibility and date filters (lib/doclist.ts listWhere), and the
// row badges' values as `meta` (language, sites, translation source, visibility), asked only when the type has them.
// The rows' problems (validation errors, values the schema does not describe) come from the dataset's issues report.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { ProjectCtxValue } from '@/lib/project'
import type { TypeDef } from '@/lib/types'
import { EFFECTIVE_VISIBILITY, listWhere, type ListSpec } from '@/lib/doclist'
import type { DateFilter } from '@/lib/datefilter'
import { isDocI18n, isSiteScoped } from '@/lib/sites'
import { hasDocumentVisibility } from '@/lib/forms'
import { embargoFieldOf } from '@/lib/embargo' // TES-559
import { qk } from '@/lib/queries'
import type { ListWhere } from './api'

export interface ListFilters {
  search: string
  language?: string
  visibility?: 'all' | 'public' | 'private'
  date?: { filter: DateFilter; kind: 'date' | 'datetime' } | null
}

/** The rows request's where, params and meta for a type (and a structure pane's filter and params). */
export function useListWhere(p: Pick<ProjectCtxValue, 'site' | 'defaultLocale'>, typeDef: TypeDef, f: ListFilters, pane?: { filter: string | null; params: Record<string, unknown>; siteTypes?: string[] }): ListWhere {
  const dateKey = f.date ? JSON.stringify(f.date) : ''
  return useMemo(() => {
    const spec: ListSpec = pane
      ? { types: [typeDef], filter: pane.filter, params: pane.params, siteTypes: pane.siteTypes ?? [] }
      : { types: [typeDef], filter: null, params: { site: p.site ?? null }, siteTypes: p.site && isSiteScoped(typeDef) ? [typeDef.name] : [] }
    // TES-432: the words go to the search engine (the rows request's `search`), the filters stay GROQ.
    const w = listWhere(spec, { search: '', language: f.language, visibility: f.visibility, date: f.date ?? null, defaultLocale: p.defaultLocale })
    const search = f.search.trim()
    const meta: Record<string, string> = {}
    if (isDocI18n(typeDef)) Object.assign(meta, { lang: '_lang', translationOf: '_translationOf' })
    if (isSiteScoped(typeDef)) meta.sites = '_sites'
    if (hasDocumentVisibility(typeDef)) meta.visibility = EFFECTIVE_VISIBILITY
    const embargo = embargoFieldOf(typeDef) // TES-559: the row's Embargoed badge
    if (embargo) meta.embargo = embargo.name
    return { ...(w ?? {}), ...(Object.keys(meta).length ? { meta } : {}), ...(search ? { search } : {}) }
  }, [typeDef, p.site, p.defaultLocale, f.search, f.language, f.visibility, dateKey, pane?.filter, JSON.stringify(pane?.params ?? null), (pane?.siteTypes ?? []).join(',')]) // eslint-disable-line react-hooks/exhaustive-deps
}

/** Validation errors and unknown values per document id (the dataset's issues report, shared with the editor). */
export function useProblems(p: Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi'>): (id: string) => { errors: number; stray: number } {
  const q = useQuery({ queryKey: qk.issues(p.pid, p.ds), queryFn: () => p.papi.issues(p.ds), staleTime: 10_000 })
  return useMemo(() => {
    const errors = new Map<string, number>()
    const stray = new Map<string, number>()
    for (const d of q.data?.documents ?? []) errors.set(d.id, d.errors)
    for (const d of q.data?.integrity ?? []) stray.set(d.id, d.count)
    return (id: string) => ({ errors: (errors.get(id) ?? 0) + (errors.get(`drafts.${id}`) ?? 0), stray: Math.max(stray.get(id) ?? 0, stray.get(`drafts.${id}`) ?? 0) })
  }, [q.data])
}
