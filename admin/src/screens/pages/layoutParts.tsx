// TES-522: what the calendar, timeline, map, chart and record layouts share: the props they get from ViewBody, the width
// of their own box (a desk pane is narrow on a wide screen), the notes under their toolbar (documents without a date
// or location, a cut-off at 1000 rows) and the write that moves a document's dates (one draft edit through the
// ordinary document action, so the write pipeline's checks, history and webhooks apply).
import { useEffect, useRef, useState, type ReactNode } from 'react'
import { useQueryClient } from '@tanstack/react-query'
import { Info } from 'lucide-react'
import { useProject } from '@/lib/project'
import { browserZone } from '@/lib/releases'
import { cn } from '@/lib/utils'
import { invalidateDesk } from '@/components/structure/api'
import { invalidateRows, patchPage } from './api'
import { fieldById, type ViewField } from './fields'
import type { ViewBodyState } from './ViewBody'
import type { ViewState } from './viewState'

export interface LayoutViewProps {
  s: ViewState
  b: ViewBodyState
  hrefFor: (id: string) => string
  /** The accessible name of the view's documents ("Posts documents"). */
  label: string
}

/** The width of an element (0 until measured). */
export function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null)
  const [width, setWidth] = useState(0)
  useEffect(() => {
    const el = ref.current
    if (!el || typeof ResizeObserver === 'undefined') return
    const ro = new ResizeObserver(([e]) => setWidth(e.contentRect.width))
    ro.observe(el)
    return () => ro.disconnect()
  }, [])
  return [ref, width] as const
}

/** The row of controls above a layout. */
export function LayoutBar({ children, className }: { children: ReactNode; className?: string }) {
  return <div className={cn('flex shrink-0 flex-wrap items-center gap-2 px-3 py-2 sm:px-4', className)}>{children}</div>
}

/** Notes under the bar: matches without a date or location, and a view cut at its row limit. */
export function LayoutNotes({ missing, what, truncated, loaded }: { missing?: number; what: string; truncated: boolean; loaded: number }) {
  if (!missing && !truncated) return null
  return (
    <div className="space-y-1 px-3 pb-2 text-xs text-muted-foreground sm:px-4" role="status" data-testid="layout-notes">
      {!!missing && <p className="flex items-start gap-1.5" data-testid="layout-missing"><Info className="mt-px size-3.5 shrink-0" aria-hidden />{missing.toLocaleString()} matching {missing === 1 ? 'document has' : 'documents have'} no {what}, so {missing === 1 ? 'it is' : 'they are'} not shown here.</p>}
      {truncated && <p className="flex items-start gap-1.5"><Info className="mt-px size-3.5 shrink-0" aria-hidden />Showing the first {loaded.toLocaleString()}. Narrow the view with a filter to see the rest.</p>}
    </div>
  )
}

/**
 * TES-522 (review): calendars and timelines place documents on days in the project's time zone (as its filters and the
 * calendar module do). When that is not the browser's zone, the bar says which one.
 */
export function ZoneNote({ tz }: { tz: string }) {
  if (tz === browserZone()) return null
  return <span className="text-xs text-muted-foreground" data-testid="layout-zone">Days in {tz.replace(/_/g, ' ')}</span>
}

/** A view field the layout is built on, or undefined when the view names none. */
export const layoutField = (s: ViewState, id: string | null | undefined): ViewField | undefined => (id ? fieldById(s.fields, id) : undefined)

/** A date field's kind: date (a day) or datetime (an instant). */
export const dateKind = (f: ViewField | undefined): 'date' | 'datetime' => (f?.field?.type === 'date' ? 'date' : 'datetime')

/**
 * Whether the open view's documents can be moved on a date field: the person may edit the type, the field is the
 * type's own (not Created or Last edited), and it is not read-only. The reason when not.
 */
export function canMove(s: ViewState, f: ViewField | undefined): { ok: boolean; reason?: string } {
  if (!f) return { ok: false, reason: 'The view has no date field' }
  if (!s.canSave) return { ok: false, reason: 'You can read these documents but not edit them' }
  if (!f.field) return { ok: false, reason: f.id === '_createdAt' || f.id === '_updatedAt' ? `${f.label} is set by the system` : `The field ${f.id} no longer exists` }
  if (!f.editable) return { ok: false, reason: `${f.label} is read-only` }
  return { ok: true }
}

/**
 * Set top-level fields of a document as one draft edit (the editor's autosave sends the same action), then refresh the
 * view's rows and the desk's lists.
 */
export function usePatchRow(type: string) {
  const p = useProject()
  const qc = useQueryClient()
  return async (id: string, set: Record<string, unknown>) => {
    await patchPage(p, id, set)
    await invalidateRows(qc, p.pid, p.ds, type)
    invalidateDesk(qc, p.pid, p.ds)
  }
}
