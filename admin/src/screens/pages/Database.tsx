// 0.54 (P, TES-448): the database of a type, full width: the main area of a document-mode type's home when no page is
// open, and (C14) the desk's document list of any type opened full width ("Expand"). View tabs are the type's saved
// views (ViewTabs, viewState.ts) with "+ Add view" in every layout (TES-522: table, board, list, gallery). Each
// view's filter, sort, group, columns and cards change an unsaved definition that runs at once (the rows route takes
// it as `view`); "Save view" stores it for everyone. Rows edit in place through the ordinary document actions; tree
// moves stay in the sidebar. A search box narrows any layout (the rows route's `where`, as in the desk pane).
// TES-487: personal views; "Save for me" keeps the current filters as one. TES-489: Export CSV downloads what the view
// shows; Import CSV adds rows. TES-533: rows can be selected for bulk actions (components/bulk): the table's checkboxes,
// and "Select" in the toolbar for the list and gallery layouts; the selection bar sits at the bottom.
import { NewButton } from '@/components/templates/NewButton' // TES-482 (N1): New ▾ with templates
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { Link, useNavigate } from 'react-router'
import { ChevronRight, Code2, ListChecks, Loader2, Search } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useDebounced } from '@/lib/hooks'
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
  pane?: { filter: string | null; params: Record<string, unknown>; siteTypes?: string[]; initialValues?: Record<string, unknown> }
  /** Buttons at the header's end (the desk's "Back to the pane"). */
  actions?: ReactNode
}

export function Database({ typeDef, title, icon, crumbs, hrefFor, lead, pane, actions }: DatabaseProps) {
  const p = useProject()
  const navigate = useNavigate()
  const s = useViewState(typeDef, { initialValues: pane?.initialValues })
  const { view, draft, dirty, fields, canSave, viewsQ } = s
  const Icon = icon ? structureIcon(icon, typeIcon(typeDef)) : typeIcon(typeDef)
  const [accessOpen, setAccessOpen] = useState(false) // TES-484: How to get this view
  const [search, setSearch] = useState('')
  const debounced = useDebounced(search, 250)
  const list = useListWhere(p, typeDef, { search: debounced }, pane)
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
  /** "New": an inline row (table) or card (board); a list or gallery creates the document and opens it. */
  const onNew = () => {
    const inline = document.querySelector<HTMLElement>('[data-testid=view-new-row],[data-testid=board-new]')
    if (inline && (kind === 'table' || kind === 'board')) { inline.click(); return }
    s.createPage('').then((id) => navigate(hrefFor(id))).catch(() => {})
  }
  const trail = crumbs.slice(0, -1)
  const unit = typeDef.editor?.mode === 'document' ? 'page' : 'document'
  const empty = <p className="px-4 py-6 text-sm text-muted-foreground" data-testid="view-empty">{debounced.trim() ? `Nothing matches “${debounced.trim()}”.` : `No ${unit}s match this view.`}</p>
  return (
    <div className="flex h-full min-w-0 flex-col" data-testid="pages-database" data-layout={kind}>
      <div className="flex h-12 shrink-0 items-center gap-1.5 border-b px-3">
        {lead}
        <nav aria-label="Breadcrumb" className="flex min-w-0 flex-1 items-center gap-1 text-sm text-muted-foreground">
          {trail.map((c) => { const CIcon = c.icon ? structureIcon(c.icon) : null; return (
            <span key={c.href} className="flex min-w-0 items-center gap-1 max-sm:hidden">
              <Link to={c.href} className="flex min-w-0 items-center gap-1 truncate rounded px-1 hover:bg-accent hover:text-foreground">{CIcon && <CIcon className="size-3.5 shrink-0" />}<span className="truncate">{c.title}</span></Link>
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
          {view && draft && (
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
