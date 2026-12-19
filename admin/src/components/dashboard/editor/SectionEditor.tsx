// One section of the dashboard being edited: its title (an inline heading field, labelled and with a pencil, so it
// reads as the section's title), its menu (move, remove), its widgets in the 12-column grid as the dashboard shows
// them, and the place to add one. An empty section is a drop zone: a widget dragged over it moves in.
import type { ReactNode } from 'react'
import { useDroppable } from '@dnd-kit/core'
import { SortableContext, rectSortingStrategy } from '@dnd-kit/sortable'
import { ArrowDown, ArrowUp, Info, MoreHorizontal, Pencil, Plus, Trash2 } from 'lucide-react'
import type { DefinitionSection } from '@/lib/dashboards'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'
import { GRID_CLASS, SECTION_TITLE_CLASS } from '../Sections'
import { Tip } from './tip'
import { sectionName } from './model'

export const sectionDropId = (key: string) => `section:${key}`

export function SectionEditor({ section, index, count, problem, canAdd, onTitle, onMove, onRemove, onAdd, children }: {
  section: DefinitionSection; index: number; count: number; problem: boolean; canAdd: boolean
  onTitle: (t: string) => void; onMove: (by: -1 | 1) => void; onRemove: () => void; onAdd: () => void
  /** The section's tiles. */ children: ReactNode
}) {
  const name = sectionName(section, index)
  const n = section.widgets.length
  const { setNodeRef, isOver } = useDroppable({ id: sectionDropId(section.key), data: { section: section.key } })
  const inputId = `section-title-${section.key}`
  return (
    <section className={cn('min-w-0 space-y-4', index > 0 && 'border-t pt-8')} data-edit-section={section.key} aria-label={name}>
      <div className="flex items-end gap-3">
        <div className="min-w-0 flex-1 space-y-1">
          <label htmlFor={inputId} className="flex items-center gap-1.5 text-xs font-medium text-muted-foreground">
            Section title
            <Tip label="The heading above this group of widgets. Leave it empty for a group without a heading.">
              <button type="button" className="rounded-full text-muted-foreground/80 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none" aria-label="About section titles"><Info className="size-3.5" /></button>
            </Tip>
          </label>
          <div className="group/title relative w-fit max-w-xl">
            <input id={inputId} value={section.title ?? ''} maxLength={80} placeholder="Untitled section" onChange={(e) => onTitle(e.target.value)} data-testid="dashboard-editor-section-title"
              className={cn(SECTION_TITLE_CLASS, 'h-9 field-sizing-content max-w-full min-w-48 rounded-md border border-transparent bg-transparent pr-8 pl-2 -ml-2 transition-colors outline-none placeholder:font-normal placeholder:text-muted-foreground hover:border-input focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50',
                problem && 'border-destructive')} />
            <Pencil className="pointer-events-none absolute top-1/2 right-2.5 size-3.5 -translate-y-1/2 text-muted-foreground/70 transition-opacity group-focus-within/title:opacity-0" aria-hidden />
          </div>
        </div>
        <span className="pb-2 text-xs text-muted-foreground tabular-nums">{n === 1 ? '1 widget' : `${n} widgets`}</span>
        <DropdownMenu>
          <Tip label="Move or remove the section">
            <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" className="mb-0.5" aria-label={`Actions of ${name}`} data-testid="dashboard-editor-section-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end">
            <DropdownMenuItem disabled={index === 0} onSelect={() => onMove(-1)}><ArrowUp />Move section up</DropdownMenuItem>
            <DropdownMenuItem disabled={index === count - 1} onSelect={() => onMove(1)}><ArrowDown />Move section down</DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem variant="destructive" disabled={count <= 1} onSelect={onRemove} data-testid="dashboard-editor-section-remove"><Trash2 />Remove section{n ? ' and its widgets' : ''}</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      <SortableContext items={section.widgets.map((w) => w.key)} strategy={rectSortingStrategy}>
        {n ? (
          <ul className={GRID_CLASS} aria-label={`Widgets of ${name}`}>
            {children}
            <li className="min-w-0 list-none md:col-span-6 lg:col-span-3">
              <button type="button" onClick={onAdd} disabled={!canAdd} data-testid="dashboard-editor-add"
                className="flex h-full min-h-28 w-full flex-col items-center justify-center gap-1.5 rounded-xl border-2 border-dashed text-sm font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:bg-primary/5 hover:text-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none disabled:pointer-events-none disabled:opacity-50">
                <Plus className="size-5" aria-hidden />Add widget
              </button>
            </li>
          </ul>
        ) : (
          <div ref={setNodeRef} className={cn('flex flex-col items-center justify-center gap-3 rounded-xl border-2 border-dashed px-4 py-10 text-center transition-colors', isOver && 'border-primary/60 bg-primary/5')}>
            <p className="text-sm text-muted-foreground">No widgets in this section yet. Add one, or drag one here.</p>
            <Button variant="outline" size="sm" onClick={onAdd} disabled={!canAdd} data-testid="dashboard-editor-add"><Plus />Add widget</Button>
          </div>
        )}
      </SortableContext>
    </section>
  )
}
