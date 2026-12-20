// TES-779: the one header of every list screen (the calm Studio proposal, § 3b "One list header"). One row: search
// with the `/` hint, Filter (the filter bar's AddFilter, a chip per active filter under the row), Display (the sort, the
// density of a table, the layout where the screen has more than one, live updates and Refresh), the screen's own
// buttons (a views menu), a count, and Copy link to this view. Selecting rows swaps the row for the bulk bar: N
// selected, Select all, the screen's bulk actions, Clear. Every filter, the search and the sort live in the URL
// (useListUrlState, lib/list-view.ts; the sort is useTableState's), with the API's parameter names, so a reload or a
// shared link shows the same view and an agent turns the link into an API call.
//
// The contract (a screen declares its view once and passes it in):
//
//   const SPEC = { dims: [{ id: 'status', label: 'Status', hint: 'Where the email is', values, single: true }] } satisfies ListViewSpec
//   const v = useListUrlState(SPEC)                  // { q, dims, setQ, setDim, clearAll, query, count }
//   const t = useTableState({ defaultSort: 'time', resetOn: v.query })
//   <ListHeader id="email-log" view={v} dims={SPEC.dims} facets={(dim) => counts} search={{ placeholder, label }}
//     sort={{ state: t, options: [{ id: 'time', label: 'Sent', kind: 'time' }], defaultSort: 'time' }}
//     density={useListDensity('email-log')} refresh={{ onRefresh, fetching }} count="312 emails"
//     selection={{ count, total, onSelectAll, onClear, actions: <the bulk actions/> }} />
//   <DataTable … state={t} dense={density.value === 'compact'} pageKeys selection={…} />   // J / K / X
//
// The Filter menu and its chips are the filter bar's (components/app/filter-bar), the one filter system Analytics,
// Security and Activity use too; a dimension the list's API takes one value of is `single`.
// TES-794: a list whose filters are not dimensions (the Content list: a view's filter rows, the language, the
// visibility, a date) brings its own Filter button (`filter`) and the top of its Display (`displayStart`: the sort and
// the view's layout and properties); the row, the count, Copy link and ⋯ stay the header's.
import { Fragment, useCallback, useMemo, useState, type ReactNode } from 'react'
import { useSearchParams } from '@/lib/search-params'
import type { LucideIcon } from 'lucide-react'
import { ArrowDownWideNarrow, ArrowUpNarrowWide, Link2, Loader2, MoreHorizontal, RefreshCw, SlidersHorizontal, X } from 'lucide-react'
import { activeFilterCount, clearListView, displayChanged, listViewQuery, readDisplay, readListView, viewLink, writeDisplay, writeListView, type DimFilter, type ListDim, type ListDisplaySpec, type ListDisplayState, type ListViewSpec, type ListViewState } from '@/lib/list-view'
import { useStoredState } from '@/lib/hooks'
import { useScreenActions, type ScreenAction } from '@/lib/actions'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Label } from '@/components/ui/label'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { DropdownMenu, DropdownMenuContent, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { Separator } from '@/components/ui/separator'
import { Switch } from '@/components/ui/switch'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { AddFilter, FilterChip, SearchInput, type DimSource, type FacetValue, type FilterDimDef } from '@/components/app/filter-bar'
import { ActionItems } from '@/components/app/ActionItems'
import { copy } from '@/components/app/common'
import type { SortOrder, TableState } from '@/components/app/data-table'

export type { DimFilter, ListDim, ListViewSpec }

// ------------------------------------------------------------------------------------------------ the view's state
/** What the header reads and changes: the search and the dimension filters (useListUrlState, or a screen's own URL hook). */
export interface ListViewApi {
  q: string
  dims: Partial<Record<string, DimFilter>>
  setQ: (q: string | null) => void
  setDim: (id: string, v: DimFilter | null) => void
  clearAll: () => void
}

/** The search and the filters of a list, from and to the URL. Any change returns the list to page 1. */
export function useListUrlState(spec: ListViewSpec) {
  const [params, setParams] = useSearchParams()
  const state: ListViewState = useMemo(() => readListView(params, spec), [params, spec])
  const query = useMemo(() => listViewQuery(state, spec), [state, spec])
  const setQ = useCallback((q: string | null) => setParams((cur) => writeListView(cur, { q }, spec), { replace: true }), [setParams, spec])
  const setDim = useCallback((id: string, v: DimFilter | null) => setParams((cur) => writeListView(cur, { dims: { [id]: v } }, spec), { replace: true }), [setParams, spec])
  const clearAll = useCallback(() => setParams((cur) => clearListView(cur, spec), { replace: true }), [setParams, spec])
  return { q: state.q, dims: state.dims, state, query, count: activeFilterCount(state), params, setQ, setDim, clearAll } satisfies ListViewApi & Record<string, unknown>
}
export type ListUrlState = ReturnType<typeof useListUrlState>

/**
 * TES-797: Display's Group by and the properties a list shows, from and to the URL (`group`, `props`; lib/list-view.ts).
 * `visible(id)` says whether a property (a column) shows; `columns(cols)` keeps the shown ones of a table's columns and
 * the columns that are no property.
 */
export function useListDisplay(spec: ListDisplaySpec) {
  const [params, setParams] = useSearchParams()
  const state = useMemo(() => readDisplay(params, spec), [params, spec])
  const set = useCallback((patch: Partial<ListDisplayState>) => setParams((cur) => writeDisplay(cur, patch, spec), { replace: true }), [setParams, spec])
  const visible = useCallback((id: string) => !spec.properties?.some((p) => p.id === id) || state.shown.includes(id), [spec, state.shown])
  return {
    spec, group: state.group, shown: state.shown, changed: displayChanged(params, spec), visible,
    setGroup: (group: string | null) => set({ group }),
    setShown: (shown: string[]) => set({ shown }),
    reset: () => set({ group: null, shown: (spec.properties ?? []).filter((p) => !p.hidden).map((p) => p.id) }),
    columns: <C extends { id: string }>(cols: C[]) => cols.filter((c) => visible(c.id)),
  }
}
export type ListDisplay = ReturnType<typeof useListDisplay>

// ------------------------------------------------------------------------------------------------ display
export type Density = 'comfortable' | 'compact'
/** A table's density, kept in this browser per list (`separe.list.<id>.density`): how you like to read, not the view. */
export function useListDensity(id: string, initial: Density = 'comfortable') {
  const [value, onChange] = useStoredState<Density>(`list.${id}.density`, initial)
  return { value: value === 'compact' ? 'compact' : 'comfortable', onChange } as { value: Density; onChange: (d: Density) => void }
}

/** A sort the list offers: the API's sort key, its label, and how its two orders read. */
export interface ListSort {
  id: string
  label: string
  /** The order it starts in (default desc). */
  firstOrder?: SortOrder
  /** The orders read "Newest first" / "Oldest first" (default "Descending" / "Ascending"; `text`: "Z–A" / "A–Z"). */
  kind?: 'time' | 'text' | 'number'
}
const ORDER_LABEL: Record<NonNullable<ListSort['kind']> | 'default', [desc: string, asc: string]> = {
  time: ['Newest first', 'Oldest first'], text: ['Z–A', 'A–Z'], number: ['Highest first', 'Lowest first'], default: ['Descending', 'Ascending'],
}

export interface ListLayout { id: string; label: string; icon: LucideIcon }

// ------------------------------------------------------------------------------------------------ the header
export interface ListHeaderProps {
  /** The list's id: test ids (`<id>-header`) and the stored density. */
  id: string
  view: ListViewApi
  /** The filter dimensions (the spec's); with `source`, the source's. */
  dims?: readonly ListDim[]
  /** Suggested values of a dimension with their counts (the list answer's facets); a dimension with `values` lists those. */
  facets?: (dim: string) => FacetValue[] | undefined
  /** Or a whole filter-bar source: its dimensions, and facets fetched per dimension (Activity). */
  source?: DimSource
  /** A value as people read it (default: the dimension's value label, else the value). */
  valueLabel?: (dim: string, value: string) => string
  /** The search box; null: the list has no search. */
  search?: { placeholder: string; label: string } | null
  /** The sorts of Display (they change useTableState's `sort` and `order`, as a table's headers do). */
  sort?: { state: Pick<TableState, 'sort' | 'order' | 'setSort'>; options: ListSort[]; defaultSort: string; defaultOrder?: SortOrder }
  /** A table's density in Display. */
  density?: { value: Density; onChange: (d: Density) => void }
  /** The layouts in Display (grid, list). */
  layout?: { value: string; options: ListLayout[]; onChange: (id: string) => void }
  /** TES-797: Group by and the shown properties in Display (useListDisplay). */
  display?: ListDisplay
  /** Live updates in Display. */
  live?: { on: boolean; onChange: (on: boolean) => void; disabled?: boolean; hint?: string }
  /** Refresh in Display. */
  refresh?: { onRefresh: () => void; fetching?: boolean }
  /** More of Display at its end (Export). */
  displayExtra?: ReactNode
  /** The top of Display: a list's own sort and view settings (the Content list). */
  displayStart?: ReactNode
  /** Display shows as changed (a sort or view setting the list's own state knows about). */
  displayChanged?: boolean
  /** The pointer or the focus reaches Display (preload what it shows). */
  onDisplayIntent?: () => void
  /** The list's own Filter button, in place of the filter bar's (filters that are not dimensions). */
  filter?: ReactNode
  /** Before the search (a period picker, a scope). */
  leading?: ReactNode
  /** The screen's own buttons after Display (a views menu: Saved). */
  actions?: ReactNode
  /** How many rows match: "312 emails". */
  count?: ReactNode
  /**
   * TES-803: a narrow pane (`compact`) shows this instead, the number alone ("312"), with `count` as its tooltip and its
   * screen reader text. Without it a compact header keeps the count for screen readers only.
   */
  countShort?: ReactNode
  /** The screen's own items of a ⋯ menu at the end of the row (shown only when given). */
  menu?: ReactNode
  /** Rows can be selected: a selection swaps the row for the bulk bar with these actions. */
  selection?: { count: number; total: number; onSelectAll: () => void; onClear: () => void; actions?: ReactNode; testId?: string }
  /** A dimension's own chip instead of the filter bar's (Media's upload date, with its calendar). */
  renderChip?: (dim: string) => ReactNode | undefined
  /** More chips after the filter chips (a scope a link opened: "One run and the runs it delegated to"). */
  chips?: ReactNode
  /** URL parameters Copy link leaves out (an open dialog). */
  linkDrop?: string[]
  /** F opens Filter and / focuses the search (the page's main list; default true). */
  shortcuts?: boolean
  /** Copy link to this view (default true; false in a dialog, whose view is not the page's address). */
  copyLink?: boolean
  /** A narrow pane: Filter and Display show their icons only. */
  compact?: boolean
  className?: string
}

/** Copies the link to the current view (filters, search and sort; not the page). */
export const copyViewLink = (drop: string[] = []) => copy(viewLink(window.location.href, drop), 'Link to this view copied')

export function ListHeader(props: ListHeaderProps) {
  const { id, view, dims, search, sort, density, layout, display, live, refresh, displayExtra, displayStart, onDisplayIntent, filter, leading, actions, count, countShort, menu, selection, chips, linkDrop, shortcuts = true, copyLink = true, compact = false, className } = props
  const defs: FilterDimDef[] = useMemo(() => props.source?.dims ?? (dims ?? []).map((d) => ({ ...d, noExclude: !d.exclude, editor: d.editor as FilterDimDef['editor'] })), [props.source, dims])
  const facets = props.facets
  const valueLabel = props.valueLabel
  const source: DimSource = useMemo(() => props.source ?? ({
    dims: defs,
    // The list's own answer carries the counts: the "query" only reads them (keyed on them, so new counts show).
    facets: (dim) => {
      const vals = facets?.(dim) ?? []
      return { queryKey: ['list-facets', id, dim, vals.map((x) => `${x.value}:${x.count}`).join('|')] as const, queryFn: async () => vals }
    },
    label: (dim, v) => valueLabel?.(dim, v) ?? defs.find((d) => d.id === dim)?.values?.find((x) => x.value === v)?.label ?? facets?.(dim)?.find((x) => x.value === v)?.label ?? v,
  }), [props.source, defs, facets, valueLabel, id])
  const active = defs.filter((d) => view.dims[d.id])
  // A dimension with its own editor (a view's property filters) can go empty while its chip's editor is open, between
  // two edits of a row; the chip stays until the editor closes, so the editor does not vanish under the pointer.
  const [held, setHeld] = useState<string | null>(null)
  const chipDefs = defs.filter((d) => view.dims[d.id] || (d.editor && d.id === held))
  const filters = active.length + (view.q ? 1 : 0)
  const copyAction: ScreenAction = { id: 'list.copyLink', run: () => { void copyViewLink(linkDrop) }, testId: 'list-copy-link' }
  // The palette offers it too while the list is on screen.
  useScreenActions(`list:${id}`, { kind: 'list', key: id, title: 'This list', actions: copyLink ? [copyAction] : [] })
  const hasDisplay = !!(sort || density || layout || display || live || refresh || displayExtra || displayStart)
  return (
    <div role="group" aria-label="List controls" className={cn('@container space-y-2', className)} data-testid={`${id}-header`}>
      {selection && selection.count > 0 ? (
        // A selection swaps the row for the bulk bar (the filter chips stay under it).
        <SelectionBar variant="row" count={selection.count} total={selection.total} onSelectAll={selection.onSelectAll} onClear={selection.onClear} testId={selection.testId}>{selection.actions}</SelectionBar>
      ) : (
        <div className="flex min-h-8 flex-wrap items-center gap-2">
          {leading}
          {search && <SearchInput value={view.q || undefined} onChange={(q) => view.setQ(q)} placeholder={search.placeholder} label={search.label} shortcut={shortcuts}
            className={compact ? 'min-w-0 flex-1' : 'min-w-0 flex-1 basis-40 max-w-xs'} />}
          {filter}
          {!filter && defs.length > 0 && <AddFilter source={source} value={(d) => view.dims[d] ?? undefined} onApply={(d, v) => view.setDim(d, v)} count={active.length || undefined} shortcut={shortcuts} compact={compact} />}
          {hasDisplay && <DisplayMenu sort={sort} density={density} layout={layout} display={display} live={live} refresh={refresh} extra={displayExtra} start={displayStart} startChanged={props.displayChanged} onIntent={onDisplayIntent} compact={compact} />}
          {actions}
          <div className={cn('flex items-center gap-1', !compact && 'ml-auto')}>
            {count !== undefined && count !== null && count !== false && (compact && countShort !== undefined && countShort !== null
              ? <span className="px-1 text-sm whitespace-nowrap text-muted-foreground tabular-nums @max-[17rem]:sr-only" aria-live="polite" title={typeof count === 'string' ? count : undefined} data-testid="list-count"><span aria-hidden>{countShort}</span><span className="sr-only">{count}</span></span>
              : <span className={cn('px-1 text-sm whitespace-nowrap text-muted-foreground tabular-nums', compact && 'sr-only')} aria-live="polite" data-testid="list-count">{count}</span>)}
            {/* A narrow pane keeps Copy link in ⋯ only, so the search box keeps its room (TES-350). */}
            {copyLink && !(compact && menu) && (
              <Tooltip>
                <TooltipTrigger asChild>
                  <Button variant="ghost" size="icon-sm" aria-label="Copy link to this view" onClick={() => { void copyViewLink(linkDrop) }} data-testid="list-copy-link"><Link2 /></Button>
                </TooltipTrigger>
                <TooltipContent>Copy link to this view</TooltipContent>
              </Tooltip>
            )}
            {menu && (
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label="More list actions" data-testid="list-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-60">
                  {menu}
                  {copyLink && <><DropdownMenuSeparator /><ActionItems actions={[copyAction]} /></>}
                </DropdownMenuContent>
              </DropdownMenu>
            )}
          </div>
        </div>
      )}
      {(chipDefs.length > 0 || chips) && (
        <div className="flex flex-wrap items-center gap-1.5" role="list" aria-label="Active filters" data-testid={`${id}-chips`}>
          {chipDefs.map((d) => <Fragment key={d.id}>{props.renderChip?.(d.id) ?? <FilterChip source={source} def={d} value={view.dims[d.id] ?? { in: [], not: [] }} onChange={(v) => view.setDim(d.id, v)}
            onOpenChange={d.editor ? (o) => setHeld(o ? d.id : null) : undefined} />}</Fragment>)}
          {chips}
          {filters > 0 && <Button size="sm" variant="ghost" className="h-7 px-2 text-muted-foreground" onClick={view.clearAll} data-testid="list-clear-filters"><X />Clear all</Button>}
        </div>
      )}
    </div>
  )
}

const NO_GROUP = '__none'

/** Display: the sort (field and order), the density, the layout, live updates, Refresh and the screen's extra (Export). */
function DisplayMenu({ sort, density, layout, display, live, refresh, extra, start, startChanged, onIntent, compact }: Pick<ListHeaderProps, 'sort' | 'density' | 'layout' | 'display' | 'live' | 'refresh' | 'compact'> & { extra?: ReactNode; start?: ReactNode; startChanged?: boolean; onIntent?: () => void }) {
  const s = sort?.state
  const current = sort && s ? sort.options.find((o) => o.id === (s.sort ?? sort.defaultSort)) ?? sort.options[0] : undefined
  const sorted = !!sort && !!s && ((s.sort ?? sort.defaultSort) !== sort.defaultSort || s.order !== (sort.defaultOrder ?? 'desc'))
  const changed = sorted || !!startChanged || !!display?.changed
  const orders = ORDER_LABEL[current?.kind ?? 'default']
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button variant="outline" size={compact ? 'icon-sm' : 'sm'} className={cn(changed && 'border-primary/50 text-primary')} aria-label={sorted && current ? `Display: sorted by ${current.label}, ${s!.order === 'asc' ? orders[1] : orders[0]}` : changed ? 'Display (changed)' : 'Display'} data-testid="list-display"
          onPointerEnter={onIntent} onFocus={onIntent}>
          <SlidersHorizontal className="opacity-60" /><span className={compact ? 'sr-only' : undefined}>Display</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="max-h-[min(36rem,var(--radix-popover-content-available-height))] w-[min(18rem,calc(100vw-1.5rem))] space-y-4 overflow-y-auto p-3" data-testid="list-display-panel">
        {start}
        {sort && s && current && (
          <div className="space-y-1.5">
            <Label htmlFor="list-display-sort" className="text-xs font-medium text-muted-foreground">Sort by</Label>
            <div className="flex gap-1.5">
              <Select value={current.id} onValueChange={(v) => { const o = sort.options.find((x) => x.id === v); s.setSort(v, o?.firstOrder ?? 'desc') }}>
                <SelectTrigger id="list-display-sort" className="h-8 min-w-0 flex-1" data-testid="list-display-sort"><SelectValue /></SelectTrigger>
                <SelectContent>{sort.options.map((o) => <SelectItem key={o.id} value={o.id}>{o.label}</SelectItem>)}</SelectContent>
              </Select>
              <Button type="button" variant="outline" size="sm" className="h-8 shrink-0" onClick={() => s.setSort(current.id, s.order === 'asc' ? 'desc' : 'asc')} data-testid="list-display-order"
                aria-label={`Order: ${s.order === 'asc' ? orders[1] : orders[0]}. Switch to ${s.order === 'asc' ? orders[0] : orders[1]}`}>
                {s.order === 'asc' ? <ArrowUpNarrowWide /> : <ArrowDownWideNarrow />}{s.order === 'asc' ? orders[1] : orders[0]}
              </Button>
            </div>
          </div>
        )}
        {density && (
          <div className="space-y-1.5">
            <p id="list-display-density" className="text-xs font-medium text-muted-foreground">Density</p>
            <ToggleGroup type="single" variant="outline" size="sm" value={density.value} onValueChange={(v) => v && density.onChange(v as Density)} aria-labelledby="list-display-density" className="w-full" data-testid="list-display-density">
              <ToggleGroupItem value="comfortable" className="flex-1">Comfortable</ToggleGroupItem>
              <ToggleGroupItem value="compact" className="flex-1">Compact</ToggleGroupItem>
            </ToggleGroup>
          </div>
        )}
        {layout && (
          <div className="space-y-1.5">
            <p id="list-display-layout" className="text-xs font-medium text-muted-foreground">Layout</p>
            <ToggleGroup type="single" variant="outline" size="sm" value={layout.value} onValueChange={(v) => v && layout.onChange(v)} aria-labelledby="list-display-layout" className="w-full" data-testid="list-display-layout">
              {layout.options.map((o) => <ToggleGroupItem key={o.id} value={o.id} className="flex-1 gap-1.5" data-testid={`list-layout-${o.id}`}><o.icon />{o.label}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
        )}
        {display && !!display.spec.groups?.length && (
          <div className="space-y-1.5">
            <Label htmlFor="list-display-group" className="text-xs font-medium text-muted-foreground">Group by</Label>
            <Select value={display.group ?? NO_GROUP} onValueChange={(v) => display.setGroup(v === NO_GROUP ? null : v)}>
              <SelectTrigger id="list-display-group" className="h-8 w-full" data-testid="list-display-group"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NO_GROUP}>No grouping</SelectItem>
                {display.spec.groups.map((g) => <SelectItem key={g.id} value={g.id}>{g.label}</SelectItem>)}
              </SelectContent>
            </Select>
          </div>
        )}
        {display && !!display.spec.properties?.length && (
          <div className="space-y-1.5">
            <p id="list-display-props" className="text-xs font-medium text-muted-foreground">Properties</p>
            <ToggleGroup type="multiple" variant="outline" size="sm" value={display.shown} onValueChange={display.setShown} aria-labelledby="list-display-props" className="flex w-full flex-wrap justify-start gap-1 *:rounded-md! *:border-l!" data-testid="list-display-props">
              {display.spec.properties.map((p) => <ToggleGroupItem key={p.id} value={p.id} className="h-7 flex-none px-2 text-xs data-[state=on]:bg-primary/10 data-[state=on]:text-foreground" data-testid={`list-prop-${p.id}`}>{p.label}</ToggleGroupItem>)}
            </ToggleGroup>
          </div>
        )}
        {sorted && sort && s && <Button type="button" size="sm" variant="ghost" className="w-full justify-start text-muted-foreground" onClick={() => s.setSort(undefined, sort.defaultOrder ?? 'desc')} data-testid="list-display-reset"><X />Reset the sort</Button>}
        {display?.changed && <Button type="button" size="sm" variant="ghost" className="w-full justify-start text-muted-foreground" onClick={display.reset} data-testid="list-display-reset-view"><X />Reset grouping and properties</Button>}
        {(live || refresh || extra) && (sort || density || layout || display) && <Separator />}
        {live && (
          <div className="flex items-start justify-between gap-3 text-sm">
            <div className="space-y-0.5"><Label htmlFor="list-display-live" className="font-medium">Live</Label><p className="text-xs text-muted-foreground">{live.hint ?? 'New rows appear as they happen.'}</p></div>
            <Switch id="list-display-live" checked={live.on} disabled={live.disabled} onCheckedChange={live.onChange} data-testid="live-toggle" />
          </div>
        )}
        {(refresh || extra) && (
          <div className="flex flex-wrap items-center gap-2">
            {refresh && <Button type="button" size="sm" variant="outline" onClick={refresh.onRefresh} disabled={refresh.fetching} data-testid="list-refresh">{refresh.fetching ? <Loader2 className="animate-spin" /> : <RefreshCw />}Refresh</Button>}
            {extra}
          </div>
        )}
      </PopoverContent>
    </Popover>
  )
}

// ------------------------------------------------------------------------------------------------ selection
/**
 * The selection bar of a list: how many are selected, Select all, the screen's bulk actions (children) and Clear. `page`
 * sits above a page's table; `pane` under a pane's header (Submissions).
 */
export function SelectionBar({ count, total, onSelectAll, onClear, children, variant = 'page', testId, className }: {
  count: number
  /** The rows loaded (on this page): Select all shows while fewer are selected. */
  total?: number
  onSelectAll?: () => void
  onClear: () => void
  children?: ReactNode
  /** `row`: in place of the list header's row; `page`: a bar of its own above a table; `pane`: under a pane's header. */
  variant?: 'row' | 'page' | 'pane'
  testId?: string
  className?: string
}) {
  if (!count) return null
  return (
    <div role="region" aria-label="Selection" data-testid={testId ?? 'selection-bar'}
      className={cn('flex flex-wrap items-center gap-2 text-sm', variant === 'row' ? 'min-h-8 rounded-md bg-muted py-0.5 pr-0.5 pl-3' : variant === 'page' ? 'rounded-lg border bg-muted/40 px-3 py-2' : 'shrink-0 border-b bg-muted/40 px-3 py-1.5', className)}>
      <span className="font-medium tabular-nums" aria-live="polite">{count.toLocaleString()} selected</span>
      {onSelectAll && total !== undefined && count < total && <Button size="sm" variant="ghost" className="h-7" onClick={onSelectAll} data-testid="selection-select-all">Select all {total.toLocaleString()}</Button>}
      <div className="ml-auto flex flex-wrap items-center gap-2">
        {children}
        <Button size="icon-sm" variant="ghost" onClick={onClear} aria-label="Clear selection" data-testid="selection-clear"><X /></Button>
      </div>
    </div>
  )
}
