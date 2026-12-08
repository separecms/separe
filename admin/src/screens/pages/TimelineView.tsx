// TES-522: the timeline layout of a view: one row per document, a bar from the view's start field (`date`) to its end
// field (`endDate`; without one, or without a value, a one-day bar), on a scale of days zoomed by week, month or
// quarter. Dragging a bar moves both dates, dragging its ends changes one; the arrow keys do the same on a focused bar
// (Shift: the end), saved a moment after the last key. Each change is one draft edit of the document. Touch screens
// scroll the timeline and open documents; they do not drag. The scale scrolls inside its own box, so a phone has no
// horizontal page scroll.
import { useEffect, useMemo, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { Link, useNavigate } from 'react-router'
import { CommentCount } from '@/components/comments/CommentCount' // TES-538
import { ChevronLeft, ChevronRight, GanttChart, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { toastError } from '@/lib/toast'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { STATUS_TONE } from '@/lib/calendar'
import type { ViewRow } from '@/lib/types'
import { DAY_PX, TIMELINE_ZOOMS, dayOfValue, daysFrom, plusDays, shiftValue, stepTimeline, timelineLabel, valueOnDay, type TimelineZoom } from './layoutNav'
import { LayoutBar, LayoutNotes, ZoneNote, canMove, dateKind, layoutField, usePatchRow, useWidth, type LayoutViewProps } from './layoutParts'
import { DATE_LOCALE } from '@/lib/time'

type Edit = 'move' | 'start' | 'end'
interface Bar { row: ViewRow; start: string; end: string; hasEnd: boolean }
const ROW_H = 36
const TONE: Record<NonNullable<ViewRow['status']>, string> = { draft: STATUS_TONE.planned.chip, changed: STATUS_TONE.scheduled.chip, published: STATUS_TONE.published.chip }
const short = (d: string, o: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString(DATE_LOCALE, { timeZone: 'UTC', ...o })

export function TimelineView({ s, b, hrefFor, label }: LayoutViewProps) {
  const navigate = useNavigate()
  const [ref, width] = useWidth<HTMLDivElement>()
  const compact = width > 0 && width < 640
  const { nav, setNav, tz, today, rows, first, rowsQ, range } = b
  const startF = layoutField(s, s.draft?.date)
  const endF = layoutField(s, s.draft?.endDate)
  const kinds = { start: dateKind(startF), end: dateKind(endF) }
  const canStart = canMove(s, startF)
  const canEnd = endF ? canMove(s, endF) : { ok: false, reason: 'The view has no end field' }

  const patch = usePatchRow(s.type)
  const zoom = nav.zoom
  const dayPx = DAY_PX[zoom]
  const from = range?.from ?? today
  const to = range?.to ?? today
  const total = daysFrom(from, to) + 1
  const labelW = compact ? 132 : 224
  const gridW = total * dayPx

  const bars = useMemo<Bar[]>(() => rows.map((r) => {
    const start = dayOfValue(r.start, tz)
    if (!start) return null
    const e = dayOfValue(r.end, tz)
    return { row: r, start, end: e && e >= start ? e : start, hasEnd: !!e }
  }).filter((x): x is Bar => !!x).sort((a, c) => a.start.localeCompare(c.start) || String(a.row.start).localeCompare(String(c.row.start))), [rows, tz])

  // A change being dragged or typed: the bar shows it until it is saved.
  const [pending, setPending] = useState<{ id: string; edit: Edit; days: number } | null>(null)
  const [saving, setSaving] = useState<Set<string>>(new Set())
  const drag = useRef<{ id: string; edit: Edit; x: number; moved: boolean } | null>(null)
  const keyTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  /** A drag just ended: the click it ends with does not open the document. */
  const dragged = useRef(false)

  /** What an edit may do to a bar (move: both dates; start or end: one), and why not. */
  const allowed = (bar: Bar, edit: Edit): boolean => {
    if (edit === 'start') return canStart.ok
    if (edit === 'end') return canEnd.ok
    return canStart.ok && (!bar.hasEnd || canEnd.ok)
  }
  const shifted = (bar: Bar, p: { edit: Edit; days: number } | null) => {
    if (!p) return { start: bar.start, end: bar.end }
    if (p.edit === 'move') return { start: plusDays(bar.start, p.days), end: plusDays(bar.end, p.days) }
    if (p.edit === 'start') { const st = plusDays(bar.start, p.days); return { start: st > bar.end ? bar.end : st, end: bar.end } }
    const en = plusDays(bar.end, p.days)
    return { start: bar.start, end: en < bar.start ? bar.start : en }
  }
  // The bar keeps its new place (pending) until the change is saved and the rows are read again, so it does not jump back.
  const commit = async (bar: Bar, p: { edit: Edit; days: number }) => {
    if (!p.days || !startF) { setPending(null); return }
    const next = shifted(bar, p)
    const set: Record<string, unknown> = {}
    if (p.edit !== 'end' && next.start !== bar.start) set[startF.id] = shiftValue(bar.row.start, daysFrom(bar.start, next.start), kinds.start, tz)
    // Moving a bar without an end leaves the end empty (still a one-day bar); dragging its end sets one.
    if (endF && (p.edit === 'end' || (p.edit === 'move' && bar.hasEnd)) && (next.end !== bar.end || !bar.hasEnd)) {
      set[endF.id] = bar.hasEnd ? shiftValue(bar.row.end, daysFrom(bar.end, next.end), kinds.end, tz) : valueOnDay(null, next.end, kinds.end, tz)
    }
    if (!Object.keys(set).length || Object.values(set).some((v) => v === null)) { setPending(null); return }
    setSaving((x) => new Set(x).add(bar.row._id))
    try {
      await patch(bar.row._id, set)
      toast.success('Dates changed', { description: `${bar.row.title || 'Untitled'}: ${short(next.start, { month: 'short', day: 'numeric' })}${next.end !== next.start ? ` – ${short(next.end, { month: 'short', day: 'numeric' })}` : ''}` })
    } catch (e) { toastError(e) } finally { setPending((cur) => (cur?.id === bar.row._id ? null : cur)); setSaving((x) => { const n = new Set(x); n.delete(bar.row._id); return n }) }
  }

  /** Whether a bar runs on before or after the days shown. */
  const clipped = (bar: Bar) => ({ left: daysFrom(from, bar.start) < 0, right: daysFrom(from, bar.end) >= total })

  // ---------------------------------------------------------------- pointer: drag the bar or one of its ends
  const onPointerDown = (e: PointerEvent<HTMLElement>, bar: Bar) => {
    if (e.pointerType === 'touch' || e.button !== 0 || saving.has(bar.row._id)) return
    const rect = e.currentTarget.getBoundingClientRect()
    const edge = Math.min(8, rect.width / 4)
    // An end cut off by the range (the bar goes on outside it) is not that date's handle: dragging there moves the bar.
    const { left, right } = clipped(bar)
    const edit: Edit = !left && e.clientX - rect.left < edge ? 'start' : !right && rect.right - e.clientX < edge ? 'end' : 'move'
    const use: Edit = allowed(bar, edit) ? edit : 'move'
    if (!allowed(bar, use)) return
    drag.current = { id: bar.row._id, edit: use, x: e.clientX, moved: false }
    e.currentTarget.setPointerCapture(e.pointerId)
  }
  const onPointerMove = (e: PointerEvent<HTMLElement>) => {
    const d = drag.current
    if (!d) return
    const dx = e.clientX - d.x
    if (Math.abs(dx) > 4) d.moved = true
    if (d.moved) setPending({ id: d.id, edit: d.edit, days: Math.round(dx / dayPx) })
  }
  const onPointerUp = (e: PointerEvent<HTMLElement>, bar: Bar) => {
    const d = drag.current
    drag.current = null
    if (!d) return
    e.currentTarget.releasePointerCapture?.(e.pointerId)
    if (!d.moved) return // a click: onClick opens the document
    dragged.current = true
    setTimeout(() => { dragged.current = false }, 0) // the click a drag ends with comes first; without one, nothing waits
    void commit(bar, { edit: d.edit, days: Math.round((e.clientX - d.x) / dayPx) })
  }
  const onClick = (bar: Bar) => {
    // A drag ends with a click on the bar: it must not open the document.
    if (dragged.current || keyTimer.current) { dragged.current = false; return }
    navigate(hrefFor(bar.row._id))
  }

  // ---------------------------------------------------------------- keyboard: arrows move, Shift+arrows change the end
  const onKeyDown = (e: KeyboardEvent<HTMLElement>, bar: Bar) => {
    if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
    if (saving.has(bar.row._id)) { e.preventDefault(); return } // the last change is still being saved
    const edit: Edit = e.shiftKey ? 'end' : 'move'
    if (!allowed(bar, edit)) return
    e.preventDefault()
    const by = e.key === 'ArrowLeft' ? -1 : 1
    const cur = pending?.id === bar.row._id && pending.edit === edit ? pending.days : 0
    const next = { id: bar.row._id, edit, days: cur + by }
    setPending(next)
    if (keyTimer.current) clearTimeout(keyTimer.current)
    keyTimer.current = setTimeout(() => { keyTimer.current = null; void commit(bar, next) }, 700)
  }
  useEffect(() => () => { if (keyTimer.current) clearTimeout(keyTimer.current) }, [])

  // ---------------------------------------------------------------- the scale
  const scroller = useRef<HTMLDivElement>(null)
  // How far the scale is scrolled: a bar that starts out of view keeps its title in view.
  const [scrollX, setScrollX] = useState(0)
  const frame = useRef(0)
  const onScroll = () => { cancelAnimationFrame(frame.current); frame.current = requestAnimationFrame(() => setScrollX(scroller.current?.scrollLeft ?? 0)) }
  useEffect(() => {
    const el = scroller.current
    if (!el) return
    const at = daysFrom(from, today)
    el.scrollLeft = at >= 0 && at < total ? Math.max(0, at * dayPx - 2 * dayPx) : 0
  }, [from, dayPx, rowsQ.isLoading]) // eslint-disable-line react-hooks/exhaustive-deps
  const ticks = useMemo(() => {
    const out: { day: string; label: string; x: number; month?: string }[] = []
    for (let i = 0; i < total; i++) {
      const day = plusDays(from, i)
      const monday = new Date(`${day}T00:00:00Z`).getUTCDay() === 1
      const month = day.endsWith('-01') || i === 0 ? short(day, { month: 'short', year: zoom === 'week' ? undefined : 'numeric' }) : undefined
      if (zoom === 'quarter' && !monday && !month) continue
      out.push({ day, x: i * dayPx, label: zoom === 'quarter' ? (monday ? day.slice(8).replace(/^0/, '') : '') : zoom === 'week' ? short(day, { weekday: 'short', day: 'numeric' }) : day.slice(8).replace(/^0/, ''), month })
    }
    return out
  }, [from, total, dayPx, zoom])
  const todayX = daysFrom(from, today)
  const grid = zoom === 'quarter' ? 7 * dayPx : dayPx
  const loading = rowsQ.isLoading
  const hint = canStart.ok ? `Drag a bar to move it${canEnd.ok ? ', or its ends to change the dates' : ''}. With the keyboard: arrow keys move a bar by a day${canEnd.ok ? ', Shift and arrow keys change its end' : ''}.` : canStart.reason

  return (
    <div ref={ref} className="flex min-h-0 flex-1 flex-col" data-testid="view-timeline" data-zoom={zoom}>
      <LayoutBar>
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label="Earlier" onClick={() => setNav({ date: stepTimeline(zoom, nav.date, -1) })} data-testid="view-timeline-prev"><ChevronLeft /></Button>
          <Button variant="outline" size="sm" onClick={() => setNav({ date: today })} disabled={nav.date === today}>Today</Button>
          <Button variant="outline" size="icon-sm" aria-label="Later" onClick={() => setNav({ date: stepTimeline(zoom, nav.date, 1) })} data-testid="view-timeline-next"><ChevronRight /></Button>
        </div>
        <h3 className="min-w-0 truncate text-sm font-semibold" aria-live="polite" data-testid="view-timeline-range">{timelineLabel(zoom, nav.date)}</h3>
        <ZoneNote tz={tz} />
        {rowsQ.isFetching && !loading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />}
        <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={zoom} onValueChange={(v) => { if (v) setNav({ zoom: v as TimelineZoom }) }} aria-label="Zoom" className="ml-auto" data-testid="view-timeline-zoom">
          {TIMELINE_ZOOMS.map((z) => <ToggleGroupItem key={z.id} value={z.id} className="px-3" data-testid={`view-timeline-zoom-${z.id}`}>{z.label}</ToggleGroupItem>)}
        </ToggleGroup>
      </LayoutBar>
      <LayoutNotes missing={first?.missing} what={startF?.label.toLowerCase() ?? 'start date'} truncated={!!first?.next} loaded={rows.length} />
      <p id="view-timeline-hint" className="sr-only">{hint}</p>
      {loading ? <TimelineSkeleton /> : (
        <div ref={scroller} onScroll={onScroll} className={cn('relative mx-3 mb-3 min-h-0 flex-1 overflow-auto rounded-lg border sm:mx-4', rowsQ.isPlaceholderData && 'opacity-60 transition-opacity')} data-testid="view-timeline-scroll">
          <div className="relative" style={{ width: labelW + gridW, minHeight: '100%' }} role="grid" aria-label={label} aria-rowcount={bars.length + 1}>
            {/* The scale: months over days (weeks when zoomed out). */}
            <div className="sticky top-0 z-20 flex border-b bg-background" role="row">
              <div className="sticky left-0 z-10 flex shrink-0 items-end border-r bg-background px-2 pb-1 text-xs font-medium text-muted-foreground" style={{ width: labelW }} role="columnheader">{startF?.label ?? 'Start'}{endF ? ` → ${endF.label}` : ''}</div>
              <div className="relative h-11 shrink-0" style={{ width: gridW }} aria-hidden>
                {ticks.map((t) => (
                  <div key={t.day} className="absolute top-0 h-full" style={{ left: t.x }}>
                    {t.month && <span className="absolute top-1 left-1 text-xs font-medium whitespace-nowrap text-foreground">{t.month}</span>}
                    {t.label && <span className={cn('absolute bottom-1 left-0 text-center text-[11px] whitespace-nowrap tabular-nums', t.day === today ? 'font-semibold text-primary' : 'text-muted-foreground')} style={{ width: zoom === 'quarter' ? 7 * dayPx : dayPx }}>{t.label}</span>}
                  </div>
                ))}
              </div>
            </div>
            {/* Today, across every row. */}
            {todayX >= 0 && todayX < total && <div className="pointer-events-none absolute top-0 bottom-0 z-[5] w-px bg-primary/60" style={{ left: labelW + todayX * dayPx + dayPx / 2 }} aria-hidden data-testid="view-timeline-today" />}
            {bars.map((bar, i) => {
              const p = pending?.id === bar.row._id ? pending : null
              const at = shifted(bar, p)
              const off = daysFrom(from, at.start)
              const len = daysFrom(at.start, at.end) + 1
              const left = Math.max(0, off)
              const right = Math.min(total, off + len)
              const shown = right > left
              const title = bar.row.title || 'Untitled'
              const when = `${short(at.start, { month: 'short', day: 'numeric', year: 'numeric' })}${at.end !== at.start ? ` to ${short(at.end, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}`
              const movable = allowed(bar, 'move')
              return (
                <div key={bar.row._id} className="flex border-b last:border-b-0" style={{ height: ROW_H }} role="row" aria-rowindex={i + 2} data-testid="view-timeline-row" data-id={bar.row._id}>
                  <div className="sticky left-0 z-10 flex shrink-0 items-center border-r bg-background px-2" style={{ width: labelW }} role="rowheader">
                    <Link to={hrefFor(bar.row._id)} className="min-w-0 flex-1 truncate rounded text-sm outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring/50" tabIndex={-1}>{title}</Link>
                    <CommentCount id={bar.row._id} className="ml-1" />{/* TES-538 */}
                  </div>
                  <div className="relative shrink-0" style={{ width: gridW, backgroundImage: `repeating-linear-gradient(to right, transparent 0, transparent ${grid - 1}px, var(--color-border) ${grid - 1}px, var(--color-border) ${grid}px)`, backgroundSize: `${grid}px 100%`, backgroundPosition: `${zoom === 'quarter' ? ((7 - ((new Date(`${from}T00:00:00Z`).getUTCDay() + 6) % 7)) % 7) * dayPx : 0}px 0` }} role="gridcell">
                    {shown && (
                      <button type="button" aria-label={`${title}, ${when}${movable ? '' : `. ${canStart.reason ?? ''}`}`} aria-describedby="view-timeline-hint"
                        data-testid="view-timeline-bar" data-start={at.start} data-end={at.end} data-movable={movable || undefined}
                        onPointerDown={(e) => onPointerDown(e, bar)} onPointerMove={onPointerMove} onPointerUp={(e) => onPointerUp(e, bar)} onPointerCancel={() => { drag.current = null; setPending(null) }}
                        onClick={() => onClick(bar)} onKeyDown={(e) => onKeyDown(e, bar)} onBlur={() => { if (p && keyTimer.current) { clearTimeout(keyTimer.current); keyTimer.current = null; void commit(bar, p) } }}
                        className={cn('group/bar absolute top-1.5 flex h-6 items-center overflow-hidden rounded-md border px-2 text-xs font-medium whitespace-nowrap shadow-xs outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60',
                          TONE[bar.row.status ?? 'published'], movable && 'cursor-grab active:cursor-grabbing', off < 0 && 'rounded-l-none border-l-0', off + len > total && 'rounded-r-none border-r-0', (p || saving.has(bar.row._id)) && 'ring-2 ring-primary/40', saving.has(bar.row._id) && 'opacity-60')}
                        style={{ left: left * dayPx + 1, width: Math.max(dayPx - 2, (right - left) * dayPx - 2) }}>
                        {canStart.ok && off >= 0 && <span className="absolute inset-y-0 left-0 w-1.5 cursor-ew-resize" aria-hidden />}
                        {canEnd.ok && off + len <= total && <span className="absolute inset-y-0 right-0 w-1.5 cursor-ew-resize" aria-hidden />}
                        <span className="truncate" style={{ paddingLeft: Math.max(0, Math.min(scrollX - left * dayPx, (right - left) * dayPx - 96)) }}>{(right - left) * dayPx > 48 ? title : ''}</span>
                      </button>
                    )}
                    {!shown && <span className="absolute top-2 text-xs text-muted-foreground" style={{ left: off < 0 ? 4 : undefined, right: off >= total ? 4 : undefined }}>{off < 0 ? '← earlier' : 'later →'}</span>}
                  </div>
                </div>
              )
            })}
            {bars.length === 0 && (
              <div className="sticky left-0 flex flex-col items-center gap-2 px-4 py-10 text-center text-sm text-muted-foreground" style={{ width: Math.min(width || 600, labelW + gridW) }} data-testid="view-timeline-empty">
                <GanttChart className="size-5" aria-hidden />Nothing in this range. Move earlier or later, or zoom out.
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  )
}

function TimelineSkeleton() {
  return (
    <div className="mx-3 mb-3 space-y-2 rounded-lg border p-2 sm:mx-4" aria-busy="true" data-testid="view-timeline-loading">
      <Skeleton className="h-8" />
      {Array.from({ length: 6 }, (_, i) => <div key={i} className="flex items-center gap-3"><Skeleton className="h-4 w-32" /><Skeleton className="h-5" style={{ marginLeft: `${(i * 37) % 160}px`, width: `${80 + ((i * 53) % 120)}px` }} /></div>)}
    </div>
  )
}
