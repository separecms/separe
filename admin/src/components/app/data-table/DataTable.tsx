// 0.32 (TES-362, TES-364): the Studio's paged table. API and usage: index.ts.
import { Fragment, useEffect, useMemo, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent, type MouseEvent, type ReactNode } from 'react'
import { Link, useHref, useNavigate, type To } from 'react-router'
import { ArrowDown, ArrowUp, ArrowUpDown, ChevronLeft, ChevronRight } from 'lucide-react'
import { Skeleton } from '@/components/ui/skeleton'
import { Checkbox } from '@/components/ui/checkbox'
import { ErrorState } from '@/components/app/common'
import { WaitingNote, useConnection } from '@/components/app/StateScreen'
import { cn } from '@/lib/utils'
import { mergeRefs, useScrollFade, useShortcut } from '@/lib/hooks'
import { groupRows } from '@/lib/list-view'
import { Pagination } from './Pagination'
import type { SortOrder, TableState } from './use-table-state'

/** Container width from which a column shows (Tailwind container queries on the table's own width). */
export type ShowFrom = 'sm' | 'md' | 'lg' | 'xl' | '2xl' | '3xl' | '4xl' | '5xl'
const SHOW: Record<ShowFrom, string> = {
  sm: 'hidden @sm:table-cell', md: 'hidden @md:table-cell', lg: 'hidden @lg:table-cell', xl: 'hidden @xl:table-cell',
  '2xl': 'hidden @2xl:table-cell', '3xl': 'hidden @3xl:table-cell', '4xl': 'hidden @4xl:table-cell', '5xl': 'hidden @5xl:table-cell',
}
const ALIGN = { left: 'text-left', right: 'text-right whitespace-nowrap', center: 'text-center' } as const // TES-820: numbers do not wrap ("1.2 / ms")
/** TES-820: a header keeps the header's type whatever a column's cell classes say (`text-sm`, a colour, `font-mono`). */
const HEAD_TEXT = 'text-xs font-medium font-sans tracking-normal text-muted-foreground'

export interface Column<T> {
  /** Stable id; also the sort key sent to the server unless `sortKey` is set. */
  id: string
  header: ReactNode
  cell: (row: T, index: number) => ReactNode
  /** The header sorts by this column. */
  sortable?: boolean
  sortKey?: string
  /** First order when the column becomes the sort (default desc: biggest first; asc for names). */
  firstOrder?: SortOrder
  align?: 'left' | 'right' | 'center'
  /** Hide the column while the table is narrower than this container width (phones see the important columns). */
  showFrom?: ShowFrom
  /** CSS width of the column, e.g. '6rem'. */
  width?: string
  /** Header tooltip: what the number means. */
  title?: string
  /** The cell that holds the row's link (rowHref); default the first column. */
  primary?: boolean
  /** Classes for the cells (td) and the header (th); the header keeps its own size, weight and colour. */
  className?: string
  headerClassName?: string
}

/**
 * TES-468: checkbox selection. The table adds a first column with a checkbox per row and "select all on this page" in
 * the header; Shift-click selects the range from the last row clicked; selected rows are highlighted. The page keeps
 * the set (it may hold rows of other pages) and shows its own bulk actions.
 */
export interface DataTableSelection<T> {
  /** rowKey() of the selected rows. */
  selected: ReadonlySet<string>
  onChange: (next: Set<string>) => void
  /** Accessible name of a row's checkbox (default "Select " + rowLabel(row), or the row key). */
  label?: (row: T) => string
  /** Accessible name of the header checkbox (default "Select all on this page"). */
  allLabel?: string
  /** Rows that cannot be selected get no checkbox. */
  disabled?: (row: T) => boolean
}

export interface DataTableProps<T> {
  /** Accessible name of the table, e.g. "Requests". */
  label: string
  columns: Column<T>[]
  /** The current page's rows; undefined while the first load runs. */
  rows: T[] | undefined
  rowKey: (row: T) => string
  /** Rows matching the filters on the server (all pages); undefined hides the page numbers. */
  total?: number
  /** From useTableState(). Omit for a table without paging and sorting. */
  state?: TableState
  /** First load (skeleton rows). */
  loading?: boolean
  /** A refetch with the previous rows still shown (dims them). */
  fetching?: boolean
  error?: unknown
  onRetry?: () => void
  /** Shown when there are no rows (an EmptyState): say why and what to do. */
  empty?: ReactNode
  /** Each row opens this page: the primary cell becomes a link, the whole row is clickable, Enter opens it. */
  rowHref?: (row: T) => To
  /** Accessible name of a row's link or button (default: the primary cell's text). */
  rowLabel?: (row: T) => string
  /** Each row acts (a drawer, a filter) instead of navigating. Ignored when rowHref is set. */
  onRowClick?: (row: T) => void
  /** Extra attributes for a row (data-* for tests, a class for state). */
  rowProps?: (row: T, index: number) => HTMLAttributes<HTMLTableRowElement> & Record<`data-${string}`, string | number | undefined>
  /** The highlighted row (e.g. the one you came back from). */
  selectedKey?: string | null
  /** A row got the keyboard focus (to remember it in the URL). */
  onRowFocus?: (row: T) => void
  /** Content under a row, shown when isExpanded(row) is true (a formatted query, a stack trace). */
  renderExpanded?: (row: T) => ReactNode
  isExpanded?: (row: T) => boolean
  /** j / k anywhere on the page move between rows (for the page's main list). Arrows always work inside the table. */
  pageKeys?: boolean
  /** Sticky header inside a scrolling box this tall from `sm` up (phones scroll the page). Default '70svh'; null for no limit. */
  maxHeight?: string | null
  /** Plural noun for the pager: "1–50 of 230 requests". */
  itemLabel?: string
  hidePager?: boolean
  dense?: boolean
  className?: string
  /** Shown under the table, beside the pager's range text (notes, a legend). */
  footer?: ReactNode
  /** TES-468: checkbox selection (see DataTableSelection). */
  selection?: DataTableSelection<T>
  /** TES-468: no outer border and corners, for a table that fills a card or a dialog section. */
  flush?: boolean
  /** data-testid of the table's box. */
  testId?: string
  /**
   * TES-767: card mode. While the table's box is narrower than `below` (default md, 28rem: phones), each row is a card
   * with `render(row)` as its content instead of a table row; links, clicks, the expanded detail, keyboard moves,
   * loading, empty and error states and the pager work the same.
   */
  cards?: { render: (row: T, index: number) => ReactNode; below?: 'md' | 'lg' | 'xl' }
  /**
   * TES-797: Display › Group by. Rows of one key sit together under a heading row (`label`), in the order each group
   * first appears on the page; the rows' order, selection and J / K follow what is shown.
   */
  group?: { /** The grouping's id (Display's `group`): a new id groups again. */ id: string; key: (row: T) => string; label: (key: string, rows: T[]) => ReactNode }
}

/** Card mode: [classes of the table box, classes of the card list] per breakpoint (literal for Tailwind). */
const CARD_AT = { md: ['hidden @md:block', '@md:hidden'], lg: ['hidden @lg:block', '@lg:hidden'], xl: ['hidden @xl:block', '@xl:hidden'] } as const

// Options of a select and items of a menu are portaled, but their clicks bubble through the React tree to the row.
const interactive = (el: EventTarget | null) => el instanceof Element && !!el.closest('a,button,input,select,textarea,label,[role=checkbox],[role=menuitem],[role=option],[role=listbox],[data-no-row-click]')

export function DataTable<T>(input: DataTableProps<T>) {
  // TES-797: grouped rows are reordered first, so every index below (selection ranges, the roving focus) is the shown one.
  const grouped = useMemo(() => (input.group && input.rows ? groupRows(input.rows, input.group.key) : null), [input.group?.id, input.rows]) // eslint-disable-line react-hooks/exhaustive-deps
  const props: DataTableProps<T> = grouped ? { ...input, rows: grouped.rows } : input
  const groupStarts = useMemo(() => {
    const m = new Map<number, { key: string; rows: T[] }>()
    let at = 0
    for (const g of grouped?.groups ?? []) { m.set(at, g); at += g.rows.length }
    return m
  }, [grouped])
  const { label, rows, rowKey, total, state, loading, fetching, error, onRetry, empty, selectedKey, renderExpanded, isExpanded, pageKeys, itemLabel, hidePager, dense, className, footer, selection, flush, testId, cards } = props
  const cardAt = cards ? CARD_AT[cards.below ?? 'md'] : null
  const box = useRef<HTMLDivElement>(null)
  const cardsBox = useRef<HTMLUListElement>(null)
  // TES-468: a table wider than its box fades at the edge with more columns; TES-820: and a button there scrolls to them.
  const [edges, setEdges] = useState({ start: false, end: false })
  const fade = useScrollFade<HTMLDivElement>(true, (start, end) => setEdges((e) => (e.start === start && e.end === end ? e : { start, end })))
  const scrollCols = (dir: 1 | -1) => box.current?.scrollBy({ left: dir * Math.max(160, box.current.clientWidth * 0.6), behavior: 'smooth' })
  const anchor = useRef<number | null>(null)
  const columns = selection ? [selectColumn(props, anchor), ...props.columns] : props.columns
  const [active, setActive] = useState(0)
  const maxHeight = props.maxHeight === undefined ? '70svh' : props.maxHeight
  const pages = total !== undefined && state ? Math.max(1, Math.ceil(total / state.pageSize)) : undefined

  // A page past the end (rows were deleted, filters narrowed): go to the last page.
  useEffect(() => {
    if (state && pages !== undefined && state.page > pages && !fetching) state.setPage(pages)
  }, [state?.page, pages, fetching]) // eslint-disable-line react-hooks/exhaustive-deps
  // The selected row starts as the roving tab stop.
  useEffect(() => {
    if (!rows || !selectedKey) return
    const i = rows.findIndex((r) => rowKey(r) === selectedKey)
    if (i >= 0) setActive(i)
  }, [rows, selectedKey]) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (rows && active >= rows.length) setActive(0) }, [rows, active])
  useEffect(() => { anchor.current = null }, [rows]) // a Shift-click range starts again on new rows

  // The visible rows' focus targets (the table's, or the cards' in card mode).
  const focusables = () => [...(box.current?.querySelectorAll<HTMLElement>('[data-row-focus]') ?? []), ...(cardsBox.current?.querySelectorAll<HTMLElement>('[data-row-focus]') ?? [])].filter((el) => el.offsetParent !== null)
  const move = (to: number) => {
    const all = focusables()
    const el = all[Math.max(0, Math.min(all.length - 1, to))]
    if (!el) return false
    el.focus()
    el.closest('tr')?.scrollIntoView({ block: 'nearest' })
    return true
  }
  const current = () => focusables().indexOf(document.activeElement as HTMLElement)
  const onKeyDown = (e: ReactKeyboardEvent) => {
    if (e.metaKey || e.ctrlKey || e.altKey) return
    const i = current()
    if (i < 0) return
    const k = e.key
    if ((k === 'ArrowDown' || k === 'j') && move(i + 1)) e.preventDefault()
    else if ((k === 'ArrowUp' || k === 'k') && move(i - 1)) e.preventDefault()
    else if (k === 'Home' && move(0)) e.preventDefault()
    else if (k === 'End' && move(focusables().length - 1)) e.preventDefault()
  }
  // Page-wide J / K for the page's main list: the first press focuses the current row, then the list's own handler moves
  // (TES-786: the registry's keys; never while typing or under a dialog).
  const pageKey = (e: KeyboardEvent) => {
    if (box.current?.contains(document.activeElement) || cardsBox.current?.contains(document.activeElement)) return // the list's own handler moves
    if (move(active)) e.preventDefault()
  }
  useShortcut('list.next', pageKey, !!pageKeys)
  useShortcut('list.prev', pageKey, !!pageKeys)
  // TES-779: X selects or unselects the focused row (else the row J / K last reached) of the page's main list.
  useShortcut('list.select', (e) => {
    if (!selection || !rows?.length) return
    const all = focusables()
    const i = all.indexOf(document.activeElement as HTMLElement)
    const at = i >= 0 ? i : active
    const r = rows[at]
    if (!r || selection.disabled?.(r)) return
    e.preventDefault()
    const next = new Set(selection.selected)
    const k = rowKey(r)
    if (next.has(k)) next.delete(k); else next.add(k)
    selection.onChange(next)
  }, !!pageKeys && !!selection)

  const colCls = (c: Column<T>) => cn(ALIGN[c.align ?? 'left'], c.showFrom && SHOW[c.showFrom], c.className)
  const primaryIdx = columns.findIndex((c) => c.primary) >= 0 ? columns.findIndex((c) => c.primary) : selection ? 1 : 0
  const padY = dense ? 'py-1.5' : 'py-2'
  const showSkeleton = !rows && (loading ?? true) && !error
  const waiting = useConnection() !== 'online' // TES-809: the placeholders say that they wait for the connection

  return (
    <div className={cn('@container min-w-0 space-y-2', className)} data-testid={testId}>
      {cards && cardAt && (
        <ul ref={cardsBox} aria-label={label} aria-busy={showSkeleton || fetching || undefined} onKeyDown={onKeyDown} className={cn('space-y-2', cardAt[1], fetching && rows && 'opacity-60 transition-opacity')} data-testid={testId ? `${testId}-cards` : undefined}>
          {error ? <li className={cn('bg-card p-4', !flush && 'rounded-xl border')}><ErrorState error={error} onRetry={onRetry} /></li>
            : showSkeleton ? <>{waiting && <li><WaitingNote className="px-1 py-1" /></li>}{Array.from({ length: 4 }, (_, i) => <li key={i} className="space-y-2 rounded-xl border bg-card p-3"><Skeleton className="h-4 w-2/3" /><Skeleton className="h-4 w-1/2" /></li>)}</>
            : !rows?.length ? <li className={cn('bg-card', !flush && 'rounded-xl border')}>{empty ?? <p className="px-4 py-10 text-center text-sm text-muted-foreground">Nothing to show.</p>}</li>
            : rows.map((r, i) => <Card key={rowKey(r)} row={r} index={i} props={props} render={cards.render} tabStop={i === active} selected={selectedKey === rowKey(r)} expanded={!!renderExpanded && !!isExpanded?.(r)} onFocus={() => { setActive(i); props.onRowFocus?.(r) }} />)}
        </ul>
      )}
      <div className={cn('relative overflow-hidden bg-card', !flush && 'rounded-xl border', cardAt?.[0])}>
        {fetching && rows && <div className="absolute inset-x-0 top-0 z-20 h-0.5 overflow-hidden" aria-hidden><div className="h-full w-full animate-pulse bg-primary/50 motion-reduce:animate-none" /></div>}
        {edges.start && <ScrollColumns dir={-1} onClick={() => scrollCols(-1)} />}
        {edges.end && <ScrollColumns dir={1} onClick={() => scrollCols(1)} />}
        <div ref={mergeRefs(box, fade)} data-slot="table-container" onKeyDown={onKeyDown} className={cn('relative w-full overflow-auto', maxHeight && 'sm:max-h-(--dt-max-h)')} style={maxHeight ? ({ '--dt-max-h': maxHeight } as React.CSSProperties) : undefined}>
          <table className="w-full border-separate border-spacing-0 text-sm" aria-label={label} aria-busy={showSkeleton || fetching || undefined} aria-rowcount={total !== undefined ? total + 1 : undefined}>
            <thead className="text-xs text-muted-foreground">
              <tr>
                {columns.map((c) => {
                  const key = c.sortKey ?? c.id
                  const sorted = state && c.sortable && state.sort === key
                  const Icon = !sorted ? ArrowUpDown : state!.order === 'asc' ? ArrowUp : ArrowDown
                  return (
                    <th key={c.id} scope="col" title={c.sortable ? undefined : c.title} style={c.width ? { width: c.width } : undefined}
                      aria-sort={sorted ? (state!.order === 'asc' ? 'ascending' : 'descending') : undefined}
                      className={cn('sticky top-0 z-10 h-9 border-b bg-muted/60 px-3 font-medium whitespace-nowrap backdrop-blur supports-[backdrop-filter]:bg-muted/50', colCls(c), 'align-middle', HEAD_TEXT, c.headerClassName)}>
                      {c.sortable && state ? (
                        <button type="button" title={c.title} onClick={() => state.toggleSort(key, c.firstOrder)}
                          className={cn('-mx-1.5 inline-flex h-7 items-center gap-1 rounded-md px-1.5 hover:bg-muted hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', sorted && 'text-foreground', c.align === 'right' && 'flex-row-reverse')}>
                          {c.header}<Icon className={cn('size-3 shrink-0', !sorted && 'opacity-40')} aria-hidden />
                        </button>
                      ) : c.header}
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody className={cn(fetching && rows && 'opacity-60 transition-opacity')}>
              {error ? (
                <tr><td colSpan={columns.length} className="p-4"><ErrorState error={error} onRetry={onRetry} /></td></tr>
              ) : showSkeleton ? (
                <>
                  {waiting && <tr><td colSpan={columns.length} className="border-b px-3 py-2"><WaitingNote /></td></tr>}
                  {Array.from({ length: Math.min(state?.pageSize ?? 8, 10) }, (_, i) => (
                    <tr key={i}>{columns.map((c) => <td key={c.id} className={cn('border-b px-3', padY, colCls(c))}><Skeleton className="h-4 w-full max-w-40" /></td>)}</tr>
                  ))}
                </>
              ) : !rows?.length ? (
                <tr><td colSpan={columns.length} className="p-0">{empty ?? <p className="px-4 py-10 text-center text-sm text-muted-foreground">Nothing to show.</p>}</td></tr>
              ) : rows.map((r, i) => {
                const k = rowKey(r)
                const open = !!renderExpanded && !!isExpanded?.(r)
                const g = groupStarts.get(i)
                return (
                  <Fragment key={k}>
                    {g && props.group && (
                      <tr data-testid="table-group" data-group={g.key}>
                        <th scope="colgroup" colSpan={columns.length} className="border-b bg-muted/30 px-3 py-1.5 text-left text-xs font-medium text-muted-foreground">
                          <span className="flex items-center gap-2">{props.group.label(g.key, g.rows)}<span className="tabular-nums opacity-70">{g.rows.length}</span></span>
                        </th>
                      </tr>
                    )}
                    <Row row={r} index={i} props={props} columns={columns} colCls={colCls} padY={padY} primaryIdx={primaryIdx} tabStop={i === active} selected={selectedKey === k || !!selection?.selected.has(k)} expanded={open}
                      onFocus={() => { setActive(i); props.onRowFocus?.(r) }} />
                    {open && <tr className="bg-muted/20"><td colSpan={columns.length} className="border-b px-3 pb-3">{renderExpanded!(r)}</td></tr>}
                  </Fragment>
                )
              })}
            </tbody>
          </table>
        </div>
      </div>
      {(state && !hidePager && !error && (total === undefined ? (rows?.length ?? 0) > 0 || state.page > 1 : total > 0)) || footer ? (
        <div className="flex flex-col gap-2">
          {footer && <div className="text-xs text-muted-foreground">{footer}</div>}
          {state && !hidePager && !error && (total === undefined ? (rows?.length ?? 0) > 0 || state.page > 1 : total > 0) && (
            <Pagination page={state.page} pageSize={state.pageSize} total={total} pageSizes={state.pageSizes} onPage={state.setPage} onPageSize={state.setPageSize} itemLabel={itemLabel} busy={fetching} />
          )}
        </div>
      ) : null}
    </div>
  )
}

/** The checkbox column of `selection`: one checkbox per row, "all on this page" in the header, Shift-click for a range. */
function selectColumn<T>(props: DataTableProps<T>, anchor: { current: number | null }): Column<T> {
  const sel = props.selection!
  const rows = props.rows ?? []
  const can = (r: T) => !sel.disabled?.(r)
  const pageKeys = rows.filter(can).map(props.rowKey)
  const on = pageKeys.filter((k) => sel.selected.has(k)).length
  const toggle = (i: number, range: boolean) => {
    const next = new Set(sel.selected)
    const k = props.rowKey(rows[i])
    const want = !next.has(k)
    const [lo, hi] = range && anchor.current !== null && anchor.current < rows.length ? [Math.min(anchor.current, i), Math.max(anchor.current, i)] : [i, i]
    for (let n = lo; n <= hi; n++) {
      if (!can(rows[n])) continue
      const key = props.rowKey(rows[n])
      if (want) next.add(key); else next.delete(key)
    }
    anchor.current = i
    sel.onChange(next)
  }
  const all = (v: boolean) => {
    const next = new Set(sel.selected)
    for (const k of pageKeys) { if (v) next.add(k); else next.delete(k) }
    sel.onChange(next)
  }
  return {
    id: '__select', width: '2.5rem', className: 'pr-0', headerClassName: 'pr-0',
    header: <Checkbox aria-label={sel.allLabel ?? 'Select all on this page'} disabled={!pageKeys.length} data-testid="select-all"
      checked={pageKeys.length > 0 && on === pageKeys.length ? true : on ? 'indeterminate' : false} onCheckedChange={(v) => all(v === true)} />,
    cell: (r, i) => can(r) ? (
      <Checkbox aria-label={sel.label?.(r) ?? `Select ${props.rowLabel?.(r) ?? props.rowKey(r)}`} checked={sel.selected.has(props.rowKey(r))} data-testid="select-row"
        // Handle the click here (Radix skips its own toggle when the default is prevented) to read the Shift key.
        onClick={(e) => { e.preventDefault(); e.stopPropagation(); toggle(i, e.shiftKey) }} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }} />
    ) : null,
  }
}

/** A row as a card (card mode): the whole card is the link or the button; the expanded detail sits under it. */
function Card<T>({ row, index, props, render, tabStop, selected, expanded, onFocus }: {
  row: T; index: number; props: DataTableProps<T>; render: (row: T, index: number) => ReactNode; tabStop: boolean; selected: boolean; expanded: boolean; onFocus: () => void
}) {
  const { rowHref, onRowClick, rowLabel, rowProps, renderExpanded } = props
  const to = rowHref?.(row)
  const extra = rowProps?.(row, index) ?? {}
  const data = Object.fromEntries(Object.entries(extra).filter(([k]) => k.startsWith('data-')))
  const cls = cn('block w-full min-w-0 rounded-xl border bg-card p-3 text-left text-sm transition-colors hover:bg-muted/40 data-[state=selected]:bg-muted/60 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', extra.className)
  const focus = { 'data-row-focus': '', tabIndex: tabStop ? 0 : -1, onFocus, 'aria-label': rowLabel?.(row), 'data-state': selected ? 'selected' : undefined }
  const body = render(row, index)
  return (
    <li {...data}>
      {to ? <Link to={to} className={cls} {...focus}>{body}</Link>
        : onRowClick ? (
          <div role="button" aria-expanded={renderExpanded ? expanded : undefined} className={cn(cls, 'cursor-pointer')} {...focus}
            onClick={(e) => { if (!interactive(e.target) && !window.getSelection()?.toString()) onRowClick(row) }}
            onKeyDown={(e) => { if ((e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onRowClick(row) } }}>{body}</div>
        ) : <div className={cls} data-state={selected ? 'selected' : undefined}>{body}</div>}
      {expanded && renderExpanded && <div className="mt-1 rounded-xl border bg-muted/20 p-3">{renderExpanded(row)}</div>}
    </li>
  )
}

function Row<T>({ row, index, props, columns, colCls, padY, primaryIdx, tabStop, selected, expanded, onFocus }: {
  row: T; index: number; props: DataTableProps<T>; columns: Column<T>[]; colCls: (c: Column<T>) => string; padY: string; primaryIdx: number; tabStop: boolean; selected: boolean; expanded: boolean; onFocus: () => void
}) {
  const { rowHref, onRowClick, rowLabel, rowProps } = props
  const navigate = useNavigate()
  const to = rowHref?.(row)
  const href = useHref(to ?? '.')
  const extra = rowProps?.(row, index) ?? {}
  const clickable = !!to || !!onRowClick
  const onClick = (e: MouseEvent<HTMLTableRowElement>) => {
    extra.onClick?.(e)
    if (!clickable || interactive(e.target) || window.getSelection()?.toString()) return
    if (to) { if (e.metaKey || e.ctrlKey) window.open(href, '_blank', 'noopener'); else navigate(to) }
    else onRowClick?.(row)
  }
  const onKey = (e: ReactKeyboardEvent<HTMLTableRowElement>) => {
    if (!to && onRowClick && (e.key === 'Enter' || e.key === ' ') && e.target === e.currentTarget) { e.preventDefault(); onRowClick(row) }
  }
  const rowFocus = !to && onRowClick
  return (
    <tr {...extra} onClick={onClick} onKeyDown={onKey} data-state={selected ? 'selected' : undefined} aria-expanded={props.renderExpanded ? expanded : undefined}
      {...(rowFocus ? { tabIndex: tabStop ? 0 : -1, 'data-row-focus': '', onFocus, 'aria-label': rowLabel?.(row) } : {})}
      className={cn('group/row transition-colors hover:bg-muted/40 data-[state=selected]:bg-muted/60', clickable && 'cursor-pointer',
        rowFocus && 'outline-none focus-visible:bg-accent focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset', extra.className)}>
      {columns.map((c, ci) => (
        <td key={c.id} className={cn('min-w-0 border-b px-3 align-middle', !expanded && 'group-last/row:border-b-0', padY, colCls(c))}>
          {to && ci === primaryIdx ? (
            <Link to={to} data-row-focus="" tabIndex={tabStop ? 0 : -1} onFocus={onFocus} aria-label={rowLabel?.(row)}
              className="block min-w-0 rounded-sm outline-offset-2 focus-visible:outline-2 focus-visible:outline-ring">{c.cell(row, index)}</Link>
          ) : c.cell(row, index)}
        </td>
      ))}
    </tr>
  )
}

/** TES-820: the hint that a table has more columns past an edge, in the header row; a click scrolls to them. */
function ScrollColumns({ dir, onClick }: { dir: 1 | -1; onClick: () => void }) {
  const Icon = dir > 0 ? ChevronRight : ChevronLeft
  return (
    <button type="button" onClick={onClick} aria-label={dir > 0 ? 'Scroll to the next columns' : 'Scroll to the previous columns'} title={dir > 0 ? 'More columns' : 'Previous columns'}
      data-testid={dir > 0 ? 'table-scroll-end' : 'table-scroll-start'}
      className={cn('absolute top-1.5 z-30 flex size-6 items-center justify-center rounded-full border bg-background text-muted-foreground shadow-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none', dir > 0 ? 'right-1.5' : 'left-1.5')}>
      <Icon className="size-3.5" aria-hidden />
    </button>
  )
}
