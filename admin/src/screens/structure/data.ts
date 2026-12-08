// Settings › Structure inspector: the resolve request (inspect mode) and the documents behind a list pane, shared by the
// preview and the inspector so both read one cached query.
import { keepPreviousData, useQuery } from '@tanstack/react-query'
import type { ProjectCtxValue } from '@/lib/project'
import { api } from '@/lib/api'
import { namedType } from '@/lib/schema'
import { useDocPages, type ListSpec } from '@/lib/doclist'
import type { TypeDef } from '@/lib/types'
import type { DocumentListSpec, ResolveResult, Structure } from '@/components/structure/api'

type P = Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi' | 'site'>

/**
 * Resolve `path` with inspect on: rows carry their JSON `source`, the result adds `coverage` and every validator warning.
 * `structure` previews an unsaved tree (admins); without it the stored Structure is resolved as the viewer sees it.
 */
export function useInspectResolve(p: P, opts: { path: string[]; structure?: Structure; enabled: boolean }) {
  const draft = opts.structure ? JSON.stringify(opts.structure) : ''
  return useQuery({
    queryKey: ['structure', p.pid, p.ds, 'inspect', draft, opts.path.join('/'), p.site ?? ''],
    enabled: opts.enabled,
    retry: false,
    placeholderData: keepPreviousData,
    staleTime: 10_000,
    queryFn: () => api<ResolveResult>(`${p.papi.base}/structure/${p.ds}/resolve`, {
      body: { path: opts.path, site: p.site ?? undefined, inspect: true, ...(opts.structure ? { structure: opts.structure } : {}) },
    }),
  })
}

/** The desk's list spec for a documents pane (types as schema definitions). */
export function listSpecOf(schema: ProjectCtxValue['schema'], list: DocumentListSpec): ListSpec {
  return { types: list.types.map((t) => namedType(schema, t)).filter((t): t is TypeDef => !!t), filter: list.filter, params: list.params, siteTypes: list.siteTypes }
}

/** First page of a documents pane, ordered like the desk opens it (the item's ordering, else last edited). */
export function usePaneDocs(p: Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi' | 'schema' | 'defaultLocale'>, list: DocumentListSpec | null) {
  const spec = list ? listSpecOf(p.schema, list) : { types: [], filter: null, params: {}, siteTypes: [] }
  return useDocPages(p, spec, { lang: p.defaultLocale, defaultLocale: p.defaultLocale, sort: list?.ordering.length ? list.ordering.map((o) => ({ field: o.field, direction: o.direction ?? 'asc' })) : 'updated', search: '' })
}

/** Whether a document (or its draft) exists, for single-document items. */
export function useDocExists(p: Pick<ProjectCtxValue, 'pid' | 'ds' | 'papi'>, id: string | null) {
  return useQuery({
    queryKey: ['structure', p.pid, p.ds, 'doc-exists', id],
    enabled: !!id,
    staleTime: 10_000,
    queryFn: () => p.papi.query<{ _id: string; _updatedAt?: string } | null>(p.ds, '*[_id in [$id, "drafts." + $id]] | order(_updatedAt desc)[0]{_id, _updatedAt}', { id }, 'raw', 'studio.structure.inspect'),
  })
}
