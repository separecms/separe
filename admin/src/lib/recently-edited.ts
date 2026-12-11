// The newest edits of a project, one row per document (a draft over its published version counts once), of every type
// the person reads. One query for the dashboard's Recently edited widget (screens/dashboard/project-widgets.tsx) and
// the content root of the Calm look (TES-793, screens/desk/ContentRecent.tsx), with the same cache key.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { qk } from '@/lib/queries'
import { baseId, documentTypes, isDraftId } from '@/lib/schema'
import { titleSelectExpr } from '@/lib/preview'

interface RecentRow { _id: string; _type: string; _updatedAt: string; title: unknown }
export interface RecentDoc { id: string; type: string; updatedAt: string; title: unknown; draft: boolean; pub: boolean }

/** `limit` documents, newest first; `only` narrows to some types (a placed widget's setting). */
export function useRecentlyEdited(limit = 8, only?: ReadonlySet<string> | null) {
  const p = useProject()
  const types = documentTypes(p.schema).filter((t) => p.canReadType(t.name) && (!only || only.has(t.name))) // the person's type scope
  const q = useQuery({
    queryKey: [...qk.overview(p.pid, p.ds), p.schemaVersion, types.map((t) => t.name).join(','), limit],
    queryFn: async (): Promise<RecentRow[]> => {
      if (!types.length) return []
      const run = (title: string) => p.papi.query<RecentRow[]>(p.ds, `*[_type in $types] | order(_updatedAt desc)[0...${limit * 2}]{_id, _type, _updatedAt, "title": ${title}}`, { types: types.map((t) => t.name), lang: p.defaultLocale }, 'raw', 'studio.dashboard.recent')
      return (await run(titleSelectExpr(types)).catch(() => run('_id'))) ?? []
    },
  })
  const recent = useMemo(() => {
    const groups = new Map<string, RecentDoc>()
    for (const d of q.data ?? []) {
      const id = baseId(d._id)
      const g = groups.get(id) ?? { id, type: d._type, updatedAt: d._updatedAt, title: d.title, draft: false, pub: false }
      if (isDraftId(d._id)) { g.draft = true; g.title = d.title } else g.pub = true
      if (d._updatedAt > g.updatedAt) g.updatedAt = d._updatedAt
      groups.set(id, g)
    }
    return [...groups.values()].sort((a, b) => (a.updatedAt < b.updatedAt ? 1 : -1)).slice(0, limit)
  }, [q.data, limit])
  return { q, types, recent }
}
