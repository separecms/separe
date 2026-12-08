// TES-522: the calendar layout of a view: its documents on the day of the view's date field, by month or week. The grid,
// the entry chips and cards and the Move dialog are the calendar module's own (screens/calendar/views.tsx, dialogs.tsx);
// the data is the view's rows (no calendar route), so the layout works while the calendar module is off. Dragging an
// entry to another day, or Move to… on its card, sets the date field as a draft edit (a datetime keeps its time of day);
// "+" on a day creates a document on it. Phones and narrow panes get the compact month (a day's entries under the grid).
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { DndContext, DragOverlay, PointerSensor, TouchSensor, pointerWithin, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { CalendarDays, ChevronLeft, ChevronRight, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { STATUS_TONE, dateIn, dayLabel, daysBetween, rangeLabel, stepDate, type CalendarEntry, type CalendarStatus } from '@/lib/calendar'
import { utcToZoned, zonedToUtc } from '@/lib/releases'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EntryChip, Legend, MonthView, WeekView, type LayoutProps } from '@/screens/calendar/views'
import { MoveDialog } from '@/screens/calendar/dialogs'
import type { ViewRow } from '@/lib/types'
import { dayOfValue, valueOnDay, type CalendarMode } from './layoutNav'
import { LayoutBar, LayoutNotes, ZoneNote, canMove, dateKind, layoutField, usePatchRow, useWidth, type LayoutViewProps } from './layoutParts'

const WORD: Record<NonNullable<ViewRow['status']>, string> = { draft: 'Draft', changed: 'Changed', published: 'Published' }
/** The calendar's colours by publication status: drafts amber, published with changes violet, published green. */
const TONE: Record<NonNullable<ViewRow['status']>, CalendarStatus> = { draft: 'planned', changed: 'scheduled', published: 'published' }

export function CalendarView({ s, b, hrefFor }: LayoutViewProps) {
  const navigate = useNavigate()
  const [ref, width] = useWidth<HTMLDivElement>()
  const compact = width > 0 && width < 640
  const { nav, setNav, tz, today, rows, first, rowsQ } = b
  const field = layoutField(s, s.draft?.date)
  const kind = dateKind(field)
  const move = canMove(s, field)
  const canCreate = move.ok && !s.typeDef.singleton

  const patch = usePatchRow(s.type)
  const mode: CalendarMode = nav.mode
  const days = useMemo(() => (b.range ? daysBetween(b.range.from, b.range.to) : []), [b.range?.from, b.range?.to]) // eslint-disable-line react-hooks/exhaustive-deps

  const entries = useMemo(() => {
    const out: CalendarEntry[] = []
    for (const r of rows) {
      const day = dayOfValue(r.start, tz)
      if (!day) continue
      const allDay = kind === 'date' || (typeof r.start === 'string' && r.start.length === 10)
      const st = r.status ?? 'published'
      out.push({
        id: r._id, kind: st === 'published' ? 'published' : 'planned', status: TONE[st], at: allDay ? `${day}T00:00:00Z` : String(r.start), date: day, allDay, title: r.title || 'Untitled',
        type: s.type, typeTitle: null, documentId: r._id, releaseId: null, releases: [], lang: null, sites: [], authors: [], field: field?.id ?? null,
        can: { reschedule: move.ok, reason: move.reason }, labels: { status: WORD[st], kind: field?.label ?? 'Date', short: WORD[st] },
      })
    }
    return out
  }, [rows, tz, kind, field?.id, field?.label, move.ok, move.reason, s.type])
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEntry[]>()
    for (const e of [...entries].sort((a, c) => a.at.localeCompare(c.at))) { const l = m.get(e.date); if (l) l.push(e); else m.set(e.date, [e]) }
    return m
  }, [entries])

  const [moveEntry, setMoveEntry] = useState<CalendarEntry | null>(null)
  const [dragging, setDragging] = useState<CalendarEntry | null>(null)
  const [moving, setMoving] = useState<Set<string>>(new Set())
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }))

  /** Put an entry on another day ("YYYY-MM-DD") or at a local day and time ("YYYY-MM-DDTHH:mm", the Move dialog). */
  const moveTo = async (e: CalendarEntry, to: string): Promise<boolean> => {
    if (!field || !move.ok) return false
    const row = rows.find((r) => r._id === e.id)
    const [day, time] = to.split('T')
    if (day === e.date && (!time || e.allDay || dateIn(e.at, tz) === day && utcToZoned(e.at, tz).time === time)) return true
    // A new time from the Move dialog is set as picked (HH:mm); otherwise the stored value moves by days and keeps its time.
    const value = kind === 'date' ? day : time && time !== utcToZoned(e.at, tz).time ? zonedToUtc(day, time, tz) : valueOnDay(row?.start, day, kind, tz)
    if (!value) return false
    setMoving((m) => new Set(m).add(e.id))
    try {
      await patch(e.id, { [field.id]: value })
      toast.success('Date changed', { description: `${e.title} → ${dayLabel(day)}` })
      return true
    } catch (err) { toastError(err); return false } finally { setMoving((m) => { const n = new Set(m); n.delete(e.id); return n }) }
  }
  const onDragStart = (ev: DragStartEvent) => setDragging((ev.active.data.current as { entry: CalendarEntry }).entry)
  const onDragEnd = (ev: DragEndEvent) => {
    setDragging(null)
    const e = (ev.active.data.current as { entry: CalendarEntry } | undefined)?.entry
    const day = typeof ev.over?.id === 'string' && ev.over.id.startsWith('day:') ? ev.over.id.slice(4) : null
    if (e && day && day !== e.date) void moveTo(e, day)
  }
  /** "+" on a day: a new document on that day (its other values follow the view's filters), opened at once. */
  const onPlan = async (day: string) => {
    if (!field || !canCreate) return
    const value = valueOnDay(null, day, kind, tz)
    try { const id = await s.createPage('', undefined, { [field.id]: value }); navigate(hrefFor(id)) } catch { /* createPage shows the error */ }
  }

  const layout: LayoutProps = {
    days, focus: nav.date, today, byDay, empty: new Set(), timezone: tz, showEmpty: false, canPlan: canCreate, compact, stacked: width > 0 && width < 1024, moving,
    hrefFor: (e) => hrefFor(e.documentId ?? e.id), onPlan, onMoveDialog: setMoveEntry,
  }
  const legend = (['draft', 'changed', 'published'] as const).filter((st) => rows.some((r) => (r.status ?? 'published') === st)).map((st) => ({ label: WORD[st], swatch: STATUS_TONE[TONE[st]].swatch }))
  const loading = rowsQ.isLoading
  const step = (dir: 1 | -1) => setNav({ date: stepDate(mode, nav.date, dir) })

  return (
    <div ref={ref} className="min-h-0 flex-1 overflow-y-auto" data-testid="view-calendar" data-mode={mode} data-compact={compact || undefined}>
      <LayoutBar>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label={mode === 'week' ? 'Previous week' : 'Previous month'} onClick={() => step(-1)} data-testid="view-calendar-prev"><ChevronLeft /></Button>
          <Button variant="outline" size="sm" onClick={() => setNav({ date: today })} disabled={nav.date === today}>Today</Button>
          <Button variant="outline" size="icon-sm" aria-label={mode === 'week' ? 'Next week' : 'Next month'} onClick={() => step(1)} data-testid="view-calendar-next"><ChevronRight /></Button>
        </div>
        <h3 className="min-w-0 truncate text-sm font-semibold" aria-live="polite" data-testid="view-calendar-range">{rangeLabel(mode, nav.date)}</h3>
        <ZoneNote tz={tz} />
        {rowsQ.isFetching && !loading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />}
        <div className="ml-auto flex items-center gap-2">
          <Legend items={legend} />
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={mode} onValueChange={(v) => { if (v === 'month' || v === 'week') setNav({ mode: v }) }} aria-label="Calendar layout" data-testid="view-calendar-mode">
            <ToggleGroupItem value="month" className="px-3">Month</ToggleGroupItem>
            <ToggleGroupItem value="week" className="px-3">Week</ToggleGroupItem>
          </ToggleGroup>
        </div>
      </LayoutBar>
      <LayoutNotes missing={first?.missing} what={field?.label.toLowerCase() ?? 'date'} truncated={!!first?.next} loaded={rows.length} />
      <div className={cn('px-3 pb-4 sm:px-4', rowsQ.isPlaceholderData && 'opacity-60 transition-opacity')} aria-busy={rowsQ.isFetching}>
        {loading ? <CalendarSkeleton compact={compact} /> : (
          <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
            {mode === 'week' ? <WeekView {...layout} /> : <MonthView {...layout} />}
            <DragOverlay dropAnimation={null}>{dragging && <div className="w-48"><EntryChip e={dragging} overlay {...layout} /></div>}</DragOverlay>
          </DndContext>
        )}
        {!loading && entries.length === 0 && (
          <p className="mt-3 flex items-center justify-center gap-2 text-sm text-muted-foreground" data-testid="view-calendar-empty">
            <CalendarDays className="size-4" aria-hidden />Nothing {mode === 'week' ? 'this week' : 'this month'}.{canCreate ? ' Use + on a day to add a document.' : ''}
          </p>
        )}
      </div>
      <MoveDialog entry={moveEntry} timezone={tz} onOpenChange={(o) => { if (!o) setMoveEntry(null) }} onMove={moveTo} />
    </div>
  )
}

function CalendarSkeleton({ compact }: { compact: boolean }) {
  return (
    <div className="overflow-hidden rounded-xl border" aria-busy="true" data-testid="view-calendar-loading">
      <Skeleton className="h-8 rounded-none" />
      <div className="grid grid-cols-7">{Array.from({ length: 35 }, (_, i) => <div key={i} className={cn('border-r border-b p-1.5', compact ? 'h-12' : 'h-28')}><Skeleton className="size-5 rounded-full" /></div>)}</div>
    </div>
  )
}
