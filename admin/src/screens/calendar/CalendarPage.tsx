// TES-501: Content → Calendar (the `calendar` module). What is scheduled, planned and published, by day: month, week
// and list layouts; filters by type, status, kind, site, language, author and release (or a saved database view);
// entries are coloured by status (TES-517 C11); drag an entry to another day (or Move to… from its card) with a dry
// run and a confirmation first; plan a draft on a day; the days with nothing planned; private iCal feeds.
// The layout, the day and the filters live in the URL, so a view can be linked.
import { useMemo, useState } from 'react'
import { useNavigate } from 'react-router'
import { useSearchParams } from '@/lib/search-params'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { DndContext, DragOverlay, PointerSensor, TouchSensor, pointerWithin, useSensor, useSensors, type DragEndEvent, type DragStartEvent } from '@dnd-kit/core'
import { CalendarDays, CalendarPlus, ChevronLeft, ChevronRight, ListFilter, Loader2, Rss, X } from 'lucide-react'
import { toast } from 'sonner'
import { savedViewsApi } from '@/lib/saved-views'
import { usesPage, type ViewFilter } from '@/screens/pages/model' // TES-522
import { useProject } from '@/lib/project'
import { useAuth } from '@/lib/auth'
import { useMediaQuery, useStoredState } from '@/lib/hooks'
import { browserZone, invalidateReleases, releaseKeys, useReleases } from '@/lib/releases'
import { documentTypes } from '@/lib/schema'
import { toastError } from '@/lib/toast'
import {
  CALENDAR_KINDS, CALENDAR_MODES, CALENDAR_STATUSES, FILTER_KEYS, FILTER_PARAM, KIND_LABEL, STATUS_LABEL, STATUS_TONE,
  calendarApi, calendarKeys, cleanFilter, dateIn, dayLabel, daysBetween, filterCount, invalidateCalendar, rangeLabel, rangeOf, shortDay, stepDate, timeIn, todayIn,
  type CalendarAnswer, type CalendarEntry, type CalendarFilter, type CalendarMode,
} from '@/lib/calendar'
import { optimistic } from '@/lib/optimistic' // TES-787
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { Switch } from '@/components/ui/switch'
import { Label } from '@/components/ui/label'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import {
  DropdownMenu, DropdownMenuCheckboxItem, DropdownMenuContent, DropdownMenuItem, DropdownMenuLabel, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import { EmptyState, ErrorState, Page, PageHeader } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { invalidateDesk } from '@/components/structure/api'
import { EntryChip, Legend, ListView, MonthView, WeekView, type LayoutProps } from './views'
import { FeedDialog, MoveDialog, PlanDialog } from './dialogs'
import { useProjectMembers } from '@/lib/queries'

const DAY = /^\d{4}-\d{2}-\d{2}$/
const isMode = (v: unknown): v is CalendarMode => (CALENDAR_MODES as readonly unknown[]).includes(v)

/** The filters as the URL holds them (the same parameter names as the calendar route). */
function readFilter(sp: URLSearchParams): CalendarFilter {
  const out: CalendarFilter = {}
  for (const k of FILTER_KEYS) { const v = sp.get(FILTER_PARAM[k])?.split(',').filter(Boolean); if (v?.length) (out as Record<string, string[]>)[k] = v }
  const view = sp.get('dbview')
  if (view) out.view = view
  return out
}

export function CalendarPage() {
  const p = useProject()
  const { me } = useAuth()
  const qc = useQueryClient()
  const navigate = useNavigate()
  const phone = useMediaQuery('(max-width: 639px)')
  const timezone = useMemo(browserZone, [])
  const today = todayIn(timezone)
  const [sp, setSp] = useSearchParams()
  const [storedMode, setStoredMode] = useStoredState<CalendarMode>(`calendar.mode.${p.pid}`, 'month')
  const [showEmpty, setShowEmpty] = useStoredState(`calendar.empty.${p.pid}`, false)
  // Phones start with the list; a layout picked there (or in the URL) wins.
  const mode: CalendarMode = isMode(sp.get('view')) ? sp.get('view') as CalendarMode : phone ? 'list' : storedMode
  const date = DAY.test(sp.get('date') ?? '') ? sp.get('date')! : today
  const filter = useMemo(() => readFilter(sp), [sp])
  const patch = (changes: Record<string, string | null>) => setSp((cur) => {
    const n = new URLSearchParams(cur)
    for (const [k, v] of Object.entries(changes)) { if (v === null || v === '') n.delete(k); else n.set(k, v) }
    return n
  }, { replace: true })
  const setMode = (m: CalendarMode) => { setStoredMode(m); patch({ view: m }) }
  const setFilter = (f: CalendarFilter) => patch({ ...Object.fromEntries(FILTER_KEYS.map((k) => [FILTER_PARAM[k], f[k]?.length ? f[k]!.join(',') : null])), dbview: f.view ?? null })

  const range = rangeOf(mode, date)
  const days = useMemo(() => daysBetween(range.from, range.to), [range.from, range.to])
  const capi = calendarApi(p.pid, p.ds)
  const query = { from: range.from, to: range.to, tz: timezone }
  const q = useQuery({ queryKey: calendarKeys.list(p.pid, p.ds, { ...query, filter }), queryFn: () => capi.list(query, filter), placeholderData: (prev) => prev, retry: (n, e: any) => (e?.status ?? 500) >= 500 && n < 2 })
  const data = q.data
  const entries = data?.entries ?? []
  const byDay = useMemo(() => {
    const m = new Map<string, CalendarEntry[]>()
    for (const e of entries) { const l = m.get(e.date); if (l) l.push(e); else m.set(e.date, [e]) }
    return m
  }, [entries])
  const empty = useMemo(() => new Set(data?.emptyDays ?? []), [data])
  const planning = data?.planning ?? []
  const canPlan = planning.length > 0

  const [moveEntry, setMoveEntry] = useState<CalendarEntry | null>(null)
  const [planDate, setPlanDate] = useState<string | null>(null)
  const [feedOpen, setFeedOpen] = useState(false)
  const [dragging, setDragging] = useState<CalendarEntry | null>(null)
  const [moving, setMoving] = useState<Set<string>>(new Set())
  const sensors = useSensors(useSensor(PointerSensor, { activationConstraint: { distance: 6 } }), useSensor(TouchSensor, { activationConstraint: { delay: 250, tolerance: 6 } }))

  const refresh = () => { invalidateCalendar(qc, p.pid, p.ds); invalidateReleases(qc, p.pid, p.ds); invalidateDesk(qc, p.pid, p.ds) }
  const hrefFor = (e: CalendarEntry) => (e.kind === 'release' && e.releaseId ? p.to('releases', e.releaseId) : e.type && e.documentId ? p.to('content', e.type, e.documentId) : p.to('calendar'))

  /**
   * Move an entry. What changes when content goes live (a schedule, a release) gets a dry run first (the server runs
   * every check of the write behind it) and a confirmation. TES-787: then the entry shows on its new day at once
   * (planned drafts at once, like a board card); a refusal puts it back and says why; Undo moves it back to where it was.
   */
  const move = async (e: CalendarEntry, to: string, undoing = false): Promise<boolean> => {
    if (to === e.date) return true
    let date = to.slice(0, 10)
    if (e.kind !== 'planned' && !undoing) {
      setMoving((s) => new Set(s).add(e.id))
      try {
        const dry = await capi.move(e.id, to, timezone, true)
        date = dry.date
        const at = (iso: string | null) => (iso ? `${shortDay(dateIn(iso, timezone))}, ${timeIn(iso, timezone)}` : 'no date')
        const what = e.kind === 'release' ? `the release “${e.title}”` : `the scheduled ${e.kind} of “${e.title}”`
        const ok = await confirmDialog({
          title: e.kind === 'release' ? 'Move this release?' : `Move this scheduled ${e.kind}?`,
          description: <>Move {what} from <strong>{at(dry.from)}</strong> to <strong>{at(dry.to)}</strong> ({timezone.replace(/_/g, ' ')}).{e.kind === 'release' && e.status === 'scheduled' ? ' It stays scheduled and publishes at the new time.' : e.kind === 'release' ? ' It stays a plan: schedule the release to publish it at that time.' : ' It runs at the new time.'}</>,
          confirmLabel: 'Move',
        })
        if (!ok) return false
      } catch (err) {
        toastError(err)
        return false
      } finally { setMoving((s) => { const n = new Set(s); n.delete(e.id); return n }) }
    }
    const r = await optimistic(qc, {
      patches: [{ key: calendarKeys.all(p.pid, p.ds), update: (old: CalendarAnswer | undefined) => (old?.entries ? { ...old, entries: old.entries.map((x) => (x.id === e.id ? { ...x, date } : x)) } : old) }],
      settle: [releaseKeys.all(p.pid, p.ds), ['docs', p.pid, p.ds], ['structure', p.pid, p.ds]],
      write: () => capi.move(e.id, to, timezone),
      failed: `Could not move “${e.title}”`, rethrow: undoing,
      done: undoing ? undefined : e.kind === 'planned' ? 'Planned date moved' : 'Rescheduled', description: `${e.title} → ${dayLabel(date)}`,
      undo: undoing ? undefined : (res) => move({ ...e, date }, res.from ?? e.date, true), undone: 'Moved back',
    })
    return r !== undefined
  }
  const onDragStart = (ev: DragStartEvent) => setDragging((ev.active.data.current as { entry: CalendarEntry }).entry)
  const onDragEnd = (ev: DragEndEvent) => {
    setDragging(null)
    const e = (ev.active.data.current as { entry: CalendarEntry } | undefined)?.entry
    const day = typeof ev.over?.id === 'string' && ev.over.id.startsWith('day:') ? ev.over.id.slice(4) : null
    if (e && day && day !== e.date) void move(e, day)
  }

  const layout: LayoutProps = {
    days, focus: date, today, byDay, empty, timezone, showEmpty, canPlan, compact: phone, moving, hrefFor,
    onPlan: setPlanDate, onMoveDialog: setMoveEntry,
  }
  const legend = useMemo(() => CALENDAR_STATUSES.filter((s) => entries.some((e) => e.status === s)).map((s) => ({ label: STATUS_LABEL[s], swatch: STATUS_TONE[s].swatch })), [entries])

  const active = filterCount(filter)
  const nothing = !q.isLoading && !q.error && entries.length === 0
  const gaps = data ? data.emptyDays.length : 0

  return (
    <Page className="max-w-none space-y-4" data-testid="calendar-page">
      <PageHeader title="Calendar"
        description="What is scheduled, planned and published, day by day. Drag an entry to another day to move it, or plan a draft on an empty one."
        actions={<>
          {me && <Button variant="outline" onClick={() => setFeedOpen(true)} data-testid="calendar-subscribe"><Rss />Subscribe</Button>}
          {canPlan && <Button onClick={() => setPlanDate(date < today ? today : date)} data-testid="calendar-plan"><CalendarPlus />Plan a draft</Button>}
        </>} />

      <div className="flex flex-wrap items-center gap-2" data-testid="calendar-toolbar">
        <div className="flex items-center gap-1">
          <Button variant="outline" size="icon-sm" aria-label={mode === 'week' ? 'Previous week' : 'Previous month'} onClick={() => patch({ date: stepDate(mode, date, -1) })} data-testid="calendar-prev"><ChevronLeft /></Button>
          <Button variant="outline" size="sm" onClick={() => patch({ date: null })} disabled={date === today} data-testid="calendar-today">Today</Button>
          <Button variant="outline" size="icon-sm" aria-label={mode === 'week' ? 'Next week' : 'Next month'} onClick={() => patch({ date: stepDate(mode, date, 1) })} data-testid="calendar-next"><ChevronRight /></Button>
        </div>
        <h2 className="min-w-0 truncate text-base font-semibold" aria-live="polite" data-testid="calendar-range">{rangeLabel(mode, date)}</h2>
        {q.isFetching && !q.isLoading && <Loader2 className="size-4 animate-spin text-muted-foreground" aria-label="Loading" />}
        <div className="ml-auto flex flex-wrap items-center gap-2">
          <ToggleGroup type="single" variant="outline" size="sm" spacing={0} value={mode} onValueChange={(v) => { if (isMode(v)) setMode(v) }} aria-label="Layout" data-testid="calendar-mode">
            {CALENDAR_MODES.map((m) => <ToggleGroupItem key={m} value={m} className="px-3 capitalize" data-testid={`calendar-mode-${m}`}>{m}</ToggleGroupItem>)}
          </ToggleGroup>
          <FilterMenu filter={filter} onChange={setFilter} />
        </div>
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="flex items-center gap-2">
          <Switch id="calendar-empty" checked={showEmpty} onCheckedChange={setShowEmpty} data-testid="calendar-empty-toggle" />
          <Label htmlFor="calendar-empty" className="text-sm font-normal">Show empty days{data && showEmpty ? <span className="text-muted-foreground"> · {gaps} from today with nothing planned</span> : null}</Label>
        </div>
        {active > 0 && <Button variant="ghost" size="xs" onClick={() => setFilter({})} data-testid="calendar-clear-filters"><X />Clear {active} filter{active === 1 ? '' : 's'}</Button>}
        <div className="ml-auto"><Legend items={legend} /></div>
      </div>

      {data?.truncated && <p className="rounded-lg border border-dashed px-3 py-2 text-sm text-muted-foreground" role="status">Showing the first {entries.length} of {data.total} entries. Narrow the filters or switch to the week.</p>}

      {q.error ? <ErrorState error={q.error} onRetry={() => q.refetch()} />
        : q.isLoading ? <CalendarSkeleton mode={mode} phone={phone} />
        : (
          <div className={cn(q.isPlaceholderData && 'opacity-60 transition-opacity')} aria-busy={q.isFetching} data-peek-list="">{/* TES-788: J / K move a peek across the days */}
            <DndContext sensors={sensors} collisionDetection={pointerWithin} onDragStart={onDragStart} onDragEnd={onDragEnd} onDragCancel={() => setDragging(null)}>
              {mode === 'month' ? <MonthView {...layout} /> : mode === 'week' ? <WeekView {...layout} /> : <ListView {...layout} />}
              <DragOverlay dropAnimation={null}>{dragging && <div className="w-48"><EntryChip e={dragging} overlay {...layout} /></div>}</DragOverlay>
            </DndContext>
            {nothing && (mode === 'list' ? !showEmpty || !gaps : true) && (
              <EmptyState icon={CalendarDays} variant="card" className="mt-4" title={active ? 'Nothing matches these filters' : mode === 'week' ? 'Nothing this week' : 'Nothing this month'}
                action={active ? <Button variant="outline" onClick={() => setFilter({})}>Clear filters</Button> : canPlan ? <Button onClick={() => setPlanDate(date < today ? today : date)}><CalendarPlus />Plan a draft</Button> : undefined}>
                {active ? 'No scheduled, planned or published content in this range matches them.' : <>Schedule a publish from a document, give a release a date, or plan a draft on a day. Agents use <code className="text-xs">list_calendar</code> and <code className="text-xs">create_document</code>.</>}
              </EmptyState>
            )}
          </div>
        )}

      <MoveDialog entry={moveEntry} timezone={timezone} onOpenChange={(o) => { if (!o) setMoveEntry(null) }} onMove={move} />
      <PlanDialog date={planDate} planning={planning} timezone={timezone} onOpenChange={(o) => { if (!o) setPlanDate(null) }}
        onPlanned={(id, type, open) => {
          refresh()
          if (open) navigate(p.to('content', type, id))
          else toast.success('Draft planned', { description: 'It shows on the calendar on its planned day.', action: { label: 'Open', onClick: () => navigate(p.to('content', type, id)) } })
        }} />
      <FeedDialog open={feedOpen} onOpenChange={setFeedOpen} filter={cleanFilter(filter)} />
    </Page>
  )
}

function CalendarSkeleton({ mode, phone }: { mode: CalendarMode; phone: boolean }) {
  if (mode === 'list' || phone) return <div className="space-y-2" aria-busy="true" data-testid="calendar-loading">{[0, 1, 2, 3].map((i) => <Skeleton key={i} className="h-14 rounded-xl" />)}</div>
  return <div className="grid grid-cols-7 gap-px" aria-busy="true" data-testid="calendar-loading">{Array.from({ length: mode === 'week' ? 7 : 35 }, (_, i) => <Skeleton key={i} className={mode === 'week' ? 'h-80' : 'h-28'} />)}</div>
}

// ---------------------------------------------------------------- filters
function FilterMenu({ filter, onChange }: { filter: CalendarFilter; onChange: (f: CalendarFilter) => void }) {
  const p = useProject()
  const { me } = useAuth()
  const [open, setOpen] = useState(false)
  const members = useProjectMembers(p.pid, open || !!filter.authors?.length)
  const releases = useReleases(p.pid, p.ds, open || !!filter.releases?.length)
  const dbViews = useQuery({ queryKey: ['views', p.pid, p.ds, 'all'], staleTime: 60_000, retry: false, enabled: open || !!filter.view,
    // TES-522: a view filtered by "This page" has rows only inside a page: the calendar does not offer it.
    queryFn: () => savedViewsApi<{ id: string; name: string; type: string; default?: true; filter?: ViewFilter[] }>('documents', { scope: `project:${p.pid}`, dataset: p.ds }).list().then((views) => views.filter((v) => !v.default && !usesPage(v.filter))) })
  const types = useMemo(() => documentTypes(p.schema).filter((t) => p.canReadType(t.name) && !t.form && !t.taxonomy), [p])
  const toggle = <K extends (typeof FILTER_KEYS)[number]>(key: K, value: string) => {
    const cur = (filter[key] ?? []) as string[]
    const next = cur.includes(value) ? cur.filter((x) => x !== value) : [...cur, value]
    onChange({ ...filter, [key]: next.length ? next : undefined })
  }
  const has = (key: (typeof FILTER_KEYS)[number], value: string) => ((filter[key] ?? []) as string[]).includes(value)
  const n = filterCount(filter)
  const group = (label: string, key: (typeof FILTER_KEYS)[number], options: { value: string; label: string }[]) => options.length > 0 && (<>
    <DropdownMenuLabel className="text-xs text-muted-foreground">{label}</DropdownMenuLabel>
    {options.map((o) => (
      <DropdownMenuCheckboxItem key={`${key}:${o.value}`} checked={has(key, o.value)} onCheckedChange={() => toggle(key, o.value)} onSelect={(e) => e.preventDefault()} data-testid={`calendar-filter-${key}-${o.value}`}>{o.label}</DropdownMenuCheckboxItem>
    ))}
  </>)
  const people = [...(me ? [{ value: '@me', label: 'Me' }] : []), ...(members.data ?? []).filter((m) => m.id !== me?.user.id).map((m) => ({ value: m.id, label: m.name || m.email }))]
  const open_ = (releases.data ?? []).filter((r) => r.state === 'active' || r.state === 'scheduled')
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <DropdownMenuTrigger asChild><Button variant="outline" size="sm" data-testid="calendar-filter"><ListFilter />Filter{n > 0 && <Badge variant="secondary" className="h-4 px-1 text-[10px] tabular-nums" data-testid="calendar-filter-count">{n}</Badge>}</Button></DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="max-h-[70vh] w-64 overflow-y-auto">
        {group('Type', 'types', types.map((t) => ({ value: t.name, label: t.title ?? t.name })))}
        <DropdownMenuSeparator />
        {group('Status', 'statuses', CALENDAR_STATUSES.map((s) => ({ value: s, label: STATUS_LABEL[s] })))}
        <DropdownMenuSeparator />
        {group('Kind', 'kinds', CALENDAR_KINDS.map((k) => ({ value: k, label: KIND_LABEL[k] })))}
        {people.length > 0 && <DropdownMenuSeparator />}
        {group('Author', 'authors', people)}
        {p.sites.length > 0 && <DropdownMenuSeparator />}
        {group('Site', 'sites', p.sites.map((s) => ({ value: s.id, label: s.name || s.id })))}
        {p.locales.length > 1 && <DropdownMenuSeparator />}
        {p.locales.length > 1 && group('Language', 'languages', p.locales.map((l) => ({ value: l.id, label: l.title ?? l.id })))}
        {open_.length > 0 && <DropdownMenuSeparator />}
        {group('Release', 'releases', open_.map((r) => ({ value: r.id, label: r.title })))}
        {(dbViews.data?.length ?? 0) > 0 && (<>
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="text-xs text-muted-foreground">Saved database view</DropdownMenuLabel>
          <DropdownMenuRadioGroup value={filter.view ?? ''} onValueChange={(v) => onChange({ ...filter, view: v || undefined })}>
            <DropdownMenuRadioItem value="" onSelect={(e) => e.preventDefault()}>Any document</DropdownMenuRadioItem>
            {dbViews.data!.map((v) => <DropdownMenuRadioItem key={v.id} value={v.id} onSelect={(e) => e.preventDefault()} data-testid={`calendar-filter-view-${v.id}`}>{v.name}<span className="ml-auto text-xs text-muted-foreground">{v.type}</span></DropdownMenuRadioItem>)}
          </DropdownMenuRadioGroup>
        </>)}
        {n > 0 && (<>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => onChange({})}><X />Clear filters</DropdownMenuItem>
        </>)}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
