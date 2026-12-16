// TES-727: a sortable tree of nested items for Studio plugins (`SortableTree` in @separecms/studio), such as the items
// of a navigation menu. Rows are dragged by their grip, up and down and between levels: the drop depth follows the
// horizontal offset, with the projection the taxonomy manager and the page tree use (./dnd.ts). The keyboard moves
// rows too: ↑↓ focus · →← expand, collapse or go to the parent · Alt+↑↓ reorder · Alt+→← indent and outdent.
// The tree owns no data: it reports each move as { id, parent, index } and the caller changes its items.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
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
  moves: { up?: () => void; down?: () => void; indent?: () => void; outdent?: () => void }
}

export interface SortableTreeProps<T> {
  /** The top-level items. */
  items: T[]
  getId: (item: T) => string
  getChildren: (item: T) => T[] | undefined | null
  /** A short name of an item, for the screen reader's announcement of a move ("Moved About into Company"). */
  getLabel?: (item: T) => string
  /** The row's content after the grip and the expand button. */
  renderRow: (item: T, state: SortableTreeRowState) => ReactNode
  onMove: (move: SortableTreeMove) => void
  /** Levels the tree may have (1: a flat list). Default: no limit. */
  maxDepth?: number
  readOnly?: boolean
  /** The tree's accessible name. */
  label: string
  /** Keys a row handles itself (Enter to edit, Delete to remove), after the tree's own. */
  onRowKeyDown?: (item: T, e: KeyboardEvent) => void
  className?: string
}

interface Row<T> { id: string; item: T; depth: number; parent: string | null; index: number; hasChildren: boolean; path: string[] }

/** Rows of the open part of the tree, in display order. `path`: the ids of the ancestors. */
function flatten<T>(items: T[], p: Pick<SortableTreeProps<T>, 'getId' | 'getChildren'>, collapsed: Set<string>): Row<T>[] {
  const out: Row<T>[] = []
  const walk = (list: T[], depth: number, parent: string | null, path: string[]) => list.forEach((item, index) => {
    const id = p.getId(item)
    const kids = p.getChildren(item) ?? []
    out.push({ id, item, depth, parent, index, hasChildren: kids.length > 0, path })
    if (kids.length && !collapsed.has(id)) walk(kids, depth + 1, id, [...path, id])
  })
  walk(items, 0, null, [])
  return out
}

/** Levels below an item (0: a leaf). */
function heightOf<T>(item: T, getChildren: SortableTreeProps<T>['getChildren']): number {
  const kids = getChildren(item) ?? []
  return kids.length ? 1 + Math.max(...kids.map((k) => heightOf(k, getChildren))) : 0
}

export function SortableTree<T>(props: SortableTreeProps<T>) {
  const { items, getId, getChildren, getLabel, renderRow, onMove, readOnly, label, onRowKeyDown, className } = props
  const maxDepth = Math.max(1, props.maxDepth ?? Infinity)
  const [collapsed, setCollapsed] = useState<Set<string>>(() => new Set())
  const rows = useMemo(() => flatten(items, { getId, getChildren }, collapsed), [items, getId, getChildren, collapsed])
  const all = useMemo(() => flatten(items, { getId, getChildren }, new Set()), [items, getId, getChildren])
  const byId = useMemo(() => new Map(all.map((r) => [r.id, r])), [all])
  const childrenOf = (parent: string | null) => all.filter((r) => r.parent === parent)
  const [focusId, setFocusId] = useState<string | null>(null)
  const [announce, setAnnounce] = useState('')
  const rowRefs = useRef(new Map<string, HTMLElement>())
  const pendingFocus = useRef<string | null>(null)
  const focused = focusId && byId.has(focusId) ? focusId : rows[0]?.id ?? null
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
  const fits = (r: Row<T>, depth: number) => depth + heightOf(r.item, getChildren) < maxDepth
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
  const limit = (id: string) => { const r = byId.get(id); return r ? Math.max(0, maxDepth - 1 - heightOf(r.item, getChildren)) : 0 }
  const projection = drag ? projectDrop(dragItems, drag.id, drag.over, drag.offset, limit(drag.id)) : null
  const onDragStart = (e: DragStartEvent) => setDrag({ id: String(e.active.id), over: String(e.active.id), offset: 0 })
  const onDragMove = (e: DragMoveEvent) => setDrag((d) => d && { ...d, offset: e.delta.x, over: e.over ? String(e.over.id) : d.over })
  const onDragEnd = (e: DragEndEvent) => {
    const d = drag
    setDrag(null)
    if (!d || !e.over) return
    const pr = projectDrop(dragItems, d.id, String(e.over.id), e.delta.x, limit(d.id))
    const n = dropNeighbours(dragItems, d.id, pr)
    if (n.unchanged) return
    const siblings = childrenOf(pr.parent).filter((r) => r.id !== d.id)
    const at = n.before ? siblings.findIndex((r) => r.id === n.before) : n.after ? siblings.findIndex((r) => r.id === n.after) + 1 : 0
    move({ id: d.id, parent: pr.parent, index: Math.max(0, at) })
  }

  // ---------------------------------------------------------------- keyboard
  const focusRow = (id: string | undefined | null) => { if (!id) return; setFocusId(id); requestAnimationFrame(() => rowRefs.current.get(id)?.focus()) }
  const toggle = (id: string) => { const n = new Set(collapsed); if (n.has(id)) n.delete(id); else n.add(id); setCollapsed(n) }
  const onKey = (e: KeyboardEvent, r: Row<T>) => {
    // Keys typed into a field of the row stay there; a button of the row (its label, its menu) keeps Enter and Space.
    const t = e.target as HTMLElement
    if (t !== e.currentTarget && (t.closest('input, textarea, select, [contenteditable="true"]') || e.key === 'Enter' || e.key === ' ')) return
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

  const list = rows.map((r) => {
    const moving = drag?.id === r.id
    if (drag && r.path.includes(drag.id)) return null
    const depth = moving && projection ? projection.depth : r.depth
    return (
      <TreeRow key={r.id} id={r.id} depth={depth} disabled={!!readOnly} focused={focused === r.id} hasChildren={r.hasChildren} collapsed={collapsed.has(r.id)}
        label={getLabel?.(r.item) ?? r.id} onToggle={() => toggle(r.id)} onKeyDown={(e) => onKey(e, r)} onFocus={() => setFocusId(r.id)}
        rowRef={(el) => { if (el) rowRefs.current.set(r.id, el); else rowRefs.current.delete(r.id) }}>
        {renderRow(r.item, { depth: r.depth, parent: r.parent, index: r.index, hasChildren: r.hasChildren, collapsed: collapsed.has(r.id), toggle: () => toggle(r.id), dragging: moving, focused: focused === r.id, moves: movesOf(r) })}
      </TreeRow>
    )
  })
  return (
    <>
      <DndContext sensors={sensors} collisionDetection={closestCenter} onDragStart={onDragStart} onDragMove={onDragMove} onDragEnd={onDragEnd} onDragCancel={() => setDrag(null)}>
        <SortableContext items={dragItems.map((r) => r.id)} strategy={verticalListSortingStrategy}>
          <div role="tree" aria-label={label} className={cn('space-y-0.5', className)}>{list}</div>
        </SortableContext>
      </DndContext>
      <span className="sr-only" role="status" aria-live="polite">{announce}</span>
    </>
  )
}

function TreeRow({ id, depth, disabled, focused, hasChildren, collapsed, label, onToggle, onKeyDown, onFocus, rowRef, children }: {
  id: string; depth: number; disabled: boolean; focused: boolean; hasChildren: boolean; collapsed: boolean; label: string
  onToggle: () => void; onKeyDown: (e: KeyboardEvent) => void; onFocus: () => void; rowRef: (el: HTMLElement | null) => void; children: ReactNode
}) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled })
  const style: CSSProperties = { transform: CSS.Translate.toString(transform), transition }
  return (
    <div ref={setNodeRef} style={style} className={cn(isDragging && 'relative z-20')}>
      <div ref={rowRef} role="treeitem" aria-level={depth + 1} aria-expanded={hasChildren ? !collapsed : undefined} aria-label={label}
        tabIndex={focused ? 0 : -1} onKeyDown={onKeyDown} onFocus={onFocus} data-tree-row={id}
        className={cn('group/row flex min-h-10 items-center gap-1 rounded-md border bg-card pr-1.5 text-sm outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring/60',
          'hover:bg-accent/40', isDragging && 'bg-background shadow-lg ring-1 ring-foreground/10')}
        style={{ marginLeft: depth * INDENT }}>
        {!disabled ? (
          <button type="button" ref={setActivatorNodeRef} {...attributes} {...listeners} aria-label={`Drag ${label}`} tabIndex={-1}
            className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/50 hover:text-foreground active:cursor-grabbing">
            <GripVertical className="size-3.5" />
          </button>
        ) : <span className="w-2 shrink-0" />}
        {hasChildren ? (
          <button type="button" tabIndex={-1} onClick={onToggle} aria-label={collapsed ? `Expand ${label}` : `Collapse ${label}`}
            className="flex size-6 shrink-0 items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground">
            {collapsed ? <ChevronRight className="size-3.5" /> : <ChevronDown className="size-3.5" />}
          </button>
        ) : <span className="w-6 shrink-0" />}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  )
}
