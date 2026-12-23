// TES-501: the calendar's three layouts. Month: a grid of weeks, each day a drop target with its entries (phones: a
// compact grid with the chosen day's entries under it). Week: seven day columns (phones: seven rows). List: the days
// with entries in order, and the empty days when asked. An entry opens a small card with what it is and its actions:
// Open, and Move to… (the keyboard path next to dragging).
import { ActionError, EmptyState } from '@/components/app/common'
import { useMemo, useState, type ReactNode } from 'react'
import { Link } from 'react-router'
import { useDraggable, useDroppable } from '@dnd-kit/core'
import { AlertCircle, ArrowRightLeft, ArrowUpRight, CalendarClock, CalendarDays, CalendarOff, ChevronUp, CircleCheck, ExternalLink, FilePen, Files, Hourglass, Layers2, Lock, MessageSquare, MoreHorizontal, Plus } from 'lucide-react'
import {
  KIND_LABEL, KIND_SHORT, STATUS_LABEL, STATUS_TONE, dayLabel, shortDay, timeIn, weekdayName,
  type CalendarEntry, type CalendarKind,
} from '@/lib/calendar'
import { dayIn } from '@/lib/time'
import { cn } from '@/lib/utils'
import { useQuery } from '@tanstack/react-query'
import { useProject } from '@/lib/project'
import { releaseKeys, releasesApi, useReleases } from '@/lib/releases'
import { tasksTo } from '@/lib/inbox' // TES-981
import { useCommentCountOf } from '@/lib/comments'
import { PeekButton, peekAttrs } from '@/components/app/PeekHost' // TES-788
import type { PeekTarget } from '@/lib/peek'
import { CommentCount } from '@/components/comments/CommentCount' // TES-538: the open threads, inside a view's CommentCountsProvider only
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@/components/ui/dropdown-menu'

export const KIND_ICON: Record<CalendarKind, typeof CalendarClock> = { publish: CalendarClock, unpublish: CalendarOff, release: Layers2, planned: FilePen, published: CircleCheck, embargo: Hourglass }
const MAX_IN_CELL = 3
export const dropId = (date: string) => `day:${date}`

export interface LayoutProps {
  days: string[]
  /** The day the range is built around (month view dims the days of other months). */
  focus: string
  today: string
  byDay: Map<string, CalendarEntry[]>
  empty: Set<string>
  timezone: string
  showEmpty: boolean
  canPlan: boolean
  compact: boolean
  /** TES-522: week days stacked in rows whatever the screen width (a calendar view in a narrow pane). */
  stacked?: boolean
  /** Entries being moved: shown dimmed until the calendar is read again. */
  moving: Set<string>
  hrefFor: (e: CalendarEntry) => string
  onPlan: (date: string) => void
  onMoveDialog: (e: CalendarEntry) => void
}
type EntryProps = Pick<LayoutProps, 'timezone' | 'hrefFor' | 'onMoveDialog' | 'moving'>

const when = (e: CalendarEntry, tz: string) => (e.allDay ? 'All day' : timeIn(e.at, tz))
/** TES-788: the document an entry stands for, to peek at (Space on its chip or row); releases have none. */
const peekOf = (e: CalendarEntry, hrefFor: (e: CalendarEntry) => string): PeekTarget | null =>
  e.kind !== 'release' && e.type && e.documentId ? { id: e.documentId, type: e.type, title: e.title, href: hrefFor(e) } : null

/** "Today", "Yesterday", "In 3 days": how far a calendar day is from today in the calendar's time zone. */
function relativeDay(date: string, tz: string): string {
  const today = dayIn(tz)
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / 86_400_000)
  const text = new Intl.RelativeTimeFormat('en', { numeric: 'auto' }).format(days, 'day')
  return text.charAt(0).toUpperCase() + text.slice(1)
}

/**
 * TES-748: the titles of the open releases a document entry belongs to. One request for the whole calendar (the
 * releases list, shared by every entry), made only when an entry is in a release.
 */
function useReleaseTitles(ids: string[]): { id: string; title: string }[] {
  const p = useProject()
  const q = useReleases(p.pid, p.ds, ids.length > 0)
  return useMemo(() => ids.map((id) => ({ id, title: q.data?.find((r) => r.id === id)?.title ?? '' })).filter((r) => r.title), [ids, q.data])
}

/** TES-748: a release's first documents, by title with a link (read when its card opens). */
const RELEASE_DOCS_SHOWN = 5
function ReleaseDocuments({ releaseId, count }: { releaseId: string; count: number }) {
  const p = useProject()
  const q = useQuery({ queryKey: releaseKeys.one(p.pid, p.ds, releaseId), queryFn: () => releasesApi(p.pid, p.ds).get(releaseId), enabled: count > 0, staleTime: 10_000 })
  if (!count) return null
  if (q.isLoading) return <p className="text-xs text-muted-foreground" aria-busy="true">Loading its documents…</p>
  const docs = q.data?.documents ?? []
  if (!docs.length) return null
  return (
    <ul className="space-y-1 pl-5.5 text-xs" aria-label="Documents in the release" data-testid="calendar-release-documents">
      {docs.slice(0, RELEASE_DOCS_SHOWN).map((d) => (
        <li key={d.id} className="truncate"><Link className="underline-offset-2 hover:underline" to={p.to('content', d.type, d.id)}>{d.title || 'Untitled'}</Link></li>
      ))}
      {docs.length > RELEASE_DOCS_SHOWN && <li className="text-muted-foreground">and {docs.length - RELEASE_DOCS_SHOWN} more</li>}
    </ul>
  )
}

/** One fact of the card: an icon, what it is, its value. */
function Fact({ icon: Icon, label, children }: { icon: typeof CalendarClock; label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-2 text-xs">
      <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="ml-auto min-w-0 truncate text-right font-medium">{children}</dd>
    </div>
  )
}

/** What an entry is, and what can be done with it. */
function EntryCard({ e, timezone, hrefFor, onMoveDialog, onAction }: { e: CalendarEntry; onAction?: () => void } & Pick<EntryProps, 'timezone' | 'hrefFor' | 'onMoveDialog'>) {
  const Icon = e.status === 'failed' || e.status === 'waiting' ? AlertCircle : KIND_ICON[e.kind]
  const s = STATUS_TONE[e.status]
  const status = e.labels?.status ?? STATUS_LABEL[e.status]
  const kind = e.labels?.kind ?? KIND_LABEL[e.kind]
  const what = [e.kind === 'release' ? 'Release' : e.typeTitle, e.lang].filter(Boolean).join(' · ')
  const threads = useCommentCountOf(e.documentId ?? e.id)?.open ?? 0
  const proj = useProject()
  const inReleases = useReleaseTitles(e.kind === 'release' ? [] : e.releases)
  const facts = (e.kind === 'release' && e.documentCount !== undefined) || (e.kind !== 'release' && e.releases.length > 0) || threads > 0
  return (
    <div className="text-sm" data-testid="calendar-entry-card">
      <span className={cn('block h-1', s.bar)} aria-hidden />
      <div className="space-y-3 p-4">
        <div className="flex items-start gap-3">
          <span className={cn('flex size-9 shrink-0 items-center justify-center rounded-lg border', s.chip)}><Icon className="size-4" aria-hidden /></span>
          <div className="min-w-0 flex-1">
            {what && <div className="truncate text-xs text-muted-foreground">{what}</div>}
            <div className="line-clamp-3 leading-snug font-semibold break-words">{e.title}</div>
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <Badge variant="outline" className={cn('gap-1.5 font-medium', s.chip)}><span className={cn('size-1.5 rounded-full', s.swatch)} />{status}</Badge>
          {kind !== status && kind !== what && <span className="text-xs text-muted-foreground">{kind}</span>}
        </div>
        <div className="flex items-center gap-3 rounded-lg border bg-muted/40 px-3 py-2">
          <CalendarDays className="size-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="min-w-0 flex-1">
            <div className="truncate font-medium" title={dayLabel(e.date)}>{shortDay(e.date)}, {e.date.slice(0, 4)}</div>
            <div className="truncate text-xs text-muted-foreground">{relativeDay(e.date, timezone)} · {timezone}</div>
          </div>
          <div className="shrink-0 text-right font-medium tabular-nums">{e.allDay ? 'All day' : timeIn(e.at, timezone)}</div>
        </div>
        {facts && (
          <dl className="space-y-1.5">
            {e.kind === 'release' && e.documentCount !== undefined && <Fact icon={Files} label="Documents">{e.documentCount}</Fact>}
            {e.kind === 'release' && e.releaseId && <ReleaseDocuments releaseId={e.releaseId} count={e.documentCount ?? 0} />}
            {e.kind !== 'release' && e.releases.length > 0 && <Fact icon={Layers2} label={e.releases.length === 1 ? 'In release' : 'In releases'}>
              {inReleases.length ? inReleases.map((r, i) => <span key={r.id}>{i > 0 && ', '}<Link className="underline-offset-2 hover:underline" to={proj.to('releases', r.id)}>{r.title}</Link></span>)
                : e.releases.length === 1 ? '1 open release' : `${e.releases.length} open releases`}
            </Fact>}
            {threads > 0 && <Fact icon={MessageSquare} label="Comments">{threads === 1 ? '1 open thread' : `${threads} open threads`}</Fact>}
          </dl>
        )}
        {e.waiting && <p className="text-xs" data-testid="calendar-entry-waiting">{e.waiting.message}, so nothing happened at this time. <Link className="font-medium underline underline-offset-2" to={tasksTo(proj.to, 'schedules')}>Decide in the Inbox</Link></p>}
        {e.error && <ActionError error={e.error} className="text-xs" />}
        {!e.can.reschedule && e.can.reason && <p className="flex items-start gap-2 text-xs text-muted-foreground"><Lock className="mt-px size-3.5 shrink-0" aria-hidden />{e.can.reason}</p>}
      </div>
      <div className="flex gap-2 border-t bg-muted/30 p-3">
        <Button size="sm" className="flex-1" asChild><Link to={hrefFor(e)} data-testid="calendar-entry-open"><ArrowUpRight />{e.kind === 'release' ? 'Open release' : 'Open document'}</Link></Button>
        {e.can.reschedule && <Button size="sm" variant="outline" className="flex-1" onClick={() => { onAction?.(); onMoveDialog(e) }} data-testid="calendar-entry-move"><ArrowRightLeft />Move to…</Button>}
      </div>
    </div>
  )
}

/** One entry as a chip: click (or Enter) for its card, drag to another day when it can move. */
export function EntryChip({ e, draggable = true, wide, overlay, ...p }: { e: CalendarEntry; draggable?: boolean; wide?: boolean; overlay?: boolean } & EntryProps) {
  const [open, setOpen] = useState(false)
  const can = draggable && e.can.reschedule && !overlay
  const drag = useDraggable({ id: e.id, data: { entry: e }, disabled: !can })
  const tone = STATUS_TONE[e.status]
  const Icon = KIND_ICON[e.kind]
  const doc = e.documentId ?? e.id
  const threads = useCommentCountOf(doc)?.open ?? 0
  const inRelease = useReleaseTitles(e.kind === 'release' ? [] : e.releases).map((r) => r.title).join(', ')
  const peek = overlay ? null : peekOf(e, p.hrefFor)
  const chip = (
    <button type="button" ref={overlay ? undefined : drag.setNodeRef} {...(can ? drag.listeners : {})} {...(peek ? { ...peekAttrs(peek), 'data-peek-key': '' } : {})}
      aria-label={`${e.labels?.short ?? KIND_SHORT[e.kind]}: ${e.title}, ${shortDay(e.date)}${e.allDay ? '' : `, ${timeIn(e.at, p.timezone)}`}${inRelease ? `, in ${inRelease}` : ''}${e.status === 'waiting' ? ', waits for a person' : ''}${e.can.reschedule ? '' : ', cannot be moved'}${threads ? `, ${threads} open comment thread${threads === 1 ? '' : 's'}` : ''}`}
      title={inRelease ? `In ${inRelease}` : undefined}
      data-testid="calendar-entry" data-entry={e.id} data-kind={e.kind} data-status={e.status} data-movable={e.can.reschedule || undefined}
      className={cn('relative flex w-full min-w-0 items-center gap-1.5 overflow-hidden rounded-md border py-0.5 pr-1.5 pl-2.5 text-left text-xs leading-5 outline-none select-none focus-visible:ring-2 focus-visible:ring-ring/60',
        tone.chip, can && 'cursor-grab touch-none active:cursor-grabbing', e.status === 'published' && 'opacity-80', (drag.isDragging || p.moving.has(e.id)) && 'opacity-40', overlay && 'rotate-1 shadow-lg', wide && 'items-start py-1')}>
      <span className={cn('absolute inset-y-0 left-0 w-1', tone.bar)} aria-hidden />
      {wide ? (
        // Week columns and day lists: what and when on one line, the whole title under it.
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="flex items-center gap-1.5 opacity-70">
            {e.status === 'failed' || e.status === 'waiting' ? <AlertCircle className={cn('size-3 shrink-0', e.status === 'failed' && 'text-destructive')} aria-hidden /> : <Icon className="size-3 shrink-0" aria-hidden />}
            <span className="truncate tabular-nums">{e.allDay ? e.labels?.short ?? KIND_SHORT[e.kind] : `${timeIn(e.at, p.timezone)} · ${e.labels?.short ?? KIND_SHORT[e.kind]}`}{inRelease && ` · ${inRelease}`}</span>
          </span>
          <span className="font-medium break-words">{e.title}</span>
        </span>
      ) : (<>
        {e.status === 'failed' || e.status === 'waiting' ? <AlertCircle className={cn('size-3 shrink-0', e.status === 'failed' && 'text-destructive')} aria-hidden /> : <Icon className="size-3 shrink-0 opacity-70" aria-hidden />}
        {!e.allDay && <span className="shrink-0 tabular-nums opacity-70">{timeIn(e.at, p.timezone)}</span>}
        <span className="min-w-0 flex-1 truncate font-medium">{e.title}</span>
        {inRelease && <Layers2 className="size-3 shrink-0 opacity-70" aria-hidden data-testid="calendar-entry-in-release" />}
      </>)}
      <CommentCount id={doc} className="ml-auto text-current opacity-70" />
    </button>
  )
  if (overlay) return chip
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>{chip}</PopoverTrigger>
      <PopoverContent align="start" collisionPadding={8} className="w-80 max-w-[calc(100vw-1rem)] gap-0 overflow-hidden rounded-xl p-0 shadow-xl"><EntryCard e={e} timezone={p.timezone} hrefFor={p.hrefFor} onMoveDialog={p.onMoveDialog} onAction={() => setOpen(false)} /></PopoverContent>
    </Popover>
  )
}

function PlanButton({ date, onPlan, className }: { date: string; onPlan: (date: string) => void; className?: string }) {
  return (
    <Button variant="ghost" size="icon-xs" className={className} aria-label={`Plan a draft on ${dayLabel(date)}`} onClick={() => onPlan(date)} data-testid="calendar-plan-day"><Plus /></Button>
  )
}

function DayNumber({ date, today, dim }: { date: string; today: string; dim?: boolean }) {
  const n = Number(date.slice(8))
  return (
    <span className={cn('flex size-6 items-center justify-center rounded-full text-xs tabular-nums', date === today ? 'bg-primary font-semibold text-primary-foreground' : dim ? 'text-muted-foreground/60' : 'text-foreground')}
      aria-current={date === today ? 'date' : undefined}><span className="sr-only">{dayLabel(date)}</span><span aria-hidden>{n}</span></span>
  )
}

// ---------------------------------------------------------------- month
function MonthCell({ date, ...p }: { date: string } & LayoutProps) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId(date) })
  const day = p.byDay.get(date)
  // TES-748: what is still to come (scheduled, planned, a release) takes the cell's few places before what is published.
  const list = useMemo(() => (day ?? []).filter((e) => e.status !== 'published').concat((day ?? []).filter((e) => e.status === 'published')), [day])
  const other = date.slice(0, 7) !== p.focus.slice(0, 7)
  const gap = p.showEmpty && p.empty.has(date)
  const more = list.length - MAX_IN_CELL
  return (
    <div ref={setNodeRef} role="group" aria-label={`${dayLabel(date)}: ${list.length} entr${list.length === 1 ? 'y' : 'ies'}${gap ? ', nothing planned' : ''}`} data-testid="calendar-day" data-date={date} data-empty={gap || undefined} data-over={isOver || undefined}
      className={cn('group/day relative flex min-h-28 min-w-0 flex-col gap-1 border-r border-b p-1.5 transition-colors', other && 'bg-muted/30', isOver && 'bg-accent ring-2 ring-ring/40 ring-inset',
        gap && 'bg-[repeating-linear-gradient(135deg,transparent,transparent_6px,var(--color-border)_6px,var(--color-border)_7px)]')}>
      <div className="flex items-center justify-between">
        <DayNumber date={date} today={p.today} dim={other} />
        {p.canPlan && <PlanButton date={date} onPlan={p.onPlan} className="opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" />}
      </div>
      {list.slice(0, more === 1 ? MAX_IN_CELL + 1 : MAX_IN_CELL).map((e) => <EntryChip key={e.id} e={e} {...p} />)}
      {more > 1 && (
        <Popover>
          <PopoverTrigger asChild><button type="button" className="rounded px-1.5 text-left text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/60" data-testid="calendar-more">+{more} more</button></PopoverTrigger>
          {/* A busy day (a launch, an import) can hold a hundred entries: the list scrolls inside the screen. */}
          <PopoverContent align="start" collisionPadding={8} className="max-h-[min(32rem,var(--radix-popover-content-available-height))] w-72 gap-0 overflow-hidden p-0" data-testid="calendar-more-list">
            <div className="flex items-baseline justify-between gap-2 border-b px-3 py-2 text-sm font-medium">{dayLabel(date)}<span className="shrink-0 text-xs font-normal text-muted-foreground tabular-nums">{list.length} entries</span></div>
            <div className="min-h-0 flex-1 space-y-1.5 overflow-y-auto p-2">{list.map((e) => <EntryChip key={e.id} e={e} draggable={false} wide {...p} />)}</div>
          </PopoverContent>
        </Popover>
      )}
      {gap && !list.length && <span className="mt-auto w-fit rounded bg-background/80 px-1 text-[11px] text-muted-foreground">Nothing planned</span>}
    </div>
  )
}

function WeekdayHeader({ days, compact }: { days: string[]; compact: boolean }) {
  return (
    <div className="grid grid-cols-7 border-b bg-muted/40 text-xs font-medium text-muted-foreground">
      {days.slice(0, 7).map((d) => <div key={d} className="px-2 py-1.5 text-center sm:text-left"><span aria-hidden>{compact ? weekdayName(d).slice(0, 1) : weekdayName(d)}</span><span className="sr-only">{weekdayName(d, true)}</span></div>)}
    </div>
  )
}

/** Phones: a compact month. Each day shows how much it holds; the chosen day's entries are listed under the grid. */
function CompactMonth(p: LayoutProps) {
  const inMonth = (d: string) => d.slice(0, 7) === p.focus.slice(0, 7)
  const [selected, setSelected] = useState(() => (inMonth(p.today) ? p.today : p.focus))
  const day = p.days.includes(selected) ? selected : p.days.find(inMonth) ?? p.days[0]
  const list = p.byDay.get(day) ?? []
  return (
    <div className="space-y-3">
      <div role="group" aria-label="Month" className="overflow-hidden rounded-xl border" data-testid="calendar-month">
        <WeekdayHeader days={p.days} compact />
        <div className="grid grid-cols-7">
          {p.days.map((d) => {
            const entries = p.byDay.get(d) ?? []
            const gap = p.showEmpty && p.empty.has(d)
            return (
              <button key={d} type="button" aria-pressed={d === day} aria-label={`${dayLabel(d)}: ${entries.length} entr${entries.length === 1 ? 'y' : 'ies'}`} data-testid="calendar-day" data-date={d} data-empty={gap || undefined} onClick={() => setSelected(d)}
                className={cn('flex h-12 min-w-0 flex-col items-center justify-center gap-0.5 border-r border-b outline-none focus-visible:ring-2 focus-visible:ring-ring/60 focus-visible:ring-inset', !inMonth(d) && 'bg-muted/30', d === day && 'bg-accent', gap && 'border-dashed')}>
                <DayNumber date={d} today={p.today} dim={!inMonth(d)} />
                <span className="flex h-1.5 items-center gap-0.5" aria-hidden>
                  {entries.slice(0, 3).map((e) => <span key={e.id} className={cn('h-1.5 w-1.5 rounded-full', STATUS_TONE[e.status].swatch)} />)}
                  {entries.length > 3 && <span className="text-[9px] leading-none text-muted-foreground">+</span>}
                </span>
              </button>
            )
          })}
        </div>
      </div>
      <section aria-label={dayLabel(day)} className="space-y-1.5" data-testid="calendar-selected-day">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-medium">{dayLabel(day)}</h2>
          {p.canPlan && <Button size="sm" variant="outline" onClick={() => p.onPlan(day)} data-testid="calendar-plan-day"><Plus />Plan</Button>}
        </div>
        {list.length ? list.map((e) => <EntryChip key={e.id} e={e} draggable={false} wide {...p} />) : <EmptyState variant="card" size="compact" title="Nothing on this day." />}
      </section>
    </div>
  )
}

export function MonthView(p: LayoutProps) {
  if (p.compact) return <CompactMonth {...p} />
  return (
    <div role="group" aria-label="Month" className="overflow-hidden rounded-xl border border-r-0 border-b-0 bg-card" data-testid="calendar-month">
      <div className="border-r"><WeekdayHeader days={p.days} compact={false} /></div>
      <div className="grid grid-cols-7">{p.days.map((d) => <MonthCell key={d} date={d} {...p} />)}</div>
    </div>
  )
}

// ---------------------------------------------------------------- week
function WeekDay({ date, ...p }: { date: string } & LayoutProps) {
  const { setNodeRef, isOver } = useDroppable({ id: dropId(date) })
  const list = p.byDay.get(date) ?? []
  const gap = p.showEmpty && p.empty.has(date)
  return (
    <section ref={setNodeRef} aria-label={`${dayLabel(date)}: ${list.length} entr${list.length === 1 ? 'y' : 'ies'}`} data-testid="calendar-day" data-date={date} data-empty={gap || undefined} data-over={isOver || undefined}
      className={cn('group/day flex min-w-0 flex-col gap-1.5 rounded-lg border bg-card p-2 transition-colors', !p.stacked && 'lg:min-h-80', isOver && 'bg-accent ring-2 ring-ring/40', gap && 'border-dashed')}>
      <header className="flex items-center gap-2">
        <DayNumber date={date} today={p.today} />
        <span className="text-xs font-medium text-muted-foreground" aria-hidden>{weekdayName(date)}</span>
        {p.canPlan && <PlanButton date={date} onPlan={p.onPlan} className="ml-auto opacity-0 group-hover/day:opacity-100 focus-visible:opacity-100 pointer-coarse:opacity-100" />}
      </header>
      {/* Phones scroll the week with a finger: entries move with Move to… there, not by dragging. */}
      {list.map((e) => <EntryChip key={e.id} e={e} wide draggable={!p.compact} {...p} />)}
      {!list.length && <p className="px-1 text-xs text-muted-foreground">{gap ? 'Nothing planned' : 'No entries'}</p>}
    </section>
  )
}

export function WeekView(p: LayoutProps) {
  return <div className={cn('grid grid-cols-1 gap-2', !p.stacked && 'lg:grid-cols-7')} data-testid="calendar-week">{p.days.map((d) => <WeekDay key={d} date={d} {...p} />)}</div>
}

// ---------------------------------------------------------------- list
function ListRow({ e, ...p }: { e: CalendarEntry } & LayoutProps) {
  const inRelease = useReleaseTitles(e.kind === 'release' ? [] : e.releases).map((r) => r.title).join(', ')
  const tone = STATUS_TONE[e.status]
  const Icon = KIND_ICON[e.kind]
  const s = STATUS_TONE[e.status]
  const peek = peekOf(e, p.hrefFor)
  return (
    <li className={cn('relative flex items-center gap-3 py-2 pr-2 pl-4', p.moving.has(e.id) && 'opacity-40')} {...(peek ? peekAttrs(peek) : {})} data-testid="calendar-entry" data-entry={e.id} data-kind={e.kind} data-status={e.status} data-movable={e.can.reschedule || undefined}>
      <span className={cn('absolute inset-y-1.5 left-0 w-1 rounded-full', tone.bar)} aria-hidden />
      <span className="w-12 shrink-0 text-xs text-muted-foreground tabular-nums">{when(e, p.timezone)}</span>
      {e.status === 'failed' || e.status === 'waiting' ? <AlertCircle className={cn('size-4 shrink-0', e.status === 'failed' ? 'text-destructive' : 'text-orange-600 dark:text-orange-400')} aria-label={STATUS_LABEL[e.status]} /> : <Icon className="size-4 shrink-0 text-muted-foreground" aria-hidden />}
      <div className="min-w-0 flex-1">
        <Link to={p.hrefFor(e)} className="block truncate text-sm font-medium outline-none hover:underline focus-visible:underline">{e.title}</Link>
        <div className="truncate text-xs text-muted-foreground">{KIND_SHORT[e.kind]}{e.typeTitle ? ` · ${e.typeTitle}` : ''}{e.lang ? ` · ${e.lang}` : ''}{e.kind === 'release' && e.documentCount !== undefined ? ` · ${e.documentCount} document${e.documentCount === 1 ? '' : 's'}` : ''}{inRelease ? ` · in ${inRelease}` : ''}</div>
      </div>
      <Badge variant="outline" className={cn('hidden gap-1.5 font-medium sm:inline-flex', s.chip)}><span className={cn('size-1.5 rounded-full', s.swatch)} />{STATUS_LABEL[e.status]}</Badge>
      {peek && <PeekButton target={peek} />}
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon-sm" aria-label={`Actions for ${e.title}`} data-testid="calendar-entry-menu"><MoreHorizontal /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <DropdownMenuItem asChild><Link to={p.hrefFor(e)}><ExternalLink />Open</Link></DropdownMenuItem>
          <DropdownMenuItem disabled={!e.can.reschedule} onSelect={() => p.onMoveDialog(e)} data-testid="calendar-entry-move"><ArrowRightLeft />Move to…</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </li>
  )
}

/** TES-748: a day with many published entries (an import, the demo's seed day) lists the first few; the rest on request. */
const PUBLISHED_SHOWN = 3

export function ListView(p: LayoutProps) {
  const all = useMemo(() => p.days.filter((d) => p.byDay.has(d) || (p.showEmpty && p.empty.has(d))), [p.days, p.byDay, p.showEmpty, p.empty])
  // TES-748: the month that holds today starts at today; the days before it are one button away.
  const month = p.focus.slice(0, 7)
  const [earlierFor, setEarlierFor] = useState<string | null>(null)
  const [openDays, setOpenDays] = useState<Set<string>>(() => new Set())
  const earlier = p.days.includes(p.today) && earlierFor !== month ? all.filter((d) => d < p.today) : []
  const days = earlier.length ? all.filter((d) => d >= p.today) : all
  if (!all.length) return null
  const earlierCount = earlier.reduce((n, d) => n + (p.byDay.get(d)?.length ?? 0), 0)
  return (
    <div className="space-y-4" data-testid="calendar-list">
      {earlier.length > 0 && (
        <Button variant="outline" size="sm" className="w-full" onClick={() => setEarlierFor(month)} data-testid="calendar-list-earlier">
          <ChevronUp />Show earlier this month<span className="text-muted-foreground tabular-nums">({earlierCount} {earlierCount === 1 ? 'entry' : 'entries'})</span>
        </Button>
      )}
      {days.map((d) => {
        const full = p.byDay.get(d) ?? []
        const published = full.filter((e) => e.status === 'published')
        const folded = published.length > PUBLISHED_SHOWN + 1 && !openDays.has(d) ? new Set(published.slice(PUBLISHED_SHOWN).map((e) => e.id)) : null
        const list = folded ? full.filter((e) => !folded.has(e.id)) : full
        const gap = p.showEmpty && p.empty.has(d)
        return (
          <section key={d} aria-label={dayLabel(d)} data-testid="calendar-day" data-date={d} data-empty={gap || undefined}>
            <header className="mb-1 flex items-center gap-2">
              <h2 className={cn('text-sm font-medium', d === p.today && 'text-primary')}>{dayLabel(d)}{d === p.today ? ' · Today' : ''}</h2>
              {gap && <Badge variant="outline" className="border-dashed font-normal text-muted-foreground">Nothing planned</Badge>}
              {p.canPlan && <Button variant="ghost" size="xs" className="ml-auto" onClick={() => p.onPlan(d)} data-testid="calendar-plan-day" aria-label={`Plan a draft on ${dayLabel(d)}`}><Plus />Plan</Button>}
            </header>
            {list.length > 0 && (
              <ul className="divide-y rounded-xl border bg-card">
                {list.map((e) => <ListRow key={e.id} e={e} {...p} />)}
                {folded && (
                  <li><button type="button" className="w-full rounded-b-xl px-4 py-2 text-left text-xs font-medium text-muted-foreground outline-none hover:bg-accent/40 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-inset"
                    onClick={() => setOpenDays((s) => new Set(s).add(d))} data-testid="calendar-list-more-published">Show {folded.size} more published</button></li>
                )}
              </ul>
            )}
          </section>
        )
      })}
    </div>
  )
}

export function Legend({ items }: { items: { label: string; swatch: string }[] }): ReactNode {
  if (!items.length) return null
  return (
    <ul className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground" aria-label="Colours" data-testid="calendar-legend">
      {items.map((i) => <li key={i.label} className="flex items-center gap-1.5"><span className={cn('size-2 rounded-sm', i.swatch)} aria-hidden />{i.label}</li>)}
    </ul>
  )
}
