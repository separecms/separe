// TES-983: Analytics › Media. The project's media files by the requests that reached Separe: totals and days, then one
// list at a time (the busiest files, large images sent without a size, addresses without a file, the websites that show
// the files). GET …/analytics/media (MCP query_analytics with groupBy ["file"]). Files the reader may not open are
// counted without a name.
import { useQuery } from '@tanstack/react-query'
import { CircleAlert, Download, HardDriveDownload, Images, Play, Zap } from 'lucide-react'
import { useProject } from '@/lib/project'
import { COMPARE_LABEL, analyticsKeys, fmtBytes, fmtCount, fmtExact, fmtPct, type MediaListId, type MediaReport, type MediaRow } from '@/lib/analytics'
import { dateOnly } from '@/lib/time'
import { cn } from '@/lib/utils'
import { Button } from '@/components/ui/button'
import { Badge } from '@/components/ui/badge'
import { Skeleton } from '@/components/ui/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group'
import { EmptyState, ErrorState } from '@/components/app/common'
import { Notice } from '@/components/app/Notice'
import { DataTable, useTableState, type Column } from '@/components/app/data-table'
import { AssetVisual, KIND_LABELS, checker } from '@/components/media/shared'
import { countsNote, utcDay } from '@/components/media/AssetTraffic'
import type { LibraryAsset } from '@/components/media/api'
import { useAnalyticsSource } from './source'
import { ApproximateNote, C, DrillValue, Kpi, Panel, useExport, useFilters } from './shared'
import { TimeChart } from './charts'
import { Insights } from './Overview'

type Go = (tab: string, params?: Record<string, string>) => void
const LISTS: { id: MediaListId; label: string; hint: string }[] = [
  { id: 'files', label: 'Busiest files', hint: 'Files by requests, data, downloads or errors' },
  { id: 'large', label: 'Large without a size', hint: 'Images of 500 KB and more that were sent whole: ask for the width the page shows' },
  { id: 'missing', label: 'Missing files', hint: 'Addresses that have no file and are still asked for' },
  { id: 'origins', label: 'Websites', hint: 'The websites that show the files' },
]

export function MediaTab({ go }: { go: Go }) {
  const src = useAnalyticsSource()
  const p = useProject()
  const { f, query, params, set, clearAll, setRange } = useFilters()
  const list = LISTS.find((l) => l.id === params.get('list'))?.id ?? 'files'
  const st = useTableState({ defaultSort: list === 'large' ? 'large' : 'requests', defaultPageSize: 25 })
  const args = { ...query, list, page: st.page, pageSize: st.pageSize, sort: st.sort, order: st.order }
  const q = useQuery({ queryKey: analyticsKeys.of(src.key, 'media', args), queryFn: () => src.api.media(args), refetchInterval: 60_000, placeholderData: (prev) => prev, retry: false })
  useExport({ view: 'media', query: { ...query, list }, label: LISTS.find((l) => l.id === list)!.label })
  if (q.error && !q.data) return <ErrorState error={q.error} onRetry={() => q.refetch()} />
  const d = q.data
  // While the next list loads, the old rows have another shape: only the skeleton shows.
  const same = d?.list === list
  const filtered = Object.keys(f.dims).length > 0 || !!f.q
  const t = d?.totals
  if (d && !t!.requests && !t!.bytes && !filtered) return (
    <EmptyState icon={Images} title={d.since ? 'No requests for files in this period' : 'No requests for files recorded yet'} variant="card"
      action={d.since && f.range !== '90d' ? <Button variant="outline" size="sm" onClick={() => setRange({ range: '90d' })}>Show the last 90 days</Button> : undefined}>
      {d.since ? 'Choose another period. The Studio’s own previews do not count.' : d.recording ? 'Requests of websites and apps for the project’s images and files show here within a few seconds. The Studio’s own previews do not count.' : 'Analytics is turned off for this project. Turn it on under Analytics › Settings.'}
    </EmptyState>
  )
  const chg = d?.previous?.change
  const kpi = { loading: !d, changeTitle: `Compared with: ${COMPARE_LABEL[f.compare ?? 'previous'].toLowerCase()}` }
  return (
    <div className="space-y-5" data-testid="analytics-media">
      <ApproximateNote items={d?.approximate?.filter((a) => !['range', 'file', 'q'].includes(a.filter))} />
      {d?.mediaHost ? <Notice tone="info" size="sm" data-testid="media-counts-note">{countsNote(d.mediaHost)}</Notice>
        : <p className="text-xs text-muted-foreground" data-testid="media-counts-note">{countsNote(null)}</p>}
      {d && <p className="-mt-3 text-xs text-muted-foreground" data-testid="media-days">
        {utcDay(Date.parse(d.days.from), true)} to {utcDay(Date.parse(d.days.to) - 1, true)}, whole days in UTC.{d.since && Date.parse(d.since) > Date.parse(d.days.from) ? ` Recorded since ${dateOnly(d.since, { timeZone: 'UTC' })}.` : ''}{f.q ? ' The search narrows the list below, not the totals.' : ''}
      </p>}
      {!!d?.findings.length && <Insights items={d.findings} go={go} />}
      <div className="grid grid-cols-2 gap-3 md:grid-cols-3 xl:grid-cols-5" aria-label="Media traffic">
        <Kpi {...kpi} icon={<Zap className="size-3.5" />} label="Requests" value={fmtCount(t?.requests)} change={chg?.requests} sub={t && <span>{fmtCount(t.files)} {t.files === 1 ? 'file' : 'files'}</span>} />
        <Kpi {...kpi} icon={<HardDriveDownload className="size-3.5" />} label="Data sent" value={fmtBytes(t?.bytes)} change={chg?.bytes} sub={t && t.notModified > 0 && <span title="The browser had the file already: a request without data">{fmtCount(t.notModified)} not modified</span>} />
        <Kpi {...kpi} icon={<Download className="size-3.5" />} label="Downloads" value={fmtCount(t?.downloads)} change={chg?.downloads} />
        <Kpi {...kpi} icon={<CircleAlert className="size-3.5" />} label="Errors" value={fmtCount(t?.errors)} change={chg?.errors} trend="up-bad" sub={d && d.missing.requests > 0 && <span>{fmtCount(d.missing.requests)} for missing files</span>} />
        <Kpi {...kpi} icon={<Play className="size-3.5" />} label="Video starts" value={fmtCount(t?.plays)} sub={<span title="A request for a video from its first byte; seeking and buffering do not count">estimate</span>} />
      </div>
      <div className="grid gap-4 xl:grid-cols-2">
        <Panel title="Requests per day">
          {!d ? <Skeleton className="h-[200px]" /> : <TimeChart label="Requests per day" data={d.series.map((x) => ({ t: x.t, ok: x.requests - x.errors, errors: x.errors }))} interval={86400} kind="bar" stacked height={200} timeFormat={utcDay}
            series={[{ key: 'ok', label: 'Served', color: C.blue }, { key: 'errors', label: 'Errors', color: C.critical }]} />}
        </Panel>
        <Panel title="Data sent per day">
          {!d ? <Skeleton className="h-[200px]" /> : <TimeChart label="Data sent per day" data={d.series.map((x) => ({ t: x.t, bytes: x.bytes }))} interval={86400} kind="bar" height={200} timeFormat={utcDay} yFormat={fmtBytes} axisFormat={fmtBytes}
            series={[{ key: 'bytes', label: 'Data sent', color: C.aqua }]} />}
        </Panel>
      </div>
      <section className="min-w-0 space-y-3" aria-label="Lists">
        <ToggleGroup type="single" variant="outline" size="sm" value={list} aria-label="List" className="flex-wrap" onValueChange={(v) => v && set({ list: v === 'files' ? null : v, sort: null, order: null, page: null })}>
          {LISTS.map((l) => (
            <ToggleGroupItem key={l.id} value={l.id} className="gap-1.5 px-2.5 text-xs" title={l.hint} data-testid={`media-list-${l.id}`}>
              {l.label}{!!d?.lists[l.id] && <span className="text-muted-foreground tabular-nums">{fmtCount(d.lists[l.id])}</span>}
            </ToggleGroupItem>
          ))}
        </ToggleGroup>
        <DataTable label={LISTS.find((l) => l.id === list)!.label} testId="media-traffic-list" columns={columns(list)} rows={same ? d!.items : undefined} total={same ? d!.total : undefined}
          rowKey={(x) => x.asset ? `${x.dataset}/${x.asset._id}` : x.address ?? x.origin ?? ''} state={st} loading={!same} fetching={q.isFetching && same} error={q.error} onRetry={() => q.refetch()} itemLabel={list === 'origins' ? 'websites' : list === 'missing' ? 'addresses' : 'files'} maxHeight={null}
          rowHref={list === 'files' || list === 'large' ? (x) => `/p/${p.pid}/${x.dataset}/media/${encodeURIComponent(x.asset!._id)}` : undefined}
          rowLabel={(x) => `${x.asset?.name ?? x.address ?? x.origin}, ${fmtCount(x.requests)} requests`}
          empty={<ListEmpty list={list} d={d} filtered={filtered} onClear={() => clearAll()} />}
          footer={d && <Footer d={d} list={list} />} />
      </section>
    </div>
  )
}

const num = (v: number, cls?: string) => <span className={cn('tabular-nums', !v && 'text-muted-foreground', cls)} title={fmtExact(v)}>{fmtCount(v)}</span>

function columns(list: MediaListId): Column<MediaRow>[] {
  const requests: Column<MediaRow> = { id: 'requests', header: 'Requests', align: 'right', sortable: true, cell: (x) => <span className="font-medium tabular-nums" title={`${fmtExact(x.requests)}, ${fmtPct(x.share)} of all`}>{fmtCount(x.requests)}</span> }
  const bytes: Column<MediaRow> = { id: 'bytes', header: 'Data', align: 'right', sortable: true, showFrom: 'sm', cell: (x) => <span className="tabular-nums whitespace-nowrap">{fmtBytes(x.bytes)}</span> }
  const downloads: Column<MediaRow> = { id: 'downloads', header: 'Downloads', align: 'right', sortable: true, showFrom: 'lg', title: 'Requests that asked to save the file', cell: (x) => num(x.downloads) }
  const errors: Column<MediaRow> = { id: 'errors', header: 'Errors', align: 'right', sortable: true, showFrom: 'md', cell: (x) => num(x.errors, x.errors ? 'text-red-700 dark:text-red-400' : undefined) }
  const last: Column<MediaRow> = { id: 'last', header: 'Last request', align: 'right', sortable: true, showFrom: '3xl', cell: (x) => <span className="text-xs whitespace-nowrap text-muted-foreground">{x.lastDay ? utcDay(Date.parse(x.lastDay), false) : '–'}</span> }
  const origins: Column<MediaRow> = { id: 'origins', header: 'Websites', showFrom: 'xl', className: 'max-w-52', cell: (x) => <Origins items={x.origins ?? []} /> }
  if (list === 'origins') return [
    { id: 'name', header: 'Website', sortable: true, firstOrder: 'asc', primary: true, cell: (x) => (
      <span className="flex min-w-0 items-center gap-2">
        {x.origin === '(other)' ? <span className="text-muted-foreground">Other websites</span> : <DrillValue dim="origin" value={x.origin!} />}
        {x.known === false && <Badge variant="outline" title="Neither a site, a preview address nor a CORS origin of this project">Not in the settings</Badge>}
      </span>
    ) },
    requests, bytes, { id: 'files', header: 'Files', align: 'right', showFrom: 'md', cell: (x) => num(x.files ?? 0) }, downloads, errors,
  ]
  if (list === 'missing') return [
    { id: 'name', header: 'Address', sortable: true, firstOrder: 'asc', primary: true, className: 'max-w-0 w-1/2', cell: (x) => <span className="block font-mono text-xs break-all">{x.address}</span> },
    requests, origins, last,
  ]
  return [
    { id: 'name', header: 'File', sortable: true, firstOrder: 'asc', primary: true, className: 'max-w-0 w-2/5', cell: (x) => (
      <span className="flex min-w-0 items-center gap-3">
        <span className={cn('flex size-9 shrink-0 items-center justify-center overflow-hidden rounded-md border [&_svg]:size-4', checker)}><AssetVisual asset={x.asset as unknown as LibraryAsset} size={80} iconClassName="[&>span]:hidden" /></span>
        <span className="min-w-0"><span className="block truncate font-medium">{x.asset!.name}</span><span className="block truncate text-xs text-muted-foreground">{KIND_LABELS[x.asset!.kind]} · {fmtBytes(x.asset!.size)} · {x.dataset}</span></span>
      </span>
    ) },
    ...(list === 'large' ? [
      { id: 'large', header: 'Sent whole', align: 'right', sortable: true, title: 'Data of the answers without a size, and how many there were', cell: (x) => <span className="tabular-nums whitespace-nowrap">{fmtBytes(x.large?.bytes ?? 0)} <span className="text-xs text-muted-foreground">in {fmtCount(x.large?.requests ?? 0)}</span></span> } satisfies Column<MediaRow>,
      requests, origins, last,
    ] : [requests, bytes, downloads, errors, origins, last]),
  ]
}

function Origins({ items }: { items: { origin: string; requests: number }[] }) {
  if (!items.length) return <span className="text-muted-foreground">–</span>
  const [first, ...rest] = items
  const name = (o: string) => (o === '(other)' ? 'other websites' : o.replace(/^https?:\/\//, ''))
  return <span className="block truncate font-mono text-xs" title={items.map((o) => `${name(o.origin)}: ${fmtExact(o.requests)}`).join('\n')}>{name(first.origin)}{rest.length > 0 && <span className="text-muted-foreground"> +{rest.length}</span>}</span>
}

function ListEmpty({ list, d, filtered, onClear }: { list: MediaListId; d?: MediaReport; filtered: boolean; onClear: () => void }) {
  const [title, text] = list === 'large' ? ['No large image was sent without a size', 'Websites ask for the size they show. Nothing to do here.']
    : list === 'missing' ? d?.missing.requests ? ['The addresses are not shown', `${fmtCount(d.missing.requests)} requests asked for a file that does not exist. Only people who may see every file of the project see the addresses.`] : ['No missing files', 'Every file that was asked for exists.']
    : list === 'origins' ? ['No website asked for a file', 'Servers and apps do not name a website; their requests are in Busiest files.']
    : d && d.unnamed.requests > 0 ? ['No file to name', 'The requests were for files that were deleted since or that you may not open.'] : ['No requests for files', 'Try a longer period.']
  return <EmptyState icon={Images} title={title} action={filtered ? <Button variant="outline" size="sm" onClick={onClear}>Clear filters</Button> : undefined}>{text}</EmptyState>
}

/** What the list leaves out, so its numbers add up to the totals. */
function Footer({ d, list }: { d: MediaReport; list: MediaListId }) {
  const parts = [
    list === 'files' && d.unnamed.requests > 0 && `${fmtCount(d.unnamed.requests)} for files that were deleted since or that you may not open`,
    list === 'files' && d.other.requests > 0 && `${fmtCount(d.other.requests)} for less asked files past the daily limit`,
    (list === 'files' || list === 'missing') && d.missing.unnamed > 0 && `${fmtCount(d.missing.unnamed)} for missing files without an address here`,
  ].filter(Boolean)
  return (
    <>
      {parts.length > 0 && <>Not listed: {parts.join('; ')}. </>}
      {list === 'origins' ? <>A website is known by the address the browser sends with the request. Apps, servers and pages that hide it are not in this list.</> : d.studio.requests > 0 ? <>The Studio’s own {fmtCount(d.studio.requests)} previews are not counted.</> : null}
    </>
  )
}
