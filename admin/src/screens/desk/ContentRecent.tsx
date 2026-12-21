// TES-793: the content root's flexible column. Instead of "Select an item" it lists the documents
// edited last (the dashboard's Recently edited query, lib/recently-edited.ts) and says where else to start. A row opens
// the document in its place in the structure (the desk turns /content/<type>/<id> into the structure path).
import { Link } from 'react-router'
import { Clock } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useRecentlyEdited } from '@/lib/recently-edited'
import { display } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { Skeleton } from '@/components/ui/skeleton'
import { TimeAgo } from '@/components/app/TimeAgo'
import { EmptyState, ErrorState, StatusBadge } from '@/components/app/common'
import { ShortcutKeys } from '@/components/app/ShortcutKeys'

const ROWS = 8

export function ContentRecent() {
  const p = useProject()
  const { q, recent } = useRecentlyEdited(ROWS)
  return (
    <div className="h-full overflow-y-auto" data-testid="content-recent">
      <section className="mx-auto w-full max-w-2xl px-8 pt-10 pb-8" aria-labelledby="content-recent-title">
        <h2 id="content-recent-title" className="mb-2 text-sm font-semibold">Recently edited</h2>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-1" aria-busy="true">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
          : !recent.length ? <EmptyState className="py-6" icon={Clock} title="Nothing edited yet">New and changed documents show up here.</EmptyState>
          : (
            <ul className="divide-y divide-border/70" aria-labelledby="content-recent-title">
              {recent.map((d) => {
                const t = p.schema.types.find((x) => x.name === d.type)
                const Icon = typeIcon(t)
                const title = display(d.title, p.defaultLocale) || 'Untitled'
                return (
                  <li key={d.id}>
                    <Link to={p.to('content', d.type, d.id)} data-testid="content-recent-row" data-id={d.id}
                      className="-mx-2 flex h-10 items-center gap-2.5 rounded-md px-2 text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <span className="hidden shrink-0 text-xs text-muted-foreground sm:inline">{t?.title ?? d.type} · <TimeAgo date={d.updatedAt} /></span>
                      <StatusBadge compact status={d.draft && d.pub ? 'changed' : d.draft ? 'draft' : 'published'} />
                    </Link>
                  </li>
                )
              })}
            </ul>
          )}
        <p className="mt-4 flex flex-wrap items-center gap-1 text-xs text-muted-foreground">Choose an item on the left, or press <ShortcutKeys id="palette" /> to find a document.</p>
      </section>
    </div>
  )
}
