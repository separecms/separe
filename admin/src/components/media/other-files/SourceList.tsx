// The Media pane on the Attachments tab: where the files came from (comments, discussions, forms, private documents, plugins)
// instead of the library's folders, which these files are not in. It says what the tab holds, and a click shows one source
// (the header's Source filter, `of.source`). The counts are the whole dataset's, as the folders' are.
import { FormInput, LayoutGrid, Lock, MessageSquare, MessagesSquare, Puzzle, type LucideIcon } from 'lucide-react'
import { useSearchParams } from '@/lib/search-params'
import { useProject } from '@/lib/project'
import { cn } from '@/lib/utils'
import { Skeleton } from '@/components/ui/skeleton'
import { otherFiltersFrom, otherFiltersTo, useOtherFiles } from './api'

const ICONS: Record<string, LucideIcon> = { comments: MessageSquare, discussions: MessagesSquare, forms: FormInput, private: Lock }

export function SourceList() {
  const p = useProject()
  const [params, setParams] = useSearchParams()
  const { source } = otherFiltersFrom(params)
  const all = useOtherFiles({ dataset: p.ds, page: 1, pageSize: 1 })
  // The other filters stay, as a folder keeps the library's.
  const show = (id: string | null) => setParams((cur) => otherFiltersTo({ ...otherFiltersFrom(cur), source: id ? [id] : [] }, cur))

  // When it fails, the list beside it says so (one error box, not two); All attachments stays.
  if (all.isLoading) return <div className="space-y-1.5 px-1" aria-busy="true">{Array.from({ length: 4 }, (_, i) => <Skeleton key={i} className="h-7" />)}</div>
  const rows = [
    { id: null, label: 'All attachments', count: all.data?.total as number | undefined, hint: undefined as string | undefined, icon: LayoutGrid },
    ...(all.data?.sources ?? []).map((s) => ({ id: s.id as string | null, label: s.label, count: s.count ?? 0, hint: s.description, icon: ICONS[s.id] ?? Puzzle })),
  ]
  return (
    <nav aria-label="Attachments by source" data-testid="attachment-sources">
      <ul className="space-y-px">
        {rows.map((r) => {
          const active = r.id ? source.length === 1 && source[0] === r.id : source.length === 0
          return (
            <li key={r.id ?? 'all'}>
              <button type="button" onClick={() => show(r.id)} aria-current={active || undefined} title={r.hint} data-source={r.id ?? 'all'}
                className={cn('flex h-8 w-full items-center gap-1 rounded-md pr-1 pl-2 text-left text-sm outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50', active && 'bg-accent font-medium')}>
                <r.icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                <span className="min-w-0 flex-1 truncate">{r.label}</span>
                {r.count !== undefined && <span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{r.count}</span>}
              </button>
            </li>
          )
        })}
      </ul>
    </nav>
  )
}
