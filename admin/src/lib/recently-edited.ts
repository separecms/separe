// The newest edits of a project, one row per document (a draft stands for its published version), of the types the
// person reads. One query for the dashboard's Recently edited widget (screens/dashboard/project-widgets.tsx) and the
// desk's flexible column while no document is open (TES-793, TES-883, screens/desk/ContentRecent.tsx), which also asks
// for their pictures and can narrow them to the person's own edits or to what is not published.
import { useQuery } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { baseId, documentTypes, isDraftId } from '@/lib/schema'
import { mediaSelectExpr, titleSelectExpr } from '@/lib/preview'
import { useWidgetData } from '@/lib/dashboards'
import { listFilter } from '@/lib/doclist'

/** The widget's largest number of rows. */
const MINE = 20

interface RecentRow { _id: string; _originalId?: string; _type: string; _updatedAt: string; title: unknown; media?: unknown }
export interface RecentDoc { id: string; type: string; updatedAt: string; title: unknown; media?: unknown; status: 'draft' | 'changed' | 'published' }
/** What the edits are narrowed to: some types (a placed widget's setting, a folder) and a document list's own filter. */
export interface RecentScope { types?: readonly string[] | null; filter?: string | null; params?: Record<string, unknown>; siteTypes?: readonly string[] }

/** Everybody's edits, the person's own ones, or the documents with something to publish (new drafts and changes). */
export type RecentShow = 'all' | 'mine' | 'unpublished'
const DRAFT = '_originalId in path("drafts.**")'

/** `limit` documents, newest first. */
export function useRecentlyEdited(limit = 8, scope: RecentScope = {}, { media = false, show = 'all' }: { media?: boolean; show?: RecentShow } = {}) {
  const p = useProject()
  const types = documentTypes(p.schema).filter((t) => p.canReadType(t.name) && (!scope.types || scope.types.includes(t.name))) // the person's type scope
  const names = types.map((t) => t.name)
  const filter = listFilter({ types, filter: scope.filter ?? null, params: {}, siteTypes: [...(scope.siteTypes ?? [])] }, { search: '' })
  const params = { site: p.site ?? null, ...scope.params, _types: names, lang: p.defaultLocale, ...(scope.siteTypes?.length ? { _siteTypes: scope.siteTypes } : {}) }
  // Who edited what is in the history, which the widget's data provider reads.
  const mine = useWidgetData<{ documents: { id: string }[] }>('project', p.pid, 'recently-edited', { dataset: p.ds, settings: { by: 'me', limit: MINE, ...(scope.types ? { types: names } : {}) }, enabled: show === 'mine' && names.length > 0 })
  const ids = show === 'mine' ? mine.data?.documents.map((d) => d.id) : undefined
  const q = useQuery({
    queryKey: [...qk.overview(p.pid, p.ds), p.schemaVersion, names.join(','), limit, filter, JSON.stringify(params), media, show, ids?.join(',')],
    enabled: show !== 'mine' || !!ids,
    queryFn: async (): Promise<RecentDoc[]> => {
      if (!types.length) return []
      const only = show === 'unpublished' ? ` && ${DRAFT}` : ids ? ' && _id in $_mine' : ''
      const run = (title: string, picture: string) => p.papi.query<RecentRow[]>(p.ds, `*[(${filter})${only}] | order(_updatedAt desc)[0...${limit}]{_id, _originalId, _type, _updatedAt, "title": ${title}${picture}}`,
        { ...params, ...(ids ? { _mine: ids.flatMap((id) => [id, `drafts.${id}`]) } : {}) }, 'drafts', 'studio.dashboard.recent')
      const rows = (await run(titleSelectExpr(types), media ? `, "media": ${mediaSelectExpr(types)}` : '').catch(() => run('_id', ''))) ?? []
      // A draft is "changed" when a published version exists.
      const drafts = rows.filter((d) => isDraftId(d._originalId ?? '')).map((d) => baseId(d._id))
      const published = new Set(drafts.length ? await p.papi.query<string[]>(p.ds, '*[_id in $ids]._id', { ids: drafts }, 'raw', 'studio.dashboard.recent.published-check') : [])
      return rows.map((d) => {
        const id = baseId(d._id)
        return { id, type: d._type, updatedAt: d._updatedAt, title: d.title, media: d.media, status: !drafts.includes(id) ? 'published' : published.has(id) ? 'changed' : 'draft' }
      })
    },
  })
  return { q: show === 'mine' && !mine.data ? mine : q, types, recent: q.data ?? [] }
}
