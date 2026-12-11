// 0.34 (TES-365): the events of an Activity page: the filter bar and live mode (new events stream in at the top, pause
// keeps them back). 2026-11-16: a row opens the event's own page (./EventPage, …/activity/<event-id>), keeping the filters. TES-371: one grid, newest first, like a timeline:
// When (date and time) | Who (avatar, name, how) | What (the sentence with links, type, dataset) | Changes. Narrow
// screens fold Who and When into the What cell.
import { useCallback, useMemo, useState } from 'react'
import { Link, useNavigate } from 'react-router'
import { useQuery } from '@tanstack/react-query'
import { Archive, ChevronRight, History, Radio, X } from 'lucide-react'
import { activeActivityFilters, activityKeys, type ActivityEvent } from '@/lib/activity'
import { fmtClock, fmtCount, fmtDateTime, fmtMonth } from '@/lib/analytics-filters'
import { useOptionalProject } from '@/lib/project'
import { changedFields, fieldLabel } from '@/lib/detail-pages'
import { Button } from '@/components/ui/button'
import { EmptyState } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { ActivityFilterBar } from './FilterBar'
import { foldByRequest, mergeEvents, useLiveActivity, type LiveMode } from './live'
import { ActorAvatar, ActorContext, actorName, behalfName, CoalescedNote, DocumentsToggle, Drill, EventTime, OutcomeBadge, Summary, zoneNote } from './parts'
import { useEventHref } from './EventPage'
import { useActivityFilters, useActivitySource } from './source'
import { LiveControls } from '@/components/app/LiveControls'
import { useListDensity } from '@/components/app/list-header'

export function EventsView() {
  const src = useActivitySource()
  const { f, query, params, set, clearAll } = useActivityFilters()
  const liveOn = params.get('live') === '1' && !f.archive
  const t = useTableState({ defaultSort: 'time', resetOn: query })
  const density = useListDensity('activity', 'compact') // TES-779: Display › Density
  // A timeline: always newest first (the grid has no other sort).
  // 0.121 (H): one row per request (an agent's tool call, the publish it made and a review it closed), the rest folded.
  const pageQuery = { ...t.query, sort: 'time', order: 'desc' as const, ...(f.archive ? {} : { group: 'request' }) }
  const list = useQuery({
    queryKey: activityKeys.of(src.key, 'list', { query, pageQuery }),
    queryFn: () => src.api.list({ ...query, ...pageQuery }),
    placeholderData: (prev) => prev,
  })
  const live = useLiveActivity(src, query, liveOn)
  const rows = useMemo(() => {
    const items = list.data?.items
    if (!items) return undefined
    return liveOn && t.page === 1 && live.events.length ? foldByRequest(mergeEvents(live.events, items)) : items
  }, [list.data, live.events, liveOn, t.page])
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const toggle = useCallback((id: string) => setExpanded((cur) => { const next = new Set(cur); if (next.has(id)) next.delete(id); else next.add(id); return next }), [])
  // Changes only when some event on this page changed fields (older and non-content events have none).
  const columns = useColumns(!!rows?.some((e) => e.changes?.length), expanded, toggle)
  const filtered = activeActivityFilters(f) > 0
  const navigate = useNavigate()
  const eventHref = useEventHref()
  const open = (e: ActivityEvent) => navigate(eventHref(e.id))

  const empty = f.archive
    ? <EmptyState icon={Archive} title="No archived events match" variant="card">Nothing in {fmtMonth(f.archive, true)} matches these filters.</EmptyState>
    : filtered
      ? <EmptyState icon={History} title="Nothing matches these filters" variant="card" action={<Button variant="outline" size="sm" onClick={() => clearAll()}>Clear filters</Button>}>Try a longer period or remove a filter.</EmptyState>
      : <EmptyState icon={History} title="No activity in this period" variant="card">Changes to content, media, schema, members, tokens and settings, by people, agents and automations, show up here.</EmptyState>
  return (
    <div className="space-y-3" data-testid="activity-events">
      <ActivityFilterBar density={density} actions={<LiveToggle on={liveOn} disabled={!!f.archive} onChange={(v) => set({ live: v ? '1' : null })} />} />
      {f.archive && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-sky-500/40 bg-sky-500/5 px-3 py-2 text-sm" data-testid="archive-banner">
          <Archive className="size-4 shrink-0 text-sky-700 dark:text-sky-400" aria-hidden />
          <span className="min-w-0 flex-1">Searching the archived events of <span className="font-medium">{fmtMonth(f.archive, true)}</span>. Read-only; the period and live mode do not apply.</span>
          <Button size="sm" variant="ghost" className="h-7" onClick={() => set({ archive: null })}><X />Back to recent events</Button>
        </div>
      )}
      {liveOn && <LiveBar mode={live.mode} paused={live.paused} waiting={live.waiting.length} count={live.events.length} onPause={live.pause} onResume={live.resume} page={t.page} onFirst={() => t.setPage(1)} />}
      <DataTable label="Activity" columns={columns} rows={rows} total={list.data?.total} rowKey={(e) => e.id} state={t} itemLabel={f.archive ? 'events' : 'rows'} dense={density.value === 'compact'} pageKeys maxHeight="calc(100svh - 14rem)"
        loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        onRowClick={open} rowLabel={(e) => `${e.outcome !== 'success' ? `${e.outcome}: ` : ''}${e.summary}, ${actorName(e)}${behalfName(e) ? ` for ${behalfName(e)}` : ''}, ${fmtDateTime(e.ts)}`}
        renderExpanded={(e) => <FoldedEvents e={e} />} isExpanded={(e) => !!e.folded?.length && expanded.has(e.id)}
        rowProps={(e) => ({ 'data-testid': 'activity-row', 'data-id': e.id, 'data-action': e.action, 'data-outcome': e.outcome, 'data-folded': e.folded?.length ?? 0,
          className: cn(live.fresh.has(e.id) && 'animate-in fade-in duration-500 motion-reduce:animate-none') })}
        empty={empty} />
      <p className="text-xs text-muted-foreground">Times in {zoneNote()}. {f.archive ? '' : 'One row per request: the events a request made together are folded under the one that says most. '}Click a row to open the event; click a name or value to filter by it, Alt-click to exclude it.</p>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ live
function LiveToggle({ on, disabled, onChange }: { on: boolean; disabled?: boolean; onChange: (on: boolean) => void }) {
  return (
    <Button size="sm" variant="outline" aria-pressed={on} disabled={disabled} onClick={() => onChange(!on)} data-testid="live-toggle"
      title={disabled ? 'Live mode is off while you search an archived month' : on ? 'Stop streaming new events' : 'Stream new events as they happen'}
      className={cn('gap-1.5', on && 'border-emerald-500/50 bg-emerald-500/5 text-emerald-700 dark:text-emerald-300')}>
      <Radio />Live
    </Button>
  )
}
function LiveBar({ mode, paused, waiting, count, onPause, onResume, page, onFirst }: { mode: LiveMode; paused: boolean; waiting: number; count: number; onPause: () => void; onResume: () => void; page: number; onFirst: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <LiveControls mode={mode} paused={paused} waiting={waiting} onPause={onPause} onResume={onResume} polling="Live (checking every 5 s)" />
      <span className="text-xs text-muted-foreground">
        {page > 1 ? <>New events appear on the first page. <button type="button" className="underline underline-offset-4" onClick={onFirst}>Go to page 1</button></> : count ? `${fmtCount(count)} new since you turned it on` : 'New events appear at the top as they happen.'}
      </span>
    </div>
  )
}

// ------------------------------------------------------------------------------------------------ grid
const when = (iso: string) => fmtDateTime(iso, false)

/**
 * 0.121 (H): the layout When | Who | What | Changes, What the wide column. Who is one line (avatar and name) over one
 * muted line (for whom an agent acted, and the channel); the MCP tool is in the detail. Phones fold Who and When into
 * What. Rows keep one height: two lines, the outcome first for failures and denials.
 */
function useColumns(withChanges: boolean, expanded: ReadonlySet<string>, toggle: (id: string) => void): Column<ActivityEvent>[] {
  const src = useActivitySource()
  return useMemo<Column<ActivityEvent>[]>(() => {
    const cols: (Column<ActivityEvent> | false)[] = [
      { id: 'time', header: 'When', showFrom: 'sm', width: '8rem', className: 'align-top whitespace-nowrap text-muted-foreground', cell: (e) => <EventTime iso={e.ts} className="leading-5">{when(e.ts)}</EventTime> },
      { id: 'actor', header: 'Who', showFrom: 'md', width: '15rem', className: 'align-top', cell: (e) => <Who e={e} /> },
      { id: 'summary', header: 'What', primary: true, className: 'align-top', cell: (e) => <What e={e} open={expanded.has(e.id)} onToggle={() => toggle(e.id)} /> },
      withChanges && { id: 'fields', header: 'Changes', showFrom: 'lg', width: '15rem', className: 'align-top', cell: (e) => (e.changes?.length ? <ChangedFields e={e} /> : <span className="text-muted-foreground" aria-label="No field changes">–</span>) },
      src.scope !== 'project' && { id: 'project', header: 'Project', showFrom: 'xl', width: '10rem', className: 'align-top text-xs', cell: (e) => (e.projectId ? <Drill dim="project" value={e.projectId}>{e.projectName ?? src.projectName?.(e.projectId) ?? e.projectId}</Drill> : <span className="text-muted-foreground">{e.organizationId ? 'Organization' : 'Instance'}</span>) },
    ]
    return cols.filter(Boolean) as Column<ActivityEvent>[]
  }, [src, withChanges, expanded, toggle])
}

/** Who: the avatar and the name (filters by it) on one line; for whom an agent acted and the channel under it. */
function Who({ e }: { e: ActivityEvent }) {
  return (
    <div className="flex min-w-0 items-start gap-2" data-testid="activity-who">
      <ActorAvatar e={e} size="sm" />
      <div className="min-w-0 flex-1">
        <Drill dim="actor" value={e.actor.id ?? undefined} className="block max-w-full truncate leading-5 font-medium">{actorName(e)}</Drill>
        <ActorContext e={e} className="flex" />
      </div>
    </div>
  )
}

/**
 * What: the outcome of a failure or denial first, the sentence with its target linked; under it the document type,
 * dataset, the saves of a coalesced edit, and the other events of the same request (folded under this one).
 */
function What({ e, open, onToggle }: { e: ActivityEvent; open: boolean; onToggle: () => void }) {
  const src = useActivitySource()
  const showDataset = !!e.dataset && (src.scope !== 'project' || src.datasets.length > 1)
  const folded = e.folded?.length ?? 0
  const otherFailed = e.folded?.some((x) => x.outcome !== 'success')
  return (
    <div className="min-w-0 space-y-0.5">
      <p className="flex min-w-0 items-start gap-1.5 text-sm leading-5"><OutcomeBadge e={e} className="mt-px" /><span className="min-w-0 break-words"><Summary e={e} /></span></p>
      <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
        <span className="inline-flex min-w-0 max-w-full items-center gap-1.5 @md:hidden"><Drill dim="actor" value={e.actor.id ?? undefined} className="font-medium text-foreground/80">{actorName(e)}</Drill><ActorContext e={e} drill={false} /></span>
        <EventTime iso={e.ts} className="@sm:hidden">{when(e.ts)}</EventTime>
        {e.docType && <Drill dim="docType" value={e.docType} className="font-mono text-[11px]">{e.docType}</Drill>}
        {showDataset && <Drill dim="dataset" value={e.dataset!} className="font-mono text-[11px]">{e.dataset}</Drill>}
        <CoalescedNote e={e} />
        {!!e.changes?.length && <span className="@lg:hidden"><ChangedFields e={e} inline /></span>}
        {folded > 0 && (
          <button type="button" onClick={(ev) => { ev.stopPropagation(); onToggle() }} aria-expanded={open} data-testid="folded-toggle"
            className="inline-flex items-center gap-1 rounded-sm hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
            <ChevronRight className={cn('size-3.5 transition-transform', open && 'rotate-90')} aria-hidden />
            {folded} more from this request{otherFailed && <span className="text-red-700 dark:text-red-400"> (not all succeeded)</span>}
          </button>
        )}
      </div>
      <DocumentsToggle e={e} />
    </div>
  )
}

/** The other events of a request, under its row: time, outcome, sentence, the tool; each opens its own page. */
function FoldedEvents({ e }: { e: ActivityEvent }) {
  const href = useEventHref()
  return (
    <ul className="space-y-0.5 border-l pl-3 @sm:ml-[8rem] @md:ml-[23rem]" aria-label="Other events of this request" data-testid="folded-events">
      {e.folded!.map((x) => (
        <li key={x.id}>
          <Link to={href(x.id)} className="flex min-w-0 items-center gap-2 rounded-md px-2 py-1 text-sm hover:bg-accent/60 focus-visible:bg-accent focus-visible:outline-none" data-testid="folded-event">
            <time dateTime={x.ts} className="shrink-0 text-xs text-muted-foreground tabular-nums">{fmtClock(x.ts)}</time>
            <OutcomeBadge e={x} />
            <span className="min-w-0 flex-1 truncate">{x.summary}</span>
            {x.tool && <code className="hidden shrink-0 font-mono text-[11px] text-muted-foreground @md:inline">{x.tool}</code>}
          </Link>
        </li>
      ))}
    </ul>
  )
}

/**
 * Changes: the changed fields by their schema titles ("Sections › Intro"), system fields (`_ai`, `_updatedAt`) as a
 * count, at most two names and then "+N more" (every path on hover).
 */
function ChangedFields({ e, inline }: { e: ActivityEvent; inline?: boolean }) {
  const p = useOptionalProject()
  const schema = p && (!e.projectId || e.projectId === p.pid) ? p.schema : null
  const rows = changedFields(e.changes ?? [], (path) => fieldLabel(path, e.docType, schema))
  const system = rows.filter((r) => r.path.startsWith('_'))
  const named = rows.filter((r) => !r.path.startsWith('_'))
  const shown = named.slice(0, 2)
  const more = named.length - shown.length
  const all = (e.changes ?? []).join('\n')
  return (
    <span className={cn('min-w-0 text-xs', inline ? 'inline' : 'block space-y-0.5')} title={all} data-testid="field-paths" aria-label={`Changed fields: ${rows.map((r) => r.label).join(', ')}`}>
      {shown.map((r) => <span key={r.path} className={cn('truncate text-foreground/90', inline ? 'mr-1.5' : 'block')}>{r.label}</span>)}
      {(more > 0 || system.length > 0) && (
        <span className={cn('text-muted-foreground', inline ? '' : 'block')}>
          {[more > 0 && `+${more} more`, system.length > 0 && `${system.length} system field${system.length === 1 ? '' : 's'}`].filter(Boolean).join(' · ')}
        </span>
      )}
    </span>
  )
}
