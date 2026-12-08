// Small dnd-kit wrapper: vertical sortable list with a keyboard-accessible drag handle.
import type { ReactNode, HTMLAttributes } from 'react'
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from '@dnd-kit/core'
import { SortableContext, arrayMove, sortableKeyboardCoordinates, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable'
import { CSS } from '@dnd-kit/utilities'
import { GripVertical } from 'lucide-react'
import { cn } from '@/lib/utils'

export type HandleProps = HTMLAttributes<HTMLButtonElement> & { ref?: (el: HTMLElement | null) => void }

export function SortableList<T>({ items, onReorder, disabled, idPrefix = 'i', children, className }: {
  items: T[]
  onReorder: (next: T[]) => void
  disabled?: boolean
  idPrefix?: string
  className?: string
  children: (item: T, index: number, handle: HandleProps, dragging: boolean) => ReactNode
}) {
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 4 } }), useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }))
  const ids = items.map((_, i) => `${idPrefix}-${i}`)
  const onDragEnd = (e: DragEndEvent) => {
    if (!e.over || e.active.id === e.over.id) return
    const from = ids.indexOf(String(e.active.id))
    const to = ids.indexOf(String(e.over.id))
    if (from < 0 || to < 0) return
    onReorder(arrayMove(items, from, to))
  }
  return (
    <DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={onDragEnd}>
      <SortableContext items={ids} strategy={verticalListSortingStrategy} disabled={disabled}>
        <div className={className}>
          {items.map((item, i) => <Row key={ids[i]} id={ids[i]} disabled={disabled}>{(h, d) => children(item, i, h, d)}</Row>)}
        </div>
      </SortableContext>
    </DndContext>
  )
}

function Row({ id, disabled, children }: { id: string; disabled?: boolean; children: (h: HandleProps, dragging: boolean) => ReactNode }) {
  const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({ id, disabled })
  return (
    <div ref={setNodeRef} style={{ transform: CSS.Translate.toString(transform), transition }} className={cn(isDragging && 'relative z-20')}>
      {children({ ...attributes, ...listeners, ref: setActivatorNodeRef } as HandleProps, isDragging)}
    </div>
  )
}

export function DragHandle({ handle, disabled, label = 'Drag to reorder' }: { handle: HandleProps; disabled?: boolean; label?: string }) {
  if (disabled) return <span className="w-6" />
  return (
    <button type="button" {...handle} aria-label={label}
      className="flex h-8 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded text-muted-foreground/60 hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none active:cursor-grabbing">
      <GripVertical className="size-4" />
    </button>
  )
}
