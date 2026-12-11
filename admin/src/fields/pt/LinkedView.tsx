// TES-522 (0.77, TES-482 milestone 2): a linked view inside a page, as in Notion. The `databaseView` block of rich text
// names a saved view of any document type (src/schema/fields/types/database-view.ts); this shows the view's rows in its
// layout, compact, with a link to open the full view. Everything is read with the reader's own access: the view by id
// (GET /v1/views/documents/:id) and its rows (the rows route), so a reader who cannot read the view's type, or a view
// that was deleted, gets a placeholder and never rows, titles or counts (both answer 404, so the placeholder does not
// say which). Private documents stay out of the rows as in every view. The block reads; it does not change the view
// (no inline edits, no column menus; a form layout links to its form). Loaded with the first linked view on a page
// (BlockObject.tsx), so the editor and the desk do not load the layouts.
// TES-522: the block's own filters and sort (Filter and Sort in its header, LinkedViewMenu.tsx) change the block, not
// the view; the rows are read with them and with the page ("This page" in a filter is the page the block sits in).
import { createContext, lazy, Suspense, useContext, useMemo } from 'react'
import { Link } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { ArrowUpRight, Database, EyeOff, Pencil } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import { typeIcon } from '@/lib/icons'
import { docPath } from '@/lib/links'
import type { DocumentView, TypeDef } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { ErrorState } from '@/components/app/common'
import { linkedViewKey, useViews, viewsApi } from '@/screens/pages/api'
import { useViewState } from '@/screens/pages/viewState'
import { ViewBody, useViewBody } from '@/screens/pages/ViewBody'
import { Warnings } from '@/screens/pages/ViewNotices'
import { LAYOUTS, usesPage, type LinkedDef } from '@/screens/pages/model'

const LinkedViewMenu = lazy(() => import('./LinkedViewMenu'))

export interface LinkedViewProps {
  /** The view id the block names ("" while none is picked). */
  view: string
  onEdit: () => void
  readOnly?: boolean
  /** TES-522: the block's own filters and sort, and the id of the page it sits in ("@page"). */
  own?: LinkedDef
  page?: string
  /** TES-522: change the block's own filters and sort (left out: read-only). */
  onChangeOwn?: (patch: Partial<LinkedDef>) => void
  /** TES-725: inside another card (a dashboard's View widget): no border of its own. */
  bare?: boolean
}

/** TES-725: whether the frame draws its own border. */
const BareContext = createContext(false)

/** The layouts that list rows (they scroll inside the block); the others have their own size. */
const SCROLLING = new Set(['table', 'board', 'list', 'gallery', 'calendar', 'timeline'])
const NO_TOTAL = new Set(['chart', 'record'])

export default function LinkedView({ bare, ...props }: LinkedViewProps) {
  return <BareContext.Provider value={!!bare}><LinkedViewInner {...props} /></BareContext.Provider>
}

function LinkedViewInner({ view: id, onEdit, readOnly, own, page, onChangeOwn }: LinkedViewProps) {
  const p = useProject()
  const q = useQuery({
    queryKey: linkedViewKey(p.pid, p.ds, id),
    queryFn: () => viewsApi(p).get(id),
    enabled: !!id,
    staleTime: 30_000,
    retry: (n, e) => n < 1 && !(e instanceof ApiError && e.status < 500),
  })
  const typeDef = q.data ? p.schema.types.find((t) => t.name === q.data.type && t.type === 'document') : undefined
  if (!id) {
    return (
      <Frame testState="empty">
        <Placeholder icon={Database} title="Linked view" text="Show the rows of another database here: a table, a board, a calendar…"
          action={!readOnly && <Button type="button" size="sm" variant="outline" onClick={onEdit} data-testid="linked-view-choose"><Pencil />Choose a view</Button>} />
      </Frame>
    )
  }
  if (q.isLoading) return <Frame testState="loading"><div className="h-40 animate-pulse bg-muted/40" aria-busy="true" aria-label="Loading the linked view" /></Frame>
  // A deleted view, a view of a type the reader cannot read, or a personal view of someone else: all 404, all alike.
  const missing = (q.error instanceof ApiError && q.error.status === 404) || (q.data && (!typeDef || !p.canReadType(typeDef.name)))
  if (missing) return <Unavailable onEdit={readOnly ? undefined : onEdit} />
  if (q.error || !q.data || !typeDef) return <Frame testState="error"><ErrorState size="compact" className="m-3" error={q.error} onRetry={() => q.refetch()} /></Frame>
  return <LinkedViewBody view={q.data} typeDef={typeDef} onEdit={readOnly ? undefined : onEdit} own={own} page={page} onChangeOwn={readOnly ? undefined : onChangeOwn} />
}

/** A deleted view, a type the reader cannot read, someone's personal view: all alike, so nothing is told apart. */
function Unavailable({ onEdit }: { onEdit?: () => void }) {
  return (
    <Frame testState="unavailable">
      <Placeholder icon={EyeOff} title="This view is not available" text="It was deleted, or you cannot open it."
        action={onEdit && <Button type="button" size="sm" variant="outline" onClick={onEdit}><Pencil />Choose another view</Button>} />
    </Frame>
  )
}

function LinkedViewBody({ view, typeDef, onEdit, own, page, onChangeOwn }: { view: DocumentView; typeDef: TypeDef; onEdit?: () => void; own?: LinkedDef; page?: string; onChangeOwn?: (patch: Partial<LinkedDef>) => void }) {
  const bare = useContext(BareContext)
  const p = useProject()
  const s = useViewState(typeDef, { fixedView: view, readOnly: true })
  const kind = view.kind
  // TES-522: the block's own filters and sort go with the rows request, and the page only when a filter uses "This
  // page" (so a page that is not saved yet does not keep a plain linked view from showing).
  const ownKey = JSON.stringify(own ?? {})
  const hasOwn = !!(own?.filter?.length || own?.sort?.length || own?.filterMode === 'replace')
  const needsPage = usesPage(own?.filter) || (own?.filterMode !== 'replace' && usesPage(view.filter))
  const list = useMemo(() => ({ ...(hasOwn ? { linked: own } : {}), ...(needsPage && page ? { page } : {}) }), [ownKey, hasOwn, needsPage, page]) // eslint-disable-line react-hooks/exhaustive-deps
  const b = useViewBody(s, list, kind)
  // The type's list: a default view ("default.<type>.table") is only a tab while the type has no shared views.
  const listQ = useViews(p, typeDef.name, !!view.default)
  const Icon = typeIcon(typeDef)
  const title = typeDef.title || typeDef.name
  const unit = typeDef.editor?.mode === 'document' ? 'page' : 'document'
  const hrefFor = (docId: string) => docPath(p.to, typeDef.name, docId)
  // The full view: the type's database with this view open (the pages home of a Notion-style type, else the desk list full width).
  // `view=` only for a view the database has as a tab (else it would open its first view under this one's name).
  const tab = !view.default || !!listQ.data?.some((v) => v.id === view.id)
  const params = [...(tab ? [`view=${encodeURIComponent(view.id)}`] : []), ...(typeDef.editor?.mode === 'document' ? [] : ['full=1'])]
  const fullHref = `${p.to('content', typeDef.name)}${params.length ? `?${params.join('&')}` : ''}`
  // TES-522: the page itself is not readable yet (a new page before its first save): not the same as a view that is gone.
  if (b.error instanceof ApiError && b.error.code === 'page_not_found') {
    return <Frame testState="no-page"><Placeholder icon={Database} title={view.name} text="This view lists what belongs to this page. Its rows show once the page is saved." /></Frame>
  }
  // The view went away after it was read (the rows answer 404): the same placeholder, never an error with details.
  if (b.error instanceof ApiError && b.error.status === 404) return <Unavailable onEdit={onEdit} />
  const total = b.first?.total
  const layout = LAYOUTS.find((l) => l.id === kind)?.label ?? kind
  const empty = <p className="px-4 py-6 text-sm text-muted-foreground" data-testid="view-empty">No {unit}s match this view.</p>
  return (
    <Frame testState="ready" view={view.id} layout={kind}>
      {/* Inside a dashboard card the card's title row names the view and links to it: no second header. */}
      <div className={cn('flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 border-b px-3 py-2 pr-28 text-sm', bare && 'hidden')} data-testid="linked-view-header">
        <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />
        <span className="min-w-0 truncate font-medium">{title}</span>
        <span className="text-muted-foreground" aria-hidden>/</span>
        <span className="min-w-0 truncate text-muted-foreground" data-testid="linked-view-name">{view.name}</span>
        <span className="sr-only">, {layout}</span>
        {total !== undefined && !NO_TOTAL.has(kind) && <span className="text-xs text-muted-foreground tabular-nums" data-testid="linked-view-total">{total.toLocaleString()} {unit}{total === 1 ? '' : 's'}</span>}
        {onChangeOwn && kind !== 'record' && (
          <Suspense fallback={null}><LinkedViewMenu view={view} own={own ?? {}} fields={s.fields} lang={p.defaultLocale} onChange={onChangeOwn} /></Suspense>
        )}
        {!onChangeOwn && hasOwn && <span className="text-xs text-muted-foreground" data-testid="linked-view-own">Filtered here</span>}
        <Link to={fullHref} className="ml-auto inline-flex shrink-0 items-center gap-1 rounded px-1 text-xs font-medium text-primary hover:underline focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" data-testid="linked-view-open"
          aria-label={`Open ${view.name} of ${title}`}>Open<ArrowUpRight className="size-3.5" aria-hidden /></Link>
      </div>
      <Warnings warnings={b.first?.warnings} />
      {kind === 'record' ? (
        <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-4 text-sm text-muted-foreground" data-testid="linked-view-record">
          <span>A record view: a form that adds {unit}s to {title}.</span>
          <Button asChild size="sm" variant="outline"><Link to={fullHref}>Open the form</Link></Button>
        </div>
      ) : (
        <div className={cn('flex min-h-0 flex-col', SCROLLING.has(kind) && 'max-h-[28rem] overflow-hidden')} data-testid="linked-view-body">
          <ViewBody s={s} b={b} list={list} shown={kind} hrefFor={hrefFor} label={`${title}: ${view.name}`} Icon={Icon} empty={empty} embedded />
        </div>
      )}
    </Frame>
  )
}

function Frame({ children, testState, view, layout }: { children: React.ReactNode; testState: string; view?: string; layout?: string }) {
  const bare = useContext(BareContext)
  return (
    <section className={cn('overflow-hidden bg-card', bare ? '[&_.pr-28]:pr-3' /* no block controls to leave room for */ : 'rounded-lg border')} data-testid="linked-view" data-state={testState} data-view={view} data-layout={layout} aria-label="Linked view">
      {children}
    </section>
  )
}

function Placeholder({ icon: I, title, text, action }: { icon: typeof Database; title: string; text: string; action?: React.ReactNode }) {
  return (
    <div className="flex flex-col items-start gap-2 px-4 py-4 pr-28 sm:flex-row sm:items-center">
      <span className="flex size-9 shrink-0 items-center justify-center rounded-md border bg-muted/50"><I className="size-4 text-muted-foreground" aria-hidden /></span>
      <div className="min-w-0 flex-1">
        <p className="text-sm font-medium" data-testid="linked-view-title">{title}</p>
        <p className="text-xs text-muted-foreground">{text}</p>
      </div>
      {action}
    </div>
  )
}
