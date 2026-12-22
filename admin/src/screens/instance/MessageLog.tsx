// TES-941: Server admin › Message log (/instance/messages): every email and every channel message of the server, its
// organizations and its projects. Tiles and a chart of the period, the places with failures and the most frequent
// errors, then the list; the filters, the period, the sort and the page live in the address. A row opens the message on
// its own page (/instance/messages/<id>): an email as the email logs show it, a channel message with its attempts.
import { useMemo, useState, type ReactNode } from 'react'
import { Link, useLocation, useParams } from 'react-router'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { AlertTriangle, Clock, Loader2, MailX, Percent, Send } from 'lucide-react'
import { toast } from 'sonner'
import { ApiError } from '@/lib/api'
import { toastError } from '@/lib/toast'
import { fullDate } from '@/lib/time'
import { LIST_RANGES, periodBounds, useListPeriod } from '@/lib/list-period'
import { ADDRESS_DIM, mailKindOf, SOURCE_LABEL, TEMPLATE_DIM, type EmailDetail, type EmailMessage } from '@/lib/email'
import { deliveryTimeline, detailHref, searchWithout } from '@/lib/detail-pages'
import { bucketDay, bucketLabel, bucketWords, timeBuckets } from '@/lib/time-buckets'
import { isEmailDetail, LEVEL_NAME, MESSAGE_STATUS, messageKeys, messagesApi, type LogMessage, type MessageDetail, type MessagePlace, type MessagePlaceTotals, type MessageStats, type MessageStatus } from '@/lib/messages'
import { useOrganizations } from '@/lib/organizations'
import { useProjects } from '@/lib/queries'
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Skeleton } from '@/components/ui/skeleton'
import { CopyButton, EmptyState, ErrorState, PageHeader, SectionCard } from '@/components/app/common'
import { confirmDialog } from '@/components/app/confirm'
import { useTableState, type Column } from '@/components/app/data-table'
import { BackLink, DetailHeader, DetailMissing, DetailSkeleton, Fact, Facts, When } from '@/components/app/detail-page'
import { PeriodPicker } from '@/components/app/filter-bar'
import { ListHeader, useListDensity, useListUrlState, type ListSort, type ListUrlState, type ListViewSpec } from '@/components/app/list-header'
import { LogList } from '@/components/app/LogList'
import { TimeAgo } from '@/components/app/TimeAgo'
import { StatusChip } from '@/components/app/ToneBadge'
import { CHANNEL_KINDS, channelKind } from '@/components/notifications/kinds'
import { EmailMessageView, Timeline } from '@/screens/email/EmailMessagePage'
import { TimeChart } from '@/screens/analytics/charts'
import { C, Kpi, Panel, relChange } from '@/screens/analytics/shared'

const LIST = '/instance/messages'
const DEFAULT_RANGE = '7d'
const STATUSES = Object.keys(MESSAGE_STATUS) as MessageStatus[]
const SOURCES = ['account', 'invite', 'system', 'notification', 'digest', 'channel', 'automation', 'form', 'alert', 'analytics', 'plugin', 'test', 'resend']
const TYPES = [{ value: 'email', label: 'Email' }, ...CHANNEL_KINDS.filter((k) => k.id !== 'email').map((k) => ({ value: k.id as string, label: k.label }))]
const SORTS: ListSort[] = [
  { id: 'time', label: 'Time', kind: 'time' }, { id: 'subject', label: 'Message', kind: 'text', firstOrder: 'asc' }, { id: 'project', label: 'Project or organization', kind: 'text', firstOrder: 'asc' },
  { id: 'type', label: 'Type', kind: 'text', firstOrder: 'asc' }, { id: 'status', label: 'Status', kind: 'text', firstOrder: 'asc' }, { id: 'to', label: 'Recipient', kind: 'text', firstOrder: 'asc' },
]
const SERIES: { key: MessageStatus; color: { light: string; dark: string } }[] = [
  { key: 'sent', color: C.aqua }, { key: 'captured', color: C.violet }, { key: 'waiting', color: C.blue }, { key: 'skipped', color: C.slate }, { key: 'failed', color: C.critical },
]

const num = (n: number) => n.toLocaleString('en')
const percent = (r: number | null) => (r === null ? '–' : `${(r * 100).toLocaleString('en', { maximumFractionDigits: 1 })}%`)
const placeName = (p: MessagePlace) => p.project?.name ?? p.organization?.name ?? 'Server'
const placeNote = (p: MessagePlace) => (p.project ? p.organization?.name ?? null : LEVEL_NAME[p.level])
/** What a message is: "Password reset", "Digest"; a channel message by the rule that sent it. */
const kindOf = (m: LogMessage) => (m.kind === 'email' ? mailKindOf({ tag: m.template, source: m.source } as EmailMessage) : m.rule?.name ?? SOURCE_LABEL[m.source] ?? m.source)
const typeLabel = (type: string) => TYPES.find((t) => t.value === type)?.label ?? channelKind(type).label

export function MessageLogPanel() {
  const id = useParams()['*']?.split('/')[0]
  return id ? <MessagePage key={id} id={decodeURIComponent(id)} /> : <MessageLogPage />
}

// ------------------------------------------------------------------------------------------------ the log
function MessageLogPage() {
  const { search } = useLocation()
  const { orgs } = useOrganizations()
  const projects = useProjects().data
  const spec = useMemo(() => ({ dims: [
    { id: 'status', label: 'Status', hint: 'Sent, waiting, failed, skipped or kept in the dev inbox', values: STATUSES.map((s) => ({ value: s, label: MESSAGE_STATUS[s].label })) },
    { id: 'project', label: 'Project', hint: 'Messages of one project or several', values: (projects ?? []).map((p) => ({ value: p.id, label: p.name })) },
    { id: 'organization', label: 'Organization', hint: 'Its own messages and those of its projects', values: orgs.map((o) => ({ value: o.id, label: o.name })) },
    { id: 'level', label: 'Level', hint: 'Whose message it is: the server’s own, an organization’s or a project’s', values: Object.entries(LEVEL_NAME).map(([value, label]) => ({ value, label })) },
    { id: 'type', label: 'Type', hint: 'Email, or the kind of channel', values: TYPES },
    { id: 'source', label: 'Kind', hint: 'What sent it: an invitation, a notice, a notification rule…', values: SOURCES.map((s) => ({ value: s, label: SOURCE_LABEL[s] ?? s })) },
    TEMPLATE_DIM, { ...ADDRESS_DIM, id: 'recipient', hint: 'An address or a part of one (emails only)' },
  ] }) satisfies ListViewSpec, [orgs, projects])
  const v = useListUrlState(spec)
  const period = useListPeriod(DEFAULT_RANGE)
  // The period goes as the preset itself, so "Yesterday" compares with the day before; the server knows the same presets.
  const { range, from, to, tz } = period.value
  const filter = useMemo(() => ({ ...v.query, tz, ...(range ? { range } : { from, to }) }), [v.query, range, from, to, tz])
  const t = useTableState({ defaultSort: 'time', defaultPageSize: 25, resetOn: filter })
  const density = useListDensity('message-log')
  const listQuery = { ...filter, pageSize: String(t.pageSize), page: String(t.page), sort: t.sort, order: t.order }
  const list = useQuery({ queryKey: messageKeys.list(listQuery), queryFn: () => messagesApi.list(listQuery), placeholderData: (prev) => prev, refetchInterval: 30_000 })
  const stats = useQuery({ queryKey: messageKeys.stats(filter), queryFn: () => messagesApi.stats(filter), placeholderData: (prev) => prev, refetchInterval: 30_000 })
  const s = stats.data
  const total = list.data?.total
  const columns: Column<LogMessage>[] = [
    { id: 'subject', header: 'Message', primary: true, sortable: true, className: 'w-full max-w-0', cell: (m) => (
      <div className="min-w-0 space-y-0.5 py-0.5">
        <div className="flex min-w-0 items-center gap-2"><StatusChip status={m.status} map={MESSAGE_STATUS} className="h-5 shrink-0 text-[10px]" /><span className="truncate text-sm font-medium">{m.subject || '(no subject)'}</span></div>
        <div className="flex min-w-0 gap-x-2 text-xs text-muted-foreground">
          <span className="truncate">to {m.to ? m.to.join(', ') : m.channel?.name ?? 'a deleted channel'}</span><span aria-hidden>·</span><span className="shrink-0">{kindOf(m)}</span>
        </div>
        {m.error && <div className={m.status === 'failed' ? 'truncate text-xs text-destructive' : 'truncate text-xs text-muted-foreground'} title={m.error.message}>{m.error.message}</div>}
      </div>
    ) },
    { id: 'project', header: 'Project or organization', sortable: true, width: '14rem', className: 'max-w-56', cell: (m) => <PlaceText p={m} /> },
    { id: 'type', header: 'Type', sortable: true, width: '9rem', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => typeLabel(m.type) },
    { id: 'time', header: 'Time', sortable: true, align: 'right', width: '7rem', className: 'whitespace-nowrap text-muted-foreground', cell: (m) => <TimeAgo date={m.createdAt} /> },
  ]
  const refresh = () => { void list.refetch(); void stats.refetch() }
  return (
    <div className="space-y-6" data-testid="message-log" data-state={stats.error || list.error ? 'error' : !s || !list.data ? 'loading' : 'ready'}>
      <PageHeader title="Message log" description="Every email and every channel message this server sent, for the server itself, its organizations and its projects." />
      <ListHeader id="message-log" view={v} dims={spec.dims} density={density} search={{ placeholder: 'Search messages', label: 'Search messages' }}
        leading={<PeriodPicker value={period.value} ranges={LIST_RANGES} onChange={period.set} />}
        facets={(dim) => (dim === 'template' ? s?.templates.map((x) => ({ value: x.template, label: x.template, count: x.total })) : undefined)}
        sort={{ state: t, options: SORTS, defaultSort: 'time' }}
        refresh={{ onRefresh: refresh, fetching: list.isFetching || stats.isFetching }}
        count={total !== undefined ? `${num(total)} ${total === 1 ? 'message' : 'messages'}` : undefined} />
      {stats.error ? <ErrorState size="compact" title="The statistics could not be loaded" error={stats.error} onRetry={() => stats.refetch()} />
        : <Statistics s={s} v={v} bounds={periodBounds(period.value)} />}
      <LogList testId="message-list" label="Messages" columns={columns} rows={list.data?.messages} total={total} rowKey={(m) => m.id} state={t} itemLabel="messages" maxHeight={null} pageKeys
        dense={density.value === 'compact'} loading={list.isLoading} fetching={list.isFetching && !list.isLoading} error={list.error} onRetry={() => list.refetch()}
        rowHref={(m) => detailHref(LIST, m.id, search)} rowLabel={(m) => `${m.subject}, ${placeName(m)}, ${MESSAGE_STATUS[m.status].label}`} rowProps={(m) => ({ 'data-message': m.id, 'data-status': m.status, 'data-kind': m.kind })}
        empty={(
          <EmptyState icon={Send} title={v.count > 0 ? 'No messages match these filters' : 'No messages in this period'} data-testid="message-log-empty"
            action={v.count > 0 ? <Button variant="outline" size="sm" onClick={v.clearAll}>Clear filters</Button> : undefined}>
            {v.count > 0 ? 'Clear a filter or choose a longer period.' : 'Emails and channel messages show here as soon as something is sent. A longer period may have more.'}
          </EmptyState>
        )} />
    </div>
  )
}

function PlaceText({ p }: { p: MessagePlace }) {
  const note = placeNote(p)
  return <div className="min-w-0"><div className="truncate text-sm">{placeName(p)}</div>{note && note !== placeName(p) && <div className="truncate text-xs text-muted-foreground">{note}</div>}</div>
}

// ------------------------------------------------------------------------------------------------ the numbers
function Statistics({ s, v, bounds }: { s: MessageStats | undefined; v: ListUrlState; bounds: { from: number | null; to: number | null } }) {
  const prev = s?.previous
  const vs = 'Compared with the period before'
  const by = s?.byStatus
  const only = (status: MessageStatus) => () => v.setDim('status', { in: [status], not: [] })
  const rest = by && ([['sent', 'sent'], ['captured', 'in the dev inbox'], ['skipped', 'skipped']] as const).filter(([k]) => by[k] > 0).map(([k, words]) => `${num(by[k])} ${words}`).join(' · ')
  return (
    <>
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" data-testid="message-tiles">
        <Kpi label="Messages" icon={<Send className="size-3.5" />} value={s ? num(s.total) : '–'} loading={!s} changeTitle={vs} change={prev ? relChange(s!.total, prev.total) : null} sub={rest || null} />
        <Kpi label="Failed" icon={<AlertTriangle className="size-3.5" />} value={by ? num(by.failed) : '–'} loading={!s} trend="up-bad" changeTitle={vs} change={prev ? relChange(by!.failed, prev.byStatus.failed) : null}
          onClick={by?.failed ? only('failed') : undefined} sub={by?.failed ? 'Show them' : null} />
        <Kpi label="Failure rate" icon={<Percent className="size-3.5" />} value={percent(s?.failureRate ?? null)} loading={!s} sub={prev?.failureRate != null ? `${percent(prev.failureRate)} the period before` : 'Of those sent or failed'} />
        <Kpi label="Waiting" icon={<Clock className="size-3.5" />} value={by ? num(by.waiting) : '–'} loading={!s} onClick={by?.waiting ? only('waiting') : undefined} sub={by?.waiting ? 'Show them' : null} />
      </div>
      {!s ? <div className="grid gap-3 xl:grid-cols-3" aria-busy="true"><Skeleton className="h-72 rounded-xl xl:col-span-2" /><Skeleton className="h-72 rounded-xl" /></div>
        : s.total > 0 && (
          <>
            <div className="grid items-start gap-3 xl:grid-cols-3">
              <OverTime s={s} bounds={bounds} />
              <Places places={s.places} onPick={(p) => (p.project ? v.setDim('project', { in: [p.project.id], not: [] }) : p.organization ? v.setDim('organization', { in: [p.organization.id], not: [] }) : v.setDim('level', { in: ['server'], not: [] }))} />
            </div>
            {s.errors.length > 0 && <Errors errors={s.errors} />}
          </>
        )}
    </>
  )
}

type Row = { t: number } & Record<MessageStatus, number>
function OverTime({ s, bounds }: { s: MessageStats; bounds: { from: number | null; to: number | null } }) {
  const b = timeBuckets(s.series.buckets.map((x) => ({ t: Date.parse(x.at), x })), s.series.unit, bounds,
    (t): Row => ({ t, sent: 0, captured: 0, waiting: 0, skipped: 0, failed: 0 }), (r, x) => { for (const k of STATUSES) r[k] += x[k] })
  const since = b.trimmedFrom !== null ? `, from the first message on ${bucketDay.format(b.trimmedFrom)}` : ''
  return (
    <Panel title={`Messages per ${b.unit}`} description={`By status (${bucketWords(b.unit)}${since})`} className="xl:col-span-2">
      <div data-testid="message-chart" data-unit={b.unit}>
        <TimeChart label={`Messages per ${b.unit}`} data={b.rows} interval={b.interval} kind="bar" stacked timeFormat={bucketLabel(b.unit)}
          series={SERIES.filter((x) => s.byStatus[x.key] > 0).map((x) => ({ ...x, label: MESSAGE_STATUS[x.key].label }))} yFormat={(n) => num(Math.round(n))} />
      </div>
    </Panel>
  )
}

const TOP = 5
/** Organizations and projects, those with the most failures first; a row filters the page. */
function Places({ places, onPick }: { places: MessagePlaceTotals[]; onPick: (p: MessagePlaceTotals) => void }) {
  const [all, setAll] = useState(false)
  const failing = places.filter((p) => p.byStatus.failed > 0).length
  return (
    <Panel title="Where messages fail" description={failing ? `${num(failing)} of ${num(places.length)} had failures` : 'Nothing failed'}
      actions={places.length > TOP && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Show fewer' : `Show all ${places.length}`}</Button>}>
      <ul className={all ? 'max-h-96 divide-y overflow-y-auto' : 'divide-y'} data-testid="message-places">
        {(all ? places : places.slice(0, TOP)).map((p) => (
          <li key={`${p.organization?.id}/${p.project?.id}`}>
            <button type="button" onClick={() => onPick(p)} title="Filter by this" className="flex w-full items-center justify-between gap-3 rounded-md px-1 py-2 text-left hover:bg-muted/50 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none">
              <PlaceText p={p} />
              <span className="shrink-0 text-right text-sm tabular-nums">
                {p.byStatus.failed > 0 ? <span className="font-medium text-destructive">{num(p.byStatus.failed)} failed</span> : <span className="text-muted-foreground">None failed</span>}
                <span className="block text-xs text-muted-foreground">of {num(p.total)}{p.byStatus.failed > 0 && ` · ${percent(p.failureRate)}`}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

function Errors({ errors }: { errors: MessageStats['errors'] }) {
  const [all, setAll] = useState(false)
  return (
    <Panel title="Most frequent errors" description="Of failed messages; addresses are left out"
      actions={errors.length > 3 && <Button size="xs" variant="ghost" className="text-muted-foreground" onClick={() => setAll((x) => !x)} aria-expanded={all}>{all ? 'Show fewer' : `Show all ${errors.length}`}</Button>}>
      <ul className="divide-y text-sm" data-testid="message-errors">
        {(all ? errors : errors.slice(0, 3)).map((e) => (
          <li key={e.error} className="flex items-baseline justify-between gap-4 py-2">
            <span className="min-w-0 [overflow-wrap:anywhere]">{e.error}</span>
            <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{num(e.count)}× · {e.types.map(typeLabel).join(', ')} · last <TimeAgo date={e.lastAt} /></span>
          </li>
        ))}
      </ul>
    </Panel>
  )
}

// ------------------------------------------------------------------------------------------------ one message
const LINK = 'rounded underline decoration-muted-foreground/50 underline-offset-4 hover:decoration-current focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:outline-none'
function PlaceFacts({ p }: { p: MessagePlace }) {
  return (
    <>
      <Fact label="Organization" testId="message-organization">{p.organization ? <Link className={LINK} to={`/organizations/${encodeURIComponent(p.organization.id)}`}>{p.organization.name}</Link> : <span className="text-muted-foreground">None: the server’s own</span>}</Fact>
      <Fact label="Project" testId="message-project">{p.project ? <Link className={LINK} to={`/p/${encodeURIComponent(p.project.id)}`}>{p.project.name}</Link> : <span className="text-muted-foreground">None</span>}</Fact>
    </>
  )
}

function MessagePage({ id }: { id: string }) {
  const { search } = useLocation()
  const listTo = `${LIST}${searchWithout(search)}`
  const query = { queryKey: messageKeys.message(id), queryFn: () => messagesApi.message(id) }
  const q = useQuery({ ...query, retry: false })
  const back = <BackLink to={listTo} testId="message-back">Message log</BackLink>
  if (q.error) {
    return (
      <DetailMissing back={back} testId="message-detail" missing={q.error instanceof ApiError && q.error.status === 404} icon={MailX} title="Message not found" heading="Message" backTo={listTo} backLabel="Back to Message log" error={q.error} onRetry={() => q.refetch()}>
        No message has this ID. Old entries are removed after the retention period of their log.
      </DetailMissing>
    )
  }
  if (!q.data) return <DetailSkeleton back={back} label="Loading the message" testId="message-detail" cards={3} />
  const d = q.data
  if (!isEmailDetail(d)) return <ChannelMessage d={d} back={back} />
  return (
    <EmailMessageView id={id} listTo={listTo} listLabel="Message log" query={{ queryKey: query.queryKey, queryFn: query.queryFn as () => Promise<EmailDetail> }} invalidate={messageKeys.all} kindOf={mailKindOf}
      facts={() => <PlaceFacts p={d.entry} />}
      resend={() => (d.sendAgain ? { run: () => messagesApi.sendAgain<{ message: EmailMessage }>(d.sendAgain!), label: 'Send again',
        confirm: <>It goes to {(d.message.originalTo ?? d.message.to).join(', ')} through the current transport. Links in it may have expired.</> } : null)}
      noBody={() => 'The body was not kept. The dev inbox keeps bodies, a project keeps them when its email settings say so, and a failed account email keeps its body for a day.'} />
  )
}

function ChannelMessage({ d, back }: { d: Extract<MessageDetail, { delivery: unknown }>; back: ReactNode }) {
  const qc = useQueryClient()
  const loc = useLocation()
  const [busy, setBusy] = useState(false)
  const { entry: m, delivery } = d
  const text = delivery.message
  const send = async () => {
    if (!d.sendAgain || !(await confirmDialog({ title: 'Send this message again?', description: <>It goes to {m.channel?.name ?? 'its channel'} now.</>, confirmLabel: 'Send again' }))) return
    setBusy(true)
    try {
      await messagesApi.sendAgain(d.sendAgain)
      toast.success('Sending now')
      setTimeout(() => void qc.invalidateQueries({ queryKey: messageKeys.all }), 1500)
    } catch (e) { toastError(e) } finally { setBusy(false) }
  }
  return (
    <div className="@container space-y-6" data-testid="message-detail" data-state="ready" data-id={m.id}>
      <DetailHeader back={back} icon={channelKind(m.type).icon} title={m.subject || '(no title)'}
        badges={<><StatusChip status={m.status} map={MESSAGE_STATUS} className="h-5 text-[11px]" /><Badge variant="outline" className="h-5 px-1.5 text-[11px] font-normal">{typeLabel(m.type)}</Badge></>}
        subtitle={<>to {m.channel?.name ?? 'a deleted channel'} · <TimeAgo date={m.createdAt} /></>}
        actions={<>
          {d.sendAgain && <Button variant="outline" size="sm" onClick={send} disabled={busy} data-testid="message-send-again">{busy ? <Loader2 className="animate-spin" /> : <Send />}Send again</Button>}
          <CopyButton text={`${window.location.origin}/admin${loc.pathname}${loc.search}`} label="Copy link" size="sm" />
        </>} />
      {m.error && (
        <Alert variant={m.status === 'failed' ? 'destructive' : 'default'} data-testid="message-error">
          <AlertTriangle />
          <AlertTitle>{m.status === 'failed' ? 'The channel did not take the message' : 'The last attempt'}{m.error.status ? ` (HTTP ${m.error.status})` : ''}</AlertTitle>
          <AlertDescription><p className="break-words">{m.error.message}</p>
            {m.status === 'failed' && <p className="mt-1 text-muted-foreground">Check the channel’s address or credentials in Notifications › Channels, send a test, then send this message again.</p>}</AlertDescription>
        </Alert>
      )}
      <div className="grid items-start gap-6 @4xl:grid-cols-2">
        <SectionCard title="Details" description="Which channel it went to, for whom, and why.">
          <Facts>
            <Fact label="Channel">{m.channel?.name ?? 'Deleted channel'}<span className="block text-xs text-muted-foreground">{typeLabel(m.type)}</span></Fact>
            <Fact label="Sent by">{m.rule ? `Rule: ${m.rule.name}` : SOURCE_LABEL[m.source] ?? m.source}</Fact>
            <PlaceFacts p={m} />
            <Fact label="Date"><When iso={m.createdAt} exact={fullDate(m.createdAt)} /></Fact>
            <Fact label="Finished">{m.completedAt ? <When iso={m.completedAt} exact={fullDate(m.completedAt)} /> : <span className="text-muted-foreground">Not yet</span>}</Fact>
            <Fact label="Status">{MESSAGE_STATUS[m.status].label}{m.originalStatus !== m.status && <span className="font-mono text-xs text-muted-foreground"> {m.originalStatus}</span>}</Fact>
            <Fact label="Attempts"><span className="tabular-nums">{m.attempts}</span></Fact>
            <Fact label="Log id" mono wide>{m.id}</Fact>
          </Facts>
        </SectionCard>
        <SectionCard title="Delivery" description="What happened to the message, oldest first." actions={<StatusChip status={m.status} map={MESSAGE_STATUS} />}>
          <Timeline entries={deliveryTimeline({ ...delivery, completedAt: m.completedAt })} />
        </SectionCard>
      </div>
      <SectionCard title="Message" description="What the channel was sent.">
        <div className="space-y-3 text-sm" data-testid="message-text">
          <p className="font-medium">{text.title}</p>
          {text.text && text.text !== text.title && <p className="whitespace-pre-wrap [overflow-wrap:anywhere]">{text.text}</p>}
          {!!text.lines?.length && <ul className="list-disc space-y-1 pl-5">{text.lines.map((l, i) => <li key={i} className="[overflow-wrap:anywhere]">{l.text}</li>)}</ul>}
          {text.more > 0 && <p className="text-muted-foreground">and {num(text.more)} more</p>}
        </div>
      </SectionCard>
    </div>
  )
}
