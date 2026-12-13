// C14 (TES-517): the desk's document list of every type, built on the type's saved views (the same views as the
// full-width database, screens/pages/): the view's layout, filters and sort, and view tabs once the type has a second
// view (TES-636: a type with one view is a plain list; Add view is in the list's menu). In the pane it
// is compact: a table or board view shows title-first rows (screens/pages/ListView.tsx) until the pane is 640 px wide
// (tablets, where the list is the only pane); list and gallery views keep their layout. "Expand" (desktop) opens the
// view full width (Desk.tsx, `?full=1`: screens/pages/Database.tsx). The page trees of tree types and the taxonomy
// manager are not lists (Desk.tsx picks them first).
// The list keeps what the desk list did: the server searches, filters, counts and pages (50 rows, "Load more" and
// infinite scroll), one Filter button (sort, language, visibility, date, and the view's property filters), the date
// filter and the view in the URL (`?date=`, `?view=`; row links keep them), selection for bulk actions and a JSON export (TES-533), arrow keys
// (`data-desk-item`, Desk.tsx onPaneKeyDown), opening a document in the next pane, drafts and status, and empty,
// loading and error states. A structure pane's filter and params narrow the rows (the rows route's `where`).
// A pane listing several types, and the per-site rows of a per-site singleton, have no views: the same rows come from
// the desk's list query (lib/doclist.ts).
// TES-794 (the Calm look, lib/content-calm.ts): one toolbar in both widths (content-list.tsx: Search, Filter, Display,
// the count, Copy link and ⋯), and the search, language, visibility, sort and the view's filters in the URL with the
// view and the date. Classic keeps the toolbar and the state below as they were. TES-803: in Calm the count sits in
// the toolbar (not beside the title), and the header has no "Open full width" (the list's crumb opens it wide).
import { NewButton } from '@/components/templates/NewButton' // TES-482 (N1): New ▾ with templates
import { templatesFor } from '@/lib/templates'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, CalendarRange, Code2, Eye, FileSpreadsheet, Filter as FilterIcon, Languages, ListChecks, Loader2, Lock, Maximize2, MoreHorizontal, Plus, Search, FileArchive, X } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDocPages, type ListSort, type ListSpec } from '@/lib/doclist'
import { useDebounced, useMediaQuery, useShortcut } from '@/lib/hooks'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/utils'
import { Input } from '@/components/ui/input'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { openItemsExport, openItemsImport } from '@/components/items/store' // TT
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { PaneCollapseButton } from '@/components/structure/paneControls' // TES-415
import { EmptyState, ErrorState } from '@/components/app/common'
import { ApiError } from '@/lib/api'
import { createDocument } from './actions'
import { invalidateDesk, type DocumentListSpec } from '@/components/structure/api'
import { structureIcon } from '@/components/structure/icons'
import { isDocI18n, isPerSite, isSiteScoped } from '@/lib/sites'
import { PerSiteRows, newDocAttributes } from '@/components/sites/DeskExtras'
import { SubmissionsShortcut, SubmissionsNote } from '@/components/forms/PrivacyBits' // WS-I
import { PrivateIcon, isPrivate } from '@/components/app/Private'
import { TemporaryUnlockLabel, TypeLockIcon } from '@/components/app/TypeLock' // TES-684
import { hasDocumentVisibility, isFormType } from '@/lib/forms' // TES-455
import { downloadCsv, openCsvImport } from '@/components/csv/store' // TES-489
import { ListAccessSheet } from '@/components/access/ContentAccessPanel' // TES-484
import { dateFieldOptions, formatDateFilter, parseDateFilter, type DateFilter } from '@/lib/datefilter' // 0.29
import { FilterChips, ListFilter } from './ListFilter' // TES-517 (A9): one Filter button
import { TypeElsewhere } from '@/components/app/TypeElsewhere'
import { toastError } from '@/lib/toast'
import { useViewState } from '@/screens/pages/viewState'
import { AddViewSub, ViewTabs, hasSeveralViews } from '@/screens/pages/ViewTabs'
import { ViewBody, ListSkeleton, useViewBody, type ShownLayout } from '@/screens/pages/ViewBody'
import { ListView, LoadMore, itemOfDocRow, type ListItem } from '@/screens/pages/ListView'
import { FilterRows, ViewSettings } from '@/screens/pages/ViewToolbarLazy' // TES-527: loaded on open
import { UnsavedBar, Warnings } from '@/screens/pages/ViewNotices'
import { useListWhere } from '@/screens/pages/listWhere'
import { presetOf } from '@/screens/pages/model'
import { useCalm } from '@/components/app/theme' // TES-794
import { keepListParams } from '@/lib/content-calm'
import { ContentListToolbar, presetSort, useContentListUrl, useSortPresets } from './content-list'
import { BulkBar, useBulkSelection } from '@/components/bulk/BulkActions' // TES-533
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { peekOpen } from '@/lib/peek' // TES-788

/** WS-J: a structure-driven list (desk pane): filter, several types, ordering, initial values for "+ New", pane-relative links. */
export interface DeskListPane { title: string; icon?: string; spec: DocumentListSpec; types: TypeDef[]; hrefFor: (id: string) => string; backHref?: string; /** C14: opens the list full width (desktop). */ expandHref?: string }

/** Pane width (px) from which a table or board view shows as itself instead of compact rows. */
const WIDE = 640


/** The New label: for screen readers only while the list pane is narrower than 24rem (TES-820). */
const NEW_LABEL = '@max-sm/list:sr-only'
export function DocumentList({ typeDef, selected, pane }: { typeDef: TypeDef; selected?: string; pane?: DeskListPane }) {
  const p = useProject()
  const navigate = useNavigate()
  const qc = useQueryClient()
  const desktop = useMediaQuery('(min-width: 1024px)')
  const listTypes = pane?.types.length ? pane.types : [typeDef]
  const perSite = isPerSite(typeDef) && !pane?.spec.filter && listTypes.length === 1
  /** C14: one type: the type's views. Several types (or per-site rows): the desk's list query, no views. */
  const viewsMode = listTypes.length === 1 && !perSite
  const i18n = isDocI18n(typeDef) // WS-C: document-level translations
  const calm = useCalm() // TES-794: the list's view in the URL and the one toolbar
  const url = useContentListUrl()
  const [langLocal, setLangLocal] = useState<string>('all')
  const langFilter = calm ? url.language ?? 'all' : langLocal
  const setLangFilter = (v: string) => (calm ? url.write({ language: v }) : setLangLocal(v))
  // TES-455: lists of types with per-document visibility filter by it.
  const [visLocal, setVisLocal] = useState<'all' | 'public' | 'private'>('all')
  const visFilter = calm ? url.visibility ?? 'all' : visLocal
  const setVisFilter = (v: 'all' | 'public' | 'private') => (calm ? url.write({ visibility: v }) : setVisLocal(v))
  const [accessOpen, setAccessOpen] = useState(false) // TES-484: How to get this list
  const [search, setSearch] = useState('')
  const [creating, setCreating] = useState(false)
  const searchRef = useRef<HTMLInputElement>(null)
  const Icon = pane?.icon ? structureIcon(pane.icon, typeIcon(typeDef)) : typeIcon(typeDef)
  const listTitle = pane?.title ?? typeDef.title ?? typeDef.name
  const createTypes = listTypes.filter((t) => !t.singleton && !p.typeLocked(t.name)) // TES-684: no new documents of a locked type
  // 0.29: the date filter lives in the URL (?date=field:preset); C14: so does the open view (?view=). Row links keep both.
  const [searchParams, setSearchParams] = useSearchParams()
  const dateOptions = useMemo(() => dateFieldOptions(listTypes), [listTypes])
  const dateParam = searchParams.get('date')
  const viewParam = searchParams.get('view')
  const dateFilter = useMemo(() => { const f = parseDateFilter(dateParam); return f && dateOptions.some((o) => o.field === f.field) ? f : null }, [dateParam, dateOptions])
  const setDateFilter = (f: DateFilter | null) => setSearchParams((cur) => { const n = new URLSearchParams(cur); const v = formatDateFilter(f); if (v) n.set('date', v); else n.delete('date'); return n }, { replace: true })
  const keep = (href: string) => {
    if (calm) return keepListParams(href, searchParams)
    const q = new URLSearchParams()
    if (dateParam && dateFilter) q.set('date', dateParam)
    if (viewParam && viewsMode) q.set('view', viewParam)
    const s = q.toString()
    return s ? `${href}${href.includes('?') ? '&' : '?'}${s}` : href
  }
  const hrefFor = (id: string) => keep(pane ? pane.hrefFor(id) : p.to('content', typeDef.name, id))
  useShortcut('search', (e) => { e.preventDefault(); searchRef.current?.focus() }, !calm) // TES-786: the registry's single-key rules (Calm: the list header's)
  const debouncedLocal = useDebounced(search, 250)
  const debounced = calm ? url.q : debouncedLocal
  const dateKind = dateOptions.find((o) => o.field === dateFilter?.field)?.kind ?? 'datetime'
  const date = dateFilter ? { filter: dateFilter, kind: dateKind } : null

  // ---------------------------------------------------------------- sort choices (the view's sort, or the list's)
  const paneOrdering = pane?.spec.ordering.length ? pane.spec.ordering.map((o) => ({ field: o.field, direction: o.direction ?? 'asc' as const })) : null
  const presets = useSortPresets(typeDef, { viewsMode, dates: dateOptions, paneOrdering })

  // ---------------------------------------------------------------- views (one type)
  const structureSort = presets.find((x) => x.id === 'structure')?.sort
  const s = useViewState(typeDef, { enabled: viewsMode, base: structureSort ? { sort: structureSort } : undefined, initialValues: pane?.spec.initialValues, url: calm })
  const list = useListWhere(p, typeDef, { search: debounced, language: i18n ? langFilter : undefined, visibility: visFilter, date }, pane ? { filter: pane.spec.filter, params: pane.spec.params, siteTypes: pane.spec.siteTypes ?? [] } : undefined)
  const rootRef = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = rootRef.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  const kind = s.draft?.kind ?? 'table'
  // TES-522: the later layouts show as themselves at every width (each has its own narrow form).
  const shown: ShownLayout = kind === 'table' || kind === 'board' ? (width >= WIDE ? kind : 'rows') : kind
  const b = useViewBody(s, list, viewsMode ? shown : 'rows')
  // The view's saved sort is the list's default; picking another sort changes the view (Save view keeps it).
  const viewBase = s.view ? (s.view.default && structureSort ? structureSort : s.view.sort) : []
  const viewSort = viewsMode ? presetOf(s.draft?.sort ?? [], presets) : ''
  const viewDefaultSort = viewsMode ? presetOf(viewBase, presets) : ''

  // ---------------------------------------------------------------- several types: the desk's list query
  const fixedOwn = paneOrdering ? 'structure' : 'updated'
  const [fixedLocal, setFixedLocal] = useState(fixedOwn)
  const fixedSort = calm ? (url.sort ? presetOf(url.sort, presets) : fixedOwn) : fixedLocal
  const setFixedSort = (id: string) => (calm ? url.write({ sort: presetSort(presets, id, fixedOwn) }) : setFixedLocal(id))
  const spec = useMemo<ListSpec>(() => pane
    ? { types: pane.types, filter: pane.spec.filter, params: pane.spec.params, siteTypes: pane.spec.siteTypes ?? [] }
    : { types: [typeDef], filter: null, params: { site: p.site ?? null }, siteTypes: p.site && isSiteScoped(typeDef) ? [typeDef.name] : [] }, [pane?.spec, pane?.types, typeDef, p.site]) // eslint-disable-line react-hooks/exhaustive-deps
  const fixedListSort = useMemo<ListSort>(() => {
    const pr = presets.find((x) => x.id === fixedSort)
    if (!pr || pr.id === 'updated') return 'updated'
    if (pr.id === 'title') return 'title'
    return pr.sort.map((x) => ({ field: x.field, direction: x.dir }))
  }, [fixedSort, presets])
  const fq = useDocPages(p, spec, { lang: p.defaultLocale, defaultLocale: p.defaultLocale, sort: fixedListSort, search: debounced, language: i18n ? langFilter : undefined, date, visibility: visFilter }, qc, !viewsMode)
  const fixedRows = useMemo(() => fq.data?.pages.flatMap((pg) => pg.rows) ?? [], [fq.data])

  // ---------------------------------------------------------------- one shape for both
  const rowsQ = viewsMode ? b.rowsQ : fq
  const ids = viewsMode ? b.rows.map((r) => r._id) : fixedRows.map((r) => r.id)
  const total = viewsMode ? b.first?.total : fq.data?.pages[0]?.total
  const loading = viewsMode ? (s.viewsQ.isLoading || b.rowsQ.isLoading) : fq.isLoading
  // TES-522: a view filtered by "This page" says so in ViewBody (it has rows only inside a page), not as an error.
  const rowsError = b.error instanceof ApiError && b.error.code === 'view_needs_page' ? null : b.error
  const error = viewsMode ? (s.viewsQ.error ?? rowsError) : (fq.error && !fq.data ? fq.error : null)
  const searching = (!calm && search.trim() !== debounced.trim()) || (rowsQ.isFetching && rowsQ.isPlaceholderData)

  const create = async (t: TypeDef = createTypes[0] ?? typeDef) => {
    setCreating(true)
    try {
      const lang = isDocI18n(t) && langFilter !== 'all' ? { _lang: langFilter } : {}
      const id = viewsMode
        ? await s.createPage('', undefined, lang)
        : await createDocument(p, t.name, { ...pane?.spec.initialValues, ...newDocAttributes(p, t), ...lang })
      if (!viewsMode) { await qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, t.name] }); invalidateDesk(qc, p.pid, p.ds) }
      navigate(hrefFor(id))
    } catch (e) { if (!viewsMode) toastError(e) } finally { setCreating(false) }
  }
  const canWrite = p.can('content:write') && p.canWriteType(typeDef.name) // WS-B type scope
  /** A per-site singleton list has one row per site: nothing to filter by date. */
  const datable = !perSite
  const perDocument = listTypes.some(hasDocumentVisibility)
  const typeOf = (name: string) => listTypes.find((t) => t.name === name) ?? typeDef
  const iconOf = (name: string) => (listTypes.length > 1 ? typeIcon(typeOf(name)) : Icon)
  // TES-533: select documents to act on them (publish, Trash, a release, a field, an AI instruction) or export them (TT).
  const sel = useBulkSelection(ids)
  // TES-776: the assistant knows the list: its types, search, filters, sort and the selected documents. With a document
  // open beside it, the editor names the screen and the list adds its params.
  useAssistantLocation({ ...(selected ? {} : { screen: 'content', label: `Content › ${listTitle}` }), selection: sel.selecting ? sel.ordered : undefined, params: {
    type: listTypes.length === 1 ? listTypes[0].name : listTypes.map((t) => t.name), search: debounced.trim(), sort: viewsMode ? viewSort : fixedSort,
    language: i18n && langFilter !== 'all' ? langFilter : undefined, visibility: visFilter !== 'all' ? visFilter : undefined, listFilters: viewsMode && s.draft?.filter.length ? s.draft.filter.length : undefined,
  } })
  // TES-786: J / K open the next and previous document (while selecting they move between the rows), X selects the
  // focused row or the open document. Never while typing, in the editor's form or under a dialog (lib/hooks.ts).
  const currentId = () => {
    const el = document.activeElement instanceof Element ? document.activeElement.closest('[data-id]') : null
    return (el && rootRef.current?.contains(el) ? el.getAttribute('data-id') : null) ?? selected ?? null
  }
  const step = (d: 1 | -1) => {
    if (!ids.length || perSite) return
    const cur = currentId()
    const i = ids.indexOf(cur ?? '')
    const next = ids[i < 0 ? (d > 0 ? 0 : ids.length - 1) : Math.max(0, Math.min(ids.length - 1, i + d))]
    rootRef.current?.querySelector<HTMLElement>(`[data-id="${CSS.escape(next)}"] [data-desk-item]`)?.focus()
    // Compared with the row we started from, not `selected` (it can lag a render behind the route after a quick J).
    if (!sel.selecting && next !== cur) navigate(hrefFor(next))
  }
  // TES-788: while a peek is open, J and K move the peek along the rows instead (components/app/PeekHost.tsx).
  useShortcut('list.next', (e) => { if (peekOpen()) return; e.preventDefault(); step(1) }, ids.length > 0)
  useShortcut('list.prev', (e) => { if (peekOpen()) return; e.preventDefault(); step(-1) }, ids.length > 0)
  useShortcut('list.select', (e) => {
    const id = currentId()
    if (!id || perSite) return
    e.preventDefault()
    if (!sel.selecting) sel.start()
    sel.toggle(id)
  }, ids.length > 0)
  const exportPicked = () => openItemsExport(sel.ordered, { label: `${sel.ordered.length} document${sel.ordered.length === 1 ? '' : 's'}`, documents: true })
  const selectingProps = sel.selecting ? { picked: sel.picked, toggle: sel.toggle, stop: sel.stop, selectAll: sel.selectAll, clear: () => sel.setPicked(new Set()) } : undefined
  const onSort = (id: string) => {
    if (!viewsMode) { setFixedSort(id); return }
    const pr = presets.find((x) => x.id === id)
    if (pr) s.change({ sort: pr.sort })
    else if (id === viewDefaultSort) s.change({ sort: viewBase })
  }
  const sortChoices = viewsMode && viewSort === 'custom' ? [{ id: 'custom', label: 'Custom (this view)' }, ...presets] : presets
  const viewFilters = viewsMode && s.draft ? s.draft.filter.length : 0
  const filtered = !!debounced.trim() || !!dateFilter || (i18n && langFilter !== 'all') || visFilter !== 'all' || viewFilters > 0

  const emptyState = debounced.trim()
    ? <EmptyState icon={Search} title="No matches">Nothing matches “{debounced.trim()}”.</EmptyState>
    : dateFilter
      ? <EmptyState icon={CalendarRange} title="Nothing in this date range" action={<Button size="sm" variant="outline" onClick={() => setDateFilter(null)}>Clear date filter</Button>}>Pick a wider range or another date.</EmptyState>
    : i18n && langFilter !== 'all'
      ? <EmptyState icon={Languages} title="No documents in this language">Pick another language or “All languages”.</EmptyState>
    : visFilter !== 'all'
      ? <EmptyState icon={visFilter === 'private' ? Lock : Eye} title={visFilter === 'private' ? 'No private documents' : 'No public documents'} action={<Button size="sm" variant="outline" onClick={() => setVisFilter('all')}>Show all</Button>}>{visFilter === 'private' ? 'Make a document private from its menu (Make private…).' : 'Every document in this list is private.'}</EmptyState>
    : viewFilters > 0
      ? <EmptyState icon={FilterIcon} title="Nothing matches this view" action={s.dirty ? <Button size="sm" variant="outline" onClick={s.reset}>Reset the view</Button> : undefined}>The view's filters leave every document out. Change them in Filter, or pick another view.</EmptyState>
    : pane?.spec.filter
      ? <EmptyState icon={Icon} title="Nothing here yet" action={canWrite && createTypes.length > 0 && <Button size="sm" variant="outline" onClick={() => create()}><Plus />New {createTypes[0].title ?? createTypes[0].name}</Button>}>Documents matching <code className="rounded bg-muted px-1 py-0.5 font-mono text-xs">{pane.spec.filter}</code> show up here.</EmptyState>
      : <EmptyState icon={Icon} title={`No ${typeDef.title ?? typeDef.name} documents yet`} action={<div className="flex flex-col items-center gap-3">{canWrite && createTypes.length > 0 && <Button size="sm" onClick={() => create()}><Plus />Create the first one</Button>}<TypeElsewhere type={typeDef.name} /></div>}>{typeDef.description}</EmptyState>

  const fixedItems = useMemo<ListItem[]>(() => fixedRows.map((r) => itemOfDocRow(r)), [fixedRows])
  // TES-636: view tabs once the type has a second view; until then the view's settings sit next to Filter.
  const tabs = viewsMode && !s.viewsQ.error && hasSeveralViews(s)
  const viewSettings = viewsMode && !s.viewsQ.error && s.draft ? (
    <ViewSettings draft={s.draft} fields={s.fields} images={s.images} unavailable={s.unavailable} choices={s} recordFields={s.recordFields} shown={b.shownIds.filter((c) => !(kind === 'board' && c === s.draft?.groupBy))}
      onLayout={s.setLayout} onChange={s.change} onColumns={(columns) => s.change({ columns })} />
  ) : null
  // Classic only: in Calm the list's crumb in the editor's breadcrumb opens it wide (TES-803, Desk.tsx).
  const expandHref = viewsMode && desktop && pane?.expandHref ? `${pane.expandHref}${(() => { const q = new URLSearchParams(); if (viewParam) q.set('view', viewParam); const x = q.toString(); return x ? `&${x}` : '' })()}` : undefined

  // The list's ⋯ (Classic: next to Filter; Calm: the list header's, with Copy link to this view).
  const listMenu = (
    <>
      {i18n && <><DropdownMenuItem asChild><Link to={p.to('translations', 'status', typeDef.name)} data-testid="doc-list-translations"><Languages />Translation status</Link></DropdownMenuItem><DropdownMenuSeparator /></>}
      {viewsMode && !s.viewsQ.error && <><AddViewSub s={s} /><DropdownMenuSeparator /></>}
      <DropdownMenuItem disabled={!ids.length || perSite} onSelect={() => (sel.selecting ? sel.stop() : sel.start())} data-testid="doc-list-select"><ListChecks />{sel.selecting ? 'Stop selecting' : 'Select documents…'}</DropdownMenuItem>
      {/* TES-489: every document of the type as CSV, and CSV rows into the type (one type per list). */}
      {listTypes.length === 1 && <DropdownMenuItem onSelect={() => downloadCsv(p, { type: typeDef.name, viewId: `default.${typeDef.name}.table`, allFields: true, lang: p.defaultLocale }).catch(toastError)} data-testid="doc-list-export-csv"><FileSpreadsheet />Export CSV</DropdownMenuItem>}
      {p.can('content:write') && <><DropdownMenuSeparator /><DropdownMenuItem onSelect={openItemsImport}><FileArchive />Import…</DropdownMenuItem>
        {listTypes.length === 1 && canWrite && !isFormType(typeDef) && !typeDef.singleton && <DropdownMenuItem onSelect={() => openCsvImport(typeDef.name)} data-testid="doc-list-import-csv"><FileSpreadsheet />Import CSV…</DropdownMenuItem>}</>}
      <DropdownMenuSeparator />
      <DropdownMenuItem onSelect={() => setAccessOpen(true)} data-testid="doc-list-access"><Code2 />How to get this list…</DropdownMenuItem>
    </>
  )
  // TES-794: the Calm Filter button: without the sort (it is in Display), the filters in the URL, cleared in one write.
  const filterButton = (
    <ListFilter shortcut onClear={url.clearFilters} compact
      language={i18n ? { value: langFilter, onChange: setLangFilter } : undefined}
      visibility={perDocument ? { value: visFilter, onChange: setVisFilter } : undefined}
      date={datable ? { value: dateFilter, options: dateOptions, onChange: setDateFilter } : undefined}
      properties={viewsMode && s.draft ? { count: viewFilters, render: (open) => <FilterRows draft={s.draft!} fields={s.fields} lang={p.defaultLocale} onChange={s.change} open={open} /> } : undefined} />
  )

  return (
    <div ref={rootRef} className="flex h-full flex-col" data-testid="desk-list" data-mode={viewsMode ? 'views' : 'fixed'} data-shown={viewsMode ? shown : 'rows'}>
      {/* TES-820: a container; in a narrow pane New keeps its label for screen readers only and the list's name may wrap
          to a second line, so "Contact requests" is not cut to "Contact r…". */}
      <div className="@container/list flex h-12 shrink-0 items-center gap-2 border-b px-3">
        <Button variant="ghost" size="icon-sm" asChild className="lg:hidden" aria-label="Back"><Link to={pane?.backHref ?? p.to('content')}><ArrowLeft /></Link></Button>
        <Icon className="size-4 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-1 items-center gap-1.5">
          <h2 className="min-w-0 truncate text-sm font-semibold @max-sm/list:line-clamp-2 @max-sm/list:leading-tight @max-sm/list:whitespace-normal" title={typeof listTitle === 'string' ? listTitle : undefined}>{listTitle}{!calm && total !== undefined && !isPerSite(typeDef) && <span className="ml-2 font-normal text-muted-foreground tabular-nums" data-testid="doc-count">{total.toLocaleString()}</span>}</h2>
          {isPrivate(typeDef) && <PrivateIcon />}
          <TypeLockIcon type={typeDef.name} />
          <TemporaryUnlockLabel type={typeDef.name} className="hidden truncate sm:inline" />
        </div>
        <SubmissionsShortcut typeDef={typeDef} />
        {canWrite && createTypes.length > 1 ? (
          <DropdownMenu>
            <DropdownMenuTrigger asChild><Button size="sm" disabled={creating}>{creating ? <Loader2 className="animate-spin" /> : <Plus />}<span className={NEW_LABEL}>New</span></Button></DropdownMenuTrigger>
            <DropdownMenuContent align="end">
              <DropdownMenuLabel className="text-xs text-muted-foreground">Create</DropdownMenuLabel>
              {createTypes.map((t) => { const TIcon = typeIcon(t); return <DropdownMenuItem key={t.name} onSelect={() => create(t)}><TIcon />{t.title ?? t.name}{isPrivate(t) && <PrivateIcon inline className="ml-auto" />}</DropdownMenuItem> })}
            </DropdownMenuContent>
          </DropdownMenu>
        ) : canWrite && createTypes.length === 1 && (templatesFor(p, createTypes[0])
          ? <NewButton typeDef={createTypes[0]} onBlank={() => create()} busy={creating} hrefFor={hrefFor} testId="doc-list-new" labelClassName={NEW_LABEL}
              onCreated={async (id) => { await qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, createTypes[0].name] }); invalidateDesk(qc, p.pid, p.ds); navigate(hrefFor(id)) }}
              view={viewsMode && s.draft && createTypes[0].name === typeDef.name ? { name: s.draft.name, template: s.draft.template ?? null, set: (template) => s.change({ template }) } : undefined} />
          : <Tooltip><TooltipTrigger asChild>
            <Button size="sm" onClick={() => create()} disabled={creating}>{creating ? <Loader2 className="animate-spin" /> : <Plus />}<span className={NEW_LABEL}>New</span></Button>
          </TooltipTrigger><TooltipContent>Create a new {createTypes[0].title ?? createTypes[0].name}{(pane && Object.keys(pane.spec.initialValues).length) || viewFilters ? ' in this list' : ''}</TooltipContent></Tooltip>
        )}
        {expandHref && (
          <Tooltip><TooltipTrigger asChild>
            <Button variant="ghost" size="icon-sm" className="text-muted-foreground" asChild><Link to={expandHref} aria-label="Open full width" data-testid="doc-list-expand"><Maximize2 /></Link></Button>
          </TooltipTrigger><TooltipContent>Open full width: the view's own layout, with every column</TooltipContent></Tooltip>
        )}
        <PaneCollapseButton />
      </div>
      <SubmissionsNote typeDef={typeDef} />
      {tabs && <ViewTabs s={s} compact menuAdd after={calm ? undefined : viewSettings} />}
      {calm ? (
        // TES-794: the one toolbar of a Content list (content-list.tsx), as in the wide list.
        <ContentListToolbar compact search={{ value: url.q, onChange: (q) => url.write({ q }) }} filter={filterButton} menu={listMenu} clearAll={url.clearFilters}
          sort={{ value: viewsMode ? viewSort : fixedSort, sorts: sortChoices, own: viewsMode ? viewDefaultSort : fixedOwn, onChange: onSort }}
          view={viewsMode && !s.viewsQ.error && s.draft ? { s, shown: b.shownIds.filter((c) => !(kind === 'board' && c === s.draft?.groupBy)) } : null}
          count={total !== undefined && !isPerSite(typeDef) ? `${total.toLocaleString()} document${total === 1 ? '' : 's'}` : undefined}
          countShort={total !== undefined && !isPerSite(typeDef) ? total.toLocaleString() : undefined} />
      ) : (
      /* TES-517 (A9): search, one Filter button (sort, language, visibility, date, the view's properties) and the list's menu: one row at every pane width (in a narrow pane Filter is its icon, so the search box keeps its room; TES-350). */
      <div className="@container/doctools flex shrink-0 items-center gap-2 border-b p-2">
        <div className="relative min-w-0 flex-1">
          {searching ? <Loader2 className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden />
            : <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />}
          <Input ref={searchRef} value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search…" aria-label="Search documents" className="h-8 pr-7 pl-8" />
          {!search ? <span className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded border px-1 text-[10px] text-muted-foreground">/</span>
            : <Button variant="ghost" size="icon-sm" className="absolute top-1/2 right-0.5 size-7 -translate-y-1/2 text-muted-foreground" aria-label="Clear search" onClick={() => { setSearch(''); searchRef.current?.focus() }}><X /></Button>}
        </div>
        <ListFilter shortcut sort={viewsMode ? viewSort : fixedSort} sorts={sortChoices} onSort={onSort} defaultSort={viewsMode ? viewDefaultSort : paneOrdering ? 'structure' : 'updated'}
          language={i18n ? { value: langFilter, onChange: setLangFilter } : undefined}
          visibility={perDocument ? { value: visFilter, onChange: setVisFilter } : undefined}
          date={datable ? { value: dateFilter, options: dateOptions, onChange: setDateFilter } : undefined}
          properties={viewsMode && s.draft ? { count: viewFilters, render: (open) => <FilterRows draft={s.draft!} fields={s.fields} lang={p.defaultLocale} onChange={s.change} open={open} /> } : undefined} />
        {!tabs && viewSettings}
        <DropdownMenu>
          <DropdownMenuTrigger asChild><Button variant="outline" size="icon-sm" aria-label="List actions" data-testid="doc-list-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            {listMenu}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      )}
      {viewsMode && s.dirty && (
        <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b px-2 py-1" role="region" aria-label="Unsaved view">
          <span className="mr-auto px-1 text-xs text-muted-foreground">Unsaved view</span>
          <UnsavedBar s={s} invalid={b.invalid} />
        </div>
      )}
      <ListAccessSheet open={accessOpen} onOpenChange={setAccessOpen} typeDef={typeDef} target={{ kind: 'list', title: pane && pane.title !== (typeDef.title ?? typeDef.name) ? pane.title : undefined, filter: pane?.spec.filter ?? null, params: pane?.spec.params }} />
      <FilterChips language={i18n && langFilter !== 'all' ? { value: langFilter, onClear: () => setLangFilter('all') } : undefined}
        visibility={perDocument && visFilter !== 'all' ? { value: visFilter, onClear: () => setVisFilter('all') } : undefined}
        date={datable && dateFilter ? { value: dateFilter, options: dateOptions, onClear: () => setDateFilter(null) } : undefined} />
      {viewsMode && <Warnings warnings={b.first?.warnings} />}
      {/* One scroll container: a view's layout scrolls itself (ViewBody), the rows of several types scroll here. */}
      <div className={cn('flex min-h-0 flex-1 flex-col', viewsMode ? 'overflow-hidden' : 'overflow-y-auto')}>
        {error ? <ErrorState className="m-3" error={error} onRetry={() => (viewsMode ? (s.viewsQ.error ? s.viewsQ.refetch() : b.rowsQ.refetch()) : fq.refetch())} />
          : loading ? <ListSkeleton />
          : perSite ? <PerSiteRows typeDef={typeDef} rows={fixedRows} selected={selected} hrefFor={pane ? hrefFor : undefined} />
          : viewsMode ? <ViewBody s={s} b={b} list={list} shown={shown} hrefFor={hrefFor} label={`${listTitle} documents`} Icon={Icon} empty={emptyState}
              desk={{ selected, selecting: selectingProps, perDocument, typeOf, iconOf }} />
          : fixedItems.length === 0 ? emptyState
          : <ListView items={fixedItems} label={`${listTitle} documents`} selected={selected} hrefFor={hrefFor} typeOf={typeOf} iconOf={iconOf} perDocument={perDocument} selecting={selectingProps} busy={fq.isPlaceholderData && filtered}
              footer={<LoadMore loaded={fixedRows.length} total={total} hasMore={!!fq.hasNextPage} loading={fq.isFetchingNextPage} error={fq.isFetchNextPageError ? fq.error : null} onLoad={() => fq.fetchNextPage()} />} />}
      </div>
      {sel.selecting && <BulkBar picked={sel.ordered} loaded={ids.length} onSelectAll={sel.selectAll} onStop={sel.stop} types={listTypes} hrefFor={hrefFor} onExport={exportPicked} />}
    </div>
  )
}
