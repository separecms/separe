// TES-950: the titles of the documents and files a diff refers to, for its chips (components/app/FieldDiff.tsx), one
// query for all of them. What this person may not read, or what is gone, has no title and shows its id.
import { useMemo } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { DiffRefs } from '@/components/app/FieldDiff'
import { display, titleSelectExpr } from './preview'
import { useOptionalProject } from './project'
import { documentTypes, namedType } from './schema'
import { idsIn } from './value-diff'

const NONE: DiffRefs = {}
/** `dataset`: where the values are from, when it is not the open one. Outside a project: no titles. */
export function useDiffRefs(values: unknown, dataset?: string): DiffRefs {
  const p = useOptionalProject()
  const ds = dataset ?? p?.ds
  const ids = useMemo(() => [...idsIn(values)].sort().slice(0, 500), [values])
  const q = useQuery({
    queryKey: ['diff-refs', p?.pid, ds, ids.join(',')], enabled: !!p && ids.length > 0, staleTime: 60_000, retry: false,
    placeholderData: (prev: DiffRefs | undefined) => prev,
    queryFn: async () => {
      if (!p) return NONE
      const rows = await p.papi.query<{ _id: string; _type: string; title: unknown; file: string | null }[]>(ds!, `*[_id in $ids]{_id, _type, "title": ${titleSelectExpr(documentTypes(p.schema))}, "file": coalesce(title, originalFilename)}`,
        { ids: ids.flatMap((i) => [i, `drafts.${i}`]), lang: p.defaultLocale }, 'raw', 'studio.editor.history')
      const out: DiffRefs = {}
      for (const r of rows) {
        const id = r._id.replace(/^drafts\./, '')
        const asset = /^(?:private-)?(image|file)-/.test(id)
        if (!out[id] || r._id !== id) out[id] = { title: (asset ? display(r.file, p.defaultLocale) : display(r.title, p.defaultLocale)) || id, type: asset ? 'File' : namedType(p.schema, r._type)?.title ?? r._type }
      }
      return out
    },
  })
  return q.data ?? NONE
}
