// TES-793, TES-883: the desk's flexible column while no document is open: the documents edited last in the open place
// (the whole Content at the root, a folder's types, a page tree, a list), and New. A row opens the document in its
// place: `hrefFor` of a list keeps it there, the root's /content/<type>/<id> is turned into the structure path (Desk.tsx).
import { useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { Clock } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useRecentlyEdited, type RecentScope } from '@/lib/recently-edited'
import type { TypeDef } from '@/lib/types'
import { display } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { Skeleton } from '@/components/ui/skeleton'
import { TimeAgo } from '@/components/app/TimeAgo'
import { EmptyState, ErrorState, RowStatus } from '@/components/app/common'
import { ShortcutKeys } from '@/components/app/ShortcutKeys'
import { NewDocument, useCreatableTypes } from '@/components/templates/NewDocument'
import { newDocAttributes } from '@/components/sites/DeskExtras'
import { invalidateDesk } from '@/components/structure/api'
import { invalidatePageTree, newPageAttributes, type PageNode } from '@/components/tree/api'
import { createDocument } from './actions'

const ROWS = 8

export interface ContentRecentProps {
  /** The open folder or list; undefined at the content root. */
  title?: string
  scope: RecentScope
  /** The list a new document belongs to, with its values (a structure list's `initialValues`). */
  initialValues?: Record<string, unknown>
  hrefFor: (id: string, type: string) => string
  /** The types New offers at the root or in a folder, in the Structure's order (undefined: the scope's types). */
  order?: readonly string[]
  /** The open list has its own New and its own empty state beside this column. */
  listed?: boolean
}

export function ContentRecent({ title, scope, initialValues, hrefFor, order, listed }: ContentRecentProps) {
  const p = useProject()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const { q, types, recent } = useRecentlyEdited(ROWS, scope)
  const [busy, setBusy] = useState(false)
  const creatable = useCreatableTypes(order ? order.flatMap((n) => types.find((t) => t.name === n) ?? []) : types)
  // Terms are written in their tree; the menu offers them only where there is nothing else.
  const documents = creatable.filter((t) => !t.taxonomy)
  const offered = documents.length ? documents : creatable

  const opened = async (id: string, t: TypeDef) => {
    await Promise.all([qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, t.name] }), qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, '__multi'] }), ...(t.tree ? [invalidatePageTree(qc, p.pid, p.ds, t.name)] : [])])
    void qc.invalidateQueries({ queryKey: qk.overview(p.pid, p.ds) })
    invalidateDesk(qc, p.pid, p.ds)
    navigate(hrefFor(id, t.name))
  }
  const create = async (t: TypeDef) => {
    setBusy(true)
    try {
      // A page of a tree goes after the last page at its top level, as in the tree's own New.
      const last = t.tree && t.tree.orderable !== false ? await p.papi.query<number | null>(p.ds, '*[_type == $t && !defined(parent)] | order(order desc)[0].order', { t: t.name }, 'drafts', 'studio.desk.last-page') : null
      const place = t.tree ? newPageAttributes(t, [{ order: last ?? 0 } as PageNode], null, '', p.defaultLocale, undefined, p.site) : newDocAttributes(p, t)
      await opened(await createDocument(p, t.name, { ...initialValues, ...place }), t)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  const only = offered.length === 1 ? offered[0] : null
  const add = !listed && offered.length > 0 && <NewDocument types={offered} create={create} onCreated={(id, t) => void opened(id, t)} hrefFor={(id, t) => hrefFor(id, t.name)} busy={busy} label={only ? `New ${only.title ?? only.name}` : 'New'} testId="content-recent-new" />
  const heading = title ? `Recently edited in ${title}` : 'Recently edited'

  return (
    <div className="h-full overflow-y-auto" data-testid="content-recent">
      <section className="mx-auto w-full max-w-2xl px-8 pt-8 pb-8" aria-labelledby="content-recent-title">
        <div className="mb-2 flex min-h-8 items-center gap-3">
          <h2 id="content-recent-title" className="min-w-0 flex-1 truncate text-sm font-semibold">{heading}</h2>
          {!!recent.length && add}
        </div>
        {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
          : q.isLoading ? <div className="space-y-1" aria-busy="true">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-9" />)}</div>
          : !recent.length ? <EmptyState className="py-6" icon={Clock} title="Nothing edited yet" action={add || undefined}>{add ? 'Create the first document, or choose an item on the left.' : 'New and changed documents show up here.'}</EmptyState>
          : (
            <ul className="divide-y divide-border/70" aria-labelledby="content-recent-title">
              {recent.map((d) => {
                const t = types.find((x) => x.name === d.type)
                const Icon = typeIcon(t)
                return (
                  <li key={d.id}>
                    <Link to={hrefFor(d.id, d.type)} data-testid="content-recent-row" data-id={d.id}
                      className="-mx-2 flex h-10 items-center gap-2.5 rounded-md px-2 text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
                      <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
                      <span className="min-w-0 flex-1 truncate">{display(d.title, p.defaultLocale) || 'Untitled'}</span>
                      <span className="flex shrink-0 items-center gap-1.5 text-xs text-muted-foreground"><RowStatus status={d.status} sep /><span>{types.length > 1 && `${t?.title ?? d.type} · `}<TimeAgo date={d.updatedAt} /></span></span>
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
