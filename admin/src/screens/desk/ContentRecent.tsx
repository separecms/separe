// TES-793, TES-883: the desk's flexible column while no document is open: the documents edited last in the open place
// (the whole Content at the root, a folder's types, a page tree, a list), and New. The newest ones are cards with their
// picture, the rest are rows by day; at the root, what is scheduled next stands beside them. A row opens the document in its
// place: `hrefFor` of a list keeps it there, the root's /content/<type>/<id> is turned into the structure path (Desk.tsx).
import { useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { CalendarClock, Clock } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useRecentlyEdited, type RecentDoc, type RecentScope, type RecentShow } from '@/lib/recently-edited'
import { recentDays } from '@/lib/recent-days'
import { useWidgetData } from '@/lib/dashboards'
import { UPCOMING_KIND, type UpcomingData } from '@/screens/dashboard/upcoming'
import { docPath } from '@/lib/links'
import { formatDate, fullDate } from '@/lib/time'
import { cn } from '@/lib/utils'
import type { TypeDef } from '@/lib/types'
import { display, mediaRef } from '@/lib/preview'
import { typeIcon } from '@/lib/icons'
import { qk } from '@/lib/queries'
import { toastError } from '@/lib/toast'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Cover } from '@/screens/pages/GalleryView'
import { ListPresence } from '@/components/realtime/Presence'
import { TimeAgo } from '@/components/app/TimeAgo'
import { EmptyState, ErrorState, RowStatus, Thumb } from '@/components/app/common'
import { NewDocument, useCreatableTypes } from '@/components/templates/NewDocument'
import { invalidateDesk } from '@/components/structure/api'
import { invalidatePageTree } from '@/components/tree/api'
import { useNewPage } from '@/components/templates/useNewPage'
import { isPageType } from '@/lib/pages'
import { createDocument, newDocumentPlace } from './actions'

const CARDS = 4
const ROWS = 16
const SHOW: { id: RecentShow; label: string }[] = [{ id: 'all', label: 'All' }, { id: 'mine', label: 'By me' }, { id: 'unpublished', label: 'Not published' }]
const NOTHING: Record<RecentShow, [title: string, text: string]> = {
  all: ['Nothing edited yet', 'New and changed documents show up here.'],
  mine: ['Nothing of yours yet', 'The documents you edited last show up here.'],
  unpublished: ['Everything is published', 'Drafts and changes that wait to be published show up here.'],
}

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
  const [show, setShow] = useState<RecentShow>('all')
  const { q, types, recent } = useRecentlyEdited(ROWS, scope, { media: true, show })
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
      const place = await newDocumentPlace(p, t)
      await opened(await createDocument(p, t.name, { ...initialValues, ...place }), t)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  // TES-891: at the root of Content, where pages are made too, New offers a note as well: one place to start writing.
  const page = useNewPage()
  const notes = !title && page.notes && offered.some(isPageType) ? page.createNote : undefined
  const only = offered.length === 1 && !notes ? offered[0] : null
  const add = !listed && offered.length > 0 && <NewDocument types={offered} create={create} onCreated={(id, t) => void opened(id, t)} hrefFor={(id, t) => hrefFor(id, t.name)} notes={notes} busy={busy || page.busy} label={only ? `New ${only.title ?? only.name}` : 'New'} testId="content-recent-new" />
  const heading = title ? `Recently edited in ${title}` : 'Recently edited'

  // Cards need a picture: a place whose newest documents have none (categories, settings) is a plain list.
  const cards = recent.length > CARDS && recent.slice(0, CARDS).some((d) => mediaRef(d.media)) ? recent.slice(0, CARDS) : []
  const item = (d: RecentDoc) => ({ d, t: types.find((x) => x.name === d.type), href: hrefFor(d.id, d.type), title: display(d.title, p.defaultLocale) || 'Untitled', oneType: types.length < 2 })
  const empty = NOTHING[show]

  return (
    <div className="@container h-full overflow-y-auto" data-testid="content-recent">
      <div className="mx-auto w-full max-w-6xl space-y-6 px-6 py-6 @3xl:px-8 @3xl:py-8">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <h2 id="content-recent-title" className="max-w-full flex-auto truncate text-lg font-semibold">{heading}</h2>
          <ToggleGroup type="single" variant="outline" size="sm" value={show} onValueChange={(v) => { if (v) setShow(v as RecentShow) }} aria-label="Show" data-testid="content-recent-show">
            {SHOW.map((x) => <ToggleGroupItem key={x.id} value={x.id} className="px-3 text-xs">{x.label}</ToggleGroupItem>)}
          </ToggleGroup>
          {(!!recent.length || show !== 'all') && add}
        </div>
        <WithUpcoming on={!title}>
          {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
            : q.isPending ? <LoadingRecent />
            : !recent.length ? <EmptyState icon={Clock} title={empty[0]} action={(show === 'all' && add) || undefined}>{show === 'all' && add ? 'Create the first document, or choose an item on the left.' : empty[1]}</EmptyState>
            : (
              <div className="space-y-6">
                {!!cards.length && (
                  <ul className="grid grid-cols-2 gap-3 @3xl:grid-cols-4" aria-labelledby="content-recent-title">
                    {cards.map((d) => <li key={d.id} className="min-w-0"><RecentCard {...item(d)} /></li>)}
                  </ul>
                )}
                {recentDays(recent.slice(cards.length)).map((g) => (
                  <section key={g.label} aria-label={g.label}>
                    <h3 className="mb-1 text-xs font-medium text-muted-foreground">{g.label}</h3>
                    <ul className="divide-y divide-border/70">{g.items.map((d) => <li key={d.id}><RecentRow {...item(d)} /></li>)}</ul>
                  </section>
                ))}
              </div>
            )}
        </WithUpcoming>
      </div>
    </div>
  )
}

interface ItemProps { d: RecentDoc; t?: TypeDef; href: string; title: string; oneType: boolean }

function Meta({ d, t, oneType }: Pick<ItemProps, 'd' | 't' | 'oneType'>) {
  return <span className="flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground"><RowStatus status={d.status} sep /><span className="truncate">{!oneType && `${t?.title ?? d.type} · `}<TimeAgo date={d.updatedAt} /></span></span>
}

function RecentCard({ d, t, href, title, oneType }: ItemProps) {
  const Icon = typeIcon(t)
  const media = mediaRef(d.media)
  return (
    <Link to={href} data-testid="content-recent-row" data-id={d.id} title={title}
      className="group flex h-full flex-col overflow-hidden rounded-xl border bg-card outline-none transition-colors hover:border-foreground/25 focus-visible:ring-2 focus-visible:ring-ring/50">
      <span className="relative flex aspect-[16/10] w-full items-center justify-center overflow-hidden border-b bg-muted/50 text-muted-foreground">
        {media ? <Cover media={media} width={480} /> : <Icon className="size-6" aria-hidden />}
        <ListPresence id={d.id} className="absolute top-2 right-2" />
      </span>
      <span className="flex flex-1 flex-col justify-between gap-1.5 p-3">
        <span className="min-w-0">
          {!oneType && <span className="block truncate text-xs text-muted-foreground">{t?.title ?? d.type}</span>}
          <span className="line-clamp-2 text-sm font-medium">{title}</span>
        </span>
        <Meta d={d} t={t} oneType />
      </span>
    </Link>
  )
}

function RecentRow({ d, t, href, title, oneType }: ItemProps) {
  const p = useProject()
  return (
    <Link to={href} data-testid="content-recent-row" data-id={d.id}
      className="-mx-2 flex h-12 items-center gap-3 rounded-md px-2 text-sm outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
      <Thumb media={mediaRef(d.media)} icon={typeIcon(t)} pid={p.pid} ds={p.ds} size={32} />
      <span className="min-w-0 flex-1 truncate font-medium">{title}</span>
      <ListPresence id={d.id} />
      <span className="max-w-[50%] shrink-0"><Meta d={d} t={t} oneType={oneType} /></span>
    </Link>
  )
}

function LoadingRecent() {
  return (
    <div className="space-y-6" aria-busy="true" aria-label="Loading">
      <div className="grid grid-cols-2 gap-3 @3xl:grid-cols-4">{Array.from({ length: CARDS }, (_, i) => <Skeleton key={i} className="aspect-[4/3] rounded-xl" />)}</div>
      <div className="space-y-2">{Array.from({ length: 5 }, (_, i) => <Skeleton key={i} className="h-10" />)}</div>
    </div>
  )
}

/** The edits, and beside them what is scheduled or planned for the next days. Nothing planned: the edits have the whole width. */
function WithUpcoming({ on, children }: { on: boolean; children: ReactNode }) {
  const p = useProject()
  const q = useWidgetData<UpcomingData>('project', p.pid, 'upcoming', { dataset: p.ds, settings: {}, enabled: on })
  const entries = on ? q.data?.entries.slice(0, 6) ?? [] : []
  return (
    <div className={cn('grid gap-8', !!entries.length && '@4xl:grid-cols-[minmax(0,1fr)_17rem]')}>
      <div className="min-w-0">{children}</div>
      {!!entries.length && (
        <section className="min-w-0 self-start rounded-xl border bg-card p-4" aria-labelledby="content-upcoming-title" data-testid="content-upcoming">
          <div className="mb-2 flex items-center gap-2">
            <CalendarClock className="size-4 text-muted-foreground" aria-hidden />
            <h3 id="content-upcoming-title" className="flex-1 text-sm font-semibold">Coming up</h3>
            <Link to={p.to('calendar')} className="rounded-sm text-xs text-muted-foreground underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring/50">Calendar</Link>
          </div>
          <ul>
            {entries.map((e) => (
              <li key={e.id}>
                <Link to={e.documentId && e.type ? docPath(p.to, e.type, e.documentId) : p.to('calendar')} title={fullDate(e.at)}
                  className="-mx-2 block rounded-md px-2 py-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50">
                  <span className="block truncate text-sm font-medium">{e.title}</span>
                  <span className="flex items-center gap-1.5 text-xs text-muted-foreground"><span className="truncate">{UPCOMING_KIND[e.kind] ?? e.kind}, {formatDate(e.at, { weekday: 'short', day: 'numeric', month: 'short' })}</span>
                    {e.status === 'failed' && <Badge variant="destructive" className="font-normal">failed</Badge>}
                    {e.status === 'waiting' && <Badge variant="outline" className="font-normal">waiting</Badge>}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  )
}
