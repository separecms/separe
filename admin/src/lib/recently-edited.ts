// The newest edits of a project, one row per document (a draft stands for its published version), of the types the
// person reads. One query for the dashboard's Recently edited widget (screens/dashboard/project-widgets.tsx) and the
// desk's flexible column while no document is open (TES-793, TES-883, screens/desk/ContentRecent.tsx).
import { useQuery } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { baseId, documentTypes, isDraftId } from '@/lib/schema'
import { titleSelectExpr } from '@/lib/preview'
import { listFilter } from '@/lib/doclist'

interface RecentRow { _id: string; _originalId?: string; _type: string; _updatedAt: string; title: unknown }
export interface RecentDoc { id: string; type: string; updatedAt: string; title: unknown; status: 'draft' | 'changed' | 'published' }
/** What the edits are narrowed to: some types (a placed widget's setting, a folder) and a document list's own filter. */
export interface RecentScope { types?: readonly string[] | null; filter?: string | null; params?: Record<string, unknown>; siteTypes?: readonly string[] }

/** `limit` documents, newest first. */
export function useRecentlyEdited(limit = 8, scope: RecentScope = {}) {
  const p = useProject()
  const types = documentTypes(p.schema).filter((t) => p.canReadType(t.name) && (!scope.types || scope.types.includes(t.name))) // the person's type scope
  const names = types.map((t) => t.name)
  const filter = listFilter({ types, filter: scope.filter ?? null, params: {}, siteTypes: [...(scope.siteTypes ?? [])] }, { search: '' })
  const params = { site: p.site ?? null, ...scope.params, _types: names, lang: p.defaultLocale, ...(scope.siteTypes?.length ? { _siteTypes: scope.siteTypes } : {}) }
  const q = useQuery({
    queryKey: [...qk.overview(p.pid, p.ds), p.schemaVersion, names.join(','), limit, filter, JSON.stringify(params)],
    queryFn: async (): Promise<RecentDoc[]> => {
      if (!types.length) return []
      const run = (title: string) => p.papi.query<RecentRow[]>(p.ds, `*[${filter}] | order(_updatedAt desc)[0...${limit}]{_id, _originalId, _type, _updatedAt, "title": ${title}}`, params, 'drafts', 'studio.dashboard.recent')
      const rows = (await run(titleSelectExpr(types)).catch(() => run('_id'))) ?? []
      // A draft is "changed" when a published version exists.
      const drafts = rows.filter((d) => isDraftId(d._originalId ?? '')).map((d) => baseId(d._id))
      const published = new Set(drafts.length ? await p.papi.query<string[]>(p.ds, '*[_id in $ids]._id', { ids: drafts }, 'raw', 'studio.dashboard.recent.published-check') : [])
      return rows.map((d) => {
        const id = baseId(d._id)
        return { id, type: d._type, updatedAt: d._updatedAt, title: d.title, status: !drafts.includes(id) ? 'published' : published.has(id) ? 'changed' : 'draft' }
      })
    },
  })
  return { q, types, recent: q.data ?? [] }
}
