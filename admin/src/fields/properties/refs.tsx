// 0.54 (TES-443): referenced documents in compact presentations: their titles (one query) and chips that open them.
import type { ReactNode } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ExternalLink } from 'lucide-react'
import { Link } from 'react-router'
import { useProject } from '@/lib/project'
import { display, titleSelectExpr } from '@/lib/preview'
import type { FieldDef, MemberDef, TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'

/** Target document types of a reference or an array of references. */
export function refTargets(field: FieldDef | MemberDef, schema: { types: TypeDef[] }): TypeDef[] {
  const names = new Set<string>()
  for (const t of field.to ?? []) names.add(t.type)
  for (const m of field.of ?? []) for (const t of m.to ?? []) names.add(t.type)
  return schema.types.filter((t) => names.has(t.name))
}

/** Titles of referenced documents (drafts first), one query for all of them. */
export function useRefDocs(ids: string[], types: TypeDef[], locale: string) {
  const p = useProject()
  const key = [...new Set(ids.filter(Boolean))].sort()
  const q = useQuery({
    queryKey: ['ref-docs', p.pid, p.ds, key.join(','), types.map((t) => t.name).join(','), locale],
    enabled: key.length > 0, staleTime: 30_000,
    queryFn: () => p.papi.query<{ _id: string; _type: string; title: unknown }[]>(p.ds, `*[_id in $ids]{_id, _type, "title": ${titleSelectExpr(types)}}`, { ids: key, lang: locale }, 'drafts', 'studio.editor.reference'),
  })
  return { loading: q.isLoading, docs: new Map((q.data ?? []).map((d) => [d._id, { type: d._type, title: display(d.title, locale) || d._id }])) }
}

/** A referenced document as a chip that opens it. */
export function RefChip({ id, doc, loading, link = true, children }: { id: string; doc?: { type: string; title: string }; loading?: boolean; link?: boolean; children?: ReactNode }) {
  const p = useProject()
  const label = doc?.title ?? (loading ? '…' : 'Missing document')
  const body = <span className={cn('truncate', !doc && !loading && 'text-destructive')}>{label}</span>
  return (
    <span data-testid="ref-chip" className="inline-flex h-6 max-w-full min-w-0 items-center gap-1 rounded-md bg-muted px-2 text-[13px] leading-none">
      {link && doc ? <Link to={p.to('content', doc.type, id)} className="inline-flex min-w-0 items-center gap-1 underline-offset-2 hover:underline" onClick={(e) => e.stopPropagation()}>{body}<ExternalLink className="size-3 shrink-0 opacity-50" /></Link> : body}
      {children}
    </span>
  )
}

