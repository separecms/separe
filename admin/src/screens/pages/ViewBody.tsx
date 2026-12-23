// C14 (TES-517): the rows of the open view in its layout, shared by the full-width database (Database.tsx) and the
// desk's document list (screens/desk/DocumentList.tsx). `rows` is the desk pane's compact shape: a table or board view
// shows as title-first rows (ListView) while the pane is narrow; list and gallery views keep their own layout.
// The rows request carries the list's search and filters (`list`, the rows route's where/params/meta).
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import { FileSymlink, Info, Undo2, type LucideIcon } from 'lucide-react'
import { useProject } from '@/lib/project'
import { ApiError } from '@/lib/api'
import type { TypeDef, ViewRow, ViewRows } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ErrorState } from '@/components/app/common'
import { useViewRows, type ListWhere } from './api'
import { columnsOf, fieldById } from './fields'
import { ListView, LoadMore, itemOfRow, type ListViewProps } from './ListView'
import { useProblems } from './listWhere'
import type { ViewState } from './viewState'
import { useListState } from '@/screens/desk/listMemory' // TES-883
import { BULK_LAYOUTS, type ViewLayout } from './model'
import { calendarRange, timelineRange, today as todayIn, type LayoutNav } from './layoutRange'
import { CommentCountsProvider } from '@/components/comments/CommentCount' // TES-521

// The table and the board (cell editors, drag and drop) load when a view first shows as one, so the desk's list rows
// load without them.
const TableView = lazy(() => import('./TableView').then((m) => ({ default: m.TableView })))
const BoardView = lazy(() => import('./BoardView').then((m) => ({ default: m.BoardView })))
// TES-527: the gallery (cards with their property renderers) too.
const GalleryView = lazy(() => import('./GalleryView').then((m) => ({ default: m.GalleryView })))
// TES-522: the later layouts, each in its own chunk (the map with MapLibre, the chart with recharts, the record view with the
// field inputs), so the desk's list loads none of them.
const CalendarView = lazy(() => import('./CalendarView').then((m) => ({ default: m.CalendarView })))
const TimelineView = lazy(() => import('./TimelineView').then((m) => ({ default: m.TimelineView })))
const MapView = lazy(() => import('./MapView').then((m) => ({ default: m.MapView })))
const ChartView = lazy(() => import('./ChartView').then((m) => ({ default: m.ChartView })))
const RecordView = lazy(() => import('./RecordView').then((m) => ({ default: m.RecordView })))

/** How the open view shows: its layout, or (`rows`) the desk pane's compact rows. */
export type ShownLayout = ViewLayout | 'rows'

/** The rows of the open view as `shown` lays them out (a board loads its columns itself: one row for the groups). */
export function useViewBody(s: ViewState, list: ListWhere, shown: ShownLayout) {
  const p = useProject()
  const { view, draft, typeDef, fields } = s
  // Sub-pages: rows expanded or collapsed by hand, per view and filter (not part of the view). The server's default is the
  // top level, or the path to every match while a filter is set, so a new filter starts from it again.
  const [toggled, setToggled] = useListState<Record<string, Record<string, boolean>>>('toggled', {})
  const nested = !!typeDef.tree && shown === 'table' && !!draft?.nested
  const toggleKey = view ? `${view.id}|${JSON.stringify(draft?.filter ?? [])}` : ''
  const toggleRow = (id: string, expanded: boolean) => toggleKey && setToggled((t) => ({ ...t, [toggleKey]: { ...t[toggleKey], [id]: expanded } }))
  // TES-522: a calendar's month or week and a timeline's zoom, per view (not part of the view); they decide the days
  // the rows are read for.
  // TES-522 (review): the project's time zone, as the server's filters, chart months and the Calendar screen use (UTC
  // without one), so a document sits on the same day for everyone.
  const tz = p.project.settings.timeZone || 'UTC'
  const today = todayIn(tz)
  const [navs, setNavs] = useListState<Record<string, LayoutNav>>('navs', {})
  const nav: LayoutNav = navs[view?.id ?? ''] ?? { date: today, mode: 'month', zoom: 'month' }
  const setNav = (patch: Partial<LayoutNav>) => view && setNavs((n) => ({ ...n, [view.id]: { ...nav, ...patch } }))
  const range = shown === 'calendar' ? { ...calendarRange(nav.mode, nav.date), tz } : shown === 'timeline' ? { ...timelineRange(nav.zoom, nav.date), tz } : null
  // A board reads its columns itself; a chart needs only its numbers, a record view no rows; calendars, timelines and maps read
  // up to 1000 rows at once.
  const limit = shown === 'board' || shown === 'chart' || shown === 'record' ? 1 : (BULK_LAYOUTS as string[]).includes(shown) ? 1000 : undefined
  const rowsQ = useViewRows(p, view, { draft, lang: p.defaultLocale, enabled: !!view, limit, toggled: nested ? toggled[toggleKey] : undefined, list, range })
  const rows = useMemo<ViewRow[]>(() => rowsQ.data?.pages.flatMap((pg) => pg.rows) ?? [], [rowsQ.data])
  const first = rowsQ.data?.pages[0]
  const isBoard = draft?.kind === 'board'
  /** The columns the view shows (a board leaves out its group); `columns` as fields. */
  const shownIds = draft && view ? columnsOf(draft, typeDef) : []
  const columns = useMemo(() => shownIds.filter((c) => !(isBoard && c === draft?.groupBy)).map((c) => fieldById(fields, c, typeDef)), [JSON.stringify(shownIds), fields, isBoard, draft?.groupBy, typeDef]) // eslint-disable-line react-hooks/exhaustive-deps
  const error = rowsQ.error && !rowsQ.isFetchNextPageError ? rowsQ.error : null
  const invalid = rowsQ.error instanceof ApiError && rowsQ.error.code === 'view_invalid'
  return { rowsQ, rows, first, columns, shownIds, nested, toggleRow, error, invalid, nav, setNav, tz, today, range }
}
export type ViewBodyState = ReturnType<typeof useViewBody>
export type { LayoutViewProps } from './layoutParts'

type ViewBodyProps = Parameters<typeof ViewBodyInner>[0]

/**
 * TES-521: the open comment threads of the rows on screen (types with comments, while the module is on): list rows
 * and gallery cards show them with CommentCount. A board loads its columns itself: each column provides its own.
 */
export function ViewBody(props: ViewBodyProps) {
  const ids = useMemo(() => props.b.rows.map((r) => r._id), [props.b.rows])
  return <CommentCountsProvider typeDef={props.s.typeDef} ids={ids}><ViewBodyInner {...props} /></CommentCountsProvider>
}

function ViewBodyInner({ s, b, list, shown, hrefFor, label, Icon, empty, desk, selection, embedded }: {
  s: ViewState; b: ViewBodyState; list: ListWhere; shown: ShownLayout
  hrefFor: (id: string) => string; label: string; Icon: LucideIcon
  /** Shown when the view has no rows. */
  empty: ReactNode
  /** The desk pane's rows: the open document, selection, the private mark, a row's type and icon. */
  desk?: Pick<ListViewProps, 'selected' | 'selecting' | 'marked' | 'perDocument'> & { typeOf?: (type: string) => TypeDef; iconOf?: (type: string) => LucideIcon }
  /** TES-533: the full-width database's selection (the table always shows its checkboxes; list and gallery while selecting). */
  selection?: { picked: Set<string>; toggle: (id: string, range?: boolean) => void; stop: () => void; selectAll: () => void; clear: () => void; selecting: boolean }
  /** TES-522 (0.77): a linked view inside a page: the table's column headers have no menus. */
  embedded?: boolean
}) {
  const p = useProject()
  const navigate = useNavigate()
  const { view, draft, typeDef, fields, canSave } = s
  const { rowsQ, rows, first, columns, shownIds, nested, toggleRow, error, invalid } = b
  const problems = useProblems(p)
  const items = useMemo(() => rows.map((r) => itemOfRow(r, typeDef.name, problems)), [rows, typeDef.name, problems])
  const setColumns = (cols: string[]) => s.change({ columns: cols })
  // A filter added from a column header opens the Filter menu.
  const [filterFocus, setFilterFocus] = useState(0)
  const headerFilter = (field: string) => {
    const f = fieldById(fields, field)
    const op = f.ops.find((o) => o === 'defined') ?? f.ops[0]
    s.change({ filter: [...(draft?.filter ?? []), { field, op }] })
    setFilterFocus((n) => n + 1)
  }
  useEffect(() => { if (filterFocus) document.querySelector<HTMLElement>('[data-testid=view-filter]')?.click() }, [filterFocus])

  // TES-522: a view filtered by "This page" has rows only inside a page (a linked view): say so, not an error.
  if (error instanceof ApiError && error.code === 'view_needs_page') {
    return (
      <div className="flex flex-col items-start gap-2 p-4 text-sm sm:p-6" role="status" data-testid="view-needs-page">
        <span className="flex size-9 items-center justify-center rounded-md border bg-muted/50"><FileSymlink className="size-4 text-muted-foreground" aria-hidden /></span>
        <p className="font-medium">This view shows the {typeDef.editor?.mode === 'document' ? 'pages' : 'documents'} of the page it is linked in</p>
        <p className="max-w-prose text-muted-foreground">A filter is set to <span className="font-medium text-foreground">This page</span>. Add the view to a page as a linked view (type /linked in the page) to see its rows there, or change the filter here.</p>
      </div>
    )
  }
  if (error) {
    return (
      <div className="p-4">
        <ErrorState error={error} onRetry={() => rowsQ.refetch()} />
        {invalid && s.dirty && <Button variant="outline" size="sm" className="mt-2" onClick={s.reset}><Undo2 />Reset the view</Button>}
      </div>
    )
  }
  if (!view || !draft) return s.viewsQ.isLoading ? <ListSkeleton /> : null
  const more = (as?: 'div') => <LoadMore as={as} loaded={rows.length} total={first?.total} hasMore={!!rowsQ.hasNextPage} loading={rowsQ.isFetchingNextPage} error={rowsQ.isFetchNextPageError ? rowsQ.error : null} onLoad={() => rowsQ.fetchNextPage()} />
  // List and gallery rows are links until selecting starts; the table's checkboxes sit beside its links.
  const selecting = desk?.selecting ?? (selection?.selecting ? selection : undefined)
  const tableSelection = selection ?? (desk?.selecting ? { ...desk.selecting, selectAll: desk.selecting.selectAll ?? (() => {}), clear: desk.selecting.clear ?? desk.selecting.stop } : undefined)
  const typeOf = desk?.typeOf ?? (() => typeDef)
  const iconOf = desk?.iconOf ?? (() => Icon)
  if (shown === 'board') {
    return <Suspense fallback={<ListSkeleton />}><BoardView typeDef={typeDef} view={view} draft={draft} groups={first?.groups} groupField={draft.groupBy ? fieldById(fields, draft.groupBy) : undefined} columns={columns} canEdit={canSave && (!draft.groupBy || p.canWriteField(draft.groupBy.split('.')[0]))} lang={p.defaultLocale} hrefFor={hrefFor}
      onCreate={canSave ? async (t, g) => { await s.createPage(t, { value: g }) } : undefined} list={list} onOrder={(groupOrder) => s.change({ groupOrder })} /></Suspense>
  }
  // TES-522: the later layouts get the view's state and rows; each shows its own empty, loading and error states.
  const layout = { s, b, hrefFor, label }
  if (shown === 'calendar') return <Suspense fallback={<LayoutSkeleton />}><CalendarView {...layout} /></Suspense>
  if (shown === 'timeline') return <Suspense fallback={<LayoutSkeleton />}><TimelineView {...layout} /></Suspense>
  if (shown === 'map') return <Suspense fallback={<LayoutSkeleton />}><MapView {...layout} /></Suspense>
  if (shown === 'chart') return <Suspense fallback={<LayoutSkeleton />}><ChartView {...layout} /></Suspense>
  if (shown === 'record') return <Suspense fallback={<LayoutSkeleton />}><RecordView {...layout} /></Suspense>
  const notes = list.search ? <SearchNotes first={first} /> : null
  if (shown === 'gallery') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto" data-list-scroll="">
        {notes}
        <Suspense fallback={<GallerySkeleton />}>
          <GalleryView items={items} columns={columns} cardSize={draft.cardSize} cover={draft.cover} loading={rowsQ.isLoading} selected={desk?.selected} hrefFor={hrefFor} iconOf={iconOf} empty={empty} footer={more('div')} selecting={selecting} />
        </Suspense>
      </div>
    )
  }
  if (shown === 'list' || shown === 'rows') {
    return (
      <div className="min-h-0 flex-1 overflow-y-auto" data-testid="view-list" data-list-scroll="">
        {notes}
        {rowsQ.isLoading ? <ListSkeleton /> : !items.length ? empty
          : <ListView items={items} columns={shown === 'list' ? columns : []} label={label} hrefFor={hrefFor} typeOf={typeOf} iconOf={iconOf} busy={rowsQ.isPlaceholderData} footer={more()}
              selected={desk?.selected} selecting={selecting} marked={desk?.marked} perDocument={desk?.perDocument} />}
      </div>
    )
  }
  return (
    <>{notes}<Suspense fallback={<ListSkeleton />}><TableView typeDef={typeDef} viewId={view.id} rows={rows} empty={empty} columns={columns} loading={rowsQ.isLoading} nested={nested} onToggle={toggleRow} busy={rowsQ.isPlaceholderData} canEdit={canSave} hrefFor={hrefFor} onOpen={(id) => navigate(hrefFor(id))}
      hasMore={!!rowsQ.hasNextPage} loadingMore={rowsQ.isFetchingNextPage} onLoadMore={() => rowsQ.fetchNextPage()} onCreate={canSave && !typeDef.singleton ? async (t) => { await s.createPage(t) } : undefined}
      selection={tableSelection} headerMenus={!embedded} canSort={(f) => f.sortable} onSort={(field, dir) => s.change({ sort: [{ field, dir }] })} onFilter={headerFilter} onHide={(field) => setColumns(shownIds.filter((c) => c !== field))}
      onMove={(field, by) => { const i = shownIds.indexOf(field); const j = i + by; if (i < 0 || j < 0 || j >= shownIds.length) return; const n = [...shownIds]; [n[i], n[j]] = [n[j], n[i]]; setColumns(n) }} /></Suspense></>
  )
}

/** TES-432: a search while the search index is being built, or with more matches than a view takes, says so. */
function SearchNotes({ first }: { first?: ViewRows }) {
  if (!first?.indexing && !first?.truncated) return null
  const pct = first.indexing && first.indexing !== true && first.indexing.total ? Math.min(99, Math.floor((first.indexing.done / first.indexing.total) * 100)) : null
  return (
    <div className="space-y-1 px-3 py-2 text-xs text-muted-foreground sm:px-4" role="status" data-testid="search-notes">
      {first.indexing && <p className="flex items-start gap-1.5" data-testid="search-indexing"><Info className="mt-px size-3.5 shrink-0" aria-hidden />The search index is being updated{pct !== null ? ` (${pct}%)` : ''}. Some matches may be missing until it is done.</p>}
      {first.truncated && <p className="flex items-start gap-1.5" data-testid="search-truncated"><Info className="mt-px size-3.5 shrink-0" aria-hidden />Showing the best {first.total.toLocaleString()} matches. Add words to narrow the search.</p>}
    </div>
  )
}

export function ListSkeleton() {
  return <div className="space-y-1 p-2" aria-busy="true">{Array.from({ length: 7 }, (_, i) => <div key={i} className="flex items-center gap-3 p-2"><Skeleton className="size-9 rounded-md" /><div className="flex-1 space-y-1.5"><Skeleton className="h-3.5 w-3/5" /><Skeleton className="h-3 w-2/5" /></div></div>)}</div>
}

/** TES-522: while a layout's code loads: a toolbar and a block. */
export function LayoutSkeleton() {
  return <div className="flex-1 space-y-3 p-3" aria-busy="true" data-testid="layout-loading"><div className="flex gap-2"><Skeleton className="h-8 w-24" /><Skeleton className="h-8 w-32" /></div><Skeleton className="h-64 w-full" /></div>
}

/** While the gallery's code loads: a grid of card placeholders. */
function GallerySkeleton() {
  return <div className="grid grid-cols-[repeat(auto-fill,minmax(10rem,1fr))] gap-3 p-3" aria-busy="true">{Array.from({ length: 6 }, (_, i) => <div key={i} className="space-y-2 rounded-lg border p-2"><Skeleton className="aspect-[4/3] w-full" /><Skeleton className="h-3.5 w-3/4" /></div>)}</div>
}
