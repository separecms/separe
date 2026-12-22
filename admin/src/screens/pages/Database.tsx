// 0.54 (P, TES-448): the database of a type, full width: the main area of a document-mode type's home when no page is
// open, and (C14) the desk's document list of any type opened full width ("Expand"). View tabs are the type's saved
// views (ViewTabs, viewState.ts) with "+ Add view" in every layout (TES-522: table, board, list, gallery). Each
// view's filter, sort, group, columns and cards change an unsaved definition that runs at once (the rows route takes
// it as `view`); "Save view" stores it for everyone. Rows edit in place through the ordinary document actions; tree
// moves stay in the sidebar. A search box narrows any layout (the rows route's `where`, as in the desk pane).
// TES-487: personal views; "Save for me" keeps the current filters as one. TES-489: Export CSV downloads what the view
// shows; Import CSV adds rows. TES-533: rows can be selected for bulk actions (components/bulk): the table's checkboxes,
// and "Select" in the toolbar for the list and gallery layouts; the selection bar sits at the bottom.
// TES-793, TES-794: the desk's type list opens here until a document opens. The toolbar is the Content list's one
// toolbar (screens/desk/content-list.tsx, as in the pane): Search, Filter (the language, the visibility, a date and the
// view's filter rows), Display (the sort, the layout and the properties), the count, Copy link and ⋯ (How to get,
// Select); the search, the filters and the sort are in the URL. Crumbs of folded structure panes show them; J and K
// open the next and the previous document (the table: below).
// TES-803: the table keeps the document list's keys: J and K (or the arrows) move the focus between the rows, Enter
// opens, X selects or deselects the focused row (Content has no Peek; the rows name their documents for the preload).
// TES-807: + New creates the document and opens it, and the list narrows beside the editor as for any document; the
// table's and the board's own "+ New" rows stay for quick entry.
import { NewButton } from '@/components/templates/NewButton' // TES-482 (N1): New ▾ with templates
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { ChevronRight, Code2, ListChecks, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useShortcut } from '@/lib/hooks'
import { DropdownMenuItem, DropdownMenuSeparator } from '@/components/ui/dropdown-menu'
import { useStructureCrumbs } from '@/components/structure/paneControls'
import { StructureCrumb } from '@/screens/editor/EditorBreadcrumb'
import { useAssistantLocation } from '@/lib/assistant-location' // TES-776
import { ContentListToolbar, useContentListUrl, useSortPresets } from '@/screens/desk/content-list'
import { FilterRows } from './ViewToolbarLazy'
import { presetOf } from './model'
import { dateFieldOptions, formatDateFilter, parseDateFilter, type DateFilter } from '@/lib/datefilter'
import { isDocI18n } from '@/lib/sites'
import { hasDocumentVisibility } from '@/lib/forms'
import { peekOpen } from '@/lib/peek'
import { typeIcon } from '@/lib/icons'
import type { TypeDef } from '@/lib/types'
import { EmptyState, ErrorState } from '@/components/app/common'
import { TypeElsewhere } from '@/components/app/TypeElsewhere'
import { Button } from '@/components/ui/button'
import { PrivateBadge, PrivateIcon, isPrivate } from '@/components/app/Private'
import { TypeLockIcon } from '@/components/app/TypeLock'
import { structureIcon } from '@/components/structure/icons'
import type { DeskCrumb } from '@/components/structure/nav'
import { DatabaseHeader } from './DatabaseHeader' // TES-522
import { ViewTabs } from './ViewTabs'
import { ViewBody, useViewBody } from './ViewBody'
import { Warnings } from './ViewNotices'
import { useViewState } from './viewState'
import { useListWhere } from './listWhere'
import { ListAccessSheet } from '@/components/access/ContentAccessPanel' // TES-484
import { BulkBar, useBulkSelection } from '@/components/bulk/BulkActions' // TES-533
import { openItemsExport } from '@/components/items/store'
import { cellOf, stepRow } from './tableKeys' // TES-803
import { useListPlace } from '@/screens/desk/listMemory' // TES-883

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
  pane?: { filter: string | null; params: Record<string, unknown>; siteTypes?: string[]; initialValues?: Record<string, unknown>; /** TES-794: the structure's own order (the default view starts from it, as in the pane). */ ordering?: { field: string; direction?: 'asc' | 'desc' }[] }
}

export function Database({ typeDef, title, icon, crumbs, hrefFor, lead, pane }: DatabaseProps) {
  const p = useProject()
  const navigate = useNavigate()
  const url = useContentListUrl()
  // TES-794: the language, the visibility and a date filter, as in the pane; the sort starts from the structure's order.
  const dateOptions = useMemo(() => dateFieldOptions([typeDef]), [typeDef])
  const [searchParams, setSearchParams] = useSearchParams()
  const dateParam = searchParams.get('date')
  const dateFilter = useMemo(() => { const f = parseDateFilter(dateParam); return f && dateOptions.some((o) => o.field === f.field) ? f : null }, [dateParam, dateOptions])
  const date = dateFilter ? { filter: dateFilter, kind: dateOptions.find((o) => o.field === dateFilter.field)?.kind ?? 'datetime' } : null
  const paneOrdering = pane?.ordering?.length ? pane.ordering.map((o) => ({ field: o.field, direction: o.direction ?? 'asc' as const })) : null
  const presets = useSortPresets(typeDef, { viewsMode: true, dates: dateOptions, paneOrdering })
  const structureSort = presets.find((x) => x.id === 'structure')?.sort
  const s = useViewState(typeDef, { initialValues: pane?.initialValues, base: structureSort ? { sort: structureSort } : undefined })
  const { view, draft, fields, canSave, viewsQ } = s
  const Icon = icon ? structureIcon(icon, typeIcon(typeDef)) : typeIcon(typeDef)
  const [accessOpen, setAccessOpen] = useState(false) // TES-484: How to get this view
  const i18n = isDocI18n(typeDef)
  const perDocument = hasDocumentVisibility(typeDef)
  const list = useListWhere(p, typeDef, { search: url.q, language: i18n ? url.language ?? 'all' : undefined, visibility: url.visibility ?? 'all', date }, pane)
  const kind = draft?.kind ?? 'table'
  const isBoard = kind === 'board'
  const b = useViewBody(s, list, kind)
  const { first } = b
  // TES-533: the selection (of the rows loaded); another view starts without one.
  const rowIds = useMemo(() => b.rows.map((r) => r._id), [b.rows])
  const sel = useBulkSelection(rowIds)
  const shownView = useRef(view?.id)
  useEffect(() => { if (shownView.current && view?.id !== shownView.current) sel.stop(); shownView.current = view?.id }, [view?.id]) // eslint-disable-line react-hooks/exhaustive-deps
  const selectable = kind === 'table' || kind === 'list' || kind === 'gallery' // TES-522: the later layouts do not list rows to pick
  const selection = selectable ? { picked: sel.picked, toggle: sel.toggle, stop: sel.stop, selectAll: sel.selectAll, clear: () => sel.setPicked(new Set()), selecting: sel.selecting } : undefined
  const barOpen = selectable && (sel.selecting || sel.picked.size > 0)
  // TES-776, TES-822: the assistant knows the wide list as it knows the pane: the type, search, filters, sort, view and selection.
  useAssistantLocation({ screen: 'content', label: `Content › ${typeDef.title ?? typeDef.name}`, selection: sel.picked.size ? sel.ordered : undefined, params: {
    type: typeDef.name, search: url.q?.trim() || undefined, sort: draft?.sort.map((x) => `${x.field}:${x.dir}`), view: view?.id,
    language: i18n && url.language && url.language !== 'all' ? url.language : undefined, visibility: url.visibility ?? undefined,
    listFilters: draft?.filter.length ? draft.filter.length : undefined,
  } })
  /**
   * "New" creates the document and opens it, in every layout (TES-807, TES-810). The quick entry
   * under a table's rows and in a board column stays for adding by title.
   */
  const onNew = () => { s.createPage('').then((id) => navigate(hrefFor(id))).catch(() => {}) }
  const trail = crumbs.slice(0, -1)
  const structure = useStructureCrumbs() // TES-793: crumbs of folded structure panes show them
  // TES-794: the sort of Display, as in the pane (a view's own sort, or the structure's order for a default view).
  const viewBase = view ? (view.default && structureSort ? structureSort : view.sort) : []
  const viewSort = presetOf(draft?.sort ?? [], presets)
  const viewDefaultSort = presetOf(viewBase, presets)
  const sortChoices = viewSort === 'custom' ? [{ id: 'custom', label: 'Custom (this view)' }, ...presets] : presets
  const onSort = (id: string) => { const pr = presets.find((x) => x.id === id); if (pr) s.change({ sort: pr.sort }); else if (id === viewDefaultSort) s.change({ sort: viewBase }) }
  const setDate = (f: DateFilter | null) => setSearchParams((cur) => { const n = new URLSearchParams(cur); const v = formatDateFilter(f); if (v) n.set('date', v); else n.delete('date'); return n }, { replace: true })
  // TES-786: J and K open the next and the previous document, from the focused row (else the first or the last).
  // TES-803: in the table they move the focus between the rows instead, in the focused column; Enter opens.
  // While a peek is open, the peek host moves it along the rows (components/app/PeekHost.tsx).
  const rootRef = useRef<HTMLDivElement>(null)
  // TES-883: back from a document, the list is where it was, with the document's row in view and focused.
  const onScrollCapture = useListPlace(rootRef, { name: 'wide', ready: b.rows.length > 0, focus: true })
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
  useShortcut('list.next', step(1), rowIds.length > 0)
  useShortcut('list.prev', step(-1), rowIds.length > 0)
  // TES-803: X selects or deselects the focused row (a list or a gallery starts selecting first).
  useShortcut('list.select', (e) => {
    const id = focused()?.closest('[data-id]')?.getAttribute('data-id')
    if (!id || !rowIds.includes(id)) return
    e.preventDefault()
    if (kind !== 'table' && !sel.selecting) sel.start()
    sel.toggle(id)
  }, selectable && rowIds.length > 0)
  const unit = typeDef.editor?.mode === 'document' ? 'page' : 'document'
  // TES-822: a type with no documents at all says so, offers the first one and points to another dataset that has some
  // (as the list's pane does); a search or a filter that leaves everything out says that.
  const narrowed = !!url.q || !!url.language || !!url.visibility || !!dateFilter || (draft?.filter.length ?? 0) > 0
  const empty = narrowed || kind === 'record'
    ? <p className="px-4 py-6 text-sm text-muted-foreground" data-testid="view-empty">{url.q ? `Nothing matches “${url.q}”.` : `No ${unit}s match this view.`}</p>
    : <EmptyState className="py-10" icon={Icon} title={`No ${typeDef.title ?? typeDef.name} ${unit}s yet`} data-testid="view-empty"
        action={<div className="flex flex-col items-center gap-3">{canSave && !typeDef.singleton && <Button size="sm" onClick={onNew}><Plus />Create the first one</Button>}<TypeElsewhere type={typeDef.name} /></div>}>
        {typeDef.description}
      </EmptyState>
  return (
    <div ref={rootRef} onScrollCapture={onScrollCapture} className="flex h-full min-w-0 flex-col" data-testid="pages-database" data-layout={kind}>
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
      </div>
      {/* TES-522: the open view's cover and description, editable in place. */}
      <DatabaseHeader s={s} title={
        <div className="flex items-center gap-3">
          <h2 className="flex items-center gap-2 text-2xl font-semibold tracking-tight"><Icon className="size-6 shrink-0 text-muted-foreground" />{title}</h2>
          {isPrivate(typeDef) && <PrivateBadge />}
          <TypeLockIcon type={typeDef.name} />{/* TES-684: a locked type's padlock, as in the list's pane */}
        </div>
      } />
      {viewsQ.error ? <ErrorState className="m-4" error={viewsQ.error} onRetry={() => viewsQ.refetch()} /> : (
        <>
          <ViewTabs s={s} invalid={b.invalid} />
          {view && draft && (
              <ContentListToolbar search={kind === 'record' ? null : { value: url.q, onChange: (q) => url.write({ q }) }} clearAll={url.clearFilters}
                filters={kind === 'record' ? null : {
                  language: i18n ? { value: url.language ?? 'all', onChange: (v) => url.write({ language: v }) } : undefined,
                  visibility: perDocument ? { value: url.visibility ?? 'all', onChange: (v) => url.write({ visibility: v }) } : undefined,
                  date: dateOptions.length ? { value: dateFilter, options: dateOptions, onChange: setDate } : undefined,
                  advanced: { render: (open) => <FilterRows draft={draft} fields={fields} lang={p.defaultLocale} onChange={s.change} open={open} /> },
                }}
                sort={{ value: viewSort, sorts: sortChoices, own: viewDefaultSort, onChange: onSort }}
                view={{ s, shown: b.shownIds.filter((c) => !(isBoard && c === draft.groupBy)) }}
                count={first && kind !== 'record' ? `${first.total.toLocaleString()} ${unit}${first.total === 1 ? '' : 's'}${kind === 'calendar' || kind === 'timeline' ? ' shown' : ''}` : undefined}
                menu={<>
                  {selectable && kind !== 'table' && <><DropdownMenuItem onSelect={() => (sel.selecting ? sel.stop() : sel.start())} data-testid="view-select"><ListChecks />{sel.selecting ? 'Stop selecting' : `Select ${unit}s…`}</DropdownMenuItem><DropdownMenuSeparator /></>}
                  <DropdownMenuItem onSelect={() => setAccessOpen(true)} data-testid="view-access"><Code2 />How to get this view…</DropdownMenuItem>
                </>} />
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
