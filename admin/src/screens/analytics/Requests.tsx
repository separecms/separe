// WS-N: request log. TES-357: a request browser for technical people with a detail page per row. 0.32 (TES-362): the
// shared filters (any dimension, any period, in a time zone), server paging and sorting in the shared table, the new
// columns (source, client, origin, tag, document types), the request log's own dimensions (duration, error code,
// request id, query; TES-517 B17: the same grammar as every filter, ?ms=200..&error=not_found) as chips, and the export
// of every matching row. TES-766: the Slow chip next to the status filter, and the duration in the Filter menu.
// TES-517 (0.70): one tab for every view of the requests. "Group by" is Nothing (the log) or a dimension (endpoint,
// source, origin, client, tag, document type, MCP tool, who, status, …: ./Grouped), and "Live" shows the log as it
// arrives (./Live). Both are in the URL (?groupBy=route, ?live=1).
import { displayPath } from '@/lib/analytics-filters'
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { ScrollText, SlidersHorizontal, Timer, X } from 'lucide-react'
import { ACTOR_KIND_LABEL, analyticsKeys, DIM, DIMS, isDim, dayOf, fmtBytes, fmtClock, fmtDateTime, fmtFull, fmtMs, REQUEST_DIM_KEYS, REQUEST_DIMS, requestExtras, type Dim, type RequestDim, type RequestRow } from '@/lib/analytics'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { Toggle } from '@/components/ui/toggle'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { EmptyState, Kbd } from '@/components/app/common'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { cn } from '@/lib/utils'
import { useAnalyticsSource } from './source'
import { ApproximateNote, DrillValue, METHOD_CLS, Ms, SourceBadge, StatusCode, useExport, useFilters, useTabLink } from './shared'
import { GroupedRequests } from './Grouped'
import { AddressMenu } from '@/screens/security/AddressMenu'
import { LiveRequests } from './Live'

/** The request table's columns; the live view uses them too. `time` shows the date when the rows span days. */
export function requestColumns(o: { instance: boolean; projectName?: (id: string) => string | null; withDate: boolean; sortable?: boolean }): Column<RequestRow>[] {
  return [
    { id: 'time', header: 'Time', sortable: o.sortable, width: o.withDate ? '8.5rem' : '5.5rem', cell: (r) => <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums" title={fmtFull(r.time)}>{o.withDate ? fmtDateTime(r.time) : fmtClock(r.time)}</span> },
    { id: 'status', header: 'Status', sortable: o.sortable, width: '4rem', cell: (r) => <StatusCode status={r.status} /> },
    {
      id: 'path', header: 'Request', primary: true, cell: (r) => {
        const path = displayPath(r.path ?? r.route) // TES-820: without the /p/<project> prefix (the title has it)
        return (
          <div className="flex min-w-0 max-w-[16rem] items-center gap-1.5 @2xl:max-w-[24rem] @5xl:max-w-[36rem]" title={`${r.method} ${r.path ?? r.route}`}>
            <span className={cn('w-11 shrink-0 font-mono text-xs font-semibold', METHOD_CLS[r.method])}>{r.method}</span>
            {o.instance && o.projectName && <span className="hidden shrink-0 rounded border px-1 text-[11px] text-muted-foreground @3xl:inline">{r.project ? o.projectName(r.project) ?? r.project : 'instance'}</span>}
            <span className="min-w-0 truncate font-mono text-xs">{path}{r.query && <span className="text-muted-foreground">?{r.query}</span>}</span>
            {r.tool && <span className="shrink-0 font-mono text-[11px] text-muted-foreground">· {r.tool}</span>}
            {r.error && <span className="hidden shrink-0 rounded bg-red-500/10 px-1 font-mono text-[11px] text-red-700 @4xl:inline dark:text-red-400">{r.error}</span>}
          </div>
        )
      },
    },
    { id: 'source', header: 'Source', showFrom: 'xl', cell: (r) => <SourceBadge source={r.source} drill /> },
    { id: 'client', header: 'Client', showFrom: '3xl', cell: (r) => (r.client ? <DrillValue dim="client" value={r.client} className="max-w-36" /> : <span className="text-muted-foreground">–</span>) },
    { id: 'origin', header: 'Origin', showFrom: '4xl', cell: (r) => (r.origin ? <DrillValue dim="origin" value={r.origin} className="max-w-44" /> : <span className="text-muted-foreground">–</span>) },
    { id: 'tag', header: 'Tag', showFrom: '4xl', cell: (r) => (r.tag ? <DrillValue dim="tag" value={r.tag} className="max-w-40" /> : <span className="text-muted-foreground">–</span>) },
    { id: 'types', header: 'Types', showFrom: '5xl', cell: (r) => (r.types?.length ? <span className="flex max-w-40 min-w-0 gap-1 overflow-hidden">{r.types.slice(0, 2).map((t) => <DrillValue key={t} dim="type" value={t} className="shrink-0" />)}{r.types.length > 2 && <span className="text-xs text-muted-foreground">+{r.types.length - 2}</span>}</span> : <span className="text-muted-foreground">–</span>) },
    { id: 'ip', header: 'Address', showFrom: '3xl', cell: (r) => (r.ip ? <IpCell ip={r.ip} /> : <span className="text-muted-foreground">–</span>) }, // TES-767
    { id: 'ms', header: 'Duration', align: 'right', sortable: o.sortable, cell: (r) => <Ms ms={r.ms} /> },
    { id: 'bytes', header: 'Size', align: 'right', showFrom: '2xl', sortable: o.sortable, cell: (r) => <span className="font-mono text-xs whitespace-nowrap text-muted-foreground tabular-nums">{r.bytes == null ? '–' : fmtBytes(r.bytes)}</span> },
    {
      id: 'actor', header: 'Who', showFrom: 'lg', cell: (r) => (
        <span className="block max-w-40 truncate text-xs text-muted-foreground">
          {r.firewall && <span className="mr-1 font-medium text-red-700 dark:text-red-400">{r.firewall.action === 'rate_limit' ? 'rate-limited' : r.firewall.action}</span>}
          {r.actorLabel ?? ACTOR_KIND_LABEL[r.actorKind] ?? r.actorKind}{r.cache && <span> · {r.cache}</span>}
        </span>
      ),
    },
  ]
}

const STATUS_QUICK = [['*', 'All'], ['2xx', '2xx'], ['3xx', '3xx'], ['4xx', '4xx'], ['5xx', '5xx'], ['4xx,5xx', 'Errors']] as const

/** The group-by dimension and the live toggle of Requests, from the URL. */
export function useRequestsView() {
  const { params, set } = useFilters()
  const g = (params.get('groupBy') ?? '').split(',')[0]
  const groupBy = isDim(g) && DIM[g as Dim].groupable ? (g as Dim) : null
  const live = !groupBy && params.get('live') === '1'
  return { groupBy, live, set }
}

export function RequestsTab() {
  const src = useAnalyticsSource()
  const { f, setDim } = useFilters()
  const { groupBy, live, set } = useRequestsView()
  const dims = DIMS.filter((d) => d.groupable && (!d.instanceOnly || src.instance))
  const status = f.dims.status
  const quick = !status ? '*' : !status.not.length && STATUS_QUICK.some(([k]) => k === status.in.join(',')) ? status.in.join(',') : ''
  // A group has its own paging and sort, and the request log's own dimensions do not apply to it: both leave the URL.
  const setGroup = (v: string) => set({ groupBy: v === 'none' ? null : v, live: null, page: null, sort: null, order: null, ...(v === 'none' ? {} : Object.fromEntries(REQUEST_DIM_KEYS.map((k) => [k, null]))) })
  return (
    <div className="space-y-3" data-testid="requests-browser" data-view={groupBy ? 'grouped' : live ? 'live' : 'log'}>
      <div className="flex flex-wrap items-center gap-2">
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <Label htmlFor="requests-group" className="shrink-0 text-xs text-muted-foreground">Group by</Label>
          <Select value={groupBy ?? 'none'} onValueChange={setGroup}>
            <SelectTrigger id="requests-group" size="sm" className="min-w-0 flex-1 sm:w-44 sm:flex-none" data-testid="requests-group"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="none">Nothing (the log)</SelectItem>
              {dims.map((d) => <SelectItem key={d.id} value={d.id}>{d.label}</SelectItem>)}
            </SelectContent>
          </Select>
        </div>
        <ToggleGroup type="single" variant="outline" size="sm" value={quick} aria-label="Status" onValueChange={(v) => v && setDim('status', v === '*' ? null : { in: v.split(','), not: [] })}>
          {STATUS_QUICK.map(([k, l]) => <ToggleGroupItem key={k} value={k} className="px-2.5 text-xs">{l}</ToggleGroupItem>)}
        </ToggleGroup>
        {!groupBy && <SlowToggle />}
        {!groupBy && <MoreFilters />}
        {!groupBy && <ExtraChips />}
        {!groupBy && (
          <label className="flex h-8 items-center gap-2 rounded-md border px-2.5 text-sm sm:ml-auto" title="Show requests as they arrive; the period does not apply">
            <Switch id="requests-live" checked={live} onCheckedChange={(c) => set({ live: c ? '1' : null, page: null, sort: null, order: null })} aria-label="Live" data-testid="requests-live" />
            <span>Live</span>
          </label>
        )}
      </div>
      {groupBy ? <><p className="max-w-3xl text-sm text-muted-foreground">{DIM[groupBy].hint}.</p><GroupedRequests key={groupBy} by={groupBy} /></>
        : live ? <LiveRequests />
        : <RequestLog />}
    </div>
  )
}

function RequestLog() {
  const src = useAnalyticsSource()
  const { f, query, params, clearAll } = useFilters()
  const link = useTabLink()
  const extras = requestExtras(params)
  const t = useTableState({ defaultSort: 'time' })
  const args = { ...query, ...extras, ...t.query }
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'requests', args), queryFn: () => src.api.requests(args), placeholderData: (prev) => prev, refetchInterval: t.page === 1 && t.sort === 'time' && t.order === 'desc' ? 15_000 : false })
  useExport({ view: 'requests', query: { ...query, ...extras, sort: t.sort, order: t.order }, label: 'Requests' })
  const rows = q.data?.items
  const withDate = !!rows?.length && (dayOf(rows[0].time) !== dayOf(rows[rows.length - 1].time) || dayOf(rows[0].time) !== dayOf(Date.now()))
  const filtered = Object.keys(f.dims).length > 0 || !!f.q || Object.keys(extras).length > 0
  const clear = () => clearAll(Object.fromEntries(REQUEST_DIM_KEYS.map((k) => [k, null])))
  return (
    <>
      <ApproximateNote items={q.data?.approximate} />
      <DataTable label="Requests" columns={requestColumns({ instance: src.instance, projectName: src.projectName, withDate, sortable: true })} rows={rows} total={q.data?.total} rowKey={(r) => String(r.id)} state={t}
        loading={q.isLoading} fetching={q.isFetching && !q.isLoading} error={q.error} onRetry={() => q.refetch()} itemLabel="requests" pageKeys dense
        rowHref={(r) => link('requests', {}, String(r.id))} rowProps={(r) => ({ 'data-status': r.status, 'data-id': r.id, 'data-ms': Math.round(r.ms), 'data-source': r.source ?? '' })}
        rowLabel={(r) => `${r.method} ${r.path ?? r.route}, status ${r.status}, ${fmtMs(r.ms)}, ${fmtClock(r.time)}`}
        empty={<EmptyState icon={ScrollText} title={filtered ? 'No request matches these filters' : 'No requests in this period'} action={filtered ? <Button size="sm" variant="outline" onClick={clear}>Clear filters</Button> : undefined}>
          {filtered ? 'Widen the period or remove a filter.' : 'Requests to the API show up here within a few seconds.'}</EmptyState>}
        footer={<span className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="hidden items-center gap-1 sm:inline-flex"><Kbd>j</Kbd><Kbd>k</Kbd> move · <Kbd>Enter</Kbd> open · <Kbd>/</Kbd> search</span><span>Query strings are stored with secret values redacted; headers and bodies are never stored.</span></span>} />
    </>
  )
}

const EXTRA_LABEL: Record<Exclude<RequestDim, 'ms'>, string> = { error: 'Error', requestId: 'Request id', fingerprint: 'Query', ip: 'Address' }

/** TES-767: a request's client address: filter by it, open it in Live traffic, block it. */
function IpCell({ ip }: { ip: string }) {
  const { set } = useFilters()
  return <AddressMenu ip={ip} onFilter={() => set({ ip })} className="max-w-36" />
}

function ExtraChips() {
  const { params, set } = useFilters()
  // The duration is a chip of the filter bar (FilterBar requestLog: "Duration ≥ 500 ms").
  const chips = REQUEST_DIMS.filter((k) => k !== 'ms').flatMap((k) => [{ k, key: k, not: false }, { k, key: `not.${k}`, not: true }]).filter((c) => params.get(c.key))
  if (!chips.length) return null
  return (
    <span className="flex flex-wrap items-center gap-1.5" aria-label="Request filters">
      {chips.map(({ k, key, not }) => {
        const v = params.get(key)!
        const value = k === 'fingerprint' ? v.split(',').map((x) => `${x.slice(0, 8)}…`).join(', ') : v
        const name = EXTRA_LABEL[k as Exclude<RequestDim, 'ms'>]
        const label = `${not ? 'Not ' : ''}${not ? name.toLowerCase() : name}`
        return (
          <Button key={key} size="sm" variant="secondary" className="h-7 gap-1 px-2 font-normal" onClick={() => set({ [key]: null })} aria-label={`Remove filter ${label} ${value}`} data-testid={`request-chip-${k}`}>
            <span className="text-muted-foreground">{label}</span><span className="max-w-48 truncate font-mono text-xs">{value}</span><X className="size-3" />
          </Button>
        )
      })}
    </span>
  )
}

/**
 * TES-766: the Slow chip: the requests at or above the slow threshold (the project's slowQueryMs, the default on the
 * instance analytics; the one the Queries tab uses). It sets ms=<threshold>.. and reads "Duration ≥ … ms" in the bar.
 */
function SlowToggle() {
  const src = useAnalyticsSource()
  const { params, set } = useFilters()
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'slow-threshold', {}), queryFn: () => src.api.slowMs(), staleTime: 5 * 60_000, retry: false })
  const ms = q.data
  const on = ms !== undefined && params.get('ms') === `${ms}..`
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Toggle variant="outline" size="sm" pressed={on} disabled={ms === undefined} onPressedChange={(p) => set({ ms: p && ms !== undefined ? `${ms}..` : null, 'not.ms': null, ...(p ? { sort: 'ms', order: 'desc' } : {}) })}
          className="gap-1.5 px-2.5 text-xs" data-testid="slow-toggle" aria-label={ms === undefined ? 'Slow requests' : `Slow requests: ${ms} ms or longer`}>
          <Timer className="size-3.5" />Slow
        </Toggle>
      </TooltipTrigger>
      <TooltipContent>{ms === undefined ? 'Loading the slow threshold…' : `Requests that took ${ms} ms or longer, slowest first. The threshold is the slow query setting${src.instance ? ' (the default on the instance)' : ' of this project'}.`}</TooltipContent>
    </Tooltip>
  )
}

/** The request log's own dimensions: error code and request id (one grammar: ?error=not_found&requestId=…). The duration is in the Filter menu. */
function MoreFilters() {
  const { params, set } = useFilters()
  const [open, setOpen] = useState(false)
  const read = () => ({ error: params.get('error') ?? '', requestId: params.get('requestId') ?? '', ip: params.get('ip') ?? '' })
  const [v, setV] = useState(read)
  useEffect(() => { if (open) setV(read()) }, [open]) // eslint-disable-line react-hooks/exhaustive-deps
  const apply = () => {
    set({ error: v.error.trim() || null, requestId: v.requestId.trim() || null, ip: v.ip.trim() || null })
    setOpen(false)
  }
  const field = (k: 'error' | 'requestId' | 'ip', label: string, placeholder: string, hint?: string) => (
    <div className="grid gap-1">
      <Label htmlFor={`rf-${k}`} className="text-xs">{label}</Label>
      <Input id={`rf-${k}`} value={v[k]} onChange={(e) => setV({ ...v, [k]: e.target.value })} placeholder={placeholder} className="h-8 font-mono text-xs" aria-describedby={hint ? `rf-${k}-hint` : undefined} />
      {hint && <p id={`rf-${k}-hint`} className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button size="sm" variant="outline" aria-label="More filters"><SlidersHorizontal /><span className="hidden sm:inline">More</span></Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-[min(20rem,calc(100vw-2rem))]">
        <form className="grid gap-3" onSubmit={(e) => { e.preventDefault(); apply() }}>
          {field('error', 'Error code', 'not_found')}
          {field('requestId', 'Request id', 'X-Request-Id')}
          {field('ip', 'Client address', '203.0.113.7', 'An address, a range (203.0.113.0/24) or a prefix (203.0.113.*). Only where Analytics keeps full addresses.')}
          <p className="text-xs text-muted-foreground">Duration, status, method, endpoint, source, client, origin, tag and who are in the Filter menu above.</p>
          <div className="flex justify-end gap-2">
            <Button type="button" size="sm" variant="ghost" onClick={() => setV({ error: '', requestId: '', ip: '' })}>Reset</Button>
            <Button type="submit" size="sm">Apply</Button>
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
