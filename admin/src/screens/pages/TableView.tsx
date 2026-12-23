// 0.54 (P, TES-448): the table view of a database. The title column stays on the left (icon, title, open as a page);
// each property is a column that can be resized (per viewer), moved, hidden, sorted and filtered from its header.
// Cells edit in place with the page editor's compact inputs (Cell.tsx). Keyboard (TES-803, tableKeys.ts, as the
// document list's): arrows move between cells (J and K between rows, from the screen), Enter opens the page from its
// title or a cell that does not edit in place and edits the others (F2 too), Space ticks a checkbox cell (Content has
// no Peek), X selects the row, Escape closes the editor. Rows name their documents for the preload (lib/peek.ts). The table scrolls
// inside its frame, so the page never scrolls sideways.
// Sub-pages (`nested`, tree types): the rows are the page tree (the server nests and pages them, src/views/nest.ts); the
// title cell indents per level with an expand arrow, ancestors shown only for a filter match are dimmed, and → / ← on a
// title cell expand / collapse (← on a closed or leaf row goes to its parent).
// TES-533: `selection`: a checkbox in each title cell (shown on hover, and always once a row is picked or on touch) and
// "select all" in the title header; Shift-click selects a range, X (the screen's shortcut) and Ctrl/⌘+A select from the keyboard.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Link } from 'react-router'
import { ArrowDownWideNarrow, ArrowLeft, ArrowRight, ArrowUpNarrowWide, ChevronDown, ChevronRight, EyeOff, FileText, Filter, Loader2, Maximize2, Plus } from 'lucide-react'
import { useProject } from '@/lib/project'
import { useRestrictedIds } from '@/lib/sharing' // TES-850
import { AccessMark } from '@/components/sharing/Share' // TES-850: the Restricted / Locked mark, as in the list and the page tree
import { storage } from '@/lib/hooks'
import type { TypeDef, ViewRow } from '@/lib/types'
import { cn } from '@/lib/utils'
import { HoverActions } from '@/components/app/HoverActions'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { CellEditor, CellFrame, CellValue, ToggleCell, isToggle } from './Cell'
import { Checkbox } from '@/components/ui/checkbox'
import type { ViewField } from './fields'
import { ListPresence } from '@/components/realtime/Presence' // TES-592
import { peekAttrs } from '@/lib/peek' // TES-803
import { unitOf } from '@/lib/schema' // TES-807
import { gridKey } from './tableKeys' // TES-803
import { StatusBadge } from '@/components/app/common'
import { RowActivity } from './RowActivity' // TES-863: releases and open comments as one mark
import { useQuery } from '@tanstack/react-query'
import { titleSelectExpr } from '@/lib/preview'
import { Snippet } from '@/components/app/Snippet' // TES-840
import { contextSnippet } from '@/lib/search'

const TITLE_MIN = 280, SEARCH_TITLE_MIN = 440, COL_W = 180, MIN_W = 80, MAX_W = 1200, NEST_INDENT = 16

/**
 * TES-863: a column's width until someone resizes it: short values (a language, a checkbox, a date) narrow, lists of
 * chips (tags, categories, people, sites) a fixed width that shows a few chips and "+N". The title and the long texts
 * share what is left.
 */
export function defaultWidth(c: ViewField): number {
  if (c.meta === 'lang') return 112
  if (c.meta === 'sites') return 152
  if (c.status) return 120
  if (c.id === '_updatedAt' || c.id === '_createdAt') return 136
  const t = c.field?.type
  if (t === 'text') return TITLE_MIN
  if (t === 'boolean') return 104
  if (t === 'date' || t === 'datetime') return 148
  if (t === 'number') return 112
  if (t === 'image') return 96
  const k = c.builder.kind
  if (k === 'byline' || c.person === 'many') return 168 // "Mira Novak and 1 other": a line of text, not chips
  if (k === 'references' || k === 'strings' || t === 'inverse') return 192
  return COL_W
}

export interface TableProps {
  typeDef: TypeDef
  viewId: string
  rows: ViewRow[]
  columns: ViewField[]
  loading: boolean
  canEdit: boolean
  hrefFor: (id: string) => string
  onOpen: (id: string) => void
  hasMore: boolean
  loadingMore: boolean
  onLoadMore: () => void
  onCreate?: (title: string) => Promise<void>
  /** What an empty table says (the page's empty state); a one-line message by default. */
  empty?: ReactNode
  /** Header actions: sort by a column, add a filter on it, hide it, move it. */
  onSort: (field: string, dir: 'asc' | 'desc') => void
  onFilter: (field: string) => void
  onHide: (field: string) => void
  onMove: (field: string, by: -1 | 1) => void
  canSort: (f: ViewField) => boolean
  /** TES-522 (0.77): false shows the column headers without their menus (a linked view in a page reads, it does not change the view). */
  headerMenus?: boolean
  /** Sub-pages: the rows carry depth, children and expanded; onToggle expands (true) or collapses (false) a row. */
  nested?: boolean
  onToggle?: (id: string, expanded: boolean) => void
  /** New rows are loading (an expand or collapse): the old ones stay, dimmed. */
  busy?: boolean
  /** TES-533: rows can be picked for bulk actions. */
  selection?: { picked: Set<string>; toggle: (id: string, range?: boolean) => void; selectAll: () => void; clear: () => void }
}

const str = (v: unknown) => (typeof v === 'string' && v ? v : undefined)

/** TES-863: the titles of the documents the rows translate (the Language column's tooltip), in one query. */
function useSourceTitles(typeDef: TypeDef, rows: ViewRow[], on: boolean) {
  const p = useProject()
  const ids = [...new Set(rows.map((r) => str(r.meta?.translationOf)).filter((x): x is string => !!x))].sort()
  return useQuery({
    queryKey: ['docs', p.pid, p.ds, typeDef.name, 'source-titles', ids.join(',')], enabled: on && ids.length > 0, staleTime: 60_000,
    queryFn: async () => {
      const found = await p.papi.query<{ _id: string; title?: unknown }[]>(p.ds, `*[_id in $ids]{_id, "title": ${titleSelectExpr([typeDef])}}`, { ids: ids.flatMap((id) => [id, `drafts.${id}`]), lang: p.defaultLocale }, 'raw', 'studio.table')
      const out = new Map<string, string>()
      for (const d of found) { const id = d._id.replace(/^drafts\./, ''); if (typeof d.title === 'string' && (!out.has(id) || d._id.startsWith('drafts.'))) out.set(id, d.title) }
      return out
    },
  }).data
}

export function TableView(props: TableProps) {
  const { rows, columns, typeDef, canEdit } = props
  const p = useProject()
  const marks = useRestrictedIds(p.pid, p.ds)
  const widthKey = `pages.widths.${p.pid}.${p.ds}.${typeDef.name}.${props.viewId}`
  const [widths, setWidths] = useState<Record<string, number>>(() => storage.get(widthKey, {}))
  useEffect(() => setWidths(storage.get(widthKey, {})), [widthKey])
  const setWidth = (id: string, w: number | null) => setWidths((cur) => { const { [id]: _, ...rest } = cur; const next = w === null ? rest : { ...rest, [id]: w }; storage.set(widthKey, next); return next })
  // While a search is on, the title cell also holds the words that matched: it is wider (unless resized), and every row is
  // one height, with or without a snippet.
  const searching = rows.some((r) => !!r.highlights?.length)
  const widthOf = (id: string) => widths[id] ?? defaultWidth(columns.find((c) => c.id === id) ?? ({ id, builder: { kind: 'other' } } as ViewField))
  // TES-863: the title takes the room the other columns leave (at least TITLE_MIN), unless someone resized it. Long texts
  // share it, and with a resized title the last column nobody resized takes it: no empty strip beside a value cut short.
  const titleFixed = widths.__title !== undefined
  const titleMin = titleFixed ? widths.__title : searching ? SEARCH_TITLE_MIN : TITLE_MIN
  const statusShown = columns.some((c) => c.status)
  const texts = columns.filter((c) => c.field?.type === 'text' && widths[c.id] === undefined).map((c) => c.id)
  const last = titleFixed && !texts.length ? columns.findLast((c) => widths[c.id] === undefined)?.id : undefined
  const flexible = (id: string) => texts.includes(id) || id === last
  const filler = titleFixed && !texts.length && !last
  const sources = useSourceTitles(typeDef, rows, columns.some((c) => c.meta === 'lang'))

  // Values changed here, shown until the rows are read again.
  const [local, setLocal] = useState<Record<string, unknown>>({})
  const rowsStamp = useMemo(() => rows.map((r) => `${r._id}@${r._updatedAt ?? ''}`).join(','), [rows])
  useEffect(() => setLocal({}), [rowsStamp])
  const valueOf = (r: ViewRow, c: ViewField) => {
    // TES-863: the language and the sites also arrive in the row's `meta` (the list asks for them for the badges).
    if (c.meta === 'lang') { const src = str(r.meta?.translationOf); return { lang: str(r.values._lang) ?? str(r.meta?.lang), ...(src ? { source: sources?.get(src) ?? null } : {}) } }
    if (c.meta === 'sites') return r.values._sites ?? r.meta?.sites
    const k = `${r._id}:${c.id}`; return k in local ? local[k] : r.values[c.id] ?? r.values[Object.keys(r.values).find((x) => x.toLowerCase() === c.id.toLowerCase()) ?? c.id]
  }

  // The cell Tab returns to. TES-937: kept by document, so it follows its row when a change by someone else moves the rows.
  const [at, setAt] = useState<{ id: string | null; r: number; c: number }>({ id: null, r: 0, c: 0 })
  const setActive = (a: { r: number; c: number }) => setAt({ id: rows[a.r]?._id ?? null, ...a })
  const active = useMemo(() => {
    const i = at.id === null ? -1 : rows.findIndex((r) => r._id === at.id)
    return { r: i >= 0 ? i : Math.max(0, Math.min(rows.length - 1, at.r)), c: Math.min(columns.length, at.c) }
  }, [at, rows, columns.length])
  const [editing, setEditing] = useState<string | null>(null)
  const tableRef = useRef<HTMLTableElement>(null)
  const focusCell = (r: number, c: number) => {
    const rr = Math.max(0, Math.min(rows.length - 1, r)), cc = Math.max(0, Math.min(columns.length, c))
    setActive({ r: rr, c: cc })
    const cell = () => tableRef.current?.querySelector<HTMLElement>(`[data-cell="${rr}:${cc}"]`)
    const el = cell()
    if (el) el.focus()
    else requestAnimationFrame(() => cell()?.focus())
  }
  const editable = (c: ViewField) => canEdit && c.editable && (!c.field || p.canWriteField(c.field.name)) // TES-583
  const startEdit = (r: ViewRow, c: ViewField) => { if (editable(c) && !isToggle(c)) setEditing(`${r._id}:${c.id}`) }
  const onKey = (e: KeyboardEvent<HTMLElement>, ri: number, ci: number) => {
    // Keys from the cell's editor (a portal, so React bubbles them here) are not grid keys.
    if (editing || !e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('input,textarea,[role=dialog]')) return
    const row = rows[ri]
    const c = ci > 0 ? columns[ci - 1] : null
    const kids = (row.children ?? 0) > 0
    const a = gridKey({ key: e.key, mod: e.metaKey || e.ctrlKey, r: ri, c: ci, rows: rows.length, cols: columns.length, editable: !!c && editable(c), toggle: !!c && isToggle(c) && editable(c),
      selectable: !!props.selection, nested: props.nested ? { children: kids, expanded: !!row.expanded, parent: !!row.parent } : undefined })
    if (a.kind === 'none') return // Space peeks and X selects (the registry's shortcuts)
    e.preventDefault()
    switch (a.kind) {
      case 'move': focusCell(a.r, a.c); break
      case 'open': props.onOpen(row._id); break
      case 'edit': if (c) startEdit(row, c); break
      case 'toggle': (e.currentTarget.querySelector('[data-testid=cell-toggle]') as HTMLElement | null)?.click(); break
      case 'expand': props.onToggle?.(row._id, true); break
      case 'collapse': props.onToggle?.(row._id, false); break
      case 'parent': focusCell(rows.findIndex((x) => x._id === row.parent), 0); break
      case 'selectAll': props.selection?.selectAll(); break
    }
  }

  const sel = props.selection
  const pickedHere = sel ? rows.filter((r) => sel.picked.has(r._id)).length : 0
  const totalW = titleMin + columns.reduce((s, c) => s + widthOf(c.id), 0) + (filler ? 48 : 0)
  return (
    <div className="min-h-0 flex-1 overflow-auto overscroll-x-contain" data-testid="view-table-frame" data-list-scroll="">
      <table ref={tableRef} data-peek-off="" role={props.nested ? 'treegrid' : 'grid'} aria-label="Pages" aria-rowcount={rows.length + 1} aria-busy={props.busy || undefined} data-nested={props.nested || undefined}
        className={cn('table-fixed border-separate border-spacing-0 text-sm transition-opacity', props.busy && 'opacity-70')} style={{ width: totalW, minWidth: '100%' }} data-testid="view-table">
        <colgroup>
          <col style={titleFixed ? { width: widths.__title } : undefined} />
          {columns.map((c) => <col key={c.id} style={flexible(c.id) ? undefined : { width: widthOf(c.id) }} />)}
          {filler && <col />}
        </colgroup>
        <thead className="sticky top-0 z-20 bg-background">
          <tr>
            <th scope="col" className="sticky left-0 z-10 h-9 border-b bg-background px-2 text-left font-normal text-muted-foreground">
              <div className="flex items-center gap-1.5">
                {sel && <Checkbox aria-label="Select all rows" data-testid="select-all" disabled={!rows.length}
                  checked={rows.length > 0 && pickedHere === rows.length ? true : pickedHere ? 'indeterminate' : false} onCheckedChange={(v) => (v === true ? sel.selectAll() : sel.clear())} />}
                <FileText className="size-3.5" />Title
              </div>
              <Resizer label="Title" value={titleMin} onChange={(w) => setWidth('__title', w)} />
            </th>
            {columns.map((c, i) => (
              <th key={c.id} scope="col" className="relative h-9 border-b border-l bg-background p-0 text-left font-normal text-muted-foreground" data-testid="view-column" data-field={c.id}>
                {props.headerMenus === false ? <div className="flex h-9 min-w-0 items-center gap-1.5 px-2"><c.icon className="size-3.5 shrink-0" /><span className="truncate">{c.label}</span></div> : <DropdownMenu>
                  <DropdownMenuTrigger className="flex h-9 w-full min-w-0 items-center gap-1.5 px-2 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset" aria-label={`${c.label} column`}>
                    <c.icon className="size-3.5 shrink-0" /><span className="truncate">{c.label}</span>
                  </DropdownMenuTrigger>
                  <DropdownMenuContent align="start" className="w-52">
                    {props.canSort(c) && <>
                      <DropdownMenuItem onSelect={() => props.onSort(c.id, 'asc')}><ArrowUpNarrowWide />Sort ascending</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => props.onSort(c.id, 'desc')}><ArrowDownWideNarrow />Sort descending</DropdownMenuItem>
                    </>}
                    {c.ops.length > 0 && <DropdownMenuItem onSelect={() => props.onFilter(c.id)}><Filter />Filter</DropdownMenuItem>}
                    <DropdownMenuSeparator />
                    <DropdownMenuItem disabled={i === 0} onSelect={() => props.onMove(c.id, -1)}><ArrowLeft />Move left</DropdownMenuItem>
                    <DropdownMenuItem disabled={i === columns.length - 1} onSelect={() => props.onMove(c.id, 1)}><ArrowRight />Move right</DropdownMenuItem>
                    <DropdownMenuItem onSelect={() => props.onHide(c.id)}><EyeOff />Hide</DropdownMenuItem>
                  </DropdownMenuContent>
                </DropdownMenu>}
                <Resizer label={c.label} value={widthOf(c.id)} onChange={(w) => setWidth(c.id, w)} last={!filler && i === columns.length - 1} />
              </th>
            ))}
            {filler && <th className="h-9 border-b" aria-hidden />}
          </tr>
        </thead>
        <tbody>
          {props.loading && !rows.length && Array.from({ length: 5 }, (_, i) => (
            <tr key={`s${i}`} aria-hidden>
              <td className="sticky left-0 border-b bg-background px-2 py-2"><Skeleton className="h-4" style={{ width: `${50 + ((i * 23) % 40)}%` }} /></td>
              {columns.map((c) => <td key={c.id} className="border-b border-l px-2"><Skeleton className="h-4 w-2/3" /></td>)}
              {filler && <td className="border-b" />}
            </tr>
          ))}
          {rows.map((r, ri) => { const isPicked = !!sel?.picked.has(r._id); const snippet = contextSnippet(r.highlights, r.title); return (
            <tr key={r._id} className="group/row" {...peekAttrs({ id: r._id, type: typeDef.name, title: r.title || undefined, href: props.hrefFor(r._id) })} data-selected={isPicked || undefined} aria-selected={sel ? isPicked : undefined} data-testid="view-row" data-id={r._id} data-depth={props.nested ? r.depth ?? 0 : undefined} data-context={r.context || undefined}
              aria-level={props.nested ? (r.depth ?? 0) + 1 : undefined} aria-expanded={props.nested && (r.children ?? 0) > 0 ? !!r.expanded : undefined}>
              <td role="gridcell" tabIndex={active.r === ri && active.c === 0 ? 0 : -1} data-cell={`${ri}:0`} data-peek-key onKeyDown={(e) => onKey(e, ri, 0)} onFocus={() => setActive({ r: ri, c: 0 })}
                className={cn('sticky left-0 z-10 border-b bg-background p-0 outline-none [--row-bg:var(--color-muted)] group-hover/row:bg-muted focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset', isPicked && 'bg-accent')} data-testid="view-title-cell">
                <div className={cn('flex min-h-9 min-w-0 items-center gap-1.5 px-2', searching && 'min-h-11', r.context && 'text-muted-foreground')} style={props.nested ? { paddingLeft: 4 + (r.depth ?? 0) * NEST_INDENT } : undefined}
                  title={r.context ? 'Shown because a sub-page matches the filter' : undefined}>
                  {sel && <Checkbox checked={isPicked} tabIndex={-1} aria-label={`Select ${r.title || 'Untitled'}`} data-testid="select-row"
                    className={cn('shrink-0', !pickedHere && 'opacity-0 group-hover/row:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100')}
                    onClick={(e) => { e.preventDefault(); e.stopPropagation(); sel.toggle(r._id, e.shiftKey) }} onMouseDown={(e) => { if (e.shiftKey) e.preventDefault() }} />}
                  {props.nested && ((r.children ?? 0) > 0
                    ? <button type="button" tabIndex={-1} onClick={() => props.onToggle?.(r._id, !r.expanded)} aria-label={`${r.expanded ? 'Collapse' : 'Expand'} ${r.title || 'page'}`} data-testid="view-row-toggle"
                        className="-mr-0.5 flex size-5 shrink-0 items-center justify-center rounded text-muted-foreground outline-none hover:bg-accent hover:text-foreground pointer-coarse:size-8">
                        {r.expanded ? <ChevronDown className="size-3.5" /> : <ChevronRight className="size-3.5" />}
                      </button>
                    : <span className="-mr-0.5 w-5 shrink-0 pointer-coarse:w-8" aria-hidden />)}
                  {r.icon ? <span className="w-5 shrink-0 text-center text-[15px] leading-none" aria-hidden>{r.icon}</span> : <FileText className="mx-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
                  {/* TES-840: while searching, the words that matched go under the title, as in the list's rows */}
                  <span className={cn('flex min-w-0 flex-1 flex-col', snippet && 'py-1 leading-snug')}>
                    <Link to={props.hrefFor(r._id)} tabIndex={-1} className={cn('truncate font-medium underline-offset-2 hover:underline', r.context && 'font-normal')}>{r.title || <span className="font-normal text-muted-foreground italic">Untitled</span>}</Link>
                    {snippet && <Snippet snippet={snippet} className="block text-xs text-muted-foreground" />}
                  </span>
                  {/* TES-863: the title, its status (TES-883: in words, unless the Status column says it) and one activity mark; the language and the sites are columns */}
                  {!statusShown && r.status && r.status !== 'published' && <span className="shrink-0" data-testid="view-row-status"><StatusBadge status={r.status} /></span>}
                  <AccessMark mark={marks.get(r._id)} testid="view" />
                  <ListPresence id={r._id} />{/* TES-592: who is in it (the dataset's one subscription; the row follows its document) */}
                  <RowActivity id={r._id} />{/* releases and open comment threads (ViewBody provides the counts) */}
                  {/* over the cell's end on hover, so the title keeps the column's width */}
                  <HoverActions className="pointer-coarse:hidden">
                    <Button variant="outline" size="xs" asChild className="h-6 px-1.5 text-xs">
                      <Link to={props.hrefFor(r._id)} tabIndex={-1} aria-label={`Open ${r.title || 'page'}`}><Maximize2 className="size-3" />Open</Link>
                    </Button>
                  </HoverActions>
                </div>
              </td>
              {columns.map((c, ci) => {
                const key = `${r._id}:${c.id}`
                const v = valueOf(r, c)
                const open = editing === key
                const canCell = editable(c)
                return (
                  <td key={c.id} role="gridcell" tabIndex={active.r === ri && active.c === ci + 1 ? 0 : -1} data-cell={`${ri}:${ci + 1}`} data-peek-key data-field={c.id} data-editable={canCell || undefined}
                    aria-readonly={!canCell || undefined} onKeyDown={(e) => onKey(e, ri, ci + 1)} onFocus={() => setActive({ r: ri, c: ci + 1 })}
                    onClick={(e) => { if (!e.currentTarget.contains(e.target as Node) || (e.target as HTMLElement).closest('a,button,[role=checkbox]')) return; setActive({ r: ri, c: ci + 1 }); startEdit(r, c) }}
                    className={cn('border-b border-l p-0 outline-none group-hover/row:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset', open && 'ring-2 ring-ring/60 ring-inset', isPicked && 'bg-accent/60')} data-testid="view-cell">
                    {isToggle(c)
                      ? <CellFrame editable={canCell}><ToggleCell vf={c} row={r} typeDef={typeDef} value={v} canEdit={canCell} onCommitted={(x) => setLocal((cur) => ({ ...cur, [key]: x }))} /></CellFrame>
                      : (
                        <Popover open={open} onOpenChange={(o) => { if (!o) setEditing(null) }}>
                          <PopoverAnchor asChild><div className="h-full"><CellFrame editable={canCell}><CellValue vf={c} value={v} /></CellFrame></div></PopoverAnchor>
                          {open && (
                            <PopoverContent align="start" side="bottom" sideOffset={-36} className="w-80 max-w-[calc(100vw-2rem)] p-1" data-testid="cell-editor" onOpenAutoFocus={(e) => e.preventDefault()}
                              onCloseAutoFocus={(e) => { e.preventDefault(); focusCell(ri, ci + 1) }}
                              onKeyDown={(e) => {
                                // Enter in a one-line input commits and closes, as in a spreadsheet (pickers handle their own Enter).
                                const t = e.target as HTMLElement
                                if (e.key === 'Enter' && !e.shiftKey && t.tagName === 'INPUT' && !t.closest('[cmdk-root]')) setTimeout(() => setEditing(null), 0)
                              }}>
                              <CellEditor vf={c} row={r} typeDef={typeDef} onCommitted={(x) => setLocal((cur) => ({ ...cur, [key]: x }))} onClose={() => setEditing(null)} />
                            </PopoverContent>
                          )}
                        </Popover>
                      )}
                  </td>
                )
              })}
              {filler && <td className={cn('border-b group-hover/row:bg-muted/50', isPicked && 'bg-accent/60')} />}
            </tr>
          ) })}
          {/* No rows: the message first, then the new row under it. */}
          {!props.loading && rows.length === 0 && (
            <tr><td colSpan={columns.length + (filler ? 2 : 1)} className="border-b p-0">{props.empty ?? <p className="sticky left-0 w-fit px-4 py-6 text-sm text-muted-foreground" data-testid="view-empty">No {unitOf(typeDef)}s match this view.</p>}</td></tr>
          )}
          {props.onCreate && <NewRow colSpan={columns.length + (filler ? 2 : 1)} unit={unitOf(typeDef)} onCreate={props.onCreate} />}
        </tbody>
      </table>
      {props.hasMore && (
        <div className="sticky left-0 p-2">
          <Button variant="ghost" size="sm" onClick={props.onLoadMore} disabled={props.loadingMore} data-testid="view-load-more">{props.loadingMore && <Loader2 className="animate-spin" />}Load more</Button>
        </div>
      )}
    </div>
  )
}

/** TES-807: the quick entry under the rows; its words name the type ("New blog post", "Title of the new blog post"). */
function NewRow({ colSpan, unit, onCreate }: { colSpan: number; unit: string; onCreate: (title: string) => Promise<void> }) {
  const [value, setValue] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const submit = async () => {
    if (value === null || busy) return
    setBusy(true)
    try { await onCreate(value); setValue('') } finally { setBusy(false) }
  }
  return (
    <tr>
      <td colSpan={colSpan} className="sticky left-0 border-b bg-background p-0">
        {value === null ? (
          <button type="button" onClick={() => setValue('')} className="flex h-9 w-full items-center gap-1.5 px-2 text-left text-sm text-muted-foreground outline-none hover:bg-accent/50 focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset" data-testid="view-new-row">
            <Plus className="size-4" />New {unit}
          </button>
        ) : (
          <div className="flex h-9 max-w-md items-center gap-1.5 px-2">
            {busy ? <Loader2 className="size-4 shrink-0 animate-spin text-muted-foreground" /> : <Plus className="size-4 shrink-0 text-muted-foreground" />}
            <Input autoFocus value={value} disabled={busy} placeholder={`Title of the new ${unit}`} aria-label={`Title of the new ${unit}`} className="h-7" data-testid="view-new-title"
              onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); submit() } if (e.key === 'Escape') setValue(null) }}
              onBlur={() => { if (!value?.trim() && !busy) setValue(null) }} />
          </div>
        )}
      </td>
    </tr>
  )
}

/** Drag (or ←/→ when focused) to resize a column, double-click (or Enter) for its own width; widths are kept per viewer and view. */
function Resizer({ label, value, onChange, last }: { label: string; value: number; onChange: (w: number | null) => void; last?: boolean }) {
  const clamp = (v: number) => Math.round(Math.min(MAX_W, Math.max(MIN_W, v)))
  const onPointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault(); e.stopPropagation()
    const start = e.clientX
    const el = e.currentTarget
    // TES-863: from the width the column has (the title's may be wider than its minimum).
    const from = el.parentElement?.getBoundingClientRect().width ?? value
    el.setPointerCapture(e.pointerId)
    const move = (ev: PointerEvent) => onChange(clamp(from + ev.clientX - start))
    const up = () => { el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up) }
    el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up)
  }
  return (
    <div role="separator" aria-orientation="vertical" aria-label={`Resize ${label}`} aria-valuenow={value} aria-valuemin={MIN_W} aria-valuemax={MAX_W} tabIndex={0} data-testid="column-resizer"
      onPointerDown={onPointerDown} onClick={(e) => e.stopPropagation()} onDoubleClick={(e) => { e.stopPropagation(); onChange(null) }}
      onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); onChange(null) } if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); e.stopPropagation(); onChange(clamp((e.currentTarget.parentElement?.getBoundingClientRect().width ?? value) + (e.key === 'ArrowLeft' ? -16 : 16))) } }}
      className={cn('absolute inset-y-0 z-10 w-2', last ? 'right-0' : '-right-1', 'cursor-col-resize touch-none outline-none after:absolute after:inset-y-1 after:right-[3px] after:w-0.5 after:rounded after:transition-colors hover:after:bg-ring focus-visible:after:bg-ring')} />
  )
}
