// TES-727: the one sortable tree of the Studio: the menu editor (Menus plugin, `SortableTree` in @separecms/studio), the
// taxonomy manager and the page tree. Rows are dragged by their grip, up and down and between levels: the drop depth
// follows the horizontal offset (./dnd.ts). The keyboard moves rows too: ↑↓ focus · →← expand, collapse or go to the
// parent · Home End · Alt+↑↓ reorder · Alt+→← indent and outdent. The tree owns no data: it reports each move as
// { id, parent, index } and the caller changes its items. Three looks: `card` (bordered rows, the menu editor), `list`
// (a desk pane) and `compact` (the pages sidebar, the grip at the row's end through `state.grip`).
import { Fragment, useEffect, useImperativeHandle, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type MouseEvent, type ReactNode, type Ref } from 'react'
import { DndContext, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent, type DragMoveEvent, type DragStartEvent } from '@dnd-kit/core'
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { ChevronDown, ChevronRight, GripVertical } from 'lucide-react'
import { cn } from '@/lib/utils'
import { INDENT, dropNeighbours, projectDrop } from './dnd'

/** A move the tree asks for: `id` becomes the child of `parent` (null: top level) at `index` among its other children. */
export interface SortableTreeMove { id: string; parent: string | null; index: number }

/** What a row gets besides its item: its place, whether it is open, and the moves it may make (for a row menu). */
export interface SortableTreeRowState {
  depth: number
  parent: string | null
  index: number
  hasChildren: boolean
  collapsed: boolean
  toggle: () => void
  dragging: boolean
  focused: boolean
  selected: boolean
  moves: { up?: () => void; down?: () => void; indent?: () => void; outdent?: () => void }
  /** `variant="compact"`: the drag handle, for the row to place (null when the tree is read-only). */
  grip: ReactNode
}

/** Imperative focus: `focus()` the first row, `focus(id)` a given row (it must be visible). */
export interface SortableTreeHandle { focus: (id?: string) => void }

export type SortableTreeVariant = 'card' | 'list' | 'compact'

export interface SortableTreeProps<T> {
  /** The top-level items. */
  items: T[]
  getId: (item: T) => string
  getChildren: (item: T) => T[] | undefined | null
  /** Whether an item has children, also ones not loaded yet (a level that loads when it opens). Default: getChildren. */
  hasChildren?: (item: T) => boolean
  /** A short name of an item: the row's accessible name and the announcement of a move ("Moved About into Company"). */
  getLabel?: (item: T) => string
  /** The row's content after the grip and the expand button. */
  renderRow: (item: T, state: SortableTreeRowState) => ReactNode
  onMove: (move: SortableTreeMove) => void
  /** Levels the tree may have (1: a flat list, no expand buttons). Default: no limit. */
  maxDepth?: number
  readOnly?: boolean
  /** The tree's accessible name. */
  label: string
  /** Keys a row handles itself (Enter to edit, Delete to remove), after the tree's own. */
  onRowKeyDown?: (item: T, e: KeyboardEvent) => void
  /** A click on a row outside its buttons, links and fields (open the item). */
  onRowClick?: (item: T) => void
  /** The selected item: `aria-selected`, and the tab stop until a row has the focus. */
  selectedId?: string | null
  /** The ids of closed rows, when the caller keeps them (stored, or loading a level as it opens). Default: the tree's own. */
  collapsed?: ReadonlySet<string>
  onCollapsedChange?: (collapsed: Set<string>) => void
  /** Content after an item's visible rows (null: after the last row), such as an inline "new item" row. */
  renderAfter?: (parent: T | null) => ReactNode
  /** Extra attributes of a row's element (data-* for tests). */
  rowAttributes?: (item: T) => Record<string, string | undefined>
  variant?: SortableTreeVariant
  /** px per level. Default: 20 (12 for `compact`). */
  indent?: number
  className?: string
  testId?: string
  ref?: Ref<SortableTreeHandle>
}

interface Row<T> { id: string; item: T; depth: number; parent: string | null; index: number; hasChildren: boolean; path: string[] }

/** Rows of the open part of the tree, in display order. `path`: the ids of the ancestors. */
function flatten<T>(items: T[], p: Pick<SortableTreeProps<T>, 'getId' | 'getChildren' | 'hasChildren'>, collapsed: ReadonlySet<string>): Row<T>[] {
  const out: Row<T>[] = []
  const walk = (list: T[], depth: number, parent: string | null, path: string[]) => list.forEach((item, index) => {
    const id = p.getId(item)
    const kids = p.getChildren(item) ?? []
    out.push({ id, item, depth, parent, index, hasChildren: kids.length > 0 || !!p.hasChildren?.(item), path })
    if (kids.length && !collapsed.has(id)) walk(kids, depth + 1, id, [...path, id])
  })
  walk(items, 0, null, [])
  return out
}

const NONE: ReadonlySet<string> = new Set()

// The three looks: the row, its drag handle (and the space it keeps when read-only), its expand button and a leaf's space.
const LOOK: Record<SortableTreeVariant, { row: string; selected: string; idle: string; pad: number; grip: string; noGrip: string; toggle: string; leaf: string }> = {
  card: {
    row: 'min-h-10 border bg-card pr-1.5', selected: 'border-primary/40 bg-accent/60', idle: 'hover:bg-accent/40', pad: 0,
    grip: 'h-8 w-6 text-muted-foreground/50', noGrip: 'w-2', toggle: 'size-6', leaf: 'w-6',
  },
  list: {
    row: 'h-9 pr-1', selected: 'bg-accent', idle: 'hover:bg-accent/50', pad: 2,
    grip: 'h-7 w-5 text-muted-foreground/40 opacity-0 group-hover/row:opacity-100 pointer-coarse:h-8 pointer-coarse:w-7 pointer-coarse:opacity-100',
    noGrip: 'w-5 pointer-coarse:w-7', toggle: 'size-5 pointer-coarse:size-8', leaf: 'w-5 pointer-coarse:w-8',
  },
  compact: {
    row: 'h-8 pr-1 pointer-coarse:h-10', selected: 'bg-accent', idle: 'hover:bg-accent/60', pad: 4,
    grip: 'h-6 w-4 text-muted-foreground/70 pointer-coarse:hidden', noGrip: '', toggle: 'size-4 pointer-coarse:size-8', leaf: 'w-4 pointer-coarse:w-8',
  },
}

export function SortableTree<T>(props: SortableTreeProps<T>) {
  const { items, getId, getChildren, hasChildren, getLabel, renderRow, onMove, readOnly, label, onRowKeyDown, onRowClick, renderAfter, rowAttributes, className } = props
  const variant = props.variant ?? 'card'
  const indent = props.indent ?? (variant === 'compact' ? 12 : INDENT)
  const maxDepth = Math.max(1, props.maxDepth ?? Infinity)
  const nested = maxDepth > 1
  const [ownCollapsed, setOwnCollapsed] = useState<Set<string>>(() => new Set())
  const collapsed = props.collapsed ?? ownCollapsed
  const setCollapsed = (s: Set<string>) => { if (props.collapsed) props.onCollapsedChange?.(s); else { setOwnCollapsed(s); props.onCollapsedChange?.(s) } }
  const rows = useMemo(() => flatten(items, { getId, getChildren, hasChildren }, collapsed), [items, getId, getChildren, hasChildren, collapsed])
  const all = useMemo(() => flatten(items, { getId, getChildren, hasChildren }, NONE), [items, getId, getChildren, hasChildren])
  const byId = useMemo(() => new Map(all.map((r) => [r.id, r])), [all])
  const childrenOf = (parent: string | null) => all.filter((r) => r.parent === parent)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [announce, setAnnounce] = useState('')
  const rowRefs = useRef(new Map<string, HTMLElement>())
  const pendingFocus = useRef<string | null>(null)
  const shown = (id: string | null | undefined) => !!id && rows.some((r) => r.id === id)
  const focused = [focusId, props.selectedId].find(shown) ?? rows[0]?.id ?? null
  const name = (id: string | null) => { const r = id ? byId.get(id) : undefined; return r ? getLabel?.(r.item) ?? r.id : 'the top level' }

  // After a move the row re-renders elsewhere: give it the focus back.
  useEffect(() => {
    const id = pendingFocus.current
    if (!id) return
    pendingFocus.current = null
    requestAnimationFrame(() => rowRefs.current.get(id)?.focus())
  })

  const move = (m: SortableTreeMove, keepFocus = false) => {
    if (m.parent && collapsed.has(m.parent)) { const n = new Set(collapsed); n.delete(m.parent); setCollapsed(n) }
    if (keepFocus) { pendingFocus.current = m.id; setFocusId(m.id) }
    setAnnounce(`Moved ${name(m.id)} ${m.parent ? `into ${name(m.parent)}` : 'to the top level'}, position ${m.index + 1}`)
    onMove(m)
  }
  /** Levels below an item (0: a leaf; children not loaded yet count as one level). */
  const heightOf = (item: T): number => {
    const kids = getChildren(item) ?? []
    return kids.length ? 1 + Math.max(...kids.map(heightOf)) : hasChildren?.(item) ? 1 : 0
  }
  const fits = (r: Row<T>, depth: number) => depth + heightOf(r.item) < maxDepth
  const movesOf = (r: Row<T>): SortableTreeRowState['moves'] => {
    if (readOnly) return {}
    const siblings = childrenOf(r.parent)
    const prev = siblings[r.index - 1]
    const parent = r.parent ? byId.get(r.parent) : undefined
    return {
      up: r.index > 0 ? () => move({ id: r.id, parent: r.parent, index: r.index - 1 }, true) : undefined,
      down: r.index < siblings.length - 1 ? () => move({ id: r.id, parent: r.parent, index: r.index + 1 }, true) : undefined,
      indent: prev && fits(r, r.depth + 1) ? () => move({ id: r.id, parent: prev.id, index: (getChildren(prev.item) ?? []).length }, true) : undefined,
      outdent: parent ? () => move({ id: r.id, parent: parent.parent, index: parent.index + 1 }, true) : undefined,
    }
  }

  // ---------------------------------------------------------------- drag and drop
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }))
  const [drag, setDrag] = useState<{ id: string; over: string; offset: number } | null>(null)
  // While dragging, the dragged row's subtree travels with it (hidden from the list).
  const dragItems = drag ? rows.filter((r) => !r.path.includes(drag.id)) : rows
  const limit = (id: string) => { const r = byId.get(id); return r ? Math.max(0, maxDepth - 1 - heightOf(r.item)) : 0 }
  const projection = drag ? projectDrop(dragItems, drag.id, drag.over, drag.offset, limit(drag.id), indent) : null
  const onDragStart = (e: DragStartEvent) => setDrag({ id: String(e.active.id), over: String(e.active.id), offset: 0 })
  const onDragMove = (e: DragMoveEvent) => setDrag((d) => d && { ...d, offset: e.delta.x, over: e.over ? String(e.over.id) : d.over })
  const onDragEnd = (e: DragEndEvent) => {
    const d = drag
    setDrag(null)
    if (!d || !e.over) return
    const pr = projectDrop(dragItems, d.id, String(e.over.id), e.delta.x, limit(d.id), indent)
    const n = dropNeighbours(dragItems, d.id, pr)
    if (n.unchanged) return
    const siblings = childrenOf(pr.parent).filter((r) => r.id !== d.id)
    const at = n.before ? siblings.findIndex((r) => r.id === n.before) : n.after ? siblings.findIndex((r) => r.id === n.after) + 1 : 0
    move({ id: d.id, parent: pr.parent, index: Math.max(0, at) })
  }

  // ---------------------------------------------------------------- keyboard
  const focusRow = (id: string | undefined | null) => { if (!id) return; setFocusId(id); requestAnimationFrame(() => rowRefs.current.get(id)?.focus()) }
  useImperativeHandle(props.ref, () => ({ focus: (id?: string) => focusRow(id ?? rows[0]?.id) }))
  const toggle = (id: string) => { const n = new Set(collapsed); if (n.has(id)) n.delete(id); else n.add(id); setCollapsed(n) }
  const onKey = (e: KeyboardEvent, r: Row<T>) => {
    // Keys typed into a field of the row stay there; a button of the row (its label, its menu) keeps Enter and Space.
    const t = e.target as HTMLElement
    if (t !== e.currentTarget && (t.closest('input, textarea, select, [contenteditable="true"]') || e.key === 'Enter' || e.key === ' ')) return
    if (!e.currentTarget.contains(t)) return // a menu or popover of the row (a portal) keeps its keys
    const i = rows.findIndex((x) => x.id === r.id)
    if (e.altKey) {
      const m = movesOf(r)
      const op = { ArrowUp: m.up, ArrowDown: m.down, ArrowRight: m.indent, ArrowLeft: m.outdent }[e.key]
      if (op) { e.preventDefault(); op() }
      else if (e.key.startsWith('Arrow')) e.preventDefault()
      if (e.key.startsWith('Arrow')) return
    }
    switch (e.key) {
      case 'ArrowDown': e.preventDefault(); focusRow(rows[i + 1]?.id); return
      case 'ArrowUp': e.preventDefault(); focusRow(rows[i - 1]?.id); return
      case 'ArrowRight': e.preventDefault(); if (r.hasChildren && collapsed.has(r.id)) toggle(r.id); else if (r.hasChildren) focusRow(rows[i + 1]?.id); return
      case 'ArrowLeft': e.preventDefault(); if (r.hasChildren && !collapsed.has(r.id)) toggle(r.id); else focusRow(r.parent); return
      case 'Home': e.preventDefault(); focusRow(rows[0]?.id); return
      case 'End': e.preventDefault(); focusRow(rows[rows.length - 1]?.id); return
    }
    onRowKeyDown?.(r.item, e)
  }
  const onClick = (e: MouseEvent, r: Row<T>) => {
    const t = e.target as HTMLElement
    // Not for the row's controls, nor for clicks in its menus and popovers (portals bubble through React).
    if (!onRowClick || !e.currentTarget.contains(t) || t.closest('button, input, textarea, select, a, [role=menuitem]')) return
    setFocusId(r.id)
    onRowClick(r.item)
  }

  // ---------------------------------------------------------------- render
  const selectable = props.selectedId !== undefined || !!onRowClick
  const list: ReactNode[] = []
  const after = (parent: Row<T> | null) => { const x = renderAfter?.(parent ? parent.item : null); if (x) list.push(<Fragment key={`after:${parent?.id ?? ''}`}>{x}</Fragment>) }
  // An item's "after" content follows its last visible row: close the open rows a shallower row ends.
  const open: Row<T>[] = []
  const close = (depth: number) => { while (open.length && open[open.length - 1].depth >= depth) after(open.pop()!) }
  for (const r of dragItems) {
    close(r.depth)
    const moving = drag?.id === r.id
    const state = { depth: r.depth, parent: r.parent, index: r.index, hasChildren: r.hasChildren, collapsed: collapsed.has(r.id), toggle: () => toggle(r.id), dragging: moving, focused: focused === r.id, selected: props.selectedId === r.id, moves: movesOf(r) }
    list.push(
      <TreeRow key={r.id} id={r.id} variant={variant} indent={indent} depth={moving && projection ? projection.depth : r.depth} disabled={!!readOnly} focused={focused === r.id}
        selected={selectable ? props.selectedId === r.id : undefined} nested={nested} hasChildren={r.hasChildren} collapsed={collapsed.has(r.id)} clickable={!!onRowClick}
        label={getLabel?.(r.item) ?? r.id} attrs={rowAttributes?.(r.item)} onToggle={() => toggle(r.id)} onKeyDown={(e) => onKey(e, r)} onClick={(e) => onClick(e, r)} onFocus={() => setFocusId(r.id)}
        rowRef={(el) => { if (el) rowRefs.current.set(r.id, el); else rowRefs.current.delete(r.id) }}>
        {(grip) => renderRow(r.item, { ...state, grip })}
      </TreeRow>,
    )
    open.push(r)
  }
  close(0)
  after(null)
  return (
    <>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={() => setDrag(null)}>
        <SortableContext items={dragItems.map((r) => r.id)} strategy={verticalListSortingStrategy}>
          <div role="tree" aria-label={label} className={cn(variant === 'card' && 'space-y-0.5', className)} data-testid={props.testId}>{list}</div>
        </SortableContext>
      </DndContext>
      <span className="sr-only" role="status" aria-live="polite">{announce}</span>
    </>
  )
}

function TreeRow({ id, variant, indent, depth, disabled, focused, selected, nested, hasChildren, collapsed, clickable, label, attrs, onToggle, onKeyDown, onClick, onFocus, rowRef, children }: {
  id: string; variant: SortableTreeVariant; indent: number; depth: number; disabled: boolean; focused: boolean; selected: boolean | undefined; nested: boolean
  hasChildren: boolean; collapsed: boolean; clickable: boolean; label: string; attrs?: Record<string, string | undefined>
  onToggle: () => void; onKeyDown: (e: KeyboardEvent) => void; onClick: (e: MouseEvent) => void; onFocus: () => void; rowRef: (el: HTMLElement | null) => void
  children: (grip: ReactNode) => ReactNode
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled })
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition }
  const look = LOOK[variant]
  const grip = disabled ? null : (
    <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${label}`} tabIndex={-1}
      className={cn('flex shrink-0 cursor-grab touch-none items-center justify-center rounded hover:text-foreground active:cursor-grabbing', look.grip)}>
      <GripVertical className="size-3.5" />
    </button>
  )
  const inline = variant !== 'compact' // the compact row places the grip itself (state.grip)
  const indentStyle = variant === 'card' ? { marginLeft: depth * indent } : { paddingLeft: look.pad + depth * indent }
  return (
    <div ref={setNodeRef} style={style} className={cn(isDragging && 'relative z-20')}>
      <div ref={rowRef} role="treeitem" aria-level={depth + 1} aria-expanded={hasChildren ? !collapsed : undefined} aria-selected={selected} aria-label={label}
        tabIndex={focused ? 0 : -1} onKeyDown={onKeyDown} onClick={onClick} onFocus={onFocus} data-tree-row={id} {...attrs}
        className={cn('group/row relative flex items-center gap-1 rounded-md text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
          look.row, clickable && 'cursor-pointer', selected ? look.selected : look.idle, isDragging && 'bg-background shadow-lg ring-1 ring-foreground/10')}
        style={indentStyle}>
        {inline && (grip ?? (look.noGrip ? <span className={cn('shrink-0', look.noGrip)} /> : null))}
        {nested && (hasChildren ? (
          <button type="button" tabIndex={-1} onClick={onToggle} aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
            className={cn('flex shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground', look.toggle)}>
            {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </button>
        ) : <span className={cn('shrink-0', look.leaf)} />)}
        {variant === 'card' ? <div className="min-w-0 flex-1">{children(null)}</div> : children(inline ? null : grip)}
      </div>
    </div>
  )
}
