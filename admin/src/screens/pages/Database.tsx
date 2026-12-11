// 0.54 (P, TES-448): the database of a type, full width: the main area of a document-mode type's home when no page is
// open, and (C14) the desk's document list of any type opened full width ("Expand"). View tabs are the type's saved
// views (ViewTabs, viewState.ts) with "+ Add view" in every layout (TES-522: table, board, list, gallery). Each
// view's filter, sort, group, columns and cards change an unsaved definition that runs at once (the rows route takes
// it as `view`); "Save view" stores it for everyone. Rows edit in place through the ordinary document actions; tree
// moves stay in the sidebar. A search box narrows any layout (the rows route's `where`, as in the desk pane).
// TES-487: personal views; "Save for me" keeps the current filters as one. TES-489: Export CSV downloads what the view
// shows; Import CSV adds rows. TES-533: rows can be selected for bulk actions (components/bulk): the table's checkboxes,
// and "Select" in the toolbar for the list and gallery layouts; the selection bar sits at the bottom.
// TES-793, TES-794 (the Calm look): the desk's type list opens here until a document opens. The toolbar is the Content
// list's one toolbar (screens/desk/content-list.tsx, as in the pane): Search, Filter (the language, the visibility, a
// date and the view's filter rows), Display (the sort, the layout and the properties), the count, Copy link and ⋯ (How
// to get, Select); the search, the filters and the sort are in the URL. Crumbs of folded structure panes show them; J
// and K open the next and the previous document (the table: below). Classic is unchanged.
// TES-803: the table keeps the document list's keys in both looks: J and K (or the arrows) move the focus between the
// rows, Enter opens, Space peeks (the rows carry the peek attributes), X selects or deselects the focused row.
// TES-807 (Calm): + New creates the document and opens it, and the list narrows beside the editor as for any document;
// the table's and the board's own "+ New" rows stay for quick entry.
import { NewButton } from '@/components/templates/NewButton' // TES-482 (N1): New ▾ with templates
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate, useSearchParams } from 'react-router'
import { ChevronRight, Code2, ListChecks, Loader2, Search } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDebounced, useShortcut } from '@/lib/hooks'
import { useCalm } from '@/components/app/theme' // TES-794
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useStructureCrumbs } from '@/components/structure/paneControls'
import { StructureCrumb } from '@/screens/editor/EditorBreadcrumb'
import { ContentListToolbar, useContentListUrl, useSortPresets } from '@/screens/desk/content-list'
import { FilterChips, ListFilter } from '@/screens/desk/ListFilter'
import { FilterRows } from './ViewToolbarLazy'
import { presetOf } from './model'
import { dateFieldOptions, formatDateFilter, parseDateFilter, type DateFilter } from '@/lib/datefilter'
import { isDocI18n } from '@/lib/sites'
import { hasDocumentVisibility } from '@/lib/forms'
import { peekOpen } from '@/lib/peek'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { ErrorState } from '@/components/app/common'
import { PrivateBadge, PrivateIcon, isPrivate } from '@/components/app/Private'
import { structureIcon } from '@/components/structure/icons'
import type { DeskCrumb } from '@/components/structure/nav'
import { ColumnsMenu, CoverMenu, FilterMenu, GroupMenu, LayoutMenu, LayoutOptions, SortMenu, SubPagesToggle, hasLayoutOptions } from './ViewToolbar'
import { DatabaseHeader } from './DatabaseHeader' // TES-522
import { ViewTabs } from './ViewTabs'
import { ViewBody, useViewBody } from './ViewBody'
import { UnsavedBar, Warnings } from './ViewNotices'
import { useViewState } from './viewState'
import { useListWhere } from './listWhere'
import { ListAccessSheet } from '@/components/access/ContentAccessPanel' // TES-484
import { BulkBar, useBulkSelection } from '@/components/bulk/BulkActions' // TES-533
import { openItemsExport } from '@/components/items/store'
import { cellOf, stepRow } from './tableKeys' // TES-803

export interface DatabaseProps {
  typeDef: TypeDef
  title: string
  icon?: string
  /** The desk's trail to the type (Content › …), shown with icons. */
  crumbs: DeskCrumb[]
  hrefFor: (id: string) => string
  /** Buttons before the trail: the sidebar sheet on phones, "show sidebar" when it is collapsed. */
  lead?: ReactNode
  /** C14: a structure pane's filter, params and initial values (the desk list opened full width). */
  pane?: { filter: string | null; params: Record<string, unknown>; siteTypes?: string[]; initialValues?: Record<string, unknown>; /** TES-794: the structure's own order (Calm: the default view starts from it, as in the pane). */ ordering?: { field: string; direction?: 'asc' | 'desc' }[] }
  /** Buttons at the header's end (the desk's "Back to the pane"). */
  actions?: ReactNode
}

export function Database({ typeDef, title, icon, crumbs, hrefFor, lead, pane, actions }: DatabaseProps) {
  const p = useProject()
  const navigate = useNavigate()
  const calm = useCalm() // TES-794
  const url = useContentListUrl()
  // TES-794 (Calm): the language, the visibility and a date filter, as in the pane; the sort starts from the structure's order.
  const dateOptions = useMemo(() => dateFieldOptions([typeDef]), [typeDef])
  const [searchParams, setSearchParams] = useSearchParams()
  const dateParam = searchParams.get('date')
  const dateFilter = useMemo(() => { const f = calm ? parseDateFilter(dateParam) : null; return f && dateOptions.some((o) => o.field === f.field) ? f : null }, [calm, dateParam, dateOptions])
  const date = dateFilter ? { filter: dateFilter, kind: dateOptions.find((o) => o.field === dateFilter.field)?.kind ?? 'datetime' } : null
  const paneOrdering = calm && pane?.ordering?.length ? pane.ordering.map((o) => ({ field: o.field, direction: o.direction ?? 'asc' as const })) : null
  const presets = useSortPresets(typeDef, { viewsMode: true, dates: dateOptions, paneOrdering })
  const structureSort = presets.find((x) => x.id === 'structure')?.sort
  const s = useViewState(typeDef, { initialValues: pane?.initialValues, url: calm, base: calm && structureSort ? { sort: structureSort } : undefined })
  const { view, draft, dirty, fields, canSave, viewsQ } = s
  const Icon = icon ? structureIcon(icon, typeIcon(typeDef)) : typeIcon(typeDef)
  const [accessOpen, setAccessOpen] = useState(false) // TES-484: How to get this view
  const [search, setSearch] = useState('')
  const debouncedLocal = useDebounced(search, 250)
  const debounced = calm ? url.q : debouncedLocal
  const i18n = calm && isDocI18n(typeDef)
  const perDocument = calm && hasDocumentVisibility(typeDef)
  const list = useListWhere(p, typeDef, calm ? { search: url.q, language: i18n ? url.language ?? 'all' : undefined, visibility: url.visibility ?? 'all', date } : { search: debounced }, pane)
  const kind = draft?.kind ?? 'table'
  const isBoard = kind === 'board'
  const b = useViewBody(s, list, kind)
  const { first, rowsQ } = b
  const searching = search.trim() !== debounced.trim() || (rowsQ.isFetching && rowsQ.isPlaceholderData)
  // TES-533: the selection (of the rows loaded); another view starts without one.
  const rowIds = useMemo(() => b.rows.map((r) => r._id), [b.rows])
  const sel = useBulkSelection(rowIds)
  useEffect(() => { sel.stop() }, [view?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const selectable = kind === 'table' || kind === 'list' || kind === 'gallery' // TES-522: the later layouts do not list rows to pick
  const selection = selectable ? { picked: sel.picked, toggle: sel.toggle, stop: sel.stop, selectAll: sel.selectAll, clear: () => sel.setPicked(new Set()), selecting: sel.selecting } : undefined
  const barOpen = selectable && (sel.selecting || sel.picked.size > 0)
  /**
   * "New": Classic adds an inline row (table) or card (board); a list or gallery, and every layout in Calm (TES-807),
   * creates the document and opens it.
   */
  const onNew = () => {
    const inline = calm ? null : document.querySelector<HTMLElement>('[data-testid=view-new-row],[data-testid=board-new]')
    if (inline && (kind === 'table' || kind === 'board')) { inline.click(); return }
    s.createPage('').then((id) => navigate(hrefFor(id))).catch(() => {})
  }
  const trail = crumbs.slice(0, -1)
  const structure = useStructureCrumbs() // TES-793: crumbs of folded structure panes show them
  // TES-794 (Calm): the sort of Display, as in the pane (a view's own sort, or the structure's order for a default view).
  const viewBase = view ? (view.default && structureSort ? structureSort : view.sort) : []
  const viewSort = presetOf(draft?.sort ?? [], presets)
  const viewDefaultSort = presetOf(viewBase, presets)
  const sortChoices = viewSort === 'custom' ? [{ id: 'custom', label: 'Custom (this view)' }, ...presets] : presets
  const onSort = (id: string) => { const pr = presets.find((x) => x.id === id); if (pr) s.change({ sort: pr.sort }); else if (id === viewDefaultSort) s.change({ sort: viewBase }) }
  const setDate = (f: DateFilter | null) => setSearchParams((cur) => { const n = new URLSearchParams(cur); const v = formatDateFilter(f); if (v) n.set('date', v); else n.delete('date'); return n }, { replace: true })
  // TES-786 (Calm): J and K open the next and the previous document, from the focused row (else the first or the last).
  // TES-803: in the table (both looks) they move the focus between the rows instead, in the focused column; Enter opens.
  // While a peek is open, the peek host moves it along the rows (components/app/PeekHost.tsx).
  const rootRef = useRef<HTMLDivElement>(null)
  const focused = () => { const el = document.activeElement instanceof Element ? document.activeElement : null; return el && rootRef.current?.contains(el) ? el : null }
  const step = (d: 1 | -1) => (e: KeyboardEvent) => {
    if (peekOpen() || !rowIds.length) return
    e.preventDefault()
    if (kind === 'table') {
      const cell = cellOf(focused()?.closest('[data-cell]')?.getAttribute('data-cell'))
      const r = stepRow(cell?.r ?? null, rowIds.length, d)
      if (r !== null) rootRef.current?.querySelector<HTMLElement>(`[data-testid=view-table] [data-cell="${r}:${cell?.c ?? 0}"]`)?.focus()
      return
    }
    const i = rowIds.indexOf(focused()?.closest('[data-id]')?.getAttribute('data-id') ?? '')
    const next = rowIds[i < 0 ? (d > 0 ? 0 : rowIds.length - 1) : Math.max(0, Math.min(rowIds.length - 1, i + d))]
    navigate(hrefFor(next))
  }
  useShortcut('list.next', step(1), (calm || kind === 'table') && rowIds.length > 0)
  useShortcut('list.prev', step(-1), (calm || kind === 'table') && rowIds.length > 0)
  // TES-803: X selects or deselects the focused row (a list or a gallery starts selecting first).
  useShortcut('list.select', (e) => {
    const id = focused()?.closest('[data-id]')?.getAttribute('data-id')
    if (!id || !rowIds.includes(id)) return
    e.preventDefault()
    if (kind !== 'table' && !sel.selecting) sel.start()
    sel.toggle(id)
  }, selectable && rowIds.length > 0)
  const unit = typeDef.editor?.mode === 'document' ? 'page' : 'document'
  const empty = <p className="px-4 py-6 text-sm text-muted-foreground" data-testid="view-empty">{debounced.trim() ? `Nothing matches “${debounced.trim()}”.` : `No ${unit}s match this view.`}</p>
  return (
    <div ref={rootRef} className="flex h-full min-w-0 flex-col" data-testid="pages-database" data-layout={kind}>
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
        {lead}
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted-foreground">
          {trail.map((c) => { const CIcon = c.icon ? structureIcon(c.icon) : null; const fold = structure?.crumb(c.href); return (
            <span key={c.href} className="flex min-w-0 items-center gap-1 max-sm:hidden">
              {fold ? <StructureCrumb title={c.title} href={c.href} icon={CIcon} open={fold.open} onToggle={fold.toggle} className="rounded px-1 hover:bg-accent" />
                : <Link to={c.href} className="flex min-w-0 items-center gap-1 truncate rounded px-1 hover:bg-accent hover:text-foreground">{CIcon && <CIcon className="size-3.5 shrink-0" />}<span className="truncate">{c.title}</span></Link>}
              <ChevronRight className="size-3.5 shrink-0" />
            </span>
          ) })}
          <span className="flex min-w-0 items-center gap-1 px-1 font-medium text-foreground"><Icon className="size-3.5 shrink-0" /><span className="truncate">{title}</span>{isPrivate(typeDef) && <PrivateIcon inline className="ml-0.5" />}</span>
        </nav>
        {canSave && !typeDef.singleton && <NewButton typeDef={typeDef} onBlank={onNew} onCreated={(id) => navigate(hrefFor(id))} hrefFor={hrefFor} className="max-sm:hidden" testId="database-new"
          view={draft ? { name: draft.name, template: draft.template ?? null, set: (template) => s.change({ template }) } : undefined} />}
        {actions}
      </div>
      {/* TES-522: the open view's cover and description, editable in place. */}
      <DatabaseHeader s={s} title={
        <div className="flex items-center gap-3">
          <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><Icon className="size-6 shrink-0 text-muted-foreground" />{title}</h2>
          {isPrivate(typeDef) && <PrivateBadge />}
        </div>
      } />
      {viewsQ.error ? <ErrorState className="m-4" error={viewsQ.error} onRetry={() => viewsQ.refetch()} /> : (
        <>
          <ViewTabs s={s} />
          {calm && view && draft && (
            <>
              <ContentListToolbar search={kind === 'record' ? null : { value: url.q, onChange: (q) => url.write({ q }) }} clearAll={url.clearFilters}
                filter={kind === 'record' ? null : (
                  <ListFilter shortcut onClear={url.clearFilters}
                    language={i18n ? { value: url.language ?? 'all', onChange: (v) => url.write({ language: v }) } : undefined}
                    visibility={perDocument ? { value: url.visibility ?? 'all', onChange: (v) => url.write({ visibility: v }) } : undefined}
                    date={dateOptions.length ? { value: dateFilter, options: dateOptions, onChange: setDate } : undefined}
                    properties={{ count: draft.filter.length, render: (open) => <FilterRows draft={draft} fields={fields} lang={p.defaultLocale} onChange={s.change} open={open} /> }} />
                )}
                sort={{ value: viewSort, sorts: sortChoices, own: viewDefaultSort, onChange: onSort }}
                view={{ s, shown: b.shownIds.filter((c) => !(isBoard && c === draft.groupBy)) }}
                count={first && kind !== 'record' ? `${first.total.toLocaleString()} ${unit}${first.total === 1 ? '' : 's'}${kind === 'calendar' || kind === 'timeline' ? ' shown' : ''}` : undefined}
                menu={<>
                  {selectable && kind !== 'table' && <><DropdownMenuItem onSelect={() => (sel.selecting ? sel.stop() : sel.start())} data-testid="view-select"><ListChecks />{sel.selecting ? 'Stop selecting' : `Select ${unit}s…`}</DropdownMenuItem><DropdownMenuSeparator /></>}
                  <DropdownMenuItem onSelect={() => setAccessOpen(true)} data-testid="view-access"><Code2 />How to get this view…</DropdownMenuItem>
                </>} />
              <FilterChips language={i18n && url.language ? { value: url.language, onClear: () => url.write({ language: null }) } : undefined}
                visibility={perDocument && url.visibility ? { value: url.visibility, onClear: () => url.write({ visibility: null }) } : undefined}
                date={dateFilter ? { value: dateFilter, options: dateOptions, onClear: () => setDate(null) } : undefined} />
              {dirty && (
                <div className="flex shrink-0 flex-wrap items-center justify-end gap-1 border-b px-2 py-1 sm:px-4" role="region" aria-label="Unsaved view">
                  <span className="mr-auto px-1 text-xs text-muted-foreground">Unsaved view</span>
                  <UnsavedBar s={s} invalid={b.invalid} />
                </div>
              )}
            </>
          )}
          {!calm && view && draft && (
            <div className="flex shrink-0 flex-wrap items-center gap-0.5 border-b px-2 py-1 sm:px-4" data-testid="view-toolbar">
              <div className={kind === 'record' ? 'hidden' : 'relative mr-1 w-full max-w-56 min-w-32 flex-1 sm:flex-none'}>
                {searching ? <Loader2 className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 animate-spin text-muted-foreground" aria-hidden />
                  : <Search className="pointer-events-none absolute top-1/2 left-2.5 size-3.5 -translate-y-1/2 text-muted-foreground" />}
                <Input value={search} onChange={(e) => setSearch(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setSearch('') }} placeholder="Search…" aria-label={`Search ${title}`} className="h-8 pl-8" data-testid="database-search" />
              </div>
              <LayoutMenu value={kind} unavailable={s.unavailable} onChange={s.setLayout} />
              {hasLayoutOptions(kind) && <LayoutOptions draft={draft} choices={s} fields={fields} onChange={s.change} />}
              {kind !== 'record' && <FilterMenu draft={draft} fields={fields} lang={p.defaultLocale} onChange={s.change} />}
              {kind !== 'record' && kind !== 'chart' && <SortMenu draft={draft} fields={fields} onChange={s.change} />}
              {isBoard && <GroupMenu draft={draft} fields={fields} onChange={s.change} />}
              {kind === 'gallery' && <CoverMenu draft={draft} images={s.images} onChange={s.change} />}
              {kind === 'table' && typeDef.tree && <SubPagesToggle draft={draft} onChange={s.change} />}
              {kind === 'record'
                ? <ColumnsMenu label="Form fields" shown={b.shownIds.filter((c) => s.recordFields.includes(c))} fields={fields.filter((f) => s.recordFields.includes(f.id))} onChange={(columns) => s.change({ columns })} />
                : kind !== 'chart' && <ColumnsMenu shown={b.shownIds.filter((c) => !(isBoard && c === draft.groupBy))} fields={fields} exclude={isBoard ? draft.groupBy : null} onChange={(columns) => s.change({ columns })} />}
              {selectable && kind !== 'table' && (
                <Button variant={sel.selecting ? 'secondary' : 'ghost'} size="sm" className="text-muted-foreground" onClick={() => (sel.selecting ? sel.stop() : sel.start())} aria-pressed={sel.selecting} data-testid="view-select">
                  <ListChecks /><span className="max-sm:sr-only">Select</span>
                </Button>
              )}
              <Tooltip><TooltipTrigger asChild>
                <Button variant="ghost" size="sm" className="text-muted-foreground" onClick={() => setAccessOpen(true)} title="How a website or an agent reads this view" data-testid="view-access"><Code2 /><span className="max-sm:sr-only">How to get</span></Button>
              </TooltipTrigger><TooltipContent>How a website or an agent reads this view</TooltipContent></Tooltip>
              <span className="px-2 text-xs text-muted-foreground tabular-nums" data-testid="view-total">{first && kind !== 'record' ? `${first.total.toLocaleString()} ${unit}${first.total === 1 ? '' : 's'}${kind === 'calendar' || kind === 'timeline' ? ' shown' : ''}` : ''}</span>
              <div className="flex-1" />
              {dirty && <UnsavedBar s={s} invalid={b.invalid} />}
            </div>
          )}
          <Warnings warnings={first?.warnings} />
          <ViewBody s={s} b={b} list={list} shown={kind} hrefFor={hrefFor} label={`${title} documents`} Icon={Icon} empty={empty} selection={selection} />
          {barOpen && <BulkBar picked={sel.ordered} loaded={rowIds.length} onSelectAll={sel.selectAll} onStop={sel.stop} types={[typeDef]} hrefFor={hrefFor}
            onExport={() => openItemsExport(sel.ordered, { label: `${sel.ordered.length} ${unit}${sel.ordered.length === 1 ? '' : 's'}`, documents: true })} />}
        </>
      )}
      {view && <ListAccessSheet open={accessOpen} onOpenChange={setAccessOpen} typeDef={typeDef} target={{ kind: 'view', id: view.id, name: draft?.name ?? view.name, groq: first?.groq }} />}
    </div>
  )
}
