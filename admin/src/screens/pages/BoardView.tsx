// 0.54 (P, TES-448): the board view of a database: one column per value of the group field (with its count over the
// whole view), cards with the page's icon, title and shown properties. Drag a card to another column (or use its
// "Move to" menu) to set the group field: an ordinary `edit` action on the page. "New page" in a column creates a page
// with that value (TES-807: it names the type, "New blog post", as the table's new row does). Each column loads its own cards (the rows route's `group`). Columns scroll sideways inside the frame.
// Drag a column by its header (or use its menu's Move left / Move right) to reorder the columns: the order is part of
// the view (`groupOrder`) and is saved with it. A column has the faint colour of its option.
import { useMemo, useState } from 'react'
import { Link } from 'react-router'
import { DndContext, DragOverlay, KeyboardSensor, PointerSensor, TouchSensor, pointerWithin, rectIntersection, useDraggable, useDroppable, useSensor, useSensors, type CollisionDetection, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { ArrowLeft, ArrowRight, ArrowRightLeft, ExternalLink, FileText, Loader2, MoreHorizontal, Plus } from 'lucide-react'
import { useQueryClient } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { useRestrictedIds } from '@/lib/sharing' // TES-850
import { AccessMark } from '@/components/sharing/Share' // TES-850: the Restricted / Locked mark, as in the list and the page tree
import { unitOf } from '@/lib/schema' // TES-807
import type { DocumentView, TypeDef, ViewGroup, ViewRow } from '@/lib/types'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Skeleton } from '@/components/ui/skeleton'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { OptionPill, isEmptyValue } from '@/fields/properties'
import { optionWash } from '@/fields/properties/compact'
import { invalidateRows, useViewRows, type ListWhere, type ViewDef } from './api'
import { CellValue, useCellWriter } from './Cell'
import type { ViewField } from './fields'
import { optimistic } from '@/lib/optimistic' // TES-787
import { CommentCount, CommentCountsProvider } from '@/components/comments/CommentCount' // TES-521
import { ListPresence } from '@/components/realtime/Presence' // TES-592

const keyOf = (v: unknown) => JSON.stringify(v ?? null)
/** The column under the pointer; the keyboard (no pointer) falls back to the most overlapped column. */
const collision: CollisionDetection = (args) => { const hits = pointerWithin(args); return hits.length ? hits : rectIntersection(args) }

export interface BoardProps {
  typeDef: TypeDef
  view: DocumentView
  draft: ViewDef
  groups: ViewGroup[] | undefined
  groupField: ViewField | undefined
  columns: ViewField[]
  canEdit: boolean
  lang?: string
  hrefFor: (id: string) => string
  onCreate?: (title: string, group: unknown) => Promise<void>
  /** C14: the list's search and filters (the rows route's where). */
  list?: ListWhere
  /** The columns were put in a new order (values of the group field; null is "No value"): a change of the view. */
  onOrder?: (order: (string | boolean | null)[]) => void
}

export function BoardView(props: BoardProps) {
  const { groupField, canEdit } = props
  const p = useProject()
  const qc = useQueryClient()
  const write = useCellWriter(props.typeDef)
  // Cards moved here, shown in their new column until the columns are read again.
  const [moved, setMoved] = useState<Record<string, { to: string; row: ViewRow }>>({})
  const [dragging, setDragging] = useState<ViewRow | null>(null)
  const [draggingColumn, setDraggingColumn] = useState<ViewGroup | null>(null)
  // The view's order at once (the server answers in the same order when the rows are read again).
  const groups = useMemo(() => {
    const order = props.draft.groupOrder
    if (!props.groups || !order?.length) return props.groups
    const rank = new Map(order.map((v, i) => [keyOf(v), i]))
    return props.groups.map((g, i) => ({ g, i })).sort((a, b) => (rank.get(keyOf(a.g.value)) ?? order.length + a.i) - (rank.get(keyOf(b.g.value)) ?? order.length + b.i)).map(({ g }) => g)
  }, [props.groups, props.draft.groupOrder])
  /** Put a column where another one is (or one step left or right). */
  const reorder = (from: string, to: string) => {
    if (!groups || !props.onOrder || from === to) return
    const list = [...groups]
    const a = list.findIndex((g) => keyOf(g.value) === from), b = list.findIndex((g) => keyOf(g.value) === to)
    if (a < 0 || b < 0) return
    list.splice(b, 0, ...list.splice(a, 1))
    props.onOrder(list.map((g) => g.value as string | boolean | null))
  }
  const step = (k: string, d: -1 | 1) => { const i = groups?.findIndex((g) => keyOf(g.value) === k) ?? -1; const to = groups?.[i + d]; if (to) reorder(k, keyOf(to.value)) }
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }), useSensor(KeyboardSensor))

  // TES-787: the card shows in its new column at once; a refusal puts it back and says why; Undo moves it back.
  const move = async (row: ViewRow, to: ViewGroup, undoing = false) => {
    if (!groupField) return
    const from = keyOf(row.group)
    if (from === keyOf(to.value)) return
    const back = groups?.find((g) => keyOf(g.value) === from)
    const settle = () => setMoved((m) => { const n = { ...m }; delete n[row._id]; return n })
    await optimistic(null, {
      apply: () => setMoved((m) => ({ ...m, [row._id]: { to: keyOf(to.value), row: { ...row, group: to.value } } })),
      rollback: settle,
      write: async () => {
        await write(row._id, groupField, to.value === null ? undefined : to.value)
        await invalidateRows(qc, p.pid, p.ds, props.typeDef.name)
        qc.invalidateQueries({ queryKey: ['docs', p.pid, p.ds, props.typeDef.name] })
      },
      failed: `Could not move “${row.title || 'Untitled'}”`, rethrow: undoing,
      done: undoing ? undefined : `Moved to ${to.title}`, description: row.title || 'Untitled',
      undo: !undoing && back ? () => move({ ...row, group: to.value }, back, true) : undefined,
    }).finally(settle)
  }
  const onDragStart = (e: DragStartEvent) => {
    const d = e.active.data.current as { row?: ViewRow; column?: string }
    if (d.column !== undefined) setDraggingColumn(groups?.find((g) => keyOf(g.value) === d.column) ?? null)
    else if (d.row) setDragging(d.row)
  }
  const onDragEnd = (e: DragEndEvent) => {
    setDragging(null); setDraggingColumn(null)
    const column = (e.active.data.current as { column?: string } | undefined)?.column
    if (column !== undefined) { if (typeof e.over?.id === 'string') reorder(column, e.over.id); return }
    const row = (e.active.data.current as { row: ViewRow } | undefined)?.row
    const to = groups?.find((g) => keyOf(g.value) === e.over?.id)
    if (row && to) move(row, to)
  }
  if (!groups) return <div className="flex min-h-0 flex-1 gap-3 overflow-hidden p-3">{[0, 1, 2].map((i) => <Skeleton key={i} className="h-64 w-64 shrink-0" />)}</div>
  return (
    <DndContext sensors={sensors} collisionDetection={collision} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => { setDragging(null); setDraggingColumn(null) }}>
      <div className="flex min-h-0 flex-1 snap-x items-start gap-4 overflow-x-auto overscroll-x-contain scroll-px-4 p-4 max-sm:snap-mandatory sm:snap-none" data-testid="view-board">
        {groups.map((g, i) => (
          <BoardColumn key={keyOf(g.value)} {...props} groups={groups} group={g} moved={moved} canEdit={canEdit} onMove={move}
            reorder={props.onOrder ? { left: i > 0 ? () => step(keyOf(g.value), -1) : undefined, right: i < groups.length - 1 ? () => step(keyOf(g.value), 1) : undefined } : undefined} />
        ))}
        <div className="w-1 shrink-0" aria-hidden />{/* room after the last column when the board scrolls */}
      </div>
      <DragOverlay dropAnimation={null}>
        {dragging && <Card row={dragging} columns={props.columns} href="#" overlay />}
        {draggingColumn && <div className="flex h-11 w-[19rem] rotate-1 items-center gap-2 rounded-xl border bg-background px-3 text-sm font-medium shadow-lg">{draggingColumn.title}<span className="text-muted-foreground tabular-nums">{draggingColumn.count}</span></div>}
      </DragOverlay>
    </DndContext>
  )
}

function BoardColumn(props: BoardProps & { group: ViewGroup; moved: Record<string, { to: string; row: ViewRow }>; onMove: (row: ViewRow, to: ViewGroup) => void; /** Reordering is on: one step left or right, when there is room. */ reorder?: { left?: () => void; right?: () => void } }) {
  const { group, moved, groups } = props
  const p = useProject()
  const k = keyOf(group.value)
  const q = useViewRows(p, props.view, { draft: props.draft, group: { value: group.value }, lang: props.lang, list: props.list })
  const loaded = useMemo(() => q.data?.pages.flatMap((pg) => pg.rows) ?? [], [q.data])
  const cards = [...loaded.filter((r) => !moved[r._id] || moved[r._id].to === k), ...Object.values(moved).filter((m) => m.to === k && !loaded.some((r) => r._id === m.row._id)).map((m) => m.row)]
  const count = group.count + Object.values(moved).filter((m) => m.to === k && !loaded.some((r) => r._id === m.row._id)).length - loaded.filter((r) => moved[r._id] && moved[r._id].to !== k).length
  const { setNodeRef, isOver } = useDroppable({ id: k })
  // The header is the handle that moves the column.
  const handle = useDraggable({ id: `column:${k}`, data: { column: k }, disabled: !props.reorder })
  const [adding, setAdding] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const create = async () => {
    if (adding === null || !props.onCreate || busy) return
    setBusy(true)
    try { await props.onCreate(adding, group.value); setAdding('') } finally { setBusy(false) }
  }
  const pill = group.value === null ? <span className="text-muted-foreground">{group.title}</span>
    : props.groupField?.field?.type === 'boolean' ? <span>{group.title}</span>
    : <OptionPill value={group.value} title={group.title} />
  return (
    <section ref={setNodeRef} aria-label={`${group.title}: ${count} page${count === 1 ? '' : 's'}`} data-testid="board-column" data-group={k} data-over={isOver || undefined}
      className={cn('group/column flex max-h-full w-[19rem] max-w-[calc(100vw-3rem)] shrink-0 snap-start flex-col rounded-xl transition-colors', group.value === null || props.groupField?.field?.type === 'boolean' ? 'bg-muted/40' : optionWash(group.value), isOver && 'bg-accent ring-2 ring-ring/40', handle.isDragging && 'opacity-40')}>
      <header className="flex h-11 shrink-0 items-center gap-1 pr-1.5 pl-3 text-sm font-medium">
        <div ref={handle.setNodeRef} {...handle.attributes} {...handle.listeners} aria-roledescription={props.reorder ? 'Draggable column' : undefined} data-testid="board-column-handle"
          className={cn('flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md outline-none focus-visible:ring-2 focus-visible:ring-ring/60', props.reorder && 'cursor-grab touch-manipulation active:cursor-grabbing')}>
          {pill}<span className="text-muted-foreground tabular-nums" data-testid="board-count">{count}</span>
        </div>
        {props.reorder && (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button variant="ghost" size="icon-xs" className="opacity-0 group-hover/column:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100" aria-label={`Actions for the column ${group.title}`} data-testid="board-column-menu"><MoreHorizontal /></Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-44">
              <DropdownMenuItem disabled={!props.reorder.left} onSelect={() => props.reorder?.left?.()}><ArrowLeft />Move left</DropdownMenuItem>
              <DropdownMenuItem disabled={!props.reorder.right} onSelect={() => props.reorder?.right?.()}><ArrowRight />Move right</DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )}
      </header>
      <div className="min-h-12 flex-1 space-y-2 overflow-y-auto px-2 pb-2">
        {q.isLoading && Array.from({ length: Math.min(group.count, 3) }, (_, i) => <Skeleton key={i} className="h-14" />)}
        <CommentCountsProvider typeDef={props.typeDef} ids={cards.map((r) => r._id)}>{/* TES-521: the open threads on the cards */}
          {cards.map((r) => (
            <DraggableCard key={r._id} row={r} columns={props.columns} href={props.hrefFor(r._id)} disabled={!props.canEdit}
              menu={props.canEdit && groups ? { groups, current: k, onMove: (to) => props.onMove(r, to) } : undefined} />
          ))}
        </CommentCountsProvider>
        {q.hasNextPage && (
          <Button variant="ghost" size="sm" className="w-full" onClick={() => q.fetchNextPage()} disabled={q.isFetchingNextPage} data-testid="board-load-more">
            {q.isFetchingNextPage && <Loader2 className="animate-spin" />}Show more
          </Button>
        )}
        {props.onCreate && (adding === null ? (
          <button type="button" onClick={() => setAdding('')} className="flex h-9 w-full items-center gap-1.5 rounded-lg px-3 text-left text-sm text-muted-foreground outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="board-new">
            <Plus className="size-4" />New {unitOf(props.typeDef)}
          </button>
        ) : (
          <div className="rounded-md border bg-background p-1">
            <Input autoFocus value={adding} disabled={busy} placeholder={`Title of the new ${unitOf(props.typeDef)}`} aria-label={`Title of the new ${unitOf(props.typeDef)} in ${group.title}`} className="h-8" data-testid="board-new-title"
              onChange={(e) => setAdding(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') { e.preventDefault(); create() } if (e.key === 'Escape') setAdding(null) }}
              onBlur={() => { if (!adding.trim() && !busy) setAdding(null) }} />
          </div>
        ))}
      </div>
    </section>
  )
}

function DraggableCard({ row, columns, href, disabled, menu }: { row: ViewRow; columns: ViewField[]; href: string; disabled: boolean; menu?: { groups: ViewGroup[]; current: string; onMove: (to: ViewGroup) => void } }) {
  const { setNodeRef, attributes, listeners, isDragging } = useDraggable({ id: row._id, data: { row }, disabled })
  return (
    <div ref={setNodeRef} {...attributes} {...listeners} className={cn('touch-manipulation outline-none', isDragging && 'opacity-40')} aria-roledescription="Draggable page card">
      <Card row={row} columns={columns} href={href} menu={menu} />
    </div>
  )
}

function Card({ row, columns, href, menu, overlay }: { row: ViewRow; columns: ViewField[]; href: string; menu?: { groups: ViewGroup[]; current: string; onMove: (to: ViewGroup) => void }; overlay?: boolean }) {
  const shown = columns.filter((c) => !isEmptyValue(row.values[c.id]) && !(c.field?.type === 'boolean' && row.values[c.id] !== true))
  const p = useProject()
  const marks = useRestrictedIds(p.pid, p.ds)
  return (
    <div className={cn('group/card relative rounded-lg border bg-background p-3 text-sm shadow-xs transition-shadow hover:shadow-sm', overlay && 'rotate-1 shadow-lg')} data-testid="board-card" data-id={row._id}>
      {/* Enter opens the page; Space on the card (its wrapper) picks it up to move it with the arrow keys. */}
      <Link to={href} className="flex min-w-0 items-start gap-1.5 pr-6 font-medium outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:ring-2 focus-visible:after:ring-ring/60" draggable={false}
        onKeyDown={(e) => e.stopPropagation()}>
        {row.icon ? <span className="text-[15px] leading-5" aria-hidden>{row.icon}</span> : <FileText className="mt-0.5 size-4 shrink-0 text-muted-foreground" aria-hidden />}
        <span className="min-w-0 flex-1 break-words">{row.title || <span className="font-normal text-muted-foreground italic">Untitled</span>}</span>
        <span className="mt-0.5 flex shrink-0 items-center gap-1 empty:hidden"><AccessMark mark={marks.get(row._id)} testid="card" /></span>
        {!overlay && <ListPresence id={row._id} className="mt-px" />}{/* TES-592: who is in it */}
        <CommentCount id={row._id} className="mt-0.5" />{/* TES-521 */}
      </Link>
      {shown.length > 0 && (
        <div className="mt-2 flex flex-col gap-1.5 text-[13px]">
          {shown.map((c) => <div key={c.id} className="flex min-w-0 items-center gap-1.5" title={c.label}><CellValue vf={c} value={row.values[c.id]} /></div>)}
        </div>
      )}
      {menu && (
        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon-xs" className="absolute top-2 right-2 z-10 opacity-0 group-hover/card:opacity-100 focus-visible:opacity-100 data-[state=open]:opacity-100 pointer-coarse:opacity-100" aria-label={`Actions for ${row.title || 'page'}`}
              onPointerDown={(e) => e.stopPropagation()} onKeyDown={(e) => e.stopPropagation()}><MoreHorizontal /></Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52" onKeyDown={(e) => e.stopPropagation()} onPointerDown={(e) => e.stopPropagation()}>
            <DropdownMenuItem asChild><Link to={href}><ExternalLink />Open</Link></DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-muted-foreground"><ArrowRightLeft className="size-3.5" />Move to</DropdownMenuLabel>
            {menu.groups.filter((g) => keyOf(g.value) !== menu.current).map((g) => (
              <DropdownMenuItem key={keyOf(g.value)} onSelect={() => menu.onMove(g)}>{g.title}</DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </div>
  )
}
